/**
 * SHADOW-SD-1, against real PostgreSQL: the coach-recorded start day of a confirmed gap, through the
 * real route, its real connection pool and the full schema (docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md
 * 7.3 and section 9's server items; of the retention purge, only its lock and delete of the athlete are raced). Only the sign-in is stubbed. The database
 * clock and the access check are the real ones, except where a test acts at the moment they are asked.
 *
 * Made-up ids only. Disposable, local-only embedded Postgres. It NEVER connects to production or staging.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));
jest.mock('./databaseClock', () => {
  const actual = jest.requireActual('./databaseClock');
  return { databaseNow: jest.fn(actual.databaseNow) };
});
jest.mock('./access', () => {
  const actual = jest.requireActual('./access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn(actual.assertActorCanAccessAthlete) };
});

import { NextRequest } from 'next/server';

import { GET, POST } from '../../../app/api/pilot/progression/gaps/start-day/route';
import { GET as GAPS } from '../../../app/api/pilot/progression/gaps/route';
import { gymDayIso } from '../../lib/gymTime';
import { assertActorCanAccessAthlete } from './access';
import type { PilotPrincipal } from './auth';
import { databaseNow } from './databaseClock';
import { deleteAthleteRecord } from './dataDeletion';
import { closePool } from './db';
import { requirePrincipal } from './http';
import { getClosedGapDays } from './progressionSuggestions';

jest.setTimeout(180_000);

const DATA_DIR = path.join(os.tmpdir(), `ppbf-gap-start-day-route-pg-test-${Date.now()}`);
const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE = 'ppbf_test_gap_start_day_route';
const ATTEMPTS = 'pilot.progression_gap_start_day_attempts';

const ORG = 'org-sd';
const OTHER_ORG = 'org-sd-other';
const COACH = 'acct-sd-coach';
const SECOND_COACH = 'acct-sd-coach-2';
const ADMIN = 'acct-sd-admin';
const OTHER_COACH = 'acct-sd-other-coach';
const NOT_FOUND = { status: 404, body: { error: 'Not found' } };

const dayFrom = (offset: number) => {
  const at = new Date(`${gymDayIso(new Date())}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + offset);
  return at.toISOString().slice(0, 10);
};
const EVALUATED = dayFrom(-10);

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let made = 0;

const connectionStringFor = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;

function as(accountId: string, role: string, organizationId = ORG, athleteId: string | null = null): void {
  jest.mocked(requirePrincipal).mockResolvedValue({
    accountId, role, organizationId, athleteId, sessionToken: 'token', authProvider: 'microsoft',
  } as PilotPrincipal);
}

async function addAthlete(organizationId = ORG, athleteId = `ATH-SD-${made += 1}`): Promise<string> {
  await db.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
       active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Start Day Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [organizationId, athleteId, organizationId === ORG ? COACH : OTHER_COACH],
  );
  return athleteId;
}

async function addGap(athleteId: string, over: { org?: string; from?: string; data?: Record<string, unknown> } = {}): Promise<string> {
  const gapId = `gap-sd-${made += 1}`;
  await db.query(
    `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from, detection_data)
     values ($1, $2, $3, $4, 'recovery', 'Load up while energy is down', $5, $6)`,
    [gapId, over.org ?? ORG, athleteId, COACH, over.from ?? 'deterministic_rule:load_up_wellness_down',
      over.data ?? { energy_recent_avg: 2.5, evaluated_on: EVALUATED }],
  );
  return gapId;
}

async function fresh(): Promise<{ athlete_id: string; gap_id: string }> {
  const athlete_id = await addAthlete();
  return { athlete_id, gap_id: await addGap(athlete_id) };
}

/** On every answer in this suite, refusals and faults included. */
const expectUncached = (response: Response) => expect(response.headers.get('cache-control')).toBe('private, no-store');

