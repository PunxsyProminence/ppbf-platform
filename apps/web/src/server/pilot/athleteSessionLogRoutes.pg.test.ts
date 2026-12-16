// Real PostgreSQL test for NUTRI-1 PR 4: athleteSessionLogs.ts and its two routes,
// /api/pilot/athlete/session-log (GET, POST) and /api/pilot/coach/athlete-session-logs (GET),
// on top of #2822's table (pilot.athlete_session_logs).
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store), and './db'
// is routed into a disposable embedded Postgres (the sessionStaffNotes.pg.test.ts pattern;
// withTransaction runs a real BEGIN/COMMIT/ROLLBACK). Everything between is the shipped code: the
// route handlers, the real requireRole and assertActorCanAccessAthlete, the module's SQL, the real
// audit writer and the real jsonError. So each status below is the one a caller would receive.
//
// What it proves:
//   * the role matrix per route: the athlete reads and writes only their own; any coach of the gym,
//     and the organization admin, read; parent, platform owner, board, another gym and a deleted
//     athlete are refused, before anything is read or written;
//   * the pairing rule: a write for a session that is not the athlete's is the same 404 as a missing
//     session and writes nothing; every reader shows a log only while the session is still the
//     log's athlete's;
//   * a moved session: the new owner's save writes only their own row and answers as any first
//     save; the first athlete's words stay, shown to no one while the session is not theirs, and
//     shown to them again when it is moved back;
//   * absent stays absent, and nothing derived goes out.
// It never connects to production or staging.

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

import { GET as athleteGet, POST as athletePost } from '../../../app/api/pilot/athlete/session-log/route';
import { GET as coachGet } from '../../../app/api/pilot/coach/athlete-session-logs/route';
import { saveOwnSessionLog } from './athleteSessionLogs';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-session-log-routes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-log-routes';
const OTHER_ORG = 'org-log-routes-other';
const ATHLETE_A = 'ath-log-a'; // in both gyms (pilot.athletes' key is composite)
const ATHLETE_B = 'ath-log-b';
const DELETED_ATHLETE = 'ath-log-deleted';
const SESSION_A = 'sess-log-a'; // A's
const SESSION_A2 = 'sess-log-a2'; // A's, an earlier day
const SESSION_B = 'sess-log-b'; // B's
const SESSION_DELETED = 'sess-log-deleted'; // the deleted athlete's
const SHARED_SESSION = 'sess-log-shared'; // the same id in both gyms; A's in each

// Each gym's coach of record. The COACH principal below is not it: a coach reaches the whole gym.
const RECORD_COACH_PREFIX = 'acct-log-record-coach-';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

const AS_A = principal('athlete', 'acct-log-a', ORG, ATHLETE_A);
const AS_B = principal('athlete', 'acct-log-b', ORG, ATHLETE_B);
const AS_A_OTHER_GYM = principal('athlete', 'acct-log-a-other', OTHER_ORG, ATHLETE_A);
const AS_DELETED = principal('athlete', 'acct-log-deleted', ORG, DELETED_ATHLETE);
const AS_UNLINKED_ATHLETE = principal('athlete', 'acct-log-unlinked', ORG, null);
// Coach of record for nobody: reaches the whole gym (issue #1480).
const COACH = principal('coach', 'acct-log-coach');
const ORG_ADMIN = principal('organization_admin', 'acct-log-org-admin');
const ADMIN = principal('admin', 'acct-log-admin');
const PARENT = principal('parent', 'acct-log-parent');
const PLATFORM_OWNER = principal('platform_owner', 'acct-log-owner');
const BOARD = principal('board', 'acct-log-board');
const VOLUNTEER = principal('volunteer', 'acct-log-volunteer');
const STAFF = principal('staff', 'acct-log-staff');
const OTHER_GYM_COACH = principal('coach', 'acct-log-other-coach', OTHER_ORG);
const OTHER_GYM_ADMIN = principal('organization_admin', 'acct-log-other-admin', OTHER_ORG);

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

