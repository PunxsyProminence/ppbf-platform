// SPAR-3 PR a (outside review round 22, finding 22F-F5; plan PR #2587, OVERWATCH GO).
// Real PostgreSQL test for marking a sparring segment entered in error:
// pilot_slice_postgres_sparring_exposure_void_migration.sql, its runner,
// voidSparringExposure and the counts in sparringExposure.ts, and the coach
// Sparring Exposure route (PATCH to void; GET's counts and cap_check; POST's cap
// check). The route handlers run as written; only the session (requirePrincipal)
// and the pool (db.ts, pointed at the embedded server) are stand-ins.
//
// What needs a real database to prove:
//   * the database: a segment is never inserted voided; a void is a gym admin's
//     with a reason of 1-500 characters; the void changes nothing else; a voided
//     segment takes no other change and is never un-voided; an ordinary segment
//     is still updated and deleted as before; the runner refuses a loosened check
//     or a disabled guard;
//   * who: a gym admin voids, by the session's own role; a coach is refused
//     (403) before anything is read; another gym's id, a deleted athlete's
//     segment and no segment are one 404; a second void is 409; a blank reason is
//     400; one audit row per void, none for a refusal;
//   * the counts: a voided hard segment no longer counts toward the cap while a
//     non-voided one still does, in GET's cap_check and counts, in a later POST's
//     cap check and warnings, and in membersWithSparringOn; the list still shows
//     the voided segment, marked;
//   * a request key that named a voided segment answers with it, voided, and
//     writes nothing.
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

import { GET, PATCH, POST } from '../../../app/api/pilot/coach/sparring-exposure/route';
import { POST as POST_INCIDENT } from '../../../app/api/pilot/coach/sparring-incidents/route';
import { requirePrincipal } from './http';
import { countHardOrOpenSparringDays, membersWithSparringOn, recordSparringExposure } from './sparringExposure';
import { sparringSegmentAthlete } from './sparringIncidents';
import { getSparringSymptomToday } from './sparringSymptoms';

jest.setTimeout(240_000);

const mockPrincipal = requirePrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-sparring-exposure-void-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-sparring-exposure-void-migration.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_sparring_exposure_void_migration.sql';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-spvoid';
const OTHER_ORG_ID = 'org-spvoid-elsewhere';
const ADMIN_ID = 'acct-spvoid-admin';
const COACH_ID = 'acct-spvoid-coach';
const OTHER_ADMIN_ID = 'acct-spvoid-other-admin';
const ATHLETE_ID = 'ath-spvoid-1';
const OTHER_ATHLETE_ID = 'ath-spvoid-2';

const principal = (accountId: string, role: string, organizationId = ORG_ID) => ({
  accountId, role, organizationId, athleteId: null, sessionToken: 'test-token', authProvider: 'microsoft',
});
const ADMIN = principal(ADMIN_ID, 'organization_admin');
const COACH = principal(COACH_ID, 'coach');
const OTHER_ADMIN = principal(OTHER_ADMIN_ID, 'organization_admin', OTHER_ORG_ID);

type Apply = (client: Client, sql: string) => Promise<void>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyRunner: Apply;
let migrationSql: string;
let client: Client;
let today: string;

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

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Two gyms: here an admin, a coach and two athletes; there an admin and an athlete under the same id. */
async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const db = new Client({ connectionString: connectionStringFor(name) });
  await db.connect();
  await applyFullSchema(db, { infraDir: INFRA_DIR });
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'organization_admin', $4, 'microsoft', null), ($2, 'coach', $4, 'microsoft', null),
            ($3, 'organization_admin', $5, 'microsoft', null)`,
    [ADMIN_ID, COACH_ID, OTHER_ADMIN_ID, ORG_ID, OTHER_ORG_ID],
  );
  await db.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $4, 'organization_admin', true), ($2, $4, 'coach', true), ($3, $5, 'organization_admin', true)`,
    [ADMIN_ID, COACH_ID, OTHER_ADMIN_ID, ORG_ID, OTHER_ORG_ID],
  );
  for (const [org, athleteId] of [[ORG_ID, ATHLETE_ID], [ORG_ID, OTHER_ATHLETE_ID], [OTHER_ORG_ID, ATHLETE_ID]] as const) {
    await db.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', '1990-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athleteId, org === ORG_ID ? COACH_ID : OTHER_ADMIN_ID],
    );
  }
  return db;
}