async function post(body: Record<string, unknown>) {
  const response = await POST(new NextRequest('http://localhost/api/pilot/progression/gaps/start-day', {
    method: 'POST',
    body: JSON.stringify({ request_id: randomUUID(), expected_start_day_version: 0, made_by_account_id: COACH, day: dayFrom(-5), ...body }),
  }));
  expectUncached(response);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

async function read(athleteId: string) {
  const response = await GET(new NextRequest(`http://localhost/api/pilot/progression/gaps/start-day?athlete_id=${athleteId}`));
  expectUncached(response);
  return { status: response.status, body: await response.json() as { items?: Array<Record<string, unknown>> } };
}

/** What the database holds for a gap: its start day, its attempts' statuses in order, and its audit rows. */
async function stored(gapId: string) {
  const gap = (await db.query(
    `select delivered_on::text as day, start_day_version as version, start_day_changed as changed,
            start_day_recorded_by_account_id as by, start_day_recorded_by_role as role from pilot.progression_gaps where gap_id = $1`, [gapId],
  )).rows[0];
  const attempts = (await db.query(`select status from ${ATTEMPTS} where gap_id = $1 order by created_at`, [gapId])).rows.map((row) => row.status);
  const audit = (await db.query(
    `select actor_account_id, details from pilot.audit_events where entity_type = 'progression_gap' and entity_id = $1 order by created_at, audit_id`, [gapId],
  )).rows;
  return { ...gap, attempts, audit };
}
const UNTOUCHED = { day: null, version: 0, changed: false, by: null, role: null, audit: [] };

/** Runs `sql` in a trigger on the attempt table (or another), for the length of one test. */
async function withTrigger(table: string, when: string, sql: string, run: () => Promise<void>): Promise<void> {
  await db.query(`create or replace function pilot.zzz_sd_test() returns trigger language plpgsql as $f$ begin ${sql} return new; end $f$`);
  await db.query(`create trigger zzz_sd_test ${when} on ${table} for each row execute function pilot.zzz_sd_test()`);
  try {
    await run();
  } finally {
    await db.query(`drop trigger zzz_sd_test on ${table}`);
  }
}
/** Attempts inserted in `run` read as 61 seconds old. The guard's trigger sorts first and sets the clock. */
const withOldAttempts = (run: () => Promise<void>) =>
  withTrigger(ATTEMPTS, 'before insert', `new.created_at := clock_timestamp() - interval '61 seconds';`, run);

async function openAttempt(athleteId: string, gapId: string): Promise<string> {
  return (await db.query(
    `insert into ${ATTEMPTS} (request_id, organization_id, athlete_id, gap_id, account_id, day, expected_start_day_version)
     values ($1, $2, $3, $4, $5, $6, 0) returning attempt_id`,
    [randomUUID(), ORG, athleteId, gapId, COACH, dayFrom(-5)],
  )).rows[0].attempt_id;
}

beforeAll(async () => {
  port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no free port'))));
    });
  });
  server = spawn(process.execPath, [path.join(SCRIPTS, 'test-embedded-pg-server.mjs'), DATA_DIR, String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: server.stdout });
    const timeout = setTimeout(() => reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderr}`)), 120_000);
    lines.on('line', (line) => {
      if (!line.includes('EMBEDDED_PG_READY')) return;
      clearTimeout(timeout);
      lines.close();
      server.stdout.resume();
      resolve();
    });
    server.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderr}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`create database ${DATABASE}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(DATABASE) });
  await db.connect();
  const { applyFullSchema } = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS, 'lib/full-schema.mjs')).href);
  await (applyFullSchema as (client: Client, opts: { infraDir: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });
  await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`, [ORG, OTHER_ORG]);
  for (const [account, org, role] of [[COACH, ORG, 'coach'], [SECOND_COACH, ORG, 'coach'], [ADMIN, ORG, 'organization_admin'], [OTHER_COACH, OTHER_ORG, 'coach']]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
  }
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DATABASE);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
});

afterAll(async () => {
  await closePool();
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const safety = setTimeout(resolve, 15_000);
    server.once('exit', () => { clearTimeout(safety); resolve(); });
    server.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

beforeEach(() => as(COACH, 'coach'));

describe('a coach of the gym', () => {
  test('sets, changes and clears the day; each is read back, versioned and audited once', async () => {
    const gap = await fresh();
    expect((await read(gap.athlete_id)).body.items).toEqual([{
      gap_id: gap.gap_id, evaluation_day: EVALUATED, start_day: null, start_day_version: 0,
      start_day_changed: false, can_record_start_day: true, change_pending: false,
    }]);

    const days = [dayFrom(-5), dayFrom(-4), null, dayFrom(-3)];
    const requests: string[] = [];
    for (const [version, day] of days.entries()) {
      const request_id = randomUUID();
      requests.push(request_id);
      expect(await post({ ...gap, day, request_id, expected_start_day_version: version })).toEqual({
        status: 200, body: { gap_id: gap.gap_id, status: 'applied', start_day: day, start_day_version: version + 1 },
      });
      expect((await read(gap.athlete_id)).body.items).toEqual([expect.objectContaining({
        start_day: day, start_day_version: version + 1, start_day_changed: version > 0, change_pending: false,
      })]);
    }

    const after = await stored(gap.gap_id);
    expect(after).toMatchObject({ day: dayFrom(-3), version: 4, changed: true, by: COACH, role: 'coach', attempts: Array(4).fill('applied') });
    expect(after.audit).toEqual(['set', 'change', 'clear', 'set'].map((action, at) => ({
      actor_account_id: COACH,
      details: {
        action: `start_day_${action}`, old_day: days[at - 1] ?? null, new_day: days[at], request_id: requests[at], athlete_id: gap.athlete_id,
      },
    })));
    // Staff only: the change is not mirrored into the SHADOW feed.
    expect((await db.query(`select 1 from pilot.shadow_events where entity_id = $1`, [gap.gap_id])).rows).toEqual([]);
  });

  test('the evaluation day itself and today are both accepted', async () => {
    for (const day of [EVALUATED, dayFrom(0)]) {
      expect(await post({ ...await fresh(), day })).toMatchObject({ status: 200, body: { start_day: day } });
    }
  });

  // The day a gap was closed is its updated_at (progressionSuggestions.ts getClosedGapDays), and it quiets
  // that athlete's suggestions for weeks. A start day recorded later must not move it.
  test('on a gap already marked done, the day is recorded and the day it was closed stays as it was', async () => {
    const gap = await fresh();
    await db.query(
      `update pilot.progression_gaps set status = 'completed', updated_at = now() - interval '40 days' where gap_id = $1`, [gap.gap_id],
    );
    const closed = async () => ({
      days: await getClosedGapDays(ORG, [gap.athlete_id]),
      at: (await db.query('select updated_at::text as at, status from pilot.progression_gaps where gap_id = $1', [gap.gap_id])).rows[0],
    });
    const before = await closed();
    expect(JSON.stringify([...before.days.values()].map((days) => [...days]))).toContain('recovery');
    expect((await post(gap)).status).toBe(200);
    expect((await post({ ...gap, day: null, expected_start_day_version: 1 })).status).toBe(200);
    expect(await closed()).toEqual(before);
  });

  test('an organization admin of the gym can too, and the row says so', async () => {
    const gap = await fresh();
    as(ADMIN, 'organization_admin');
    // The read names its own reader, which is what the page then saves as.
    expect((await read(gap.athlete_id)).body).toMatchObject({ read_by_account_id: ADMIN });
    expect((await post({ ...gap, made_by_account_id: ADMIN })).status).toBe(200);
    expect(await stored(gap.gap_id)).toMatchObject({ by: ADMIN, role: 'organization_admin' });
  });
});

describe('who is refused', () => {
  test.each(['athlete', 'parent', 'volunteer', 'board', 'platform_owner'])('%s can neither read nor write it, and nothing is stored', async (role) => {
    const gap = await fresh();
    as(COACH, role, ORG, role === 'athlete' ? gap.athlete_id : null);
    expect(await post(gap)).toEqual({ status: 403, body: { error: 'Forbidden' } });
    expect(await read(gap.athlete_id)).toEqual({ status: 403, body: { error: 'Forbidden' } });
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: [] });
  });

  test('another gym, another athlete, a deleted athlete and nobody at all answer the same not-found', async () => {
    const mine = await fresh();
    const other = await fresh();
    const theirAthlete = await addAthlete(OTHER_ORG);
    const theirGap = await addGap(theirAthlete, { org: OTHER_ORG });
    // The same athlete id in both gyms: a check that ignored the gym would let one reach the other.
    await addAthlete(OTHER_ORG, mine.athlete_id);
    const twinGap = await addGap(mine.athlete_id, { org: OTHER_ORG });
    const deleted = await fresh();
    await db.query('update pilot.athletes set deleted_at = now() where athlete_id = $1', [deleted.athlete_id]);

    for (const target of [
      { athlete_id: theirAthlete, gap_id: theirGap },
      { athlete_id: mine.athlete_id, gap_id: twinGap },
      { athlete_id: mine.athlete_id, gap_id: theirGap },
      { athlete_id: mine.athlete_id, gap_id: other.gap_id },
      { athlete_id: mine.athlete_id, gap_id: 'gap-sd-none' },
      { athlete_id: 'ATH-SD-NONE', gap_id: mine.gap_id },
      deleted,
    ]) {
      expect(await post(target)).toEqual(NOT_FOUND);
    }
    as(OTHER_COACH, 'coach', OTHER_ORG);
    expect(await post({ ...mine, made_by_account_id: OTHER_COACH })).toEqual(NOT_FOUND);
    as(COACH, 'coach');
    for (const athlete of [theirAthlete, deleted.athlete_id, 'ATH-SD-NONE']) expect(await read(athlete)).toEqual(NOT_FOUND);
    expect((await read(mine.athlete_id)).body.items?.map((item) => item.gap_id)).toEqual([mine.gap_id]);
    for (const gapId of [mine.gap_id, other.gap_id, theirGap, twinGap, deleted.gap_id]) {
      expect(await stored(gapId)).toEqual({ ...UNTOUCHED, attempts: [] });
    }
  });

  test('a save not made by the signed-in account is refused before anything is read or written', async () => {
    const gap = await fresh();
    jest.mocked(assertActorCanAccessAthlete).mockClear();
    for (const made_by_account_id of [undefined, null, '', 7]) {
      expect((await post({ ...gap, made_by_account_id })).status).toBe(400);
    }
    expect(await post({ ...gap, made_by_account_id: SECOND_COACH })).toMatchObject({ status: 409, body: { code: 'SAVE_MADE_BY_ANOTHER_ACCOUNT' } });
    expect(assertActorCanAccessAthlete).not.toHaveBeenCalled();
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: [] });
  });

  test('a family read of the gaps still carries no start day', async () => {
    const gap = await fresh();
    await post(gap);
    as('acct-sd-athlete', 'athlete', ORG, gap.athlete_id);
    const response = await GAPS(new NextRequest(`http://localhost/api/pilot/progression/gaps?athlete_id=${gap.athlete_id}`));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain(gap.gap_id);
    expect(text).not.toMatch(/start_day|delivered_on/);
  });
});