async function addAthlete(client: Client, org: string, athleteId: string): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Log Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [org, athleteId, `${RECORD_COACH_PREFIX}${org}`],
  );
}

async function addSession(client: Client, org: string, sessionId: string, athleteId: string, date: string): Promise<void> {
  await client.query(
    `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes, completed_flag,
       created_at, updated_at)
     values ($1, $2, $3, $4, 5, 'athlete_post_session_self_report', '', true, now(), now())`,
    [org, sessionId, athleteId, date],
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
  await addAthlete(client, ORG, ATHLETE_A);
  await addAthlete(client, ORG, ATHLETE_B);
  await addAthlete(client, ORG, DELETED_ATHLETE);
  await addAthlete(client, OTHER_ORG, ATHLETE_A);
  // PARENT is ATHLETE_A's linked guardian, so assertActorCanAccessAthlete alone would admit them:
  // the refusals below are requireRole's.
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [PARENT.accountId, ORG],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-log-1', $2, 'Linked Guardian')`,
    [ORG, PARENT.accountId],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
     values ($1, 'parent-log-1', $2, 'parent')`,
    [ORG, ATHLETE_A],
  );
  await addSession(client, ORG, SESSION_A, ATHLETE_A, '2026-12-10');
  await addSession(client, ORG, SESSION_A2, ATHLETE_A, '2026-12-03');
  await addSession(client, ORG, SESSION_B, ATHLETE_B, '2026-12-09');
  await addSession(client, ORG, SESSION_DELETED, DELETED_ATHLETE, '2026-12-08');
  await addSession(client, ORG, SHARED_SESSION, ATHLETE_A, '2026-12-01');
  await addSession(client, OTHER_ORG, SHARED_SESSION, ATHLETE_A, '2026-12-02');
  return client;
}

/** A log written straight into the table, as an earlier save left it. */
async function seedLog(
  client: Client,
  org: string,
  sessionId: string,
  athleteId: string,
  values: { quality?: number | null; failure?: string | null; adjustment?: string | null } = {},
): Promise<void> {
  await client.query(
    `insert into pilot.athlete_session_logs (organization_id, session_id, athlete_id, session_quality,
       first_technical_failure, next_training_adjustment, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, '2026-12-10T20:00:00Z', '2026-12-10T20:00:00Z')`,
    [org, sessionId, athleteId, values.quality ?? null, values.failure ?? null, values.adjustment ?? null],
  );
}

async function moveSession(client: Client, sessionId: string, toAthlete: string): Promise<void> {
  await client.query(`update pilot.sessions set athlete_id = $1 where organization_id = $2 and session_id = $3`,
    [toAthlete, ORG, sessionId]);
}

async function storedLogs(client: Client) {
  return (await client.query(
    `select organization_id, session_id, athlete_id, session_quality, first_technical_failure, next_training_adjustment
       from pilot.athlete_session_logs order by organization_id, session_id`,
  )).rows;
}

async function auditRows(client: Client) {
  return (await client.query(
    `select event_type, actor_role, entity_type, entity_id, details from pilot.audit_events
      where entity_type = 'athlete_session_log' order by audit_id`,
  )).rows;
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function answer(response: Response): Promise<Answer> {
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
}

async function callAthleteGet(as: PilotPrincipal): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await athleteGet(new NextRequest('http://localhost/api/pilot/athlete/session-log')));
}

async function callAthletePost(as: PilotPrincipal, body: unknown): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await athletePost(new NextRequest('http://localhost/api/pilot/athlete/session-log', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })));
}

async function callCoachGet(as: PilotPrincipal, athleteId: string | null): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  const query = athleteId === null ? '' : `?athlete_id=${encodeURIComponent(athleteId)}`;
  return answer(await coachGet(new NextRequest(`http://localhost/api/pilot/coach/athlete-session-logs${query}`)));
}

function sessionIds(result: Answer): string[] {
  return (result.body.logs as Array<{ session_id: string }>).map((log) => log.session_id);
}

const LOG_KEYS = [
  'created_at', 'first_technical_failure', 'next_training_adjustment', 'session_date', 'session_id', 'session_quality',
  'updated_at',
];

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

describe('POST /api/pilot/athlete/session-log', () => {
  test('the athlete saves their own log; absent stays absent; a second save changes it in place', async () => {
    const client = await useFreshDatabase('log_routes_save');
    const first = await callAthletePost(AS_A, { session_id: SESSION_A, session_quality: 4, first_technical_failure: ' feet crossed ' });
    expect(first.status).toBe(200);
    expect(first.cacheControl).toBe('private, no-store');
    expect(Object.keys(first.body)).toEqual(['log']);
    const log = first.body.log as Record<string, unknown>;
    expect(Object.keys(log).sort()).toEqual(LOG_KEYS);
    expect(log).toMatchObject({
      session_id: SESSION_A,
      session_date: '2026-12-10',
      session_quality: 4,
      first_technical_failure: 'feet crossed',
      next_training_adjustment: null,
    });

    const second = await callAthletePost(AS_A, { session_id: SESSION_A, next_training_adjustment: 'hands up', first_technical_failure: '' });
    expect(second.status).toBe(200);
    expect(second.body.log).toMatchObject({
      session_quality: null, first_technical_failure: null, next_training_adjustment: 'hands up',
      created_at: log.created_at,
    });
    expect(await storedLogs(client)).toEqual([{
      organization_id: ORG, session_id: SESSION_A, athlete_id: ATHLETE_A,
      session_quality: null, first_technical_failure: null, next_training_adjustment: 'hands up',
    }]);
    // Ids only in the audit row; the words stay in the table.
    // shadow_mirror: false -- nothing reaches the SHADOW event feed.
    expect((await client.query(
      `select count(*)::int as n from pilot.shadow_events where entity_type = 'athlete_session_log'`,
    )).rows[0].n).toBe(0);
    expect(await auditRows(client)).toEqual([
      { event_type: 'create', actor_role: 'athlete', entity_type: 'athlete_session_log', entity_id: SESSION_A,
        details: { session_id: SESSION_A, athlete_id: ATHLETE_A } },
      { event_type: 'update', actor_role: 'athlete', entity_type: 'athlete_session_log', entity_id: SESSION_A,
        details: { session_id: SESSION_A, athlete_id: ATHLETE_A } },
    ]);
  });

  test("another athlete's session, a missing session and another gym's session are the same 404, and nothing is written", async () => {
    const client = await useFreshDatabase('log_routes_pairing');
    const notFound = { status: 404, body: { error: 'No such session.', code: 'ATHLETE_SESSION_LOG_SESSION_NOT_FOUND' } };
    expect(await callAthletePost(AS_A, { session_id: SESSION_B, session_quality: 2 })).toMatchObject(notFound);
    expect(await callAthletePost(AS_A, { session_id: 'sess-nowhere', session_quality: 2 })).toMatchObject(notFound);
    // The other gym's copy of the shared id is A's there, but this sign-in is A in ORG: it writes ORG's.
    expect((await callAthletePost(AS_A_OTHER_GYM, { session_id: SESSION_A, session_quality: 2 })).status).toBe(404);
    // An athlete_id or organization_id in the body is ignored, never followed.
    expect(await callAthletePost(AS_A, { session_id: SESSION_B, athlete_id: ATHLETE_B, organization_id: ORG, session_quality: 2 }))
      .toMatchObject(notFound);
    expect(await storedLogs(client)).toEqual([]);
    expect(await auditRows(client)).toEqual([]);

    const own = await callAthletePost(AS_A_OTHER_GYM, { session_id: SHARED_SESSION, athlete_id: ATHLETE_B, session_quality: 5 });
    expect(own.status).toBe(200);
    expect(await storedLogs(client)).toEqual([expect.objectContaining({
      organization_id: OTHER_ORG, session_id: SHARED_SESSION, athlete_id: ATHLETE_A, session_quality: 5,
    })]);
  });

  test('a bad body is a 400 with nothing written', async () => {
    const client = await useFreshDatabase('log_routes_bad_body');
    for (const body of [{ session_id: SESSION_A, session_quality: 6 }, { session_quality: 3 },
      { session_id: SESSION_A, next_training_adjustment: 'x'.repeat(301) },
      { session_id: SESSION_A, first_technical_failure: 'a\u0000b' }, { session_id: 'sess\u0000' }]) {
      const result = await callAthletePost(AS_A, body);
      expect(result.status).toBe(400);
      expect(result.body.code).toBe('ATHLETE_SESSION_LOG_INVALID');
    }
    expect(await storedLogs(client)).toEqual([]);
  });

  test.each([
    ['coach', COACH], ['organization_admin', ORG_ADMIN], ['admin', ADMIN], ['parent', PARENT],
    ['platform_owner', PLATFORM_OWNER], ['board', BOARD], ['volunteer', VOLUNTEER], ['staff', STAFF],
  ])('%s may not write, even naming the athlete', async (_role, as) => {
    const client = await useFreshDatabase('log_routes_write_roles');
    const result = await callAthletePost(as, { session_id: SESSION_A, athlete_id: ATHLETE_A, session_quality: 3 });
    expect(result.status).toBe(403);
    expect(await storedLogs(client)).toEqual([]);
  });

  test('a deleted athlete, and an athlete sign-in with no record, may not write', async () => {
    const client = await useFreshDatabase('log_routes_write_deleted');
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
      [ORG, DELETED_ATHLETE]);
    expect((await callAthletePost(AS_DELETED, { session_id: SESSION_DELETED, session_quality: 3 })).status).toBe(403);
    expect((await callAthletePost(AS_UNLINKED_ATHLETE, { session_id: SESSION_A, session_quality: 3 })).status).toBe(400);
    expect(await storedLogs(client)).toEqual([]);
  });
});