/** A segment through the real store; `daysAgo` gym days back. */
async function segment(opts: {
  daysAgo?: number; type?: 'hard' | 'technical'; stage?: 'none' | 'open_sparring'; athleteId?: string; requestKey?: string;
} = {}) {
  return recordSparringExposure({
    organizationId: ORG_ID,
    athleteId: opts.athleteId ?? ATHLETE_ID,
    sessionDate: addDays(today, -(opts.daysAgo ?? 0)),
    sparringType: opts.type ?? 'hard',
    contactStage: opts.stage ?? 'none',
    timeUnderImpactSec: 120,
    coachObservedIntensity: 'moderate',
    coachObservedHeadContact: 'none',
    athletePresentation: 'normal',
    supervisingCoachAccountId: COACH_ID,
    ...(opts.requestKey ? { requestKey: opts.requestKey } : {}),
  });
}

function patch(body: unknown) {
  return PATCH(new NextRequest('http://localhost/api/pilot/coach/sparring-exposure', {
    method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }));
}

function get(athleteId = ATHLETE_ID) {
  return GET(new NextRequest(`http://localhost/api/pilot/coach/sparring-exposure?athlete_id=${athleteId}&days=7`));
}

function post(body: Record<string, unknown>) {
  return POST(new NextRequest('http://localhost/api/pilot/coach/sparring-exposure', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }));
}

async function auditRows(exposureId: string) {
  return (await client.query(
    `select event_type, actor_account_id, actor_role, organization_id, details
       from pilot.audit_events where entity_type = 'sparring_exposure' and entity_id = $1`,
    [exposureId],
  )).rows;
}

