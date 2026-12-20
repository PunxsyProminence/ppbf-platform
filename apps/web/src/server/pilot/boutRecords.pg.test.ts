// Real PostgreSQL-backed test for the bout records route (Backbone P8; lane
// BB-2, PR BB2-8). The route handlers run as written; only the session
// (requirePrincipal) and the pool (db.ts, pointed at the embedded server) are
// stand-ins.
//
// What needs a real database to prove:
//   * who: the member's coach and a gym admin; another gym's coach, an
//     athlete, a parent, platform_owner and board do not; ids cannot be probed;
//   * strict bodies, and every rule the screen cannot be trusted with, each a
//     400 with nothing saved; a KO with the question not sent reads unknown;
//   * void: a gym admin only, by the session's role, before the row is read;
//   * the third-knockout reading on GET and on the write's answer.
//
// Test data only. Disposable, local-only embedded Postgres; it NEVER connects
// to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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

jest.mock('./db', () => {
  const actual = jest.requireActual('./db');
  return {
    ...actual,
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
  };
});

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { GET, POST } from '../../../app/api/pilot/coach/bout-records/route';
import { readThirdKnockout } from './boutRecords';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-bout-records-route-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const mockPrincipal = requirePrincipal as jest.Mock;

const ORG_ID = 'org-bouts';
const OTHER_ORG_ID = 'org-bouts-elsewhere';
const OTHER_COACH_ID = 'acct-bouts-other-coach';
const ADMIN_ID = 'acct-bouts-admin';
const COACH_ID = 'acct-bouts-coach';
const ATHLETE_ID = 'ath-bouts-1';
const OTHER_ATHLETE_ID = 'ath-bouts-2';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let today: string;

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/postgres` });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${name}` });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'organization_admin', $4, 'microsoft', null), ($2, 'coach', $4, 'microsoft', null),
            ($3, 'coach', $5, 'microsoft', null)`,
    [ADMIN_ID, COACH_ID, OTHER_COACH_ID, ORG_ID, OTHER_ORG_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $4, 'organization_admin', true), ($2, $4, 'coach', true), ($3, $5, 'coach', true)`,
    [ADMIN_ID, COACH_ID, OTHER_COACH_ID, ORG_ID, OTHER_ORG_ID],
  );
  for (const [org, athleteId, coachId] of [
    [ORG_ID, ATHLETE_ID, COACH_ID], [ORG_ID, OTHER_ATHLETE_ID, COACH_ID], [OTHER_ORG_ID, ATHLETE_ID, OTHER_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athleteId, coachId],
    );
  }
  activeClient = client;
  today = (await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as d`)).rows[0].d;
  return client;
}

/** A competition `daysAgo` back, and an entry in it for the member. */
async function competitionEntry(opts: { daysAgo?: number; status?: string; body?: string; athleteId?: string; entryStatus?: string } = {}) {
  const competitionId = randomUUID();
  const entryId = randomUUID();
  await activeClient!.query(
    `insert into pilot.external_competitions (organization_id, competition_id, competition_name, competition_date, sanctioning_body, status, created_by_account_id)
     values ($1, $2, 'Test Open', $3::date, $4, $5, $6)`,
    [ORG_ID, competitionId, addDays(today, -(opts.daysAgo ?? 10)), opts.body ?? 'USA Boxing', opts.status ?? 'completed', ADMIN_ID],
  );
  await activeClient!.query(
    `insert into pilot.external_competition_entries (organization_id, entry_id, competition_id, athlete_id, status, created_by_account_id)
     values ($1, $2, $3, $4, $5, $6)`,
    [ORG_ID, entryId, competitionId, opts.athleteId ?? ATHLETE_ID, opts.entryStatus ?? 'entered', ADMIN_ID],
  );
  return { entryId, competitionDate: addDays(today, -(opts.daysAgo ?? 10)) };
}

async function restriction(opts: { startDaysAgo?: number; athleteId?: string; voided?: boolean } = {}) {
  const restrictionId = randomUUID();
  const start = addDays(today, -(opts.startDaysAgo ?? 5));
  await activeClient!.query(
    `insert into pilot.medical_restrictions (organization_id, restriction_id, athlete_id, source, loss_of_consciousness,
       start_date, minimum_end_date, recorded_by_account_id, recorded_by_role)
     values ($1, $2::uuid, $3, 'ringside_affidavit', 'none', $4::date, $5::date, $6, 'coach')`,
    [ORG_ID, restrictionId, opts.athleteId ?? ATHLETE_ID, start, addDays(start, 30), COACH_ID],
  );
  if (opts.voided) {
    await activeClient!.query(
      `update pilot.medical_restrictions set voided_at = now(), voided_by_account_id = $3, voided_by_role = 'organization_admin', void_reason = 'test'
        where organization_id = $1 and restriction_id = $2::uuid`,
      [ORG_ID, restrictionId, ADMIN_ID],
    );
  }
  return restrictionId;
}

const principal = (accountId: string, role: string, organizationId = ORG_ID, athleteId: string | null = null) => ({
  accountId, role, organizationId, athleteId, sessionToken: 'test-token', authProvider: 'microsoft',
});
const ADMIN = principal(ADMIN_ID, 'organization_admin');
const COACH = principal(COACH_ID, 'coach');
const OTHER_COACH = principal(OTHER_COACH_ID, 'coach', OTHER_ORG_ID);

function get(query: string) {
  return GET(new NextRequest(`http://localhost/api/pilot/coach/bout-records${query}`));
}