describe('which day and which gap', () => {
  test('a future day and a day before the evaluation day are refused, and the attempt is closed', async () => {
    const gap = await fresh();
    expect(await post({ ...gap, day: dayFrom(1) })).toEqual({
      status: 400, body: { error: 'Pick a day that is not in the future.', code: 'START_DAY_IN_FUTURE' },
    });
    expect(await post({ ...gap, day: dayFrom(-11) })).toMatchObject({
      status: 400, body: { error: expect.stringMatching(/^Pick a day on or after .+, when this gap was checked\.$/) },
    });
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: ['refused', 'refused'] });
  });

  test('"today" is the gym’s day, not the UTC date', async () => {
    const gap = await fresh();
    // 02:00 UTC is still the evening before in the gym.
    jest.mocked(databaseNow).mockResolvedValue(new Date(`${dayFrom(-2)}T02:00:00Z`));
    try {
      expect(await post({ ...gap, day: dayFrom(-2) })).toMatchObject({ status: 400, body: { code: 'START_DAY_IN_FUTURE' } });
      expect((await post({ ...gap, day: dayFrom(-3) })).status).toBe(200);
    } finally {
      jest.mocked(databaseNow).mockImplementation(jest.requireActual('./databaseClock').databaseNow);
    }
  });

  test('a day that is not a calendar day, or a malformed field, stores no attempt', async () => {
    const gap = await fresh();
    for (const bad of [
      { day: '2026-02-30' }, { day: '0000-01-01' }, { day: `${dayFrom(-5)}T00:00:00Z` }, { day: undefined }, { day: 5 },
      { request_id: 'not-a-uuid' }, { expected_start_day_version: '0' }, { expected_start_day_version: -1 }, { expected_start_day_version: 2 ** 31 },
      { gap_id: 'gap\u0000' }, { athlete_id: '' },
    ]) {
      expect([bad, (await post({ ...gap, ...bad })).status]).toEqual([bad, 400]);
    }
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: [] });
  });

  test('a gap that is not a Rule 7 energy gap with a stamped evaluation day is refused by the write itself, and not listed', async () => {
    const athlete_id = await addAthlete();
    for (const over of [
      { from: 'deterministic_rule:load_jumped' },
      { from: 'manual_observation' },
      { data: { soreness_recent_avg: 4, evaluated_on: EVALUATED } },
      { data: { energy_recent_avg: '2.5', evaluated_on: EVALUATED } },
      { data: { energy_recent_avg: 2.5 } },
    ]) {
      const gap_id = await addGap(athlete_id, over);
      for (const day of [dayFrom(-5), null]) {
        expect(await post({ athlete_id, gap_id, day })).toMatchObject({ status: 400, body: { code: 'START_DAY_NOT_SUPPORTED' } });
      }
      expect(await stored(gap_id)).toEqual({ ...UNTOUCHED, attempts: ['refused', 'refused'] });
    }
    expect((await read(athlete_id)).body.items).toEqual([]);
  });
});