describe('GET /api/pilot/athlete/session-log', () => {
  test("the athlete reads only their own logs in this gym, newest session first, as stored", async () => {
    const client = await useFreshDatabase('log_routes_athlete_read');
    await seedLog(client, ORG, SESSION_A2, ATHLETE_A, { quality: 2 });
    await seedLog(client, ORG, SESSION_A, ATHLETE_A, { failure: 'chin up' });
    await seedLog(client, ORG, SESSION_B, ATHLETE_B, { quality: 5 });
    await seedLog(client, OTHER_ORG, SHARED_SESSION, ATHLETE_A, { quality: 1 });

    const mine = await callAthleteGet(AS_A);
    expect(mine.status).toBe(200);
    expect(mine.cacheControl).toBe('private, no-store');
    expect(Object.keys(mine.body).sort()).toEqual(['logs', 'more']);
    expect(mine.body.more).toBe(false);
    expect(sessionIds(mine)).toEqual([SESSION_A, SESSION_A2]);
    const [newest, older] = mine.body.logs as Array<Record<string, unknown>>;
    expect(Object.keys(newest).sort()).toEqual(LOG_KEYS);
    expect(newest).toMatchObject({ session_date: '2026-12-10', session_quality: null, first_technical_failure: 'chin up', next_training_adjustment: null });
    expect(older).toMatchObject({ session_date: '2026-12-03', session_quality: 2, first_technical_failure: null });

    expect(sessionIds(await callAthleteGet(AS_B))).toEqual([SESSION_B]);
    expect(sessionIds(await callAthleteGet(AS_A_OTHER_GYM))).toEqual([SHARED_SESSION]);
  });

  test.each([
    ['coach', COACH], ['organization_admin', ORG_ADMIN], ['admin', ADMIN], ['linked parent', PARENT],
    ['platform_owner', PLATFORM_OWNER], ['board', BOARD], ['staff', STAFF],
  ])('%s is refused', async (_role, as) => {
    const client = await useFreshDatabase('log_routes_athlete_read_roles');
    await seedLog(client, ORG, SESSION_A, ATHLETE_A, { quality: 3 });
    const result = await callAthleteGet(as);
    expect(result.status).toBe(403);
    expect(result.body.logs).toBeUndefined();
  });

  test('a deleted athlete reads nothing', async () => {
    const client = await useFreshDatabase('log_routes_athlete_read_deleted');
    await seedLog(client, ORG, SESSION_DELETED, DELETED_ATHLETE, { quality: 3 });
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
      [ORG, DELETED_ATHLETE]);
    const result = await callAthleteGet(AS_DELETED);
    expect(result.status).toBe(403);
    expect(result.body.logs).toBeUndefined();
  });

  test('more is true only past the newest 100, which are the ones shown', async () => {
    const client = await useFreshDatabase('log_routes_more');
    for (let day = 0; day < 101; day += 1) {
      const sessionId = `sess-many-${String(day).padStart(3, '0')}`;
      const date = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
      await addSession(client, ORG, sessionId, ATHLETE_B, date);
      await seedLog(client, ORG, sessionId, ATHLETE_B, { quality: 3 });
    }
    const result = await callAthleteGet(AS_B);
    expect(result.body.more).toBe(true);
    const ids = sessionIds(result);
    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe('sess-many-100'); // the newest day
    expect(ids).not.toContain('sess-many-000'); // the oldest is the one left off
  });
});

