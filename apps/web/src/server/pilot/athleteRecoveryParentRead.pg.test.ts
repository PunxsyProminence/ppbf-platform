// Real PostgreSQL test for NUTRI-1 PR 11b: youthRecoveryRead.ts and GET /api/pilot/parent/athlete-recovery
// (OD-2026-12-16-005 ruling 2), on top of the check-in table (PR 1) and the after-training log (PR 3).
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store), and './db' is routed into
// a disposable embedded Postgres (the athleteSessionLogRoutes.pg.test.ts pattern). Everything between is the
// shipped code: the route, the real requireRole and assertActorCanAccessAthlete (the guardian link), the real age
// check, the narrow reader's SQL and the real jsonError. The clock is faked (Date only) so the floor and the
// 14-day window are exact. What it proves: the role matrix (a linked parent of a youth reads; an adult child, an
// unlinked parent of the same gym, a parent asking for another child, every other role, another gym and a deleted
// athlete get null or a refusal, and an adult's rows are never read); exactly the keys a parent may read, with
// every other check-in answer absent from the response; the floor (a check-in or log from before the gym day
// after the lines went live is never returned, a floor that is unset gives null) and the 14-day window with its
// row cap; the stored types. It never connects to production or staging.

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

import { GET as recoveryGet } from '../../../app/api/pilot/parent/athlete-recovery/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';
import { parentRecoveryFromDay, readYouthRecovery } from './youthRecoveryRead';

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

const ORG = 'org-parent-recovery';
const OTHER_ORG = 'org-parent-recovery-other';
const YOUTH = 'ath-pr-youth'; // born 2012: a youth
const ADULT = 'ath-pr-adult'; // born 1990: an adult child whose guardian link outlived childhood
const OTHER_CHILD = 'ath-pr-other'; // the same parent's other child? no: a child nobody here is linked to
const DELETED = 'ath-pr-deleted';
const PARENT_ACCOUNT = 'acct-pr-parent';
const SAME_GYM_PARENT_ACCOUNT = 'acct-pr-unlinked-parent';
const RECORD_COACH_PREFIX = 'acct-pr-record-coach-';
// The fixed clock: 2026-12-21 15:00 UTC is the afternoon of gym day 2026-12-21. The floor is 2026-12-19.
const NOW = new Date('2026-12-21T20:00:00Z');
const FLOOR = '2026-12-19';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

const PARENT = principal('parent', PARENT_ACCOUNT);
const UNLINKED_PARENT = principal('parent', SAME_GYM_PARENT_ACCOUNT);
const OTHER_GYM_PARENT = principal('parent', 'acct-pr-other-gym-parent', OTHER_ORG);
const NOT_PARENTS: Array<[string, PilotPrincipal]> = [
  ['athlete', principal('athlete', 'acct-pr-athlete', ORG, YOUTH)],
  ['coach', principal('coach', 'acct-pr-coach')],
  ['organization_admin', principal('organization_admin', 'acct-pr-org-admin')],
  ['admin', principal('admin', 'acct-pr-admin')],
  ['platform_owner', principal('platform_owner', 'acct-pr-owner')],
  ['board', principal('board', 'acct-pr-board')],
  ['volunteer', principal('volunteer', 'acct-pr-volunteer')],
  ['staff', principal('staff', 'acct-pr-staff')],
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

async function addAthlete(client: Client, org: string, athleteId: string, dob: string): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Recovery Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now())`,
    [org, athleteId, dob, `${RECORD_COACH_PREFIX}${org}`],
  );
}

async function addParent(client: Client, accountId: string, parentId: string, linkedTo: string[]): Promise<void> {
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [accountId, ORG],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, $2, $3, 'Guardian')`,
    [ORG, parentId, accountId],
  );
  for (const athleteId of linkedTo) {
    await client.query(
      `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
       values ($1, $2, $3, 'parent')`,
      [ORG, parentId, athleteId],
    );
  }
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
  await addAthlete(client, ORG, YOUTH, '2012-03-04');
  await addAthlete(client, ORG, ADULT, '1990-03-04');
  await addAthlete(client, ORG, OTHER_CHILD, '2012-05-06');
  await addAthlete(client, ORG, DELETED, '2012-07-08');
  await addAthlete(client, OTHER_ORG, YOUTH, '2012-03-04');
  await addParent(client, PARENT_ACCOUNT, 'parent-pr-1', [YOUTH, ADULT, DELETED]);
  await addParent(client, SAME_GYM_PARENT_ACCOUNT, 'parent-pr-2', [OTHER_CHILD]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [OTHER_GYM_PARENT.accountId, OTHER_ORG],
  );
  return client;
}