function post(body: unknown) {
  return POST(new NextRequest('http://localhost/api/pilot/coach/bout-records', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }));
}

/** An unlinked points win, `daysAgo` back; fields override. */
function boutBody(fields: Record<string, unknown> = {}) {
  return {
    action: 'record', athlete_id: ATHLETE_ID, bout_date: addDays(today, -10), sanctioning_body: 'USA Boxing',
    bout_type: 'competitive', rounds_completed: 3, method: 'wp_unanimous', result: 'won', ...fields,
  };
}

/** The staff account ids (recorded, voided, restriction answered or linked by) never leave the server; the roles and the restriction fields stay. */
const NO_ACCOUNT_IDS = /_by_account_id/;

type BoutJson = { bout_id: string; third_knockout: null | { status: string; ko_losses: number; ko_result_not_recorded: number; figures: unknown[] } } & Record<string, unknown>;

async function record(fields: Record<string, unknown> = {}, as = COACH): Promise<BoutJson> {
  mockPrincipal.mockResolvedValue(as);
  const response = await post(boutBody(fields));
  expect(response.status).toBe(201);
  const answer = (await response.json()) as { bout: BoutJson };
  expect(JSON.stringify(answer)).not.toMatch(NO_ACCOUNT_IDS);
  expect(answer.bout).toHaveProperty('recorded_by_role');
  return answer.bout;
}

async function list(): Promise<BoutJson[]> {
  mockPrincipal.mockResolvedValue(COACH);
  const response = await get(`?athlete_id=${ATHLETE_ID}`);
  expect(response.status).toBe(200);
  const answer = (await response.json()) as { bouts: BoutJson[] };
  expect(JSON.stringify(answer)).not.toMatch(NO_ACCOUNT_IDS);
  return answer.bouts;
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 120_000);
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
});