describe('GET /api/pilot/coach/athlete-session-logs', () => {
  test.each([
    ['a coach of record for no one (the whole gym)', COACH],
    ['the organization admin', ORG_ADMIN],
    ['an admin', ADMIN],
  ])('%s reads any athlete of the gym, read only, as stored', async (_who, as) => {
    const client = await useFreshDatabase('log_routes_staff_read');
    await seedLog(client, ORG, SESSION_A, ATHLETE_A, { quality: 4, adjustment: 'slip more' });
    await seedLog(client, ORG, SESSION_B, ATHLETE_B, { failure: 'feet' });
    await seedLog(client, OTHER_ORG, SHARED_SESSION, ATHLETE_A, { quality: 1 });

    const a = await callCoachGet(as, ATHLETE_A);
    expect(a.status).toBe(200);
    expect(a.cacheControl).toBe('private, no-store');
    expect(Object.keys(a.body).sort()).toEqual(['logs', 'more']);
    expect(a.body.logs).toEqual([expect.objectContaining({
      session_id: SESSION_A, session_quality: 4, first_technical_failure: null, next_training_adjustment: 'slip more',
    })]);
    expect(Object.keys((a.body.logs as object[])[0]).sort()).toEqual(LOG_KEYS);
    expect(sessionIds(await callCoachGet(as, ATHLETE_B))).toEqual([SESSION_B]);
  });

  test.each([
    // These two would pass assertActorCanAccessAthlete for ATHLETE_A: requireRole is what refuses them.
    ['the athlete, for their own', AS_A, ATHLETE_A],
    ["the athlete's linked parent", PARENT, ATHLETE_A],
    ['the platform owner', PLATFORM_OWNER, ATHLETE_A], ['the board', BOARD, ATHLETE_A],
    ['a volunteer', VOLUNTEER, ATHLETE_A], ['staff', STAFF, ATHLETE_A],
    // ATHLETE_B exists only here, so another gym's staff cannot reach them through their own gym.
    ["another gym's coach", OTHER_GYM_COACH, ATHLETE_B], ["another gym's organization admin", OTHER_GYM_ADMIN, ATHLETE_B],
  ])('%s is refused', async (_who, as, athleteId) => {
    const client = await useFreshDatabase('log_routes_staff_refused');
    await seedLog(client, ORG, SESSION_A, ATHLETE_A, { quality: 4 });
    await seedLog(client, ORG, SESSION_B, ATHLETE_B, { quality: 2 });
    const result = await callCoachGet(as, athleteId);
    expect(result.status).toBe(403);
    expect(result.body.logs).toBeUndefined();
  });

  test("another gym's staff reach only their own gym's copy of a shared athlete id", async () => {
    const client = await useFreshDatabase('log_routes_staff_other_gym');
    await seedLog(client, ORG, SESSION_A, ATHLETE_A, { quality: 4 });
    await seedLog(client, OTHER_ORG, SHARED_SESSION, ATHLETE_A, { quality: 1 });
    const theirs = await callCoachGet(OTHER_GYM_COACH, ATHLETE_A);
    expect(theirs.status).toBe(200);
    expect(theirs.body.logs).toEqual([expect.objectContaining({ session_id: SHARED_SESSION, session_quality: 1 })]);
  });

  test('a deleted athlete and an id that names no one get the same refusal; no athlete_id is a 400', async () => {
    const client = await useFreshDatabase('log_routes_staff_deleted');
    await seedLog(client, ORG, SESSION_DELETED, DELETED_ATHLETE, { quality: 3 });
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
      [ORG, DELETED_ATHLETE]);
    const deleted = await callCoachGet(COACH, DELETED_ATHLETE);
    const nobody = await callCoachGet(COACH, 'ath-nobody');
    expect(deleted.status).toBe(403);
    expect(deleted.body).toEqual(nobody.body);
    expect((await callCoachGet(ORG_ADMIN, DELETED_ATHLETE)).status).toBe(403);
    expect((await callCoachGet(COACH, null)).status).toBe(400);
  });
});