/** A check-in with every answer set, so the test can show which ones leave the building. */
async function seedCheckIn(
  client: Client,
  athleteId: string,
  day: string,
  values: { hours?: number | null; fatigue?: number | null } = {},
  org = ORG,
): Promise<void> {
  await client.query(
    `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on, energy, soreness, focus,
       note, sleep_hours, mood, stress, motivation, sleep_opportunity_hours, fatigue, created_at)
     values ($1, $2, $3, $4, 2, 3, 4, 'a private note', 7.5, 2, 4, 1, $5, $6, now())`,
    [org, `ci-${athleteId}-${day}`, athleteId, day, values.hours ?? null, values.fatigue ?? null],
  );
}

async function seedSession(client: Client, athleteId: string, sessionId: string, date: string, org = ORG): Promise<void> {
  await client.query(
    `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes, completed_flag,
       created_at, updated_at)
     values ($1, $2, $3, $4, 5, 'athlete_post_session_self_report', 'coach private session note', true, now(), now())`,
    [org, sessionId, athleteId, date],
  );
}

async function seedLog(
  client: Client,
  athleteId: string,
  sessionId: string,
  createdAt: string,
  values: { quality?: number | null; failure?: string | null; adjustment?: string | null } = {},
): Promise<void> {
  await client.query(
    `insert into pilot.athlete_session_logs (organization_id, session_id, athlete_id, session_quality,
       first_technical_failure, next_training_adjustment, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $7)`,
    [ORG, sessionId, athleteId, values.quality ?? null, values.failure ?? null, values.adjustment ?? null, createdAt],
  );
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function answer(response: Response): Promise<Answer> {
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
}

async function callGet(as: PilotPrincipal, athleteId: string | null): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  const query = athleteId === null ? '' : `?athlete_id=${encodeURIComponent(athleteId)}`;
  return answer(await recoveryGet(new NextRequest(`http://localhost/api/pilot/parent/athlete-recovery${query}`)));
}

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

beforeEach(() => {
  // Only Date is faked: the database driver needs the real timers.
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
      'queueMicrotask', 'performance', 'hrtime'],
  });
});
afterEach(() => {
  jest.useRealTimers();
});

describe('parentRecoveryFromDay (pure)', () => {
  test('the later of the floor and 14 gym days back; unset or not a date reads nothing', () => {
    // 2026-12-21: 14 days back is 2026-12-07, which is before the floor.
    expect(parentRecoveryFromDay(NOW, FLOOR)).toBe('2026-12-19');
    // A month later the 14-day cutoff is the later one.
    expect(parentRecoveryFromDay(new Date('2027-01-20T20:00:00Z'), FLOOR)).toBe('2027-01-06');
    expect(parentRecoveryFromDay(NOW, null)).toBeNull();
    expect(parentRecoveryFromDay(NOW, '')).toBeNull();
    expect(parentRecoveryFromDay(NOW, 'TBD')).toBeNull();
    expect(parentRecoveryFromDay(NOW, '2026-02-30')).toBeNull();
  });

  test('the gym day, not the server day: at 21:00 gym time the UTC date has already moved on', () => {
    // 2026-12-22T02:00Z is 21:00 on gym day 2026-12-21 (US Eastern, UTC-5).
    expect(parentRecoveryFromDay(new Date('2027-01-05T02:00:00Z'), '2026-12-01')).toBe('2026-12-21');
  });

  test('the shipped floor is the gym day after the lines went live', async () => {
    const { PARENT_RECOVERY_FROM } = await import('./youthRecoveryRead');
    expect(PARENT_RECOVERY_FROM).toBe('2026-12-19');
  });
});