describe('settlement', () => {
  test('a stale version answers 409 with what is stored, and writes nothing', async () => {
    const gap = await fresh();
    await post(gap);
    expect(await post({ ...gap, day: dayFrom(-1) })).toEqual({
      status: 409,
      body: {
        error: 'The start day was changed since this page read it. Check it and save again.',
        code: 'START_DAY_VERSION_CONFLICT', gap_id: gap.gap_id, start_day: dayFrom(-5), start_day_version: 1,
      },
    });
    const after = await stored(gap.gap_id);
    expect(after).toMatchObject({ day: dayFrom(-5), version: 1, attempts: ['applied', 'refused'] });
    expect(after.audit).toHaveLength(1);
  });

  test('a re-send of an applied request answers already_applied, even after a later write', async () => {
    const gap = await fresh();
    const request_id = randomUUID();
    await post({ ...gap, request_id });
    await post({ ...gap, day: dayFrom(-2), expected_start_day_version: 1 });
    expect(await post({ ...gap, request_id: request_id.toUpperCase() })).toEqual({
      status: 200, body: { gap_id: gap.gap_id, status: 'already_applied', start_day: dayFrom(-5), start_day_version: 1 },
    });
    const after = await stored(gap.gap_id);
    expect(after).toMatchObject({ day: dayFrom(-2), version: 2, attempts: ['applied', 'applied'] });
    expect(after.audit).toHaveLength(2);
  });

  test('one request id names one change: a different day, clear, version, gap or person is refused', async () => {
    const gap = await fresh();
    const request_id = randomUUID();
    await post({ ...gap, request_id });
    const second = await addGap(gap.athlete_id);
    for (const other of [{ day: dayFrom(-4) }, { day: null }, { expected_start_day_version: 1 }, { gap_id: second }]) {
      expect(await post({ ...gap, request_id, ...other })).toMatchObject({ status: 400, body: { code: 'START_DAY_REQUEST_REUSED' } });
    }
    as(SECOND_COACH, 'coach');
    expect(await post({ ...gap, request_id, made_by_account_id: SECOND_COACH })).toMatchObject({ status: 400, body: { code: 'START_DAY_REQUEST_REUSED' } });
    expect(await stored(gap.gap_id)).toMatchObject({ version: 1, attempts: ['applied'] });
    expect((await stored(second)).attempts).toEqual([]);
  });

  test('concurrent sends: one id applies once, and of two values under one id at most one can', async () => {
    for (let round = 0; round < 8; round += 1) {
      const same = await fresh();
      const request_id = randomUUID();
      const answers = await Promise.all([1, 2, 3].map(() => post({ ...same, request_id })));
      expect(answers.filter((answer) => answer.body.status === 'applied')).toHaveLength(1);
      // The others saw it applied, or saw it open: a 5xx, which the page reads as no answer.
      for (const answer of answers) expect([200, 503]).toContain(answer.status);
      const once = await stored(same.gap_id);
      expect(once).toMatchObject({ version: 1, attempts: ['applied'] });
      expect(once.audit).toHaveLength(1);

      const mixed = await fresh();
      const mixedId = randomUUID();
      const [set, clear] = await Promise.all([post({ ...mixed, request_id: mixedId }), post({ ...mixed, request_id: mixedId, day: null })]);
      expect([set.status, clear.status].sort()).toEqual([200, 400]);
      expect(await stored(mixed.gap_id)).toMatchObject({ version: 1, attempts: ['applied'] });
    }
  });

  test('two coaches saving different days from the same version: one applies, the other gets the conflict', async () => {
    for (let round = 0; round < 15; round += 1) {
      const gap = await fresh();
      await post(gap);
      const answers = await Promise.all([dayFrom(-4), dayFrom(-3)].map((day) => post({ ...gap, day, expected_start_day_version: 1 })));
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      const after = await stored(gap.gap_id);
      expect(after.version).toBe(2);
      expect(after.audit).toHaveLength(2);
      expect(after.day).toBe(answers.find((answer) => answer.status === 200)!.body.start_day);
    }
  });

  test('an attempt closed before its writer gets there writes nothing; the re-send applies once', async () => {
    const gap = await fresh();
    const request_id = randomUUID();
    await withTrigger(ATTEMPTS, 'after insert', `update ${ATTEMPTS} set status = 'expired' where attempt_id = new.attempt_id;`, async () => {
      expect((await post({ ...gap, request_id })).status).toBe(503);
    });
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: ['expired'] });
    expect((await post({ ...gap, request_id })).status).toBe(200);
    expect((await stored(gap.gap_id)).audit).toHaveLength(1);
  });

  test('an open attempt hides the day from every reader, and a send of the same request waits for it', async () => {
    const gap = await fresh();
    await post(gap);
    const request_id = randomUUID();
    await db.query(
      `insert into ${ATTEMPTS} (request_id, organization_id, athlete_id, gap_id, account_id, day, expected_start_day_version) values ($1, $2, $3, $4, $5, null, 1)`,
      [request_id, ORG, gap.athlete_id, gap.gap_id, COACH],
    );
    as(ADMIN, 'organization_admin');
    expect((await read(gap.athlete_id)).body.items).toEqual([expect.objectContaining({ start_day: null, change_pending: true })]);
    as(COACH, 'coach');
    expect(await post({ ...gap, request_id, day: null, expected_start_day_version: 1 })).toMatchObject({ status: 503 });
    expect(await stored(gap.gap_id)).toMatchObject({ day: dayFrom(-5), attempts: ['applied', 'pending'] });
  });

  test('a read closes overdue attempts, 100 a pass, but not one its writer holds; once let go, the next read does', async () => {
    const gap = await fresh();
    let heldId = '';
    await withOldAttempts(async () => {
      heldId = await openAttempt(gap.athlete_id, gap.gap_id);
      for (let n = 0; n < 100; n += 1) await openAttempt(gap.athlete_id, gap.gap_id);
    });
    const pendingAfterRead = async () => {
      const item = (await read(gap.athlete_id)).body.items![0];
      const left = (await stored(gap.gap_id)).attempts.filter((status: string) => status === 'pending').length;
      return [item.change_pending, left];
    };
    const writer = new Client({ connectionString: connectionStringFor(DATABASE) });
    await writer.connect();
    try {
      await writer.query('begin');
      await writer.query(`select 1 from ${ATTEMPTS} where attempt_id = $1 for update`, [heldId]);
      expect(await pendingAfterRead()).toEqual([true, 1]);
      expect(await pendingAfterRead()).toEqual([true, 1]);
      await writer.query('rollback');
      expect(await pendingAfterRead()).toEqual([false, 0]);
    } finally {
      await writer.end();
    }

    const more = await fresh();
    await withOldAttempts(async () => {
      for (let n = 0; n < 101; n += 1) await openAttempt(more.athlete_id, more.gap_id);
    });
    expect((await read(more.athlete_id)).body.items![0].change_pending).toBe(true);
    expect((await read(more.athlete_id)).body.items![0].change_pending).toBe(false);
  });

  test('when the expiry pass fails, the read goes on and the change stays pending', async () => {
    const gap = await fresh();
    await withOldAttempts(async () => { await openAttempt(gap.athlete_id, gap.gap_id); });
    await withTrigger(ATTEMPTS, 'before update', `raise exception 'expiry refused';`, async () => {
      expect(await read(gap.athlete_id)).toMatchObject({ status: 200, body: { items: [{ change_pending: true, start_day: null }] } });
    });
  });

  test('with no read at all, the writer itself refuses an overdue attempt; the re-send then applies once', async () => {
    const gap = await fresh();
    const request_id = randomUUID();
    await withOldAttempts(async () => {
      expect((await post({ ...gap, request_id })).status).toBe(503);
    });
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: ['expired'] });
    expect(await post({ ...gap, request_id })).toMatchObject({ status: 200, body: { status: 'applied', start_day_version: 1 } });
    expect((await stored(gap.gap_id)).audit).toHaveLength(1);
  });

  test('a re-send closes its own overdue attempt and applies', async () => {
    const gap = await fresh();
    const request_id = randomUUID();
    await withOldAttempts(async () => {
      await db.query(
        `insert into ${ATTEMPTS} (request_id, organization_id, athlete_id, gap_id, account_id, day, expected_start_day_version) values ($1, $2, $3, $4, $5, $6, 0)`,
        [request_id, ORG, gap.athlete_id, gap.gap_id, COACH, dayFrom(-5)],
      );
    });
    expect((await post({ ...gap, request_id })).status).toBe(200);
    expect((await stored(gap.gap_id)).attempts).toEqual(['expired', 'applied']);
  });

  test('a failed audit write leaves the day unchanged and the attempt closed', async () => {
    const gap = await fresh();
    await withTrigger('pilot.audit_events', 'before insert', `raise exception 'audit refused';`, async () => {
      expect(await post(gap)).toEqual({ status: 500, body: { error: 'Internal server error' } });
    });
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: ['refused'] });
  });

  test('a commit that fails leaves neither the day nor an audit row', async () => {
    const gap = await fresh();
    await db.query(`create function pilot.zzz_sd_commit() returns trigger language plpgsql as $f$ begin raise exception 'commit refused'; end $f$`);
    await db.query(`create constraint trigger zzz_sd_commit after update on pilot.progression_gaps
      deferrable initially deferred for each row execute function pilot.zzz_sd_commit()`);
    try {
      expect((await post(gap)).status).toBe(500);
    } finally {
      await db.query('drop trigger zzz_sd_commit on pilot.progression_gaps');
    }
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: ['refused'] });
  });

  test('a writer that cannot lock the gap within 2 seconds answers 5xx and writes nothing', async () => {
    const gap = await fresh();
    await db.query('begin');
    try {
      // Weaker than FOR UPDATE, so the attempt's own key check on the gap is not what waits.
      await db.query('select 1 from pilot.progression_gaps where gap_id = $1 for no key update', [gap.gap_id]);
      const began = Date.now();
      expect((await post(gap)).status).toBe(500);
      expect(Date.now() - began).toBeLessThan(10_000);
    } finally {
      await db.query('rollback');
    }
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: ['refused'] });
  });

  test('the writer holds its own attempt while it waits for the gap: nothing else can take or close it', async () => {
    const gap = await fresh();
    await db.query('begin');
    let writing: ReturnType<typeof post> | null = null;
    const other = new Client({ connectionString: connectionStringFor(DATABASE) });
    await other.connect();
    try {
      await db.query('select 1 from pilot.progression_gaps where gap_id = $1 for no key update', [gap.gap_id]);
      writing = post(gap);
      // The writer has reached the gap once a backend waits on it.
      for (let tries = 0; ; tries += 1) {
        const waiting = await other.query(
          `select 1 from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' and query like '%from pilot.progression_gaps%for update%'`, [DATABASE],
        );
        if (waiting.rows.length > 0) break;
        if (tries > 150) throw new Error('the writer never reached the gap');
        await new Promise((resolve) => { setTimeout(resolve, 10); });
      }
      expect((await other.query(`select status from ${ATTEMPTS} where gap_id = $1`, [gap.gap_id])).rows).toEqual([{ status: 'pending' }]);
      expect((await other.query(`select 1 from ${ATTEMPTS} where gap_id = $1 for update skip locked`, [gap.gap_id])).rows).toEqual([]);
    } finally {
      await db.query('rollback');
      await other.end();
    }
    expect((await writing)?.status).toBe(200);
  });

  test('a writer that stops mid-transaction loses its session after 5 seconds, with no uncaught error', async () => {
    const gap = await fresh();
    jest.mocked(databaseNow).mockImplementationOnce(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 7_000); });
      return new Date();
    });
    expect((await post(gap)).status).toBe(500);
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: ['refused'] });
    expect((await post(gap)).status).toBe(200);
  });
});