describe('a session that moves to another athlete', () => {
  test("the first athlete's log shows to no one while the session is the second athlete's", async () => {
    const client = await useFreshDatabase('log_routes_moved_hidden');
    await seedLog(client, ORG, SESSION_A, ATHLETE_A, { failure: 'feet crossed' });
    await moveSession(client, SESSION_A, ATHLETE_B);

    expect(sessionIds(await callAthleteGet(AS_A))).toEqual([]);
    expect(sessionIds(await callAthleteGet(AS_B))).toEqual([]);
    for (const staff of [COACH, ORG_ADMIN]) {
      expect(sessionIds(await callCoachGet(staff, ATHLETE_A))).toEqual([]);
      expect(sessionIds(await callCoachGet(staff, ATHLETE_B))).toEqual([]);
    }
    // The first athlete can no longer write on it either.
    expect((await callAthletePost(AS_A, { session_id: SESSION_A, session_quality: 1 })).status).toBe(404);
    // Stored as written, under its author.
    expect(await storedLogs(client)).toEqual([expect.objectContaining({
      athlete_id: ATHLETE_A, first_technical_failure: 'feet crossed', session_quality: null,
    })]);

    // Moved back, it is the first athlete's again, and shows to them.
    await moveSession(client, SESSION_A, ATHLETE_A);
    expect(sessionIds(await callAthleteGet(AS_A))).toEqual([SESSION_A]);
  });

  test("the new owner's save writes only their own row; both logs stand, each seen only by its owner", async () => {
    const client = await useFreshDatabase('log_routes_moved_save');
    // Control: a first save on a session that never had a log.
    const control = await callAthletePost(AS_B, { session_id: SESSION_B, session_quality: 3 });

    await seedLog(client, ORG, SESSION_A, ATHLETE_A, { quality: 1, failure: 'feet crossed', adjustment: 'slow down' });
    await moveSession(client, SESSION_A, ATHLETE_B);
    const moved = await callAthletePost(AS_B, { session_id: SESSION_A, session_quality: 3 });

    // Answered exactly as any first save: nothing says another log is there.
    expect(moved.status).toBe(control.status);
    expect(moved.status).toBe(200);
    expect(Object.keys(moved.body)).toEqual(Object.keys(control.body));
    const log = moved.body.log as Record<string, unknown>;
    expect(Object.keys(log).sort()).toEqual(LOG_KEYS);
    expect(log).toMatchObject({ session_id: SESSION_A, session_quality: 3, first_technical_failure: null, next_training_adjustment: null });
    expect(log.created_at).toBe(log.updated_at);
    expect(JSON.stringify(moved.body)).not.toMatch(/feet crossed|slow down/);

    // Both logs stand, each under its own author: the first athlete's words are untouched.
    expect((await storedLogs(client)).filter((row) => row.session_id === SESSION_A)).toEqual([
      { organization_id: ORG, session_id: SESSION_A, athlete_id: ATHLETE_A,
        session_quality: 1, first_technical_failure: 'feet crossed', next_training_adjustment: 'slow down' },
      { organization_id: ORG, session_id: SESSION_A, athlete_id: ATHLETE_B,
        session_quality: 3, first_technical_failure: null, next_training_adjustment: null },
    ]);
    // While the session is B's: B and staff see B's log under B; nobody sees A's.
    const asB = await callAthleteGet(AS_B);
    expect(sessionIds(asB)).toEqual([SESSION_A, SESSION_B]);
    expect(JSON.stringify(asB.body)).not.toMatch(/feet crossed|slow down/);
    expect(sessionIds(await callAthleteGet(AS_A))).toEqual([]);
    expect(sessionIds(await callCoachGet(COACH, ATHLETE_A))).toEqual([]);
    expect(sessionIds(await callCoachGet(COACH, ATHLETE_B))).toEqual([SESSION_A, SESSION_B]);
    // Audit: only the saver's own create; nothing about A's log.
    expect((await auditRows(client)).filter((row) => row.entity_id === SESSION_A)).toEqual([
      { event_type: 'create', actor_role: 'athlete', entity_type: 'athlete_session_log', entity_id: SESSION_A,
        details: { session_id: SESSION_A, athlete_id: ATHLETE_B } },
    ]);

    // Moved back: A sees their own log again, as written; B no longer sees theirs.
    await moveSession(client, SESSION_A, ATHLETE_A);
    const asA = await callAthleteGet(AS_A);
    expect(asA.body.logs).toEqual([expect.objectContaining({
      session_id: SESSION_A, session_quality: 1, first_technical_failure: 'feet crossed', next_training_adjustment: 'slow down',
    })]);
    expect(sessionIds(await callAthleteGet(AS_B))).toEqual([SESSION_B]);
    expect(sessionIds(await callCoachGet(ORG_ADMIN, ATHLETE_A))).toEqual([SESSION_A]);
  });

  test('nothing is changed when the new owner sends a bad body after a move', async () => {
    const client = await useFreshDatabase('log_routes_moved_bad_body');
    await seedLog(client, ORG, SESSION_A, ATHLETE_A, { failure: 'feet crossed' });
    await moveSession(client, SESSION_A, ATHLETE_B);
    expect((await callAthletePost(AS_B, { session_id: SESSION_A, session_quality: 9 })).status).toBe(400);
    expect(await storedLogs(client)).toEqual([expect.objectContaining({ athlete_id: ATHLETE_A, first_technical_failure: 'feet crossed' })]);
    expect(await auditRows(client)).toEqual([]);
  });
});