async function dbRefusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string; message?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; constraint?: string; message?: string };
  }
  throw new Error('expected the write to be refused');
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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  applyFullSchema = (await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href)).applyFullSchema as typeof applyFullSchema;
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  client = await freshDatabase('spvoid_main');
  activeClient = client;
  today = (await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as d`)).rows[0].d;
});

afterAll(async () => {
  activeClient = null;
  await client?.end().catch(() => {});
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

beforeEach(async () => {
  await client.query('delete from pilot.sparring_exposure');
  await client.query('delete from pilot.athlete_contact_caps');
  mockPrincipal.mockReset();
});

describe('SPAR-3 sparring segment void: the migration and its runner', () => {
  test('re-applies through the runner; a segment on file reads not voided', async () => {
    const row = await segment();
    await applyRunner(client, migrationSql);
    await applyRunner(client, migrationSql);
    const read = await client.query(
      'select voided_at, voided_by_account_id, voided_by_role, void_reason from pilot.sparring_exposure where exposure_id = $1',
      [row.exposure_id],
    );
    expect(read.rows).toEqual([{ voided_at: null, voided_by_account_id: null, voided_by_role: null, void_reason: null }]);
  });

  test('the database refuses a voided insert, a coach void, a blank or long reason, a partial void', async () => {
    const row = await segment();
    const voidAs = (role: string | null, reason: string | null, by: string | null = ADMIN_ID) => client.query(
      `update pilot.sparring_exposure set voided_at = now(), voided_by_account_id = $2, voided_by_role = $3, void_reason = $4
        where exposure_id = $1`,
      [row.exposure_id, by, role, reason],
    );
    expect((await dbRefusal(voidAs('coach', 'wrong athlete'))).constraint).toBe('pilot_sparring_exposure_void_check');
    expect((await dbRefusal(voidAs('organization_admin', '   '))).constraint).toBe('pilot_sparring_exposure_void_check');
    expect((await dbRefusal(voidAs('organization_admin', 'x'.repeat(501)))).constraint).toBe('pilot_sparring_exposure_void_check');
    expect((await dbRefusal(voidAs('organization_admin', null))).constraint).toBe('pilot_sparring_exposure_void_check');
    expect((await dbRefusal(voidAs('organization_admin', 'wrong', null))).constraint).toBe('pilot_sparring_exposure_void_check');
    const insertVoided = client.query(
      `insert into pilot.sparring_exposure
         (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
          coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, session_date,
          voided_at, voided_by_account_id, voided_by_role, void_reason)
       values ($1, $2, $3, 99, 'hard', 60, 'light', 'none', $4, $5, now(), $6, 'admin', 'wrong')`,
      [ORG_ID, randomUUID(), ATHLETE_ID, COACH_ID, today, ADMIN_ID],
    );
    expect((await dbRefusal(insertVoided)).message).toMatch(/SPARRING_EXPOSURE_INSERT_VOIDED/);
  });

  test('the void changes nothing else; a voided segment takes no change and is never un-voided', async () => {
    const row = await segment();
    const voidWithEdit = client.query(
      `update pilot.sparring_exposure set voided_at = now(), voided_by_account_id = $2, voided_by_role = 'admin',
              void_reason = 'wrong day', coach_note = 'changed' where exposure_id = $1`,
      [row.exposure_id, ADMIN_ID],
    );
    expect((await dbRefusal(voidWithEdit)).message).toMatch(/SPARRING_EXPOSURE_VOID_ONLY/);
    await client.query(
      `update pilot.sparring_exposure set voided_at = now(), voided_by_account_id = $2, voided_by_role = 'admin',
              void_reason = 'wrong day' where exposure_id = $1`,
      [row.exposure_id, ADMIN_ID],
    );
    const unvoid = client.query(
      `update pilot.sparring_exposure set voided_at = null, voided_by_account_id = null, voided_by_role = null,
              void_reason = null where exposure_id = $1`,
      [row.exposure_id],
    );
    expect((await dbRefusal(unvoid)).message).toMatch(/SPARRING_EXPOSURE_VOIDED/);
    const edit = client.query(`update pilot.sparring_exposure set coach_note = 'later' where exposure_id = $1`, [row.exposure_id]);
    expect((await dbRefusal(edit)).message).toMatch(/SPARRING_EXPOSURE_VOIDED/);
  });

  test("a voided segment still goes with its athlete's delete (the cascade is untouched)", async () => {
    const row = await segment({ athleteId: OTHER_ATHLETE_ID });
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: row.exposure_id, reason: 'wrong member' })).status).toBe(200);
    await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG_ID, OTHER_ATHLETE_ID]);
    expect((await client.query('select 1 from pilot.sparring_exposure where exposure_id = $1', [row.exposure_id])).rowCount).toBe(0);
    // Put the member back for the cases that follow (the fixture's own row).
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', '1990-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [ORG_ID, OTHER_ATHLETE_ID, COACH_ID],
    );
  });

  test('the runner reads readiness under pg_catalog: a session search_path that names pilot changes nothing', async () => {
    // pg_get_triggerdef drops the schema of a table on the search_path; the
    // runner's own `set local search_path to pg_catalog` keeps the definition
    // it compares fully qualified, whatever the session's path.
    await client.query('set search_path to pilot, public');
    try {
      await applyRunner(client, migrationSql);
    } finally {
      await client.query('reset search_path');
    }
  });

  test('a segment not voided is still updated and deleted as before', async () => {
    const row = await segment();
    await client.query(`update pilot.sparring_exposure set mouthpiece_worn = 'yes' where exposure_id = $1`, [row.exposure_id]);
    await client.query('delete from pilot.sparring_exposure where exposure_id = $1', [row.exposure_id]);
    expect((await client.query('select 1 from pilot.sparring_exposure where exposure_id = $1', [row.exposure_id])).rowCount).toBe(0);
  });

  test('the runner refuses a loosened check, a missing trigger or a stub guard, and rolls back', async () => {
    const db = await freshDatabase('spvoid_runner');
    try {
      await db.query('alter table pilot.sparring_exposure drop constraint pilot_sparring_exposure_void_check');
      await db.query(`alter table pilot.sparring_exposure add constraint pilot_sparring_exposure_void_check
                        check (voided_at is null or void_reason is not null)`);
      await expect(applyRunner(db, migrationSql)).rejects.toThrow(/SPARRING_EXPOSURE_VOID_NOT_READY: check_ready/);
      await db.query('alter table pilot.sparring_exposure drop constraint pilot_sparring_exposure_void_check');
      await applyRunner(db, migrationSql);
      // A re-run heals a disabled trigger (it is dropped and created again).
      await db.query('alter table pilot.sparring_exposure disable trigger pilot_sparring_exposure_void_guard');
      await applyRunner(db, migrationSql);
      // A run whose SQL leaves the trigger out, or stubs the guard, is refused and rolled back.
      await db.query('drop trigger pilot_sparring_exposure_void_guard on pilot.sparring_exposure');
      const withoutTrigger = migrationSql.replace(/create trigger pilot_sparring_exposure_void_guard[\s\S]*?;\n/, '');
      expect(withoutTrigger).not.toBe(migrationSql);
      await expect(applyRunner(db, withoutTrigger)).rejects.toThrow(/SPARRING_EXPOSURE_VOID_NOT_READY: trigger_ready/);
      expect((await db.query(`select 1 from pg_trigger where tgname = 'pilot_sparring_exposure_void_guard'`)).rowCount).toBe(0);
      const stubGuard = migrationSql.replace(/SPARRING_EXPOSURE_VOID_ONLY/g, 'SOMETHING_ELSE');
      await expect(applyRunner(db, stubGuard)).rejects.toThrow(/SPARRING_EXPOSURE_VOID_NOT_READY: guard_ready/);
    } finally {
      await db.end();
    }
  });
});

describe('SPAR-3 sparring segment void: who may void, and the audit row', () => {
  test('a gym admin voids with a reason; the row is kept, marked, with one audit row', async () => {
    const row = await segment();
    mockPrincipal.mockResolvedValue(ADMIN);
    const response = await patch({ exposure_id: row.exposure_id, reason: '  Entered for the wrong member  ' });
    expect(response.status).toBe(200);
    const { entry } = (await response.json()) as { entry: Record<string, unknown> };
    expect(entry).toMatchObject({
      exposure_id: row.exposure_id, voided_by_role: 'organization_admin',
      void_reason: 'Entered for the wrong member',
    });
    // Who voided the entry (and who supervised it) never leaves the server: the role stays, the account ids do not.
    expect(JSON.stringify(entry)).not.toMatch(/_by_account_id|supervising_coach_account_id/);
    expect(entry.voided_at).toEqual(expect.any(String));
    expect(await auditRows(row.exposure_id)).toEqual([{
      event_type: 'update', actor_account_id: ADMIN_ID, actor_role: 'organization_admin', organization_id: ORG_ID,
      details: { athlete_id: ATHLETE_ID, action: 'void', fields: ['voided_at', 'void_reason'] },
    }]);
  });

  test('a coach is refused before anything is read, and nothing changes', async () => {
    const row = await segment();
    mockPrincipal.mockResolvedValue(COACH);
    expect((await patch({ exposure_id: row.exposure_id, reason: 'wrong' })).status).toBe(403);
    // The same answer for an id that does not exist: the role is checked first.
    expect((await patch({ exposure_id: randomUUID(), reason: 'wrong' })).status).toBe(403);
    const read = await client.query('select voided_at from pilot.sparring_exposure where exposure_id = $1', [row.exposure_id]);
    expect(read.rows[0].voided_at).toBeNull();
    expect(await auditRows(row.exposure_id)).toEqual([]);
  });

  test("another gym's admin, no segment and a deleted athlete's segment are one 404", async () => {
    const row = await segment();
    mockPrincipal.mockResolvedValue(OTHER_ADMIN);
    expect((await patch({ exposure_id: row.exposure_id, reason: 'wrong' })).status).toBe(404);
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: randomUUID(), reason: 'wrong' })).status).toBe(404);
    const gone = await segment({ athleteId: OTHER_ATHLETE_ID });
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
      [ORG_ID, OTHER_ATHLETE_ID]);
    try {
      expect((await patch({ exposure_id: gone.exposure_id, reason: 'wrong' })).status).toBe(404);
    } finally {
      await client.query(`update pilot.athletes set deleted_at = null where organization_id = $1 and athlete_id = $2`,
        [ORG_ID, OTHER_ATHLETE_ID]);
    }
    expect(await auditRows(row.exposure_id)).toEqual([]);
    expect(await auditRows(gone.exposure_id)).toEqual([]);
  });

  test('a second void is 409; a blank or missing reason and an unknown field are 400', async () => {
    const row = await segment();
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: row.exposure_id, reason: '   ' })).status).toBe(400);
    expect((await patch({ exposure_id: row.exposure_id })).status).toBe(400);
    expect((await patch({ exposure_id: row.exposure_id, reason: 'wrong', voided_at: today })).status).toBe(400);
    expect((await patch({ exposure_id: row.exposure_id, reason: 'x'.repeat(501) })).status).toBe(400);
    expect((await patch({ exposure_id: row.exposure_id, reason: 'wrong day' })).status).toBe(200);
    const again = await patch({ exposure_id: row.exposure_id, reason: 'again' });
    expect(again.status).toBe(409);
    const read = await client.query('select void_reason from pilot.sparring_exposure where exposure_id = $1', [row.exposure_id]);
    expect(read.rows[0].void_reason).toBe('wrong day');
    expect(await auditRows(row.exposure_id)).toHaveLength(1);
  });
});

describe('SPAR-3 sparring segment void: a voided segment counts nowhere', () => {
  test('a voided hard segment no longer counts toward the cap while a non-voided one still does (cap_check and counts)', async () => {
    await client.query(
      `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, max_hard_open_sessions_per_7_days,
         set_by_account_id, set_by_role) values ($1, $2, $3, 1, $4, 'coach')`,
      [ORG_ID, randomUUID(), ATHLETE_ID, COACH_ID],
    );
    const wrong = await segment({ daysAgo: 2 });
    const kept = await segment({ daysAgo: 1 });
    await segment({ daysAgo: 1, type: 'technical' });

    mockPrincipal.mockResolvedValue(COACH);
    let body = (await (await get()).json()) as {
      cap_check: { hard_open_days_in_7: number | null; cap_state: string };
      counts: { total_segments: number; total_time_under_impact_sec: number; segments_by_type: Record<string, number> };
      entries: Array<{ exposure_id: string; voided_at: string | null; void_reason: string | null }>;
    };
    expect(body.cap_check).toMatchObject({ cap_state: 'set', hard_open_days_in_7: 2 });
    expect(body.counts).toMatchObject({ total_segments: 3, total_time_under_impact_sec: 360 });
    expect(body.counts.segments_by_type.hard).toBe(2);

    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: wrong.exposure_id, reason: 'logged on the wrong day' })).status).toBe(200);

    mockPrincipal.mockResolvedValue(COACH);
    body = (await (await get()).json()) as typeof body;
    expect(body.cap_check.hard_open_days_in_7).toBe(1);
    expect(body.counts).toMatchObject({ total_segments: 2, total_time_under_impact_sec: 240 });
    expect(body.counts.segments_by_type.hard).toBe(1);
    // Still listed, marked: the staff history keeps it.
    expect(body.entries.find((entry) => entry.exposure_id === wrong.exposure_id))
      .toMatchObject({ voided_at: expect.any(String), void_reason: 'logged on the wrong day' });
    expect(body.entries.find((entry) => entry.exposure_id === kept.exposure_id)).toMatchObject({ voided_at: null });

    expect(await countHardOrOpenSparringDays(ORG_ID, ATHLETE_ID, today)).toBe(1);
  });

  test("a later POST's cap check leaves the voided day out, and still warns on the non-voided ones", async () => {
    await client.query(
      `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, max_hard_open_sessions_per_7_days,
         set_by_account_id, set_by_role) values ($1, $2, $3, 1, $4, 'coach')`,
      [ORG_ID, randomUUID(), ATHLETE_ID, COACH_ID],
    );
    const wrong = await segment({ daysAgo: 3 });
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: wrong.exposure_id, reason: 'not this member' })).status).toBe(200);

    const entry = {
      athlete_id: ATHLETE_ID, session_date: today, sparring_type: 'hard', contact_stage: 'none', time_under_impact_sec: 60,
      coach_observed_intensity: 'moderate', coach_observed_head_contact: 'none', athlete_presentation: 'normal',
    };
    mockPrincipal.mockResolvedValue(COACH);
    let saved = (await (await post(entry)).json()) as { cap_check: { hard_open_days_in_7: number; warnings: Array<{ kind: string }> } };
    expect(saved.cap_check.hard_open_days_in_7).toBe(1);
    expect(saved.cap_check.warnings.map((w) => w.kind)).not.toContain('hard_open_days_over_cap');

    // A second, non-voided hard day in the window still goes over the cap of 1, as before.
    await segment({ daysAgo: 2 });
    saved = (await (await post(entry)).json()) as typeof saved;
    expect(saved.cap_check.hard_open_days_in_7).toBe(2);
    expect(saved.cap_check.warnings.map((w) => w.kind)).toContain('hard_open_days_over_cap');
  });

  test('a voided open-sparring segment (not hard) leaves the cap count too', async () => {
    const open = await segment({ daysAgo: 1, type: 'technical', stage: 'open_sparring' });
    expect(await countHardOrOpenSparringDays(ORG_ID, ATHLETE_ID, today)).toBe(1);
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: open.exposure_id, reason: 'not open sparring' })).status).toBe(200);
    expect(await countHardOrOpenSparringDays(ORG_ID, ATHLETE_ID, today)).toBe(0);
  });

  test('membersWithSparringOn leaves out a member whose only segment that day is voided', async () => {
    const only = await segment({ type: 'technical' });
    await segment({ athleteId: OTHER_ATHLETE_ID, type: 'technical' });
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: only.exposure_id, reason: 'wrong member' })).status).toBe(200);
    expect(await membersWithSparringOn(ORG_ID, [ATHLETE_ID, OTHER_ATHLETE_ID], today)).toEqual(new Set([OTHER_ATHLETE_ID]));
  });

  test('a request key that named a voided segment answers with it, voided, and writes nothing', async () => {
    const key = randomUUID();
    const first = await segment({ requestKey: key });
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: first.exposure_id, reason: 'wrong' })).status).toBe(200);
    const replay = await segment({ requestKey: key });
    expect(replay).toMatchObject({ exposure_id: first.exposure_id, replayed: true, void_reason: 'wrong' });
    expect((await client.query('select count(*)::int as n from pilot.sparring_exposure')).rows[0].n).toBe(1);
  });
});

// OVERWATCH answer A (2026-12-11 11:16 UTC, PR #2587): the two readers outside
// the counts leave a voided segment out too; it reads as no segment.
describe('SPAR-3 sparring segment void: the next-day check and new incidents leave it out', () => {
  test("a voided segment no longer makes yesterday a sparring day for the next-day check; a correct one still does", async () => {
    const wrong = await segment({ daysAgo: 1, type: 'technical' });
    expect((await getSparringSymptomToday(ORG_ID, ATHLETE_ID)).nextDayDue).toBe(true);
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: wrong.exposure_id, reason: 'wrong member' })).status).toBe(200);
    expect((await getSparringSymptomToday(ORG_ID, ATHLETE_ID)).nextDayDue).toBe(false);
    // The segment entered again correctly, for the same day, still asks.
    await segment({ daysAgo: 1, type: 'technical' });
    expect((await getSparringSymptomToday(ORG_ID, ATHLETE_ID)).nextDayDue).toBe(true);
  });

  test('a new hard incident on a voided segment is 404, as no segment; on a segment not voided it records as before', async () => {
    const wrong = await segment();
    const kept = await segment();
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await patch({ exposure_id: wrong.exposure_id, reason: 'wrong day' })).status).toBe(200);
    expect(await sparringSegmentAthlete(ORG_ID, wrong.exposure_id)).toBeNull();
    expect(await sparringSegmentAthlete(ORG_ID, kept.exposure_id)).toBe(ATHLETE_ID);

    const record = (exposureId: string) => POST_INCIDENT(new NextRequest('http://localhost/api/pilot/coach/sparring-incidents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'record', exposure_id: exposureId, incident_type: 'H1_harder_than_agreed', involved: 'athlete' }),
    }));
    mockPrincipal.mockResolvedValue(COACH);
    const refused = await record(wrong.exposure_id);
    expect(refused.status).toBe(404);
    expect(((await refused.json()) as { error: string }).error).toBe('Not found: no such sparring segment');
    expect((await record(kept.exposure_id)).status).toBe(201);
    const incidents = (await client.query('select exposure_id from pilot.sparring_incidents')).rows;
    expect(incidents).toEqual([{ exposure_id: kept.exposure_id }]);
  });
});
