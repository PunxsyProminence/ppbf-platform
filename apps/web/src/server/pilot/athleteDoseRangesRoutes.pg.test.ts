// Real PostgreSQL test for NUTRI-2 N2-6b part 3: athleteDoseRanges.ts and its coach route /api/pilot/coach/athlete-dose-ranges (GET, POST),
// on top of migration M4 (pilot.athlete_supplement_dose_ranges).
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store), and './db' is routed into a disposable embedded
// Postgres (the athleteNutritionTargetRoutes.pg.test.ts pattern). Everything between is the shipped code: the route handler, the real requireRole
// and assertActorCanAccessAthlete, the module's SQL, the real audit writer and the real jsonError. What it proves: the role matrix (the gym's coaches,
// the organization admin and admin READ; only a COACH sets; athlete, parent, platform owner, board, volunteer, staff, another gym's staff, an inactive
// membership, a deleted and an unknown athlete are refused with one message); a range is append-only and the newest row per pick is in force; a clear
// (all four null) leaves no range in force while the history keeps every row; two spellings of a pick are one pick; every field must be present;
// the audit rows carry ids and a flag only (no pick, no number, no reason). It never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const client = activeClient;
    await client.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { GET as rangesGet, POST as rangesPost } from '../../../app/api/pilot/coach/athlete-dose-ranges/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-dose-range-routes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-ranges';
const OTHER_ORG = 'org-ranges-other';
const ATHLETE_A = 'ath-dr-a';
const ATHLETE_B = 'ath-dr-b';
const DELETED_ATHLETE = 'ath-dr-deleted';
const RECORD_COACH_PREFIX = 'acct-dr-record-coach-';
const PARENT_ACCOUNT = 'acct-dr-parent';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

// A coach reaches the whole gym (issue #1480): these are not the coach of record of anyone.
const COACH = principal('coach', 'acct-dr-coach');
const OTHER_COACH = principal('coach', 'acct-dr-coach-2');
const ORG_ADMIN = principal('organization_admin', 'acct-dr-org-admin');
const ADMIN = principal('admin', 'acct-dr-admin');
const INACTIVE_COACH = principal('coach', 'acct-dr-inactive-coach');
const AS_A = principal('athlete', 'acct-dr-a', ORG, ATHLETE_A);
const OTHER_GYM_COACH = principal('coach', 'acct-dr-other-coach', OTHER_ORG);
const OTHER_GYM_ADMIN = principal('organization_admin', 'acct-dr-other-admin', OTHER_ORG);
const NO_ACCESS: Array<[string, PilotPrincipal]> = [
  ['athlete', AS_A],
  ['parent', principal('parent', PARENT_ACCOUNT)],
  ['platform_owner', principal('platform_owner', 'acct-dr-owner')],
  ['board', principal('board', 'acct-dr-board')],
  ['volunteer', principal('volunteer', 'acct-dr-volunteer')],
  ['staff', principal('staff', 'acct-dr-staff')],
  ['coach whose membership is inactive', INACTIVE_COACH],
];

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

async function addAthlete(client: Client, org: string, athleteId: string, dob: string | null = '2012-03-04', deleted = false): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
     values ($1, $2, 'Ranges Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now(), $5)`,
    [org, athleteId, dob, `${RECORD_COACH_PREFIX}${org}`, deleted ? new Date() : null],
  );
}

async function useFreshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  activeClient = client;
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [`${RECORD_COACH_PREFIX}${org}`, org],
    );
  }
  for (const [account, org, role] of [
    [COACH.accountId, ORG, 'coach'], [OTHER_COACH.accountId, ORG, 'coach'], [ORG_ADMIN.accountId, ORG, 'organization_admin'], [ADMIN.accountId, ORG, 'admin'],
    [INACTIVE_COACH.accountId, ORG, 'coach'], [OTHER_GYM_COACH.accountId, OTHER_ORG, 'coach'], [OTHER_GYM_ADMIN.accountId, OTHER_ORG, 'organization_admin'],
  ] as const) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)`,
      [account, org, role, account !== INACTIVE_COACH.accountId],
    );
  }
  await addAthlete(client, ORG, ATHLETE_A);
  await addAthlete(client, ORG, ATHLETE_B, '2008-01-01');
  await addAthlete(client, ORG, DELETED_ATHLETE, '2012-03-04', true);
  await addAthlete(client, OTHER_ORG, ATHLETE_A);
  // The parent is ATHLETE_A's linked guardian, so assertActorCanAccessAthlete alone would admit them: the refusal is requireRole's.
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [PARENT_ACCOUNT, ORG],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-dr-1', $2, 'Linked Guardian')`,
    [ORG, PARENT_ACCOUNT],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-dr-1', $2, 'parent')`,
    [ORG, ATHLETE_A],
  );
  return client;
}