describe('saveOwnSessionLog, called past the route gate', () => {
  // The route gate refuses a deleted athlete first; these pin the module's own checks, which cover a
  // soft delete or a move that lands between the gate and the write.
  test('a soft-deleted athlete gets the 404 and nothing is written', async () => {
    const client = await useFreshDatabase('log_module_deleted');
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
      [ORG, DELETED_ATHLETE]);
    await expect(saveOwnSessionLog(AS_DELETED, DELETED_ATHLETE, SESSION_DELETED,
      { session_quality: 2, first_technical_failure: null, next_training_adjustment: null }))
      .rejects.toMatchObject({ status: 404, code: 'ATHLETE_SESSION_LOG_SESSION_NOT_FOUND' });
    expect(await storedLogs(client)).toEqual([]);
    expect(await auditRows(client)).toEqual([]);
  });

  test("a session moved away before the write is the 404, and the mover's change stands", async () => {
    const client = await useFreshDatabase('log_module_moved_first');
    await moveSession(client, SESSION_A, ATHLETE_B);
    await expect(saveOwnSessionLog(AS_A, ATHLETE_A, SESSION_A,
      { session_quality: 2, first_technical_failure: null, next_training_adjustment: null }))
      .rejects.toMatchObject({ status: 404 });
    expect(await storedLogs(client)).toEqual([]);
  });
});