describe('GET /api/pilot/parent/athlete-recovery', () => {
  test('a linked parent of a youth reads exactly the allowed keys, newest first, as stored (numbers are numbers)', async () => {
    const client = await useFreshDatabase('pr_read');
    await seedCheckIn(client, YOUTH, '2026-12-19', { hours: 8.5, fatigue: 2 });
    await seedCheckIn(client, YOUTH, '2026-12-20', { hours: null, fatigue: 4 });
    await seedSession(client, YOUTH, 'sess-1', '2026-12-20');
    await seedLog(client, YOUTH, 'sess-1', '2026-12-20T23:00:00Z', { quality: 4, failure: 'jab dropped', adjustment: null });
    const result = await callGet(PARENT, YOUTH);
    expect(result.status).toBe(200);
    expect(result.cacheControl).toBe('private, no-store');
    expect(result.body).toEqual({
      recovery: {
        check_ins: [
          { day: '2026-12-20', sleep_opportunity_hours: null, fatigue: 4 },
          { day: '2026-12-19', sleep_opportunity_hours: 8.5, fatigue: 2 },
        ],
        session_logs: [
          { session_date: '2026-12-20', session_quality: 4, first_technical_failure: 'jab dropped', next_training_adjustment: null },
        ],
      },
    });
    const first = (result.body.recovery as { check_ins: Array<{ sleep_opportunity_hours: unknown }> }).check_ins[1];
    expect(typeof first.sleep_opportunity_hours).toBe('number');
  });

  test('no other check-in answer, no note and nothing of the session leaves the building', async () => {
    const client = await useFreshDatabase('pr_keys');
    await seedCheckIn(client, YOUTH, '2026-12-20', { hours: 8, fatigue: 3 });
    await seedSession(client, YOUTH, 'sess-1', '2026-12-20');
    await seedLog(client, YOUTH, 'sess-1', '2026-12-20T23:00:00Z', { quality: 3, failure: 'x', adjustment: 'y' });
    const text = JSON.stringify((await callGet(PARENT, YOUTH)).body);
    for (const word of ['energy', 'soreness', 'focus', 'sleep_hours', 'mood', 'stress', 'motivation', 'a private note', '"note"', 'coach private session note',
      'session_id', 'created_at', 'updated_at', 'check_in_id', 'baseline', 'check_in_answers', 'average', 'trend', 'flag']) {
      expect({ word, found: text.includes(word) }).toEqual({ word, found: false });
    }
    const body = JSON.parse(text) as { recovery: { check_ins: Array<object>; session_logs: Array<object> } };
    expect(Object.keys(body)).toEqual(['recovery']);
    expect(Object.keys(body.recovery).sort()).toEqual(['check_ins', 'session_logs']);
    expect(Object.keys(body.recovery.check_ins[0]).sort()).toEqual(['day', 'fatigue', 'sleep_opportunity_hours']);
    expect(Object.keys(body.recovery.session_logs[0]).sort()).toEqual([
      'first_technical_failure', 'next_training_adjustment', 'session_date', 'session_quality',
    ]);
  });

  test('a check-in with neither answer set is absent, even when energy, mood and the note are set', async () => {
    const client = await useFreshDatabase('pr_empty');
    await seedCheckIn(client, YOUTH, '2026-12-20', { hours: null, fatigue: null });
    const result = await callGet(PARENT, YOUTH);
    expect(result.body).toEqual({ recovery: { check_ins: [], session_logs: [] } });
  });

  test('an adult child is refused by the guardian gate, and no check-in or log is read for them', async () => {
    const client = await useFreshDatabase('pr_adult');
    await seedCheckIn(client, ADULT, '2026-12-20', { hours: 8, fatigue: 3 });
    const dbModule = jest.requireMock('./db') as { query: jest.Mock; queryOne: jest.Mock };
    dbModule.query.mockClear();
    dbModule.queryOne.mockClear();
    const result = await callGet(PARENT, ADULT);
    // The parent arm of assertActorCanAccessAthlete already ends a guardian link at 18 (guardianLinkEnded); the
    // route's own youth check (athleteIsYouth) is the second wall behind it, as for body mass.
    expect(result.status).toBe(403);
    expect(result.body).not.toHaveProperty('recovery');
    const sqlSeen = [...dbModule.query.mock.calls, ...dbModule.queryOne.mock.calls].map((call) => String(call[0]));
    expect(sqlSeen.some((sql) => /athlete_check_ins|athlete_session_logs/.test(sql))).toBe(false);
  });

  test('an unlinked parent of the same gym, a parent asking for another gym\'s child, a missing athlete and a missing id are refused alike', async () => {
    await useFreshDatabase('pr_links');
    const unlinked = await callGet(UNLINKED_PARENT, YOUTH);
    const otherGym = await callGet(OTHER_GYM_PARENT, YOUTH);
    const missing = await callGet(PARENT, 'ath-does-not-exist');
    expect([unlinked.status, otherGym.status, missing.status]).toEqual([403, 403, 403]);
    expect(unlinked.body).toEqual(missing.body);
    expect((await callGet(PARENT, null)).status).toBe(400);
    // A parent linked to one child asking for another child of the same gym.
    expect((await callGet(PARENT, OTHER_CHILD)).status).toBe(403);
  });

  test.each(NOT_PARENTS)('%s is refused by the role gate', async (_role, who) => {
    await useFreshDatabase('pr_roles');
    expect((await callGet(who, YOUTH)).status).toBe(403);
  });

  test('a deleted athlete is refused', async () => {
    const client = await useFreshDatabase('pr_deleted');
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, DELETED]);
    expect((await callGet(PARENT, DELETED)).status).toBeGreaterThanOrEqual(400);
  });

  test('the floor: nothing from before the gym day after the lines went live is returned', async () => {
    const client = await useFreshDatabase('pr_floor');
    await seedCheckIn(client, YOUTH, '2026-12-18', { hours: 6, fatigue: 5 }); // the go-live day itself: never read
    await seedCheckIn(client, YOUTH, '2026-12-19', { hours: 7, fatigue: 2 }); // the first day a parent may read
    await seedSession(client, YOUTH, 'sess-old', '2026-12-19');
    await seedSession(client, YOUTH, 'sess-new', '2026-12-19');
    // Created on the go-live gym day (2026-12-19T02:50Z is 21:50 on 2026-12-18): never read, though its session is later.
    await seedLog(client, YOUTH, 'sess-old', '2026-12-19T02:50:00Z', { quality: 1, failure: 'before' });
    // Created at the start of the floor gym day (2026-12-19T05:00Z is 00:00 US Eastern): read.
    await seedLog(client, YOUTH, 'sess-new', '2026-12-19T05:00:00Z', { quality: 5, failure: 'after' });
    const result = await callGet(PARENT, YOUTH);
    expect((result.body.recovery as { check_ins: Array<{ day: string }> }).check_ins.map((row) => row.day)).toEqual(['2026-12-19']);
    expect((result.body.recovery as { session_logs: Array<{ first_technical_failure: string }> }).session_logs.map((row) => row.first_technical_failure)).toEqual(['after']);
  });

  test('an unset floor reads nothing at all, for the module and (through it) the route', async () => {
    const client = await useFreshDatabase('pr_unset');
    await seedCheckIn(client, YOUTH, '2026-12-20', { hours: 8, fatigue: 3 });
    expect(await readYouthRecovery(ORG, YOUTH, NOW, null)).toBeNull();
    expect(await readYouthRecovery(ORG, YOUTH, NOW, 'later')).toBeNull();
    expect(await readYouthRecovery(ORG, YOUTH, NOW, FLOOR)).not.toBeNull();
  });

  test('the 14-day window and the 14-row cap, each kind, counted in gym days', async () => {
    const client = await useFreshDatabase('pr_window');
    // Eighteen check-ins on consecutive days ending 2027-02-17; the floor is long past.
    for (let n = 0; n < 18; n += 1) {
      const day = new Date(Date.UTC(2027, 1, 17 - n)).toISOString().slice(0, 10);
      await seedCheckIn(client, YOUTH, day, { hours: 8, fatigue: 3 });
    }
    const later = new Date('2027-02-17T20:00:00Z');
    const result = await readYouthRecovery(ORG, YOUTH, later, FLOOR);
    expect(result?.check_ins).toHaveLength(14);
    // Cutoff is 14 gym days back from 2027-02-17: 2027-02-03 is the oldest day shown; the 15th row is dropped by the cap.
    expect(result?.check_ins[0].day).toBe('2027-02-17');
    expect(result?.check_ins[13].day).toBe('2027-02-04');
    // Sessions and logs: a log whose session is older than the cutoff is absent, one inside is present.
    await seedSession(client, YOUTH, 'sess-in', '2027-02-10');
    await seedSession(client, YOUTH, 'sess-out', '2027-01-20');
    await seedLog(client, YOUTH, 'sess-in', '2027-02-10T23:00:00Z', { quality: 4 });
    await seedLog(client, YOUTH, 'sess-out', '2027-01-20T23:00:00Z', { quality: 4 });
    expect((await readYouthRecovery(ORG, YOUTH, later, FLOOR))?.session_logs.map((log) => log.session_date)).toEqual(['2027-02-10']);
  });

  test("another child's, and another gym's, rows are never returned", async () => {
    const client = await useFreshDatabase('pr_isolation');
    await seedCheckIn(client, OTHER_CHILD, '2026-12-20', { hours: 9, fatigue: 5 });
    await seedCheckIn(client, YOUTH, '2026-12-20', { hours: 8, fatigue: 1 }, OTHER_ORG);
    const result = await callGet(PARENT, YOUTH);
    expect(result.body).toEqual({ recovery: { check_ins: [], session_logs: [] } });
  });

  // OD (App Overwatch, 2026-12-20): the parent read fails CLOSED on age. It is allowed only when a date of birth is on file and shows under 18; a missing one refuses the read and no
  // recovery query runs. pilot.athletes.dob is NOT NULL, so the table cannot hold one today; the throwaway database below drops the constraint to prove the route's own rule.
  test('the table itself refuses a child with no date of birth', async () => {
    const client = await useFreshDatabase('pr_nodob_table');
    await expect(client.query(`update pilot.athletes set dob = null where organization_id = $1 and athlete_id = $2`, [ORG, YOUTH])).rejects.toMatchObject({ code: '23502' });
  });

  test('a linked parent of a child with NO date of birth on file is refused, with the reason, and no check-in or log is read', async () => {
    const client = await useFreshDatabase('pr_nodob_route');
    await client.query('alter table pilot.athletes alter column dob drop not null');
    await client.query(`update pilot.athletes set dob = null where organization_id = $1 and athlete_id = $2`, [ORG, YOUTH]);
    await seedCheckIn(client, YOUTH, '2026-12-20', { hours: 8, fatigue: 3 });
    const dbModule = jest.requireMock('./db') as { query: jest.Mock; queryOne: jest.Mock };
    dbModule.query.mockClear();
    dbModule.queryOne.mockClear();
    const result = await callGet(PARENT, YOUTH);
    expect(result.status).toBe(200);
    expect(result.cacheControl).toBe('private, no-store');
    expect(result.body).toEqual({ recovery: null, withheld: 'no_date_of_birth' });
    const sqlSeen = [...dbModule.query.mock.calls, ...dbModule.queryOne.mock.calls].map((call) => String(call[0]));
    expect(sqlSeen.some((sql) => /athlete_check_ins|athlete_session_logs/.test(sql))).toBe(false);
  });

  test('isMinor(null) is still true for safety limits; the parent read does not use it (it fails closed on age, above)', () => {
    // pilot.athletes.dob is NOT NULL, so this cannot arise from the table today; isMinor(null) is true (minorAge.ts) and stays so
    // everywhere else (safety limits, body mass); it does not grant a parent this read.
    const { isMinor } = jest.requireActual('./wallDisplay') as { isMinor: (dob: string | null, now?: Date) => boolean };
    expect(isMinor(null, NOW)).toBe(true);
  });
});