describe('an athlete being deleted', () => {
  test('between the access check and registration: refused, and no attempt is stored', async () => {
    const gap = await fresh();
    jest.mocked(assertActorCanAccessAthlete).mockImplementationOnce(async (actor, athleteId) => {
      await jest.requireActual('./access').assertActorCanAccessAthlete(actor, athleteId);
      await db.query('update pilot.athletes set deleted_at = now() where athlete_id = $1', [athleteId]);
    });
    expect(await post(gap)).toEqual(NOT_FOUND);
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: [] });
  });

  test('between the access check and the read: no start day is returned', async () => {
    const gap = await fresh();
    await post(gap);
    jest.mocked(assertActorCanAccessAthlete).mockImplementationOnce(async (actor, athleteId) => {
      await jest.requireActual('./access').assertActorCanAccessAthlete(actor, athleteId);
      await db.query('update pilot.athletes set deleted_at = now() where athlete_id = $1', [athleteId]);
    });
    expect(await read(gap.athlete_id)).toEqual({ status: 200, body: { items: [], read_by_account_id: COACH } });
  });

  test('racing the real soft delete: no deadlock, and the day, its audit row and its attempt agree', async () => {
    for (let round = 0; round < 15; round += 1) {
      const gap = await fresh();
      const [answer] = await Promise.all([
        post(gap),
        deleteAthleteRecord({ accountId: ADMIN, role: 'organization_admin', organizationId: ORG }, gap.athlete_id),
      ]);
      expect([200, 404]).toContain(answer.status);
      const after = await stored(gap.gap_id);
      const applied = answer.status === 200 ? 1 : 0;
      expect([after.version, after.audit.length]).toEqual([applied, applied]);
      expect(after.attempts).not.toContain('pending');
    }
  });

  test('racing the purge’s lock and delete of the athlete: no deadlock, and nothing of the start day is left', async () => {
    for (let round = 0; round < 15; round += 1) {
      const gap = await fresh();
      const purge = async () => {
        await db.query('begin');
        await db.query('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 for update', [ORG, gap.athlete_id]);
        await db.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, gap.athlete_id]);
        await db.query('commit');
      };
      const [answer] = await Promise.all([post(gap), purge()]);
      expect([200, 404]).toContain(answer.status);
      expect((await db.query(`select 1 from ${ATTEMPTS} where gap_id = $1`, [gap.gap_id])).rows).toEqual([]);
      expect((await db.query('select 1 from pilot.progression_gaps where gap_id = $1', [gap.gap_id])).rows).toEqual([]);
    }
  });

  test('between registration and the write: nothing is written, and the attempt is refused', async () => {
    const gap = await fresh();
    await withTrigger(ATTEMPTS, 'after insert', 'update pilot.athletes set deleted_at = now() where athlete_id = new.athlete_id;', async () => {
      expect(await post(gap)).toEqual(NOT_FOUND);
    });
    expect(await stored(gap.gap_id)).toEqual({ ...UNTOUCHED, attempts: ['refused'] });
  });

  test('while the write holds the athlete: the delete waits for it', async () => {
    const gap = await fresh();
    let refused: unknown = null;
    jest.mocked(databaseNow).mockImplementationOnce(async () => {
      await db.query(`set lock_timeout = '300ms'`);
      refused = await db.query('update pilot.athletes set deleted_at = now() where athlete_id = $1', [gap.athlete_id])
        .then(() => null, (error: { code?: string }) => error.code);
      await db.query('reset lock_timeout');
      return new Date();
    });
    expect((await post(gap)).status).toBe(200);
    expect(refused).toBe('55P03');
  });
});