async function count(table: string): Promise<number> {
  return Number((await activeClient!.query(`select count(*)::int as n from pilot.${table}`)).rows[0].n);
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function answer(response: Response): Promise<Answer> {
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
}

async function post(as: PilotPrincipal, body: unknown): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await rangesPost(new NextRequest('http://localhost/api/pilot/coach/athlete-dose-ranges', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })));
}
async function get(as: PilotPrincipal, athleteId: string | null): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  const query = athleteId === null ? '' : `?athlete_id=${encodeURIComponent(athleteId)}`;
  return answer(await rangesGet(new NextRequest(`http://localhost/api/pilot/coach/athlete-dose-ranges${query}`)));
}
const setRange = (as: PilotPrincipal, athleteId: string, over: Record<string, unknown> = {}) => post(as, {
  athlete_id: athleteId, long_road_pick: 'Creatine monohydrate', range_low: 3, range_high: 5, unit: 'g', per: 'day', reason: 'Coach call for this athlete', ...over,
});
type Range = { long_road_pick: string; range_low: number | null; range_high: number | null; unit: string | null; per: string | null; reason: string; set_by_role: string; set_by_name: string };
type Reading = { ranges: Range[]; history: Range[] };

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, STARTUP_TIMEOUT_MS);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
}, STARTUP_TIMEOUT_MS + 30_000);