afterEach(async () => {
  await activeClient?.end().catch(() => {});
  activeClient = null;
  mockPrincipal.mockReset();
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

test('who: the member\'s coach and a gym admin; not another gym, an athlete, a parent, platform_owner or board; ids cannot be probed', async () => {
  await freshDatabase('bouts_route_who');
  const mine = await record();
  await record({}, ADMIN);
  // Another gym's coach: a member of this gym is not theirs (OTHER_ATHLETE_ID exists only here).
  mockPrincipal.mockResolvedValue(OTHER_COACH);
  expect([403, 404]).toContain((await post(boutBody({ athlete_id: OTHER_ATHLETE_ID }))).status);
  for (const body of [
    { action: 'answer_restriction', bout_id: mine.bout_id, restriction_issued: 'yes' },
    { action: 'link_restriction', bout_id: mine.bout_id, restriction_id: randomUUID() },
  ]) {
    expect((await post(body)).status).toBe(404);
    mockPrincipal.mockResolvedValue(COACH);
    expect((await post({ ...body, bout_id: randomUUID() })).status).toBe(404);
    expect((await post({ ...body, bout_id: 'not-a-uuid' })).status).toBe(404);
    mockPrincipal.mockResolvedValue(OTHER_COACH);
  }
  for (const role of ['athlete', 'parent', 'platform_owner', 'board']) {
    mockPrincipal.mockResolvedValue(principal(`acct-${role}`, role, ORG_ID, role === 'athlete' ? ATHLETE_ID : null));
    expect((await post(boutBody())).status).toBe(403);
    expect((await get(`?athlete_id=${ATHLETE_ID}`)).status).toBe(403);
  }
  mockPrincipal.mockResolvedValue(COACH);
  expect((await get('')).status).toBe(400);
  expect(await list()).toHaveLength(2);
});

test('strict bodies and the rules a screen cannot be trusted with, each a 400 with nothing saved', async () => {
  await freshDatabase('bouts_route_rules');
  const { entryId } = await competitionEntry();
  mockPrincipal.mockResolvedValue(COACH);
  for (const bad of [
    boutBody({ extra: 1 }),
    boutBody({ athlete_id: undefined }),
    boutBody({ method: 'stoppage' }),
    boutBody({ bout_type: 'sparring' }),
    boutBody({ result: undefined }),
    boutBody({ result: 'lost' }),
    boutBody({ result: 'lost', lesson_note: '   ' }),
    boutBody({ entry_id: entryId }),
    boutBody({ entry_id: entryId, result: undefined, lesson_note: 'a lesson' }),
    boutBody({ method: 'dev_bout', result: 'no_decision' }),
    boutBody({ method: 'dev_bout', bout_type: 'developmental', result: 'won' }),
    boutBody({ result: 'no_decision' }),
    boutBody({ restriction_issued: 'no' }),
    boutBody({ method: 'ko', restriction_issued: 'maybe' }),
    boutBody({ scheduled_rounds: 3, rounds_completed: 4 }),
    boutBody({ rounds_completed: undefined }),
    boutBody({ rounds_completed: 2.5 }),
    boutBody({ glove_oz: 8 }),
    boutBody({ headgear: true }),
    boutBody({ post_bout_presentation: 'fine' }),
    boutBody({ bout_date: '2026-02-30' }),
    boutBody({ bout_date: addDays(today, 1) }),
    boutBody({ coach_note: 'x'.repeat(2001) }),
    boutBody({ sanctioning_body: 'x'.repeat(201) }),
    boutBody({ coach_note: 'a\u0000b' }),
    boutBody({ result: 'lost', lesson_note: 'keep\u0007up' }),
    boutBody({ sanctioning_body: 'USA\nBoxing' }),
  ]) {
    const response = await post(bad);
    expect([bad, response.status]).toEqual([bad, 400]);
  }
  for (const action of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'delete']) {
    expect((await post({ ...boutBody(), action })).status).toBe(400);
  }
  expect(await list()).toEqual([]);
  // What passes: a Dev Bout as the rules have it; a KO with the question not sent reads unknown, never no.
  expect(await record({ method: 'dev_bout', bout_type: 'developmental', result: 'no_decision' })).toMatchObject({ result: 'no_decision' });
  expect(await record({ method: 'ko', result: 'won' })).toMatchObject({ restriction_issued: 'unknown', headgear: 'unknown', glove_oz: null });
  // A note keeps its line breaks and tabs.
  expect(await record({ coach_note: 'line one\nline two\tend' })).toMatchObject({ coach_note: 'line one\nline two\tend' });
  expect(await record({ entry_id: entryId, result: undefined, bout_date: undefined, sanctioning_body: undefined }))
    .toMatchObject({ entry_id: entryId, result: null, result_from: 'entry' });
});

test('answer, link and void through the route; void is a gym admin\'s, refused to a coach before the row is read', async () => {
  await freshDatabase('bouts_route_writes');
  const ko = await record({ method: 'ko', result: 'lost', lesson_note: 'chin down', restriction_issued: 'unknown' });
  mockPrincipal.mockResolvedValue(COACH);
  expect((await post({ action: 'answer_restriction', bout_id: ko.bout_id, restriction_issued: 'unknown' })).status).toBe(400);
  const answered = await post({ action: 'answer_restriction', bout_id: ko.bout_id, restriction_issued: 'yes' });
  expect(answered.status).toBe(200);
  const answeredJson = (await answered.json()) as { bout: BoutJson };
  expect(answeredJson.bout).toMatchObject({ restriction_issued: 'yes' });
  expect(JSON.stringify(answeredJson)).not.toMatch(NO_ACCOUNT_IDS);
  expect((await post({ action: 'answer_restriction', bout_id: ko.bout_id, restriction_issued: 'no' })).status).toBe(409);
  // Not asked on a points bout: the request is refused (400), not a conflict.
  const points = await record();
  expect((await post({ action: 'answer_restriction', bout_id: points.bout_id, restriction_issued: 'yes' })).status).toBe(400);
  mockPrincipal.mockResolvedValue(COACH);
  expect((await post({ action: 'link_restriction', bout_id: ko.bout_id, restriction_id: 'nope' })).status).toBe(400);
  const restrictionId = await restriction({ startDaysAgo: 10 });
  const linked = await post({ action: 'link_restriction', bout_id: ko.bout_id, restriction_id: restrictionId });
  expect(linked.status).toBe(200);
  const linkedJson = (await linked.json()) as { bout: BoutJson };
  expect(linkedJson.bout).toMatchObject({ restriction_id: restrictionId, restriction_issued: 'yes' });
  expect(JSON.stringify(linkedJson)).not.toMatch(NO_ACCOUNT_IDS);
  for (const id of [ko.bout_id, randomUUID()]) {
    expect((await post({ action: 'void', bout_id: id, reason: 'Wrong member' })).status).toBe(403);
  }
  mockPrincipal.mockResolvedValue(ADMIN);
  expect((await post({ action: 'void', bout_id: ko.bout_id })).status).toBe(400);
  expect((await post({ action: 'void', bout_id: ko.bout_id, reason: 'x'.repeat(501) })).status).toBe(400);
  const voided = await post({ action: 'void', bout_id: ko.bout_id, reason: 'Wrong member' });
  expect(voided.status).toBe(200);
  const voidedJson = (await voided.json()) as { bout: BoutJson };
  expect(voidedJson.bout).toMatchObject({ void_reason: 'Wrong member', third_knockout: null, voided_by_role: 'organization_admin' });
  expect(JSON.stringify(voidedJson)).not.toMatch(NO_ACCOUNT_IDS);
  expect((await post({ action: 'void', bout_id: ko.bout_id, reason: 'again' })).status).toBe(409);
});

test('the third knockout: KO losses in the 365 days ending on the bout\'s date, a result not recorded never read as a win', async () => {
  await freshDatabase('bouts_route_third');
  const koLoss = (daysAgo: number) => record({ method: 'ko', result: 'lost', lesson_note: 'lesson', bout_date: addDays(today, -daysAgo) });
  await koLoss(500);
  await record({ method: 'ko', result: 'won', bout_date: addDays(today, -300) });
  await koLoss(200);
  const second = await koLoss(100);
  expect(second.third_knockout).toBeNull();
  const third = await koLoss(20);
  expect(third.third_knockout).toMatchObject({ status: 'third', ko_losses: 3, ko_result_not_recorded: 0 });
  expect(third.third_knockout!.figures).toHaveLength(4);
  // A linked KO bout whose entry has no result yet: not known, on that bout; never counted as a loss or a win.
  const { entryId } = await competitionEntry({ daysAgo: 10 });
  const linked = await record({ method: 'ko', entry_id: entryId, result: undefined, bout_date: undefined, sanctioning_body: undefined });
  expect(linked.third_knockout).toMatchObject({ status: 'not_known', ko_losses: 3, ko_result_not_recorded: 1 });
  const bouts = await list();
  expect(bouts.map((b) => b.third_knockout?.status ?? null)).toEqual(['not_known', 'third', null, null, null, null]);
});

test('readThirdKnockout: two losses and one not recorded is not known; three losses on a won KO is nothing; voided bouts do not count', () => {
  const bout = (date: string, result: string | null, voided = false, method = 'ko') =>
    ({ method: method as 'ko', result: result as 'lost' | null, voided_at: voided ? 'x' : null, bout_date: date });
  const two = [bout('2026-01-01', 'lost'), bout('2026-02-01', 'lost')];
  expect(readThirdKnockout(bout('2026-03-01', null), [...two, bout('2026-03-01', null)])).toMatchObject({ status: 'not_known', from: '2025-03-02', to: '2026-03-01' });
  expect(readThirdKnockout(bout('2026-03-01', 'won' as never), [...two, bout('2026-03-01', 'won' as never)])).toBeNull();
  expect(readThirdKnockout(bout('2026-03-01', 'lost'), [...two, bout('2025-12-01', 'lost', true), bout('2026-03-01', 'lost')])).toMatchObject({ status: 'third' });
  expect(readThirdKnockout(bout('2026-03-01', 'lost'), [bout('2025-03-01', 'lost'), two[1], bout('2026-03-01', 'lost')])).toBeNull();
  expect(readThirdKnockout(bout('2026-03-01', 'lost', true), [...two, bout('2026-03-01', 'lost', true)])).toBeNull();
  // A KO with a draw, no decision or no contest cannot say who was knocked out: not known, never a win.
  for (const unclear of ['draw', 'no_decision', 'no_contest']) {
    expect(readThirdKnockout(bout('2026-03-01', unclear), [...two, bout('2026-03-01', unclear)]))
      .toMatchObject({ status: 'not_known', ko_losses: 2, ko_result_not_recorded: 1 });
  }
  // A voided loss is not counted: one live loss, one voided, and this one is two.
  expect(readThirdKnockout(bout('2026-03-01', 'lost'), [two[0], bout('2026-02-01', 'lost', true), bout('2026-03-01', 'lost')])).toBeNull();
  // Only KO bouts count: a points loss is not a knockout.
  expect(readThirdKnockout(bout('2026-03-01', 'lost'), [two[0], bout('2026-02-01', 'lost', false, 'wp_unanimous'), bout('2026-03-01', 'lost')])).toBeNull();
  // The window's first day counts (364 days back); the day before it does not (above).
  expect(readThirdKnockout(bout('2026-03-01', 'lost'), [bout('2025-03-02', 'lost'), two[1], bout('2026-03-01', 'lost')])).toMatchObject({ status: 'third', from: '2025-03-02' });
  // Every bout of the same day counts, whatever its order.
  const sameDay = [two[0], bout('2026-03-01', 'lost'), bout('2026-03-01', 'lost')];
  expect(readThirdKnockout(sameDay[1], sameDay)).toMatchObject({ status: 'third', ko_losses: 3 });
});