afterEach(async () => {
  if (activeClient) {
    await activeClient.end();
    activeClient = null;
  }
  mockRequirePrincipal.mockReset();
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

describe('the coach route for dose ranges', () => {
  test('the gym\'s coaches, the organization admin and admin read; only a coach sets', async () => {
    await useFreshDatabase('dr_roles');
    for (const [label, who] of [['coach', COACH], ['another coach', OTHER_COACH]] as const) {
      expect({ label, status: (await setRange(who, ATHLETE_A, { long_road_pick: `Pick by ${label}` })).status }).toEqual({ label, status: 200 });
    }
    for (const [label, who] of [['coach', COACH], ['another coach', OTHER_COACH], ['organization admin', ORG_ADMIN], ['admin', ADMIN]] as const) {
      const read = await get(who, ATHLETE_A);
      expect({ label, status: read.status, cache: read.cacheControl }).toEqual({ label, status: 200, cache: 'no-store' });
      expect(((read.body as unknown) as Reading).ranges).toHaveLength(2);
    }
    // The organization admin and admin reach the athlete but may not set a range: refused, nothing written.
    for (const [label, who] of [['organization admin', ORG_ADMIN], ['admin', ADMIN]] as const) {
      expect({ label, status: (await setRange(who, ATHLETE_A)).status }).toEqual({ label, status: 403 });
    }
    expect(await count('athlete_supplement_dose_ranges')).toBe(2);
    expect(await count('audit_events where entity_type = \'athlete_supplement_dose_range\'')).toBe(2);
  });

  test('everyone else is refused before anything is read or written, with one message', async () => {
    await useFreshDatabase('dr_refusals');
    const messages = new Set<string>();
    for (const [label, who] of NO_ACCESS) {
      for (const result of [await get(who, ATHLETE_A), await setRange(who, ATHLETE_A)]) {
        expect({ label, status: result.status }).toEqual({ label, status: 403 });
        messages.add(String(result.body.error ?? result.body.message ?? JSON.stringify(result.body)));
      }
    }
    // Staff of another gym, and staff asking about an athlete that is deleted or does not exist, get the same refusal.
    for (const [label, who, athleteId] of [
      ['another gym\'s coach', OTHER_GYM_COACH, ATHLETE_B], ['another gym\'s organization admin', OTHER_GYM_ADMIN, ATHLETE_B],
      ['coach, deleted athlete', COACH, DELETED_ATHLETE], ['coach, unknown athlete', COACH, 'ath-dr-nobody'],
    ] as const) {
      for (const result of [await get(who, athleteId), await setRange(who, athleteId)]) {
        expect({ label, status: result.status }).toEqual({ label, status: 403 });
        messages.add(String(result.body.error ?? result.body.message ?? JSON.stringify(result.body)));
      }
    }
    expect(await count('athlete_supplement_dose_ranges')).toBe(0);
    expect(await count('audit_events where entity_type = \'athlete_supplement_dose_range\'')).toBe(0);
    expect(messages.size).toBeLessThanOrEqual(2); // requireRole's own message, and the module's one message
  });

  test('a range is append-only: a change and a clear are new rows, the newest per pick is in force, the history keeps every row', async () => {
    await useFreshDatabase('dr_ranges');
    expect((await get(COACH, ATHLETE_A)).body).toMatchObject({ ok: true, ranges: [], history: [] });
    const first = await setRange(COACH, ATHLETE_A);
    expect(first.body).toMatchObject({ ok: true, range: { long_road_pick: 'Creatine monohydrate', range_low: 3, range_high: 5, unit: 'g', per: 'day', reason: 'Coach call for this athlete', set_by_role: 'coach' } });
    await setRange(OTHER_COACH, ATHLETE_A, { range_low: 4, range_high: 6, reason: 'Moved up a class' });
    await setRange(COACH, ATHLETE_A, { long_road_pick: 'Caffeine', range_low: 1, range_high: 3, unit: 'mg_per_kg', per: 'dose', reason: 'Under the AIS line' });
    const mid = ((await get(COACH, ATHLETE_A)).body as unknown) as Reading;
    expect(mid.ranges.map((r) => [r.long_road_pick, r.range_low, r.range_high, r.unit, r.per]).sort()).toEqual([
      ['Caffeine', 1, 3, 'mg_per_kg', 'dose'], ['Creatine monohydrate', 4, 6, 'g', 'day'],
    ]);
    expect(mid.history).toHaveLength(3);
    // A clear is a new row with all four null: that pick has no range, the other keeps its own, the history keeps all four rows.
    const cleared = await setRange(COACH, ATHLETE_A, { range_low: null, range_high: null, unit: null, per: null, reason: 'Not needed now' });
    expect(cleared.body).toMatchObject({ ok: true, range: null, written: { range_low: null, range_high: null, unit: null, per: null, reason: 'Not needed now' } });
    const after = ((await get(COACH, ATHLETE_A)).body as unknown) as Reading;
    expect(after.ranges.map((r) => r.long_road_pick)).toEqual(['Caffeine']);
    expect(after.history).toHaveLength(4);
    expect(await count('athlete_supplement_dose_ranges')).toBe(4);
    // Two spellings of a pick are one pick: the newer row replaces the older.
    await setRange(COACH, ATHLETE_A, { long_road_pick: '  caffeine ', range_low: 2, range_high: 4, unit: 'mg_per_kg', per: 'dose' });
    const spelled = ((await get(COACH, ATHLETE_A)).body as unknown) as Reading;
    expect(spelled.ranges).toHaveLength(1);
    expect(spelled.ranges[0]).toMatchObject({ long_road_pick: 'caffeine', range_low: 2, range_high: 4 });
    // The other athlete and another gym's athlete with the same id have nothing.
    expect((await get(COACH, ATHLETE_B)).body).toMatchObject({ ranges: [], history: [] });
    expect((await get(OTHER_GYM_COACH, ATHLETE_A)).body).toMatchObject({ ranges: [], history: [] });
    // The newest row wins even when two rows are written in one transaction instant: the identity column orders them.
    await activeClient!.query(
      `insert into pilot.athlete_supplement_dose_ranges (organization_id, range_id, athlete_id, long_road_pick, range_low, range_high, unit, per, reason, set_by_account_id, set_by_role, set_at)
       select $1, 'tie-' || n, $2, 'Tie pick', n, n + 1, 'g', 'day', 'tie', $3, 'coach', '2026-12-19T12:00:00Z' from generate_series(7, 8) as n order by n`,
      [ORG, ATHLETE_B, COACH.accountId],
    );
    expect(((await get(COACH, ATHLETE_B)).body as unknown as Reading).ranges[0]).toMatchObject({ range_low: 8, range_high: 9 });
  });

  test('set_by_name: a setter with a typed name reads "Coach Jordan Rivera"; a setter nobody can name reads NULL (never "Your coach") (App Overwatch 2026-12-20)', async () => {
    const client = await useFreshDatabase('dr_names');
    const named = principal('coach', 'acct-name-named');
    const unnamed = principal('coach', 'acct-name-unnamed');
    for (const who of [named, unnamed]) await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [who.accountId, ORG]);
    // The typed name is read only for an active membership here in a role that may carry a name; both coaches are active staff here (a write needs it); only the first has a typed name, the other has neither a typed name nor a login.
    for (const who of [named, unnamed]) await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true) on conflict do nothing`, [who.accountId, ORG]);
    await client.query(`insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, $2, 'Jordan Rivera')`, [ORG, named.accountId]);
    await setRange(named, ATHLETE_A);
    const wrote = await setRange(unnamed, ATHLETE_A, { long_road_pick: 'Caffeine', range_low: 100, range_high: 200, unit: 'mg', per: 'dose' });
    // The writer's account id never leaves the server: not in the answer to a write, not in a read.
    expect(JSON.stringify(wrote.body)).not.toMatch(/_by_account_id/);
    for (const who of [COACH, ORG_ADMIN]) {
      const reading = (await get(who, ATHLETE_A)).body as unknown as Reading;
      expect(reading.ranges.find((range) => range.long_road_pick === 'Creatine monohydrate')?.set_by_name).toBe('Coach Jordan Rivera');
      expect(reading.ranges.find((range) => range.long_road_pick === 'Caffeine')?.set_by_name).toBeNull();
      expect(JSON.stringify(reading)).not.toContain('Your coach');
      expect(JSON.stringify(reading)).not.toMatch(/_by_account_id/);
    }
  });

  test('the range is the coach\'s call: it is not capped, and nothing is checked or refused against a Long Road number', async () => {
    await useFreshDatabase('dr_uncapped');
    expect((await setRange(COACH, ATHLETE_A, { range_low: 0, range_high: 100000 })).status).toBe(200);
    expect((await setRange(COACH, ATHLETE_A, { long_road_pick: 'A pick the Long Road does not list', range_low: 5000, range_high: 9000, unit: 'mg', per: 'dose' })).status).toBe(200);
    expect(await count('athlete_supplement_dose_ranges')).toBe(2);
  });

  test('refuses a body that is incomplete or wrong, and writes nothing', async () => {
    await useFreshDatabase('dr_validation');
    const bad: Array<[string, Record<string, unknown>]> = [
      ['no reason', { reason: undefined }], ['blank reason', { reason: '   ' }], ['reason too long', { reason: 'r'.repeat(501) }], ['reason not text', { reason: 5 }],
      ['range_low left out (a partial client must not clear)', { range_low: undefined }], ['range_high left out', { range_high: undefined }],
      ['unit left out', { unit: undefined }], ['per left out', { per: undefined }],
      ['only a low', { range_high: null }], ['only a high', { range_low: null }], ['no unit', { unit: null }], ['no per', { per: null }],
      ['numbers as text', { range_low: '3' }], ['unit not text', { unit: 5 }],
      ['unknown unit', { unit: 'oz' }], ['unknown per', { per: 'week' }],
      ['negative', { range_low: -1 }], ['over the bound', { range_high: 100001 }], ['four decimals', { range_low: 1.2345, range_high: 2 }], ['low above high', { range_low: 6, range_high: 5 }],
      ['no pick', { long_road_pick: undefined }], ['blank pick', { long_road_pick: '   ' }], ['pick too long', { long_road_pick: 'p'.repeat(121) }], ['pick not text', { long_road_pick: 5 }],
      ['no athlete', { athlete_id: undefined }],
    ];
    for (const [label, over] of bad) {
      const body: Record<string, unknown> = { athlete_id: ATHLETE_A, long_road_pick: 'Creatine', range_low: 3, range_high: 5, unit: 'g', per: 'day', reason: 'ok', ...over };
      for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
      expect({ label, status: (await post(COACH, body)).status }).toEqual({ label, status: 400 });
    }
    expect((await post(COACH, 'not an object')).status).toBe(400);
    expect((await get(COACH, null)).status).toBe(400);
    expect(await count('athlete_supplement_dose_ranges')).toBe(0);
  });

  test('each write records an audit row naming the actor, in the same transaction, with ids and a flag only', async () => {
    const client = await useFreshDatabase('dr_audit');
    await setRange(COACH, ATHLETE_A, { long_road_pick: 'Secret supplement name', range_low: 12, range_high: 34, reason: 'private reason words' });
    await setRange(OTHER_COACH, ATHLETE_A, { long_road_pick: 'Secret supplement name', range_low: null, range_high: null, unit: null, per: null, reason: 'zzz-clear-reason' });
    const rows = (await client.query(
      `select event_type, actor_account_id, actor_role, organization_id, entity_type, details
         from pilot.audit_events where entity_type = 'athlete_supplement_dose_range' order by created_at`,
    )).rows;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ event_type: 'create', organization_id: ORG, actor_role: 'coach' });
      expect(JSON.stringify(row.details)).not.toMatch(/private|zzz|Secret|\b12\b|\b34\b/);
      expect(Object.keys(row.details).sort()).toEqual(['athlete_id', 'cleared']);
    }
    expect(rows.map((r: { details: { cleared: boolean } }) => r.details.cleared)).toEqual([false, true]);
    // The audit row rolls back with a failed write: nothing is audited for a refused body.
    expect((await setRange(COACH, ATHLETE_A, { reason: '' })).status).toBe(400);
    expect((await client.query(`select count(*)::int as n from pilot.audit_events where entity_type = 'athlete_supplement_dose_range'`)).rows[0].n).toBe(2);
  });
});
