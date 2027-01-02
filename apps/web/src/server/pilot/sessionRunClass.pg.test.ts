// Real PostgreSQL-backed suite for D4 (OD-2026-10-21-002; details OD-2026-10-21-004): a live
// session tied to the scheduled class it is running, so a "here" tap also writes the class register
// (sessionRunClass.ts, sessionScriptRuns.ts start, sessionRunAthletes.ts setRunAthletePresent, the
// register statements in schedulerDb.ts).
//
// What needs a real database to prove:
//
// 1. TIE AT START. Only today's class (the gym's day), not cancelled, that the coach teaches,
//    schedules or covers (an organization admin: any); one live session per class. Every refusal
//    starts nothing.
// 2. A TAP ON A TIED SESSION. No register mark: Present (coach_override / admin_override, walk_in
//    if not signed up), and the session mark records which mark it created. Present already:
//    nothing. Absent or Excused: Present, and the previous status is returned (ruling 1). Class
//    cancelled since, or the coach no longer runs it: the session mark stands, the register is
//    skipped. A standing mark tapped again writes nothing, so a later register change wins.
// 3. AN UNTAP removes the register mark the tap created only if nobody changed it since, audited
//    (ruling 2); otherwise the mark stays. A flip is not undone.
// 4. ONE TRANSACTION: a register write that fails takes the session mark with it; a register
//    write held open elsewhere is waited for and answered by its committed status.
// 5. The per-day attendance view counts a tied tap once; an untied session writes no register
//    (OD-2026-10-13-016); a family check-in after the tap does not change the staff mark.
// 6. TIE OR UNTIE WHILE LIVE: tying copies the standing marks under the same rules; every
//    refusal changes nothing; untying keeps the register marks and lets go of them.
// 7. THE NO-SHOWS TAP (ruling 3) marks Absent exactly the signed-up athletes with no register mark
//    and no standing session mark, only when the coach asks, never on an untied session.
// 8. Today's classes for the start picker: the caller's own, not cancelled, today only.
// 9. A REPEATED REQUEST (W4 item 7, the retry queue) writes nothing: a here tap, a take-back, a tie
//    or untie and the no-shows tap, each sent twice, leave every row and audit event as the first left them.
// 10. A LATE TAP carries when it was tapped: an Absent or Excused set on the register after that time
//    wins (ruling 1, "a later register change still wins"); one set before it is flipped.
// 11. A KEPT RUN ACTION OR TIE IS DECIDED BY ITS OWN REQUEST KEY (OVERWATCH 7170099938): a resend of a
//    key recorded for the run writes nothing and says so; a key never recorded is refused once the run
//    has ended, even when another tab or device made the same change; the key is recorded exactly when
//    its action is written.
//
// Spins up the same disposable, local-only embedded Postgres the other suites use. It NEVER
// connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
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

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

let activeClient: Client | null = null;
let activeConnectionString: string | null = null;

// Each transaction on a connection of its own, with a real BEGIN/COMMIT: the locking cases below
// need two transactions that can wait on each other.
jest.mock('./db', () => ({
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeConnectionString) throw new Error('test bug: no active embedded database');
    const own = new Client({ connectionString: activeConnectionString });
    await own.connect();
    try {
      await own.query('BEGIN');
      try {
        const result = await fn({ query: (text: string, values: unknown[]) => own.query(text, values) });
        await own.query('COMMIT');
        return result;
      } catch (error) {
        await own.query('ROLLBACK').catch(() => {});
        throw error;
      }
    } finally {
      await own.end();
    }
  }),
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
}));

// The home's tags route takes its principal from here; the rest of the module stays real.
jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));

import { NextRequest } from 'next/server';

import { GET as coachSafetyTagsGET } from '@/app/api/pilot/coach/safety-tags/route';
import { gymDayIso } from '../../lib/gymTime';
import type { ActorIdentity } from './access';
import type { PilotRole } from './contracts';
import { acknowledgeEscalation } from './escalationLadder';
import { requirePrincipal } from './http';
import { ATTENDANCE_UPSERT_SQL, FAMILY_ATTENDANCE_UPSERT_SQL, attendanceUpsertParams } from './schedulerDb';
import { athletesToCheckInOwnRun, setRunAthletePresent } from './sessionRunAthletes';
import { createRunStaffNote } from './sessionStaffNotes';
import { describeRunClass, listTieableClasses, markSessionNoShowsAbsent, setSessionRunClass } from './sessionRunClass';
import { setSessionScriptRetired } from './sessionScriptAuthoring';
import {
  finishSessionScriptRun,
  keyedSessionScriptRunAction,
  listSettledRunsForOrganization,
  pauseSessionScriptRun,
  startClassPlanRun,
  startSessionScriptRun,
  type RunActionAsked,
} from './sessionScriptRuns';
import { liftTrainingHold, placeTrainingHold } from './trainingHolds';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-session-run-class-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_d4_session_class';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let client: Client;
let gymCount = 0;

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

interface Gym {
  organizationId: string;
  coach: ActorIdentity;
  otherCoach: ActorIdentity;
  admin: ActorIdentity;
  /** Today's class: taught by the coach; Ada and Ben signed up, Cy not. */
  klass: string;
  ada: string;
  ben: string;
  cy: string;
}

function actor(organizationId: string, accountId: string, role: PilotRole): ActorIdentity {
  return { organizationId, accountId, role, athleteId: null };
}

/** Today's class unless `startSql` says otherwise, taught by `coachId`. */
async function addClass(organizationId: string, classId: string, coachId: string, startSql = 'now()', status = 'open') {
  await client.query(
    `insert into pilot.scheduler_classes
       (organization_id, class_id, title, start_at, end_at, location, capacity,
        scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, 'Youth boxing', ${startSql}, ${startSql} + interval '1 hour', 'Main floor', 20, $3, $3, $4)`,
    [organizationId, classId, coachId, status],
  );
}

/** Two coaches and an organization admin, three athletes, today's class with two sign-ups. */
async function newGym(label: string): Promise<Gym> {
  gymCount += 1;
  const organizationId = `org-d4-${label}-${gymCount}`;
  const coachId = `coach@${organizationId}`;
  const otherCoachId = `coach2@${organizationId}`;
  const adminId = `admin@${organizationId}`;
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [organizationId],
  );
  for (const [accountId, role] of [[coachId, 'coach'], [otherCoachId, 'coach'], [adminId, 'organization_admin']]) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, $2, $3)`, [accountId, role, organizationId]);
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
      [accountId, organizationId, role],
    );
  }
  for (const [athleteId, name] of [['athlete-ada', 'Ada Reyes'], ['athlete-ben', 'Ben Ortiz'], ['athlete-cy', 'Cy Marsh']]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, $2, $3, '2012-01-01', '100', 'active', 'contact', true, $4, now(), now())`,
      [organizationId, athleteId, name, coachId],
    );
  }
  const klass = 'class-today';
  await addClass(organizationId, klass, coachId);
  for (const athleteId of ['athlete-ada', 'athlete-ben']) {
    await client.query(
      `insert into pilot.scheduler_registrations
         (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
       values ($1, $2, $3, $4, 'coach', $5, 'registered')`,
      [organizationId, `reg-${athleteId}`, klass, athleteId, coachId],
    );
  }
  return {
    organizationId,
    coach: actor(organizationId, coachId, 'coach'),
    otherCoach: actor(organizationId, otherCoachId, 'coach'),
    admin: actor(organizationId, adminId, 'organization_admin'),
    klass,
    ada: 'athlete-ada',
    ben: 'athlete-ben',
    cy: 'athlete-cy',
  };
}

function start(gym: Gym, by: ActorIdentity, classId: string | null = gym.klass) {
  return startSessionScriptRun(gym.organizationId, by.accountId, { classId, actorRole: by.role });
}

function tap(by: ActorIdentity, runId: string, athleteId: string, present = true) {
  return setRunAthletePresent({ actor: by, runId, athleteId, present });
}

/** The register row for one athlete in the gym's class, or undefined. */
async function register(gym: Gym, athleteId: string, classId = gym.klass) {
  const { rows } = await client.query(
    `select status, method, checked_in_by_role as role, checked_in_by_account_id as by, note, updated_at::text as updated_at
       from pilot.scheduler_attendance where organization_id = $1 and class_id = $2 and athlete_id = $3`,
    [gym.organizationId, classId, athleteId],
  );
  return rows[0] as { status: string; method: string; role: string; by: string; note: string; updated_at: string } | undefined;
}

async function pointer(gym: Gym, runId: string, athleteId: string) {
  const { rows } = await client.query(
    `select register_class_id, register_written_at::text as written_at, removed_at is not null as removed
       from pilot.session_run_athletes where organization_id = $1 and run_id = $2 and athlete_id = $3`,
    [gym.organizationId, runId, athleteId],
  );
  return rows[0] as { register_class_id: string | null; written_at: string | null; removed: boolean } | undefined;
}

/** A staff register mark written directly, as the scheduler's register tap would. */
async function staffMark(gym: Gym, athleteId: string, status: string, method = 'coach_override', note = '') {
  await client.query(
    `insert into pilot.scheduler_attendance
       (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role,
        checked_in_by_account_id, note, checked_in_at, updated_at)
     values ($1, gen_random_uuid()::text, $2, $3, $4, $5, $6, $7, $8, now(), now())
     on conflict (organization_id, class_id, athlete_id) do update
       set status = excluded.status, method = excluded.method, checked_in_by_role = excluded.checked_in_by_role,
           checked_in_by_account_id = excluded.checked_in_by_account_id, note = excluded.note,
           updated_at = clock_timestamp()`,
    [gym.organizationId, gym.klass, athleteId, status, method, method === 'self' ? 'athlete' : 'coach',
      method === 'self' ? athleteId : gym.otherCoach.accountId, note],
  );
}

async function registerAudit(gym: Gym) {
  const { rows } = await client.query<{ event_type: string; entity_id: string; details: Record<string, unknown> }>(
    `select event_type, entity_id, details from pilot.audit_events
      where organization_id = $1 and entity_type = 'scheduler_attendance' order by audit_id`,
    [gym.organizationId],
  );
  return rows;
}

async function refusal(action: Promise<unknown>): Promise<{ name: string; message: string; status?: number }> {
  const error = await action.then(() => null, (caught: unknown) => caught as { name: string; message: string; status?: number });
  if (!error) throw new Error('expected a refusal, and the call succeeded');
  return { name: error.name, message: error.message, status: error.status };
}

async function liveRuns(gym: Gym) {
  const { rows } = await client.query(
    `select delivered_by_account_id as by, class_id from pilot.session_script_runs
      where organization_id = $1 and run_state = 'in_progress' order by delivered_by_account_id`,
    [gym.organizationId],
  );
  return rows;
}

/**
 * Every row a repeated request could write, whole: the run, its session marks, the gym's register
 * and the gym's audit events (every entity type, not only the register's).
 */
async function gymState(gym: Gym, runId: string) {
  const read = async (text: string, values: unknown[]) => (await client.query(text, values)).rows;
  return {
    run: await read(`select * from pilot.session_script_runs where organization_id = $1 and run_id = $2`, [gym.organizationId, runId]),
    marks: await read(
      `select * from pilot.session_run_athletes where organization_id = $1 and run_id = $2 order by athlete_id`,
      [gym.organizationId, runId],
    ),
    register: await read(
      `select * from pilot.scheduler_attendance where organization_id = $1 order by class_id, athlete_id`,
      [gym.organizationId],
    ),
    audit: await read(`select * from pilot.audit_events where organization_id = $1 order by audit_id`, [gym.organizationId]),
  };
}

/** The no-shows tap as a screen sends it: the names it showed, and its key (none: sent once). */
const naming = (athleteIds: readonly string[], requestKey: string | null = null, classId = 'class-today') => ({ athleteIds, requestKey, classId });

/** The no-shows taps recorded on a run, oldest first. */
async function noShowTaps(gym: Gym, runId: string) {
  const { rows } = await client.query<{ details: Record<string, unknown> }>(
    `select details from pilot.audit_events
      where organization_id = $1 and entity_type = 'session_script_run' and entity_id = $2 and details->>'action' = 'mark_no_shows'
      order by audit_id`,
    [gym.organizationId, runId],
  );
  return rows.map((row) => row.details);
}

/** Long enough for the database clock to move, so a re-stamped now() or clock_timestamp() would show. */
const letTheClockMove = () => client.query('select pg_sleep(0.05)');

/** Moves a run's start an hour back, so a tap time a minute ago falls inside the run (a tap time is never earlier than the run's start). */
async function startedAnHourAgo(gym: Gym, runId: string) {
  await client.query(
    `update pilot.session_script_runs set started_at = started_at - interval '1 hour' where organization_id = $1 and run_id = $2`,
    [gym.organizationId, runId],
  );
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

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;

  const adminClient = new Client({ connectionString: connectionStringFor('postgres') });
  await adminClient.connect();
  await adminClient.query(`drop database if exists ${DATABASE_NAME}`);
  await adminClient.query(`create database ${DATABASE_NAME}`);
  await adminClient.end();

  client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  // The whole schema production runs, the session-run-class migration included.
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  activeClient = client;
  activeConnectionString = connectionStringFor(DATABASE_NAME);
});

afterAll(async () => {
  activeClient = null;
  activeConnectionString = null;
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
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
});

describe('tying a session to a class at start', () => {
  test('the class\'s coach ties a plain session to today\'s class; an untied start is unchanged', async () => {
    const gym = await newGym('start');
    const run = await start(gym, gym.coach);
    expect(run.class_id).toBe(gym.klass);
    const untied = await start(gym, gym.otherCoach, null);
    expect(untied.class_id).toBeNull();
  });

  test('refused, starting nothing: another coach\'s class, cancelled, not today, unknown, another gym\'s', async () => {
    const gym = await newGym('refuse');
    const other = await newGym('refuse-other');
    await addClass(gym.organizationId, 'class-cancelled', gym.coach.accountId, 'now()', 'cancelled');
    await addClass(gym.organizationId, 'class-yesterday', gym.coach.accountId, "now() - interval '2 days'");
    await addClass(gym.organizationId, 'class-tomorrow', gym.coach.accountId, "now() + interval '2 days'");
    await addClass(other.organizationId, 'class-other-gym', gym.coach.accountId);

    expect(await refusal(start(gym, gym.otherCoach))).toMatchObject({ message: 'SESSION_CLASS_NOT_YOURS', status: 403 });
    expect(await refusal(start(gym, gym.coach, 'class-cancelled'))).toMatchObject({ message: 'SESSION_CLASS_CANCELLED', status: 409 });
    expect(await refusal(start(gym, gym.coach, 'class-yesterday'))).toMatchObject({ message: 'SESSION_CLASS_NOT_TODAY', status: 409 });
    expect(await refusal(start(gym, gym.coach, 'class-tomorrow'))).toMatchObject({ message: 'SESSION_CLASS_NOT_TODAY', status: 409 });
    expect(await refusal(start(gym, gym.coach, 'no-such-class'))).toMatchObject({ message: 'SESSION_CLASS_NOT_FOUND', status: 404 });
    // A class of another gym, even one naming this coach, is not found from this gym.
    expect(await refusal(start(gym, gym.coach, 'class-other-gym'))).toMatchObject({ message: 'SESSION_CLASS_NOT_FOUND', status: 404 });
    expect(await liveRuns(gym)).toEqual([]);
  });

  test('the cover coach and an organization admin may tie it', async () => {
    const gym = await newGym('cover');
    await client.query(
      `update pilot.scheduler_classes set covering_coach_account_id = $3 where organization_id = $1 and class_id = $2`,
      [gym.organizationId, gym.klass, gym.otherCoach.accountId],
    );
    expect((await start(gym, gym.otherCoach)).class_id).toBe(gym.klass);
    await addClass(gym.organizationId, 'class-admin', gym.coach.accountId);
    expect((await start(gym, gym.admin, 'class-admin')).class_id).toBe('class-admin');
  });

  test('one live session per class: a second is refused, and the class frees up when the first ends', async () => {
    const gym = await newGym('one-live');
    await client.query(
      `update pilot.scheduler_classes set covering_coach_account_id = $3 where organization_id = $1 and class_id = $2`,
      [gym.organizationId, gym.klass, gym.otherCoach.accountId],
    );
    const first = await start(gym, gym.coach);
    expect(await refusal(start(gym, gym.otherCoach))).toMatchObject({ message: 'SESSION_CLASS_ALREADY_LIVE', status: 409 });
    expect(await liveRuns(gym)).toEqual([{ by: gym.coach.accountId, class_id: gym.klass }]);
    await client.query(
      `update pilot.session_script_runs set run_state = 'completed', ended_at = now() where organization_id = $1 and run_id = $2`,
      [gym.organizationId, first.run_id],
    );
    expect((await start(gym, gym.otherCoach)).class_id).toBe(gym.klass);
  });
});

describe('a "here" tap on a tied session writes the class register', () => {
  test('no register mark: Present, by the coach, walk-in when not signed up; the session mark records it', async () => {
    const gym = await newGym('create');
    const { run_id: runId } = await start(gym, gym.coach);

    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    expect(await tap(gym.coach, runId, gym.cy)).toEqual({ outcome: 'marked', register: { effect: 'created' } });

    const ada = await register(gym, gym.ada);
    expect(ada).toMatchObject({ status: 'present', method: 'coach_override', role: 'coach', by: gym.coach.accountId, note: '' });
    expect(await register(gym, gym.cy)).toMatchObject({ status: 'present', method: 'walk_in' });
    // The pointer names the class and the register mark's updated_at exactly as written.
    const ptr = await pointer(gym, runId, gym.ada);
    expect(ptr?.register_class_id).toBe(gym.klass);
    expect(new Date(String(ptr?.written_at)).getTime()).toBe(new Date(String(ada?.updated_at)).getTime());
    expect(await registerAudit(gym)).toEqual([
      expect.objectContaining({ event_type: 'create', entity_id: `${gym.klass}:${gym.ada}`,
        details: { via: 'session_run', run_id: runId, class_id: gym.klass, athlete_id: gym.ada, effect: 'created' } }),
      expect.objectContaining({ event_type: 'create', entity_id: `${gym.klass}:${gym.cy}` }),
    ]);
    // Counted once on the per-day view, from the register.
    const day = await client.query(
      `select source from pilot.attendance_reconciled where organization_id = $1 and athlete_id = $2`,
      [gym.organizationId, gym.ada],
    );
    expect(day.rows).toEqual([{ source: 'scheduler_attendance' }]);
  });

  test('an organization admin\'s own tied session marks admin_override', async () => {
    const gym = await newGym('admin');
    const { run_id: runId } = await start(gym, gym.admin);
    expect(await tap(gym.admin, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    expect(await register(gym, gym.ada)).toMatchObject({ method: 'admin_override', role: 'organization_admin' });
  });

  test('Present already (the athlete\'s own check-in): nothing written; Absent or Excused: Present, and what it was', async () => {
    const gym = await newGym('flip');
    await staffMark(gym, gym.ada, 'present', 'self');
    await staffMark(gym, gym.ben, 'absent', 'coach_override', 'Called in sick');
    await staffMark(gym, gym.cy, 'excused');
    const adaBefore = await register(gym, gym.ada);
    const { run_id: runId } = await start(gym, gym.coach);

    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'already_present' } });
    expect(await register(gym, gym.ada)).toEqual(adaBefore);
    expect(await tap(gym.coach, runId, gym.ben)).toEqual({ outcome: 'marked', register: { effect: 'flipped', previous_status: 'absent' } });
    expect(await tap(gym.coach, runId, gym.cy)).toEqual({ outcome: 'marked', register: { effect: 'flipped', previous_status: 'excused' } });
    // Present now, by this coach; the note another coach wrote is kept, never erased unseen.
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'present', method: 'coach_override', by: gym.coach.accountId, note: 'Called in sick' });
    // Neither a flip nor an existing Present is the tap's to undo.
    for (const athlete of [gym.ada, gym.ben, gym.cy]) {
      expect(await pointer(gym, runId, athlete)).toMatchObject({ register_class_id: null, written_at: null });
    }
    // The flips are audited with what they were; nothing was written for Ada.
    expect((await registerAudit(gym)).map((row) => [row.event_type, row.details.effect, row.details.previous_status])).toEqual([
      ['update', 'flipped', 'absent'],
      ['update', 'flipped', 'excused'],
    ]);
  });

  test('a later register change wins: a standing mark tapped again writes nothing', async () => {
    const gym = await newGym('later');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    await staffMark(gym, gym.ada, 'absent');
    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'unchanged' });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'absent' });
  });

  test('class cancelled since, or the coach no longer runs it: the session mark stands, the register is skipped', async () => {
    const gym = await newGym('skip');
    const { run_id: runId } = await start(gym, gym.coach);
    await client.query(`update pilot.scheduler_classes set status = 'cancelled' where organization_id = $1 and class_id = $2`, [gym.organizationId, gym.klass]);
    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'skipped', reason: 'class_cancelled' } });
    await client.query(
      `update pilot.scheduler_classes set status = 'open', coach_account_id = $3, scheduled_by_account_id = $3
        where organization_id = $1 and class_id = $2`,
      [gym.organizationId, gym.klass, gym.otherCoach.accountId],
    );
    expect(await tap(gym.coach, runId, gym.ben)).toEqual({ outcome: 'marked', register: { effect: 'skipped', reason: 'not_your_class' } });
    expect(await register(gym, gym.ada)).toBeUndefined();
    expect(await register(gym, gym.ben)).toBeUndefined();
    expect(await pointer(gym, runId, gym.ada)).toMatchObject({ removed: false, register_class_id: null });
    // Nothing was written, so nothing is audited on the register, and an untap leaves it alone.
    expect(await registerAudit(gym)).toEqual([]);
    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unmarked', register: { effect: 'unchanged' } });
  });

  test('an untied session writes no register (OD-2026-10-13-016)', async () => {
    const gym = await newGym('untied');
    const { run_id: runId } = await start(gym, gym.coach, null);
    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked' });
    expect(await register(gym, gym.ada)).toBeUndefined();
  });

  test('a family check-in after the tap does not change the coach\'s mark', async () => {
    const gym = await newGym('family');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    const before = await register(gym, gym.ada);
    const family = await client.query(FAMILY_ATTENDANCE_UPSERT_SQL, [
      gym.organizationId, 'att-family', gym.klass, gym.ada, 'present', 'self', 'athlete', gym.ada, '',
      new Date().toISOString(), new Date().toISOString(),
    ]);
    expect(family.rows).toEqual([]);
    expect(await register(gym, gym.ada)).toEqual(before);
  });
});

describe('an untap on a tied session', () => {
  test('removes the register mark the tap created, if untouched, audited; a re-tap creates it again', async () => {
    const gym = await newGym('undo');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unmarked', register: { effect: 'removed' } });
    expect(await register(gym, gym.ada)).toBeUndefined();
    expect(await pointer(gym, runId, gym.ada)).toMatchObject({ removed: true, register_class_id: null, written_at: null });
    expect((await registerAudit(gym)).map((row) => [row.event_type, row.details.effect])).toEqual([
      ['create', 'created'],
      ['update', 'removed'],
    ]);
    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    expect((await pointer(gym, runId, gym.ada))?.register_class_id).toBe(gym.klass);
  });

  test('keeps a register mark somebody changed since, and lets go of it', async () => {
    const gym = await newGym('kept');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    await tap(gym.coach, runId, gym.ben);
    // Ada re-marked on the register by another coach; Ben set Absent there.
    await staffMark(gym, gym.ada, 'present');
    await staffMark(gym, gym.ben, 'absent');
    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unmarked', register: { effect: 'kept' } });
    expect(await tap(gym.coach, runId, gym.ben, false)).toEqual({ outcome: 'unmarked', register: { effect: 'kept' } });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present', by: gym.otherCoach.accountId });
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'absent' });
    expect(await pointer(gym, runId, gym.ada)).toMatchObject({ register_class_id: null });
  });

  test('does not undo a flip: the register stays Present', async () => {
    const gym = await newGym('flip-undo');
    await staffMark(gym, gym.ada, 'absent');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unmarked', register: { effect: 'unchanged' } });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present' });
  });

  test('keeps it when the same coach has since re-marked it Present on the register itself', async () => {
    const gym = await newGym('same-coach');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    // The scheduler's own register write, by the same coach, same status and method: only the time moves.
    const later = new Date(Date.now() + 1000).toISOString();
    await client.query(ATTENDANCE_UPSERT_SQL, attendanceUpsertParams(gym.organizationId, [{
      attendance_id: 'att-register-tap', class_id: gym.klass, athlete_id: gym.ada, status: 'present',
      method: 'coach_override', checked_in_by_role: 'coach', checked_in_by_account_id: gym.coach.accountId,
      note: '', checked_in_at: later, updated_at: later,
    }]));
    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unmarked', register: { effect: 'kept' } });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present', by: gym.coach.accountId });
  });
});

describe('one transaction', () => {
  test('a register write that fails takes the session mark with it', async () => {
    const gym = await newGym('rollback');
    const { run_id: runId } = await start(gym, gym.coach);
    const name = `d4_refuse_${gymCount}`;
    await client.query(
      `alter table pilot.scheduler_attendance add constraint ${name}
         check (not (organization_id = '${gym.organizationId}' and athlete_id = 'athlete-ada')) not valid`,
    );
    try {
      await expect(tap(gym.coach, runId, gym.ada)).rejects.toThrow(new RegExp(name));
    } finally {
      await client.query(`alter table pilot.scheduler_attendance drop constraint ${name}`);
    }
    expect(await pointer(gym, runId, gym.ada)).toBeUndefined();
    expect(await registerAudit(gym)).toEqual([]);
  });

  test('a register mark being written elsewhere is waited for, then answered by its committed status', async () => {
    const gym = await newGym('race');
    const { run_id: runId } = await start(gym, gym.coach);
    const other = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query(
        `insert into pilot.scheduler_attendance
           (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role,
            checked_in_by_account_id, checked_in_at, updated_at)
         values ($1, 'att-race', $2, $3, 'absent', 'coach_override', 'coach', $4, now(), now())`,
        [gym.organizationId, gym.klass, gym.ada, gym.otherCoach.accountId],
      );
      const tapping = tap(gym.coach, runId, gym.ada);
      const early = await Promise.race([tapping.then(() => 'answered'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 750))]);
      expect(early).toBe('waiting');
      await other.query('COMMIT');
      expect(await tapping).toEqual({ outcome: 'marked', register: { effect: 'flipped', previous_status: 'absent' } });
    } finally {
      await other.query('ROLLBACK').catch(() => {});
      await other.end();
    }
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present' });
  });
});

describe('tying or untying a live session', () => {
  test('tying mid-session copies the standing marks to the register under the same rules', async () => {
    const gym = await newGym('tie-live');
    await staffMark(gym, gym.ben, 'absent');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await tap(gym.coach, runId, gym.ada);
    await tap(gym.coach, runId, gym.ben);
    expect(await register(gym, gym.ada)).toBeUndefined();

    expect(await setSessionRunClass(gym.coach, runId, gym.klass)).toEqual({
      class_id: gym.klass,
      copied: [
        { athlete_id: gym.ada, effect: 'created' },
        { athlete_id: gym.ben, effect: 'flipped', previous_status: 'absent' },
      ],
      released: [],
    });
    expect(await liveRuns(gym)).toEqual([{ by: gym.coach.accountId, class_id: gym.klass }]);
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present', method: 'coach_override' });
    expect((await pointer(gym, runId, gym.ada))?.register_class_id).toBe(gym.klass);
    // Tying again to the same class changes nothing.
    expect(await setSessionRunClass(gym.coach, runId, gym.klass)).toEqual({ class_id: gym.klass, copied: [], released: [] });
  });

  test('refused, changing nothing: another coach\'s class, cancelled, not today, held by another live session', async () => {
    const gym = await newGym('tie-refuse');
    await addClass(gym.organizationId, 'class-cancelled', gym.coach.accountId, 'now()', 'cancelled');
    await addClass(gym.organizationId, 'class-yesterday', gym.coach.accountId, "now() - interval '2 days'");
    await addClass(gym.organizationId, 'class-other', gym.otherCoach.accountId);
    await addClass(gym.organizationId, 'class-held', gym.coach.accountId);
    await client.query(
      `update pilot.scheduler_classes set covering_coach_account_id = $2 where organization_id = $1 and class_id = 'class-held'`,
      [gym.organizationId, gym.otherCoach.accountId],
    );
    await start(gym, gym.otherCoach, 'class-held');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await tap(gym.coach, runId, gym.ada);

    expect(await refusal(setSessionRunClass(gym.coach, runId, 'class-other'))).toMatchObject({ message: 'SESSION_CLASS_NOT_YOURS', status: 403 });
    expect(await refusal(setSessionRunClass(gym.coach, runId, 'class-cancelled'))).toMatchObject({ message: 'SESSION_CLASS_CANCELLED' });
    expect(await refusal(setSessionRunClass(gym.coach, runId, 'class-yesterday'))).toMatchObject({ message: 'SESSION_CLASS_NOT_TODAY' });
    expect(await refusal(setSessionRunClass(gym.coach, runId, 'class-held'))).toMatchObject({ message: 'SESSION_CLASS_ALREADY_LIVE', status: 409 });
    // Another coach's run reads like a missing one; nobody else's register was written.
    expect(await refusal(setSessionRunClass(gym.otherCoach, runId, gym.klass))).toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    expect((await liveRuns(gym)).find((row) => row.by === gym.coach.accountId)).toEqual({ by: gym.coach.accountId, class_id: null });
    expect(await register(gym, gym.ada, 'class-held')).toBeUndefined();
  });

  test('untying keeps the register marks and lets go of them; retying copies to the new class only', async () => {
    const gym = await newGym('untie');
    await addClass(gym.organizationId, 'class-second', gym.coach.accountId);
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);

    expect(await setSessionRunClass(gym.coach, runId, null)).toEqual({ class_id: null, copied: [], released: [gym.ada] });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present' });
    expect(await pointer(gym, runId, gym.ada)).toMatchObject({ register_class_id: null, written_at: null });
    // Untied: an untap is session detail only, and the register keeps the mark.
    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unmarked' });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present' });

    await tap(gym.coach, runId, gym.ben);
    expect(await setSessionRunClass(gym.coach, runId, 'class-second')).toEqual({
      class_id: 'class-second',
      copied: [{ athlete_id: gym.ben, effect: 'created' }],
      released: [],
    });
    expect(await register(gym, gym.ben, 'class-second')).toMatchObject({ status: 'present', method: 'walk_in' });
    expect(await register(gym, gym.ben)).toBeUndefined();
  });

  test('a register change made after the tap wins when the session is tied later', async () => {
    const gym = await newGym('tie-newer');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await tap(gym.coach, runId, gym.ada);
    // After the tap, an admin marks Ada Excused on the register.
    await client.query(`select pg_sleep(0.01)`);
    await staffMark(gym, gym.ada, 'excused');
    expect((await setSessionRunClass(gym.coach, runId, gym.klass)).copied).toEqual([
      { athlete_id: gym.ada, effect: 'register_newer', status: 'excused' },
    ]);
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'excused' });
  });

  test('a refused retie leaves the tie and the claim to undo exactly as they were', async () => {
    const gym = await newGym('tie-rollback');
    await addClass(gym.organizationId, 'class-other', gym.otherCoach.accountId);
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    const before = await pointer(gym, runId, gym.ada);
    expect(await refusal(setSessionRunClass(gym.coach, runId, 'class-other'))).toMatchObject({ message: 'SESSION_CLASS_NOT_YOURS' });
    expect(await pointer(gym, runId, gym.ada)).toEqual(before);
    expect((await liveRuns(gym)).find((row) => row.by === gym.coach.accountId)?.class_id).toBe(gym.klass);
  });

  test('a finished session cannot be tied', async () => {
    const gym = await newGym('tie-finished');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await client.query(
      `update pilot.session_script_runs set run_state = 'completed', ended_at = now() where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId],
    );
    expect(await refusal(setSessionRunClass(gym.coach, runId, gym.klass))).toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
  });
});

describe('the End Session no-shows tap (ruling 3)', () => {
  test('marks Absent every signed-up athlete with no mark, and nobody else; asked again, nobody', async () => {
    const gym = await newGym('no-shows');
    // Dee and Eve signed up too: Dee checked herself in, Eve did not come.
    for (const [athleteId, name] of [['athlete-dee', 'Dee Park'], ['athlete-eve', 'Eve Stone']]) {
      await client.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
            coach_id, created_at, updated_at)
         values ($1, $2, $3, '2012-01-01', '100', 'active', 'contact', true, $4, now(), now())`,
        [gym.organizationId, athleteId, name, gym.coach.accountId],
      );
      await client.query(
        `insert into pilot.scheduler_registrations
           (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
         values ($1, $2, $3, $4, 'coach', $5, 'registered')`,
        [gym.organizationId, `reg-${athleteId}`, gym.klass, athleteId, gym.coach.accountId],
      );
    }
    await staffMark(gym, 'athlete-dee', 'present', 'self');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    await tap(gym.coach, runId, gym.cy);
    // Ada is here on the session, but her register mark has gone: the tap still skips her.
    await client.query(`delete from pilot.scheduler_attendance where organization_id = $1 and athlete_id = $2`, [gym.organizationId, gym.ada]);

    const shown = await describeRunClass(gym.coach, gym.klass);
    expect(shown).toMatchObject({ no_shows: 2, no_show_ids: [gym.ben, 'athlete-eve'] });
    // Named with athletes who have a mark here or on the register, and one not signed up: still only the no-shows.
    const sent = [...(shown?.no_show_ids ?? []), gym.ada, gym.cy, 'athlete-dee', 'athlete-unknown', gym.ben];
    expect(await markSessionNoShowsAbsent(gym.coach, runId, naming(sent))).toEqual({ marked: [gym.ben, 'athlete-eve'] });
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'absent', method: 'coach_override', by: gym.coach.accountId });
    expect(await register(gym, 'athlete-eve')).toMatchObject({ status: 'absent' });
    expect(await register(gym, 'athlete-dee')).toMatchObject({ status: 'present', method: 'self' });
    expect(await register(gym, gym.ada)).toBeUndefined();
    expect(await register(gym, gym.cy)).toMatchObject({ status: 'present', method: 'walk_in' });
    expect((await registerAudit(gym)).filter((row) => row.details.effect === 'no_show_absent').map((row) => row.entity_id))
      .toEqual([`${gym.klass}:${gym.ben}`, `${gym.klass}:athlete-eve`]);

    expect(await describeRunClass(gym.coach, gym.klass)).toMatchObject({ no_shows: 0, no_show_ids: [] });
    expect(await markSessionNoShowsAbsent(gym.coach, runId, naming(sent))).toEqual({ marked: [] });
    // Each tap is recorded on the run with the names it sent, each once and sorted, and whom it marked.
    const names = [gym.ada, gym.ben, gym.cy, 'athlete-dee', 'athlete-eve', 'athlete-unknown'];
    expect(await noShowTaps(gym, runId)).toEqual([
      { run_id: runId, class_id: gym.klass, action: 'mark_no_shows', request_key: null, athlete_ids: names, marked_athlete_ids: [gym.ben, 'athlete-eve'], marked_at: expect.any(String), page_id: null },
      { run_id: runId, class_id: gym.klass, action: 'mark_no_shows', request_key: null, athlete_ids: names, marked_athlete_ids: [], marked_at: expect.any(String), page_id: null },
    ]);
  });

  test('marks only the athletes the tap names: a no-show the screen did not show is left alone', async () => {
    const gym = await newGym('no-shows-named');
    const { run_id: runId } = await start(gym, gym.coach);
    expect(await describeRunClass(gym.coach, gym.klass)).toMatchObject({ no_show_ids: [gym.ada, gym.ben] });
    expect(await markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben]))).toEqual({ marked: [gym.ben] });
    expect(await register(gym, gym.ada)).toBeUndefined();
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'absent' });
  });

  test('skips waitlisted and cancelled sign-ups, deleted athletes, and anyone seen in another session that day; an admin marks admin_override', async () => {
    const gym = await newGym('no-shows-filters');
    const extra = [['athlete-wait', 'waitlisted'], ['athlete-gone', 'cancelled'], ['athlete-deleted', 'registered'], ['athlete-elsewhere', 'registered']];
    for (const [athleteId, status] of extra) {
      await client.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
            coach_id, created_at, updated_at)
         values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
        [gym.organizationId, athleteId, gym.coach.accountId],
      );
      await client.query(
        `insert into pilot.scheduler_registrations
           (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
         values ($1, $2, $3, $4, 'coach', $5, $6)`,
        [gym.organizationId, `reg-${athleteId}`, gym.klass, athleteId, gym.coach.accountId, status],
      );
    }
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = 'athlete-deleted'`, [gym.organizationId]);
    // Another coach could not tie the class and ran an untied session: they saw this athlete.
    const { run_id: elsewhere } = await start(gym, gym.otherCoach, null);
    await tap(gym.otherCoach, elsewhere, 'athlete-elsewhere');
    const { run_id: runId } = await start(gym, gym.admin);

    expect(await describeRunClass(gym.admin, gym.klass)).toMatchObject({ no_shows: 2, no_show_ids: [gym.ada, gym.ben] });
    const everyone = [gym.ada, gym.ben, gym.cy, ...extra.map(([athleteId]) => athleteId)];
    expect(await markSessionNoShowsAbsent(gym.admin, runId, naming(everyone))).toEqual({ marked: [gym.ada, gym.ben] });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'absent', method: 'admin_override', role: 'organization_admin' });
    for (const athleteId of ['athlete-wait', 'athlete-gone', 'athlete-deleted', 'athlete-elsewhere', gym.cy]) {
      expect(await register(gym, athleteId)).toBeUndefined();
    }
    expect((await registerAudit(gym)).map((row) => row.event_type)).toEqual(['create', 'create']);
  });

  test('refused before the class has started, and the live screen is offered nothing', async () => {
    const gym = await newGym('no-shows-early');
    await addClass(gym.organizationId, 'class-later', gym.coach.accountId, "now() + interval '3 hours'");
    await client.query(
      `insert into pilot.scheduler_registrations
         (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
       values ($1, 'reg-later', 'class-later', $2, 'coach', $3, 'registered')`,
      [gym.organizationId, gym.ada, gym.coach.accountId],
    );
    const later = new Date(Date.now() + 3 * 3600 * 1000);
    // Run late in the evening, "3 hours from now" is tomorrow and cannot be tied; nothing to prove then.
    if (gymDayIso(later) !== gymDayIso(new Date())) return;
    const { run_id: runId } = await start(gym, gym.coach, 'class-later');
    expect(await describeRunClass(gym.coach, 'class-later')).toMatchObject({ no_shows: 0, no_show_ids: [] });
    expect(await refusal(markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ada], 'key-early', 'class-later')))).toMatchObject({ message: 'SESSION_CLASS_NOT_STARTED', status: 409 });
    expect(await register(gym, gym.ada, 'class-later')).toBeUndefined();
  });

  test('refused on an untied session, a cancelled class, and another coach\'s run', async () => {
    const gym = await newGym('no-shows-refuse');
    const { run_id: untied } = await start(gym, gym.otherCoach, null);
    expect(await refusal(markSessionNoShowsAbsent(gym.otherCoach, untied, naming([gym.ben])))).toMatchObject({ message: 'SESSION_RUN_NOT_TIED', status: 409 });
    const { run_id: runId } = await start(gym, gym.coach);
    expect(await refusal(markSessionNoShowsAbsent(gym.otherCoach, runId, naming([gym.ben])))).toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    // Whom the tap would mark reaches only the class's coach or an admin (round 13, reviewer B).
    expect(await describeRunClass(gym.coach, gym.klass)).toMatchObject({ no_shows: 2, no_show_ids: [gym.ada, gym.ben] });
    expect(await describeRunClass(gym.admin, gym.klass)).toMatchObject({ no_shows: 2, no_show_ids: [gym.ada, gym.ben] });
    expect(await describeRunClass(gym.otherCoach, gym.klass)).toMatchObject({ no_shows: 0, no_show_ids: [] });
    await client.query(`update pilot.scheduler_classes set status = 'cancelled' where organization_id = $1 and class_id = $2`, [gym.organizationId, gym.klass]);
    expect(await describeRunClass(gym.coach, gym.klass)).toMatchObject({ no_shows: 0, no_show_ids: [] });
    expect(await describeRunClass(gym.admin, gym.klass)).toMatchObject({ no_shows: 0, no_show_ids: [] });
    expect(await refusal(markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben], 'key-cancelled')))).toMatchObject({ message: 'SESSION_CLASS_CANCELLED', status: 409 });
    expect(await register(gym, gym.ben)).toBeUndefined();
    // A refused tap is not recorded, so its key answers nothing later.
    expect(await noShowTaps(gym, runId)).toEqual([]);
  });
});

describe('today\'s classes a session can be tied to', () => {
  test('a coach sees today\'s classes they run, not cancelled ones, other days or others\' classes; an admin sees all of today\'s', async () => {
    const gym = await newGym('list');
    await addClass(gym.organizationId, 'class-cancelled', gym.coach.accountId, 'now()', 'cancelled');
    await addClass(gym.organizationId, 'class-yesterday', gym.coach.accountId, "now() - interval '2 days'");
    await addClass(gym.organizationId, 'class-other', gym.otherCoach.accountId);
    await start(gym, gym.otherCoach, 'class-other');

    expect((await listTieableClasses(gym.coach)).map((item) => [item.class_id, item.held_by_other_session]))
      .toEqual([[gym.klass, false]]);
    expect((await listTieableClasses(gym.admin)).map((item) => [item.class_id, item.held_by_other_session]).sort())
      .toEqual([['class-other', true], [gym.klass, false]].sort());
    expect((await listTieableClasses(gym.otherCoach)).map((item) => [item.class_id, item.held_by_other_session]))
      .toEqual([['class-other', false]]);
  });

  test('today is the gym\'s day, not UTC\'s: at 11:30 PM Eastern, a 12:30 AM class tomorrow is not today', async () => {
    const gym = await newGym('gym-day');
    const now = new Date('2026-10-15T03:30:00Z'); // 11:30 PM EDT, 14 October
    await addClass(gym.organizationId, 'class-early-today', gym.coach.accountId, "'2026-10-14T04:30:00Z'::timestamptz"); // 12:30 AM, 14 October
    await addClass(gym.organizationId, 'class-tomorrow', gym.coach.accountId, "'2026-10-15T04:30:00Z'::timestamptz"); // 12:30 AM, 15 October
    expect((await listTieableClasses(gym.coach, now)).map((item) => item.class_id)).toEqual(['class-early-today']);
  });
});

// SP-4a of lane W4-5 (OW27-29 A, "Class keeps the plan; Start runs it"; App Overwatch 7215533652 on
// #2189, Q1): each of today's classes carries its plan, resolved to the newest version of the
// lineage it was scheduled with, with its name, whether it is retired and whether it has blocks.
describe('today\'s classes carry their plan, as its newest version', () => {
  /** One version of a plan in the gym (of one lineage unless `lineage` says), with `blocks` blocks. */
  async function addPlan(gym: Gym, scriptId: string, version: number, name: string, blocks: number, lineage = 'scr-lineage') {
    const { organizationId } = gym;
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact') on conflict do nothing`,
      [organizationId],
    );
    await client.query(
      `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, created_by_account_id)
       values ($1, $2, $3, $4, $5, $6)`,
      [organizationId, scriptId, lineage, version, name, gym.coach.accountId],
    );
    for (let order = 1; order <= blocks; order += 1) {
      await client.query(
        `insert into pilot.session_script_blocks
           (organization_id, block_id, script_id, block_order, start_offset_min, end_offset_min, block_label, what_to_say)
         values ($1, $2, $3, $4, $5, $6, 'block', 'cue')`,
        [organizationId, `${scriptId}-b${order}`, scriptId, order, (order - 1) * 10, order * 10],
      );
    }
  }
  const linkPlan = (gym: Gym, scriptId: string) => client.query(
    `update pilot.scheduler_classes set script_id = $3 where organization_id = $1 and class_id = $2`,
    [gym.organizationId, gym.klass, scriptId],
  );
  const planOf = async (by: ActorIdentity) => (await listTieableClasses(by)).find((item) => item.class_id === 'class-today')?.plan;
  const retire = (gym: Gym, scriptId: string, retired: boolean) => setSessionScriptRetired({
    organizationId: gym.organizationId, actorAccountId: gym.coach.accountId, actorRole: gym.coach.role, scriptId, retired,
  });

  test('the response keys are pinned: a class with no plan carries plan null; a plan carries exactly four keys', async () => {
    const gym = await newGym('plan-keys');
    const [plain] = await listTieableClasses(gym.coach);
    expect(Object.keys(plain).sort()).toEqual(['class_id', 'end_at', 'held_by_other_session', 'plan', 'start_at', 'title']);
    expect(plain.plan).toBeNull();

    await addPlan(gym, 'scr-1', 1, 'Footwork night', 2);
    await linkPlan(gym, 'scr-1');
    const [planned] = await listTieableClasses(gym.coach);
    expect(Object.keys(planned).sort()).toEqual(['class_id', 'end_at', 'held_by_other_session', 'plan', 'start_at', 'title']);
    expect(Object.keys(planned.plan ?? {}).sort()).toEqual(['has_blocks', 'name', 'retired', 'script_id']);
    expect(planned.plan).toEqual({ script_id: 'scr-1', name: 'Footwork night', retired: false, has_blocks: true });
  });

  test('a class scheduled with v1 while v2 exists carries v2\'s id and name; another gym\'s higher version of the same lineage id is not it', async () => {
    const gym = await newGym('plan-newest');
    const other = await newGym('plan-other-gym');
    await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
    await addPlan(gym, 'scr-v2', 2, 'Footwork night, revised', 3);
    await addPlan(other, 'scr-v3-elsewhere', 3, 'Another gym\'s plan', 1);
    await linkPlan(gym, 'scr-v1');
    expect(await planOf(gym.coach)).toEqual({ script_id: 'scr-v2', name: 'Footwork night, revised', retired: false, has_blocks: true });
    // An organization admin reads the same plan; the plan never changes which classes are listed.
    expect(await planOf(gym.admin)).toEqual({ script_id: 'scr-v2', name: 'Footwork night, revised', retired: false, has_blocks: true });
    expect((await listTieableClasses(gym.otherCoach)).map((item) => item.class_id)).toEqual([]);
  });

  test('the newest version retired: retired true; brought back: false', async () => {
    const gym = await newGym('plan-retired');
    await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
    await addPlan(gym, 'scr-v2', 2, 'Footwork night, revised', 2);
    await linkPlan(gym, 'scr-v1');
    expect(await retire(gym, 'scr-v2', true)).toMatchObject({ outcome: 'retired' });
    expect(await planOf(gym.coach)).toEqual({ script_id: 'scr-v2', name: 'Footwork night, revised', retired: true, has_blocks: true });
    expect(await retire(gym, 'scr-v2', false)).toMatchObject({ outcome: 'brought_back' });
    expect((await planOf(gym.coach))?.retired).toBe(false);
  });

  test('has_blocks is the newest version\'s: none on v2 is false even when v1 had blocks; blocks on v2 are true when v1 had none', async () => {
    const gym = await newGym('plan-blocks');
    await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
    await addPlan(gym, 'scr-v2', 2, 'Footwork night, revised', 0);
    await linkPlan(gym, 'scr-v1');
    expect(await planOf(gym.coach)).toEqual({ script_id: 'scr-v2', name: 'Footwork night, revised', retired: false, has_blocks: false });

    const later = await newGym('plan-blocks-later');
    await addPlan(later, 'scr-v1', 1, 'Footwork night', 0);
    await addPlan(later, 'scr-v2', 2, 'Footwork night, revised', 1);
    await linkPlan(later, 'scr-v1');
    expect(await planOf(later.coach)).toEqual({ script_id: 'scr-v2', name: 'Footwork night, revised', retired: false, has_blocks: true });
  });

  test('two gyms holding the same plan id: each class reads its own gym\'s plan, name, state and blocks (reviewer N on #2241)', async () => {
    // Content import names a plan by its lineage key (contentImport/lineage.ts), so two gyms can
    // hold the same script_id; each read must stay inside the class's own gym.
    const gym = await newGym('plan-same-id');
    const other = await newGym('plan-same-id-other');
    await addPlan(gym, 'scr-same', 1, 'Footwork night', 0);
    await addPlan(other, 'scr-same', 1, 'Another gym\'s plan', 2);
    await client.query(
      `update pilot.session_scripts set authoring_state = 'retired' where organization_id = $1 and script_id = 'scr-same'`,
      [other.organizationId],
    );
    await linkPlan(gym, 'scr-same');
    await linkPlan(other, 'scr-same');
    expect(await planOf(gym.coach)).toEqual({ script_id: 'scr-same', name: 'Footwork night', retired: false, has_blocks: false });
    expect(await planOf(other.coach)).toEqual({ script_id: 'scr-same', name: 'Another gym\'s plan', retired: true, has_blocks: true });
  });

  // Codex P1 on #2241 (finding 4723993483; App Overwatch 7229515935): the class's plan is resolved
  // when Start is committed, in the start's own transaction, not taken from the list the screen read.
  describe('Start resolves the class\'s plan when it is committed', () => {
    const startPlan = (gym: Gym, by: ActorIdentity, classId = gym.klass) =>
      startClassPlanRun(gym.organizationId, by.accountId, { classId, actorRole: by.role });

    test('the newest version runs, tied to the class, and comes back as resolved', async () => {
      const gym = await newGym('plan-start-newest');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
      await addPlan(gym, 'scr-v2', 2, 'Footwork night, revised', 3);
      await linkPlan(gym, 'scr-v1');
      const { run, classPlan } = await startPlan(gym, gym.coach);
      expect(run).toMatchObject({ script_id: 'scr-v2', script_version: 2, class_id: gym.klass, current_block_id: 'scr-v2-b1' });
      expect(classPlan).toEqual({ script_id: 'scr-v2', name: 'Footwork night, revised', retired: false, has_blocks: true });
    });

    test('retired after the screen read the list: the session starts tied to the class without it', async () => {
      const gym = await newGym('plan-start-retired');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
      await linkPlan(gym, 'scr-v1');
      expect((await planOf(gym.coach))?.retired).toBe(false);
      await retire(gym, 'scr-v1', true);
      const { run, classPlan } = await startPlan(gym, gym.coach);
      expect(run).toMatchObject({ script_id: null, script_version: null, current_block_id: null, class_id: gym.klass });
      expect(classPlan).toEqual({ script_id: 'scr-v1', name: 'Footwork night', retired: true, has_blocks: true });
    });

    test('brought back after the screen read it as retired: it runs', async () => {
      const gym = await newGym('plan-start-back');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
      await linkPlan(gym, 'scr-v1');
      await retire(gym, 'scr-v1', true);
      expect((await planOf(gym.coach))?.retired).toBe(true);
      await retire(gym, 'scr-v1', false);
      const { run, classPlan } = await startPlan(gym, gym.coach);
      expect(run).toMatchObject({ script_id: 'scr-v1', class_id: gym.klass });
      expect(classPlan?.retired).toBe(false);
    });

    test('given its first block in place after the screen read it as empty: it runs from that block', async () => {
      const gym = await newGym('plan-start-blocks');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 0);
      await linkPlan(gym, 'scr-v1');
      expect((await planOf(gym.coach))?.has_blocks).toBe(false);
      await client.query(
        `insert into pilot.session_script_blocks
           (organization_id, block_id, script_id, block_order, start_offset_min, end_offset_min, block_label, what_to_say)
         values ($1, 'scr-v1-late', 'scr-v1', 1, 0, 10, 'block', 'cue')`,
        [gym.organizationId],
      );
      const { run, classPlan } = await startPlan(gym, gym.coach);
      expect(run).toMatchObject({ script_id: 'scr-v1', current_block_id: 'scr-v1-late' });
      expect(classPlan?.has_blocks).toBe(true);
    });

    test('with no blocks: the session starts tied to the class without it', async () => {
      const gym = await newGym('plan-start-empty');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 0);
      await linkPlan(gym, 'scr-v1');
      const { run, classPlan } = await startPlan(gym, gym.coach);
      expect(run).toMatchObject({ script_id: null, class_id: gym.klass });
      expect(classPlan).toEqual({ script_id: 'scr-v1', name: 'Footwork night', retired: false, has_blocks: false });
    });

    test('a class with no plan starts plain, and answers no plan', async () => {
      const gym = await newGym('plan-start-none');
      const { run, classPlan } = await startPlan(gym, gym.coach);
      expect(run).toMatchObject({ script_id: null, class_id: gym.klass });
      expect(classPlan).toBeNull();
    });

    test('two gyms holding the same plan id: each start reads its own gym\'s plan', async () => {
      const gym = await newGym('plan-start-same-id');
      const other = await newGym('plan-start-same-id-other');
      // Different lineages too, so a read that crossed gyms at any step would find the other's.
      await addPlan(gym, 'scr-same', 1, 'Footwork night', 0);
      await addPlan(other, 'scr-same', 1, 'Another gym\'s plan', 2, 'scr-lineage-elsewhere');
      await linkPlan(gym, 'scr-same');
      await linkPlan(other, 'scr-same');
      const mine = await startPlan(gym, gym.coach);
      expect(mine.run.script_id).toBeNull();
      expect(mine.classPlan).toEqual({ script_id: 'scr-same', name: 'Footwork night', retired: false, has_blocks: false });
      const theirs = await startPlan(other, other.coach);
      expect(theirs.run).toMatchObject({ script_id: 'scr-same', current_block_id: 'scr-same-b1' });
      expect(theirs.classPlan).toEqual({ script_id: 'scr-same', name: 'Another gym\'s plan', retired: false, has_blocks: true });
    });

    test('the class rules are the scripted start\'s: another coach\'s class and another gym\'s are refused, nothing written', async () => {
      const gym = await newGym('plan-start-rules');
      const other = await newGym('plan-start-rules-other');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
      await linkPlan(gym, 'scr-v1');
      await expect(startPlan(gym, gym.otherCoach)).rejects.toMatchObject({ message: 'SESSION_CLASS_NOT_YOURS' });
      await expect(startClassPlanRun(other.organizationId, other.coach.accountId, { classId: 'class-elsewhere', actorRole: 'coach' }))
        .rejects.toMatchObject({ message: 'SESSION_CLASS_NOT_FOUND' });
      const { rows } = await client.query(`select 1 from pilot.session_script_runs where organization_id in ($1, $2)`, [gym.organizationId, other.organizationId]);
      expect(rows).toEqual([]);
    });

    test('a retire in progress is waited for, and the session then starts without the plan', async () => {
      const gym = await newGym('plan-start-race');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
      await linkPlan(gym, 'scr-v1');
      const other = new Client({ connectionString: activeConnectionString as string });
      await other.connect();
      try {
        // A retire as setSessionScriptRetired writes it: the current version locked FOR UPDATE, then set.
        await other.query('BEGIN');
        await other.query(`select 1 from pilot.session_scripts where organization_id = $1 and script_id = 'scr-v1' for update`, [gym.organizationId]);
        await other.query(`update pilot.session_scripts set authoring_state = 'retired' where organization_id = $1 and script_id = 'scr-v1'`, [gym.organizationId]);
        const starting = startPlan(gym, gym.coach);
        const early = await Promise.race([starting.then(() => 'answered'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 750))]);
        expect(early).toBe('waiting');
        await other.query('COMMIT');
        const { run, classPlan } = await starting;
        expect(run).toMatchObject({ script_id: null, class_id: gym.klass });
        expect(classPlan?.retired).toBe(true);
      } finally {
        await other.query('ROLLBACK').catch(() => {});
        await other.end();
      }
    });

    test('the plan deleted while the start waited: the session starts without a plan (reviewer P on #2259)', async () => {
      const gym = await newGym('plan-start-deleted');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
      await linkPlan(gym, 'scr-v1');
      const other = new Client({ connectionString: activeConnectionString as string });
      await other.connect();
      try {
        await other.query('BEGIN');
        await other.query(`delete from pilot.session_scripts where organization_id = $1 and script_id = 'scr-v1'`, [gym.organizationId]);
        const starting = startPlan(gym, gym.coach);
        const early = await Promise.race([starting.then(() => 'answered', () => 'answered'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 750))]);
        expect(early).toBe('waiting');
        await other.query('COMMIT');
        const { run, classPlan } = await starting;
        expect(run).toMatchObject({ script_id: null, class_id: gym.klass });
        expect(classPlan).toBeNull();
      } finally {
        await other.query('ROLLBACK').catch(() => {});
        await other.end();
      }
    });

    test('a new version committed while the start waited is refused as superseded, and nothing is written', async () => {
      const gym = await newGym('plan-start-edit-race');
      await addPlan(gym, 'scr-v1', 1, 'Footwork night', 2);
      await linkPlan(gym, 'scr-v1');
      const other = new Client({ connectionString: activeConnectionString as string });
      await other.connect();
      try {
        // An edit of a run plan as sessionScriptAuthoring.ts writes it: the current version locked, the next inserted.
        await other.query('BEGIN');
        await other.query(`select 1 from pilot.session_scripts where organization_id = $1 and script_id = 'scr-v1' for update`, [gym.organizationId]);
        await other.query(
          `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, created_by_account_id)
           values ($1, 'scr-v2', 'scr-lineage', 2, 'Footwork night, revised', $2)`,
          [gym.organizationId, gym.coach.accountId],
        );
        const starting = startPlan(gym, gym.coach);
        const early = await Promise.race([starting.then(() => 'answered', () => 'answered'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 750))]);
        expect(early).toBe('waiting');
        await other.query('COMMIT');
        await expect(starting).rejects.toMatchObject({ message: 'SESSION_SCRIPT_SUPERSEDED', status: 409 });
      } finally {
        await other.query('ROLLBACK').catch(() => {});
        await other.end();
      }
      const { rows } = await client.query(`select 1 from pilot.session_script_runs where organization_id = $1`, [gym.organizationId]);
      expect(rows).toEqual([]);
    });
  });

  test('a plan row deleted clears the class\'s link (on delete set null), and the class carries no plan', async () => {
    const gym = await newGym('plan-deleted');
    await addPlan(gym, 'scr-v1', 1, 'Footwork night', 1);
    await addPlan(gym, 'scr-v2', 2, 'Footwork night, revised', 1);
    await linkPlan(gym, 'scr-v1');
    await client.query(`delete from pilot.session_scripts where organization_id = $1 and script_id = 'scr-v1'`, [gym.organizationId]);
    const { rows } = await client.query(`select script_id from pilot.scheduler_classes where organization_id = $1 and class_id = $2`, [gym.organizationId, gym.klass]);
    expect(rows).toEqual([{ script_id: null }]);
    expect(await planOf(gym.coach)).toBeNull();
  });
});

describe('the history names the class', () => {
  test('a finished tied session carries its class title; an open-gym one carries none', async () => {
    const gym = await newGym('history');
    const { run_id: tied } = await start(gym, gym.coach);
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, tied, { runState: 'completed' });
    const { run_id: open } = await start(gym, gym.coach, null);
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, open, { runState: 'completed' });
    const settled = await listSettledRunsForOrganization(gym.organizationId);
    expect(Object.fromEntries(settled.map((row) => [row.run_id, row.class_title]))).toEqual({ [tied]: 'Youth boxing', [open]: null });
  });
});

// W4 item 7: the live page keeps a save whose answer was lost and sends it again later. Here taps
// and run actions carry no request key because each sets a target state; that holds only if the
// IDENTICAL request made a second time writes nothing: no second mark row, no second audit event, no
// second register write, no state change. Each case makes the request, reads everything it could
// write (gymState), lets the clock move, makes the same request again and reads it all again.
describe('a repeated request changes nothing (W4 item 7 retry queue)', () => {
  test('a here tap sent twice on a tied session: the second is unchanged and writes no mark, audit or register change', async () => {
    const gym = await newGym('repeat-here');
    const { run_id: runId } = await start(gym, gym.coach);

    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    const before = await gymState(gym, runId);
    expect(before.marks.map((row) => row.athlete_id)).toEqual([gym.ada]);
    expect(before.register).toEqual([expect.objectContaining({ athlete_id: gym.ada, status: 'present', checked_in_by_account_id: gym.coach.accountId })]);
    expect(before.audit.map((row) => [row.entity_type, row.event_type])).toEqual([
      ['session_run_athlete', 'create'],
      ['scheduler_attendance', 'create'],
    ]);
    await letTheClockMove();

    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'unchanged' });
    // One mark row, still stamped by the first tap; the register row's status, updated_at and marker
    // as the first tap wrote them; no second audit event of any kind.
    expect(await gymState(gym, runId)).toEqual(before);
  });

  test('a take-back sent twice: the second is unchanged, writes no audit and leaves the register as the first left it', async () => {
    const gym = await newGym('repeat-untap');
    // Ben was Absent on the register, so his tap flips it and his take-back leaves the register Present.
    await staffMark(gym, gym.ben, 'absent');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    await tap(gym.coach, runId, gym.ben);

    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unmarked', register: { effect: 'removed' } });
    expect(await tap(gym.coach, runId, gym.ben, false)).toEqual({ outcome: 'unmarked', register: { effect: 'unchanged' } });
    const before = await gymState(gym, runId);
    expect(await register(gym, gym.ada)).toBeUndefined();
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'present', by: gym.coach.accountId });
    await letTheClockMove();

    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unchanged' });
    expect(await tap(gym.coach, runId, gym.ben, false)).toEqual({ outcome: 'unchanged' });
    // removed_at and removed_by as the first take-back stamped them; no register row brought back or
    // removed; no second audit event.
    expect(await gymState(gym, runId)).toEqual(before);
  });

  test('tying to the same class twice, and untying twice: the second copies and releases nothing and writes no audit', async () => {
    const gym = await newGym('repeat-tie');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await tap(gym.coach, runId, gym.ada);

    expect(await setSessionRunClass(gym.coach, runId, gym.klass)).toEqual({
      class_id: gym.klass,
      copied: [{ athlete_id: gym.ada, effect: 'created' }],
      released: [],
    });
    const tied = await gymState(gym, runId);
    expect(tied.run[0].class_id).toBe(gym.klass);
    await letTheClockMove();
    expect(await setSessionRunClass(gym.coach, runId, gym.klass)).toEqual({ class_id: gym.klass, copied: [], released: [] });
    expect(await gymState(gym, runId)).toEqual(tied);

    expect(await setSessionRunClass(gym.coach, runId, null)).toEqual({ class_id: null, copied: [], released: [gym.ada] });
    const untied = await gymState(gym, runId);
    expect(untied.run[0].class_id).toBeNull();
    await letTheClockMove();
    expect(await setSessionRunClass(gym.coach, runId, null)).toEqual({ class_id: null, copied: [], released: [] });
    expect(await gymState(gym, runId)).toEqual(untied);
  });

  test('the no-shows tap sent twice with its key: the second answers as the first did, and the register and audit stay as the first left them', async () => {
    const gym = await newGym('repeat-no-shows');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);

    expect(await markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben], 'key-repeat'))).toEqual({ marked: [gym.ben] });
    const before = await gymState(gym, runId);
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'absent', by: gym.coach.accountId });
    await letTheClockMove();

    expect(await markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben], 'key-repeat'))).toEqual({ marked: [gym.ben] });
    expect(await gymState(gym, runId)).toEqual(before);
  });

  // OVERWATCH 7160191377 (Codex P2 4693704996): the answer to the first send is lost, and the page
  // resends. The resend acts on the names the first send carried, and applies once.
  test('a resend after a lost answer acts on the first send\'s names, once: a mark taken off since and a later sign-up are left alone', async () => {
    const gym = await newGym('lost-no-shows');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    expect(await describeRunClass(gym.coach, gym.klass)).toMatchObject({ no_show_ids: [gym.ben] });
    // The first send lands; its answer never reaches the page.
    await markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben], 'key-lost'));
    // Meanwhile Ben's Absent is taken off the register, and Cy signs up and does not come.
    await client.query(`delete from pilot.scheduler_attendance where organization_id = $1 and athlete_id = $2`, [gym.organizationId, gym.ben]);
    await client.query(
      `insert into pilot.scheduler_registrations
         (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
       values ($1, 'reg-cy', $2, $3, 'coach', $4, 'registered')`,
      [gym.organizationId, gym.klass, gym.cy, gym.coach.accountId],
    );
    const meanwhile = await gymState(gym, runId);
    await letTheClockMove();

    // Two resends at once answer as the first did and write nothing.
    const resent = await Promise.all([
      markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben], 'key-lost')),
      markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben], 'key-lost')),
    ]);
    expect(resent).toEqual([{ marked: [gym.ben] }, { marked: [gym.ben] }]);
    expect(await gymState(gym, runId)).toEqual(meanwhile);
    expect(await register(gym, gym.ben)).toBeUndefined();
    expect(await register(gym, gym.cy)).toBeUndefined();

    // The same key naming others is refused, and writes nothing.
    expect(await refusal(markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben, gym.cy], 'key-lost'))))
      .toMatchObject({ message: 'SESSION_NO_SHOWS_KEY_REUSED', status: 409 });
    expect(await gymState(gym, runId)).toEqual(meanwhile);

    // A tap that marked nobody is recorded too: resent after Ada lost her mark here, it still marks nobody.
    expect(await markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ada], 'key-none'))).toEqual({ marked: [] });
    await tap(gym.coach, runId, gym.ada, false);
    expect(await describeRunClass(gym.coach, gym.klass)).toMatchObject({ no_show_ids: [gym.ada, gym.ben, gym.cy] });
    expect(await markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ada], 'key-none'))).toEqual({ marked: [] });
    expect(await register(gym, gym.ada)).toBeUndefined();

    // Sent before the session ended, a resend after it still answers; a new tap then is refused.
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' });
    expect(await markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ben], 'key-lost'))).toEqual({ marked: [gym.ben] });
    expect(await refusal(markSessionNoShowsAbsent(gym.coach, runId, naming([gym.cy], 'key-after'))))
      .toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
    // Another coach cannot read a key back: their resend is refused as for any run not theirs.
    expect(await refusal(markSessionNoShowsAbsent(gym.otherCoach, runId, naming([gym.ben], 'key-lost'))))
      .toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    expect(await noShowTaps(gym, runId)).toEqual([
      { run_id: runId, class_id: gym.klass, action: 'mark_no_shows', request_key: 'key-lost', athlete_ids: [gym.ben], marked_athlete_ids: [gym.ben], marked_at: expect.any(String), page_id: null },
      { run_id: runId, class_id: gym.klass, action: 'mark_no_shows', request_key: 'key-none', athlete_ids: [gym.ada], marked_athlete_ids: [], marked_at: expect.any(String), page_id: null },
    ]);
  });

  test('first sends of one key at once: the run\'s lock lets one apply, and the others answer as it did', async () => {
    const gym = await newGym('racing-no-shows');
    const { run_id: runId } = await start(gym, gym.coach);
    const sends = await Promise.all([1, 2, 3].map(() => markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ada, gym.ben], 'key-race'))));
    expect(sends).toEqual([{ marked: [gym.ada, gym.ben] }, { marked: [gym.ada, gym.ben] }, { marked: [gym.ada, gym.ben] }]);
    expect(await noShowTaps(gym, runId)).toHaveLength(1);
    expect((await registerAudit(gym)).map((row) => row.entity_id)).toEqual([`${gym.klass}:${gym.ada}`, `${gym.klass}:${gym.ben}`]);
  });

  // The key is looked up on this run only: a key the same coach sent on an earlier run is not this
  // tap's first send, so it is neither answered from there nor refused as reused.
  test('a key is the run\'s own: the same key on the coach\'s next run is a new tap there', async () => {
    const gym = await newGym('key-per-run');
    const first = await start(gym, gym.coach);
    expect(await markSessionNoShowsAbsent(gym.coach, first.run_id, naming([gym.ben], 'key-shared'))).toEqual({ marked: [gym.ben] });
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, first.run_id, { runState: 'completed' });
    const second = await start(gym, gym.coach);
    expect(await markSessionNoShowsAbsent(gym.coach, second.run_id, naming([gym.ada], 'key-shared'))).toEqual({ marked: [gym.ada] });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'absent', by: gym.coach.accountId });
  });

  // Round 13 of #2178 (reviewer B, OBSERVED; reviewer A, latent): a no-shows tap and a later here
  // tap, both kept while the wifi was down, land in that order. Two tap times worked out from two
  // requests are each off by their request's delay, so they are not compared: an Absent this run's own
  // no-shows tap wrote, untouched since, is never a later register change, and here wins (ruling 1).
  test('a here tap landing after the run\'s own no-shows tap puts the athlete Present, whatever its tap time; a change since still wins', async () => {
    const gym = await newGym('own-no-shows');
    await client.query(
      `insert into pilot.scheduler_registrations
         (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
       values ($1, 'reg-cy', $2, $3, 'coach', $4, 'registered')`,
      [gym.organizationId, gym.klass, gym.cy, gym.coach.accountId],
    );
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    expect(await markSessionNoShowsAbsent(gym.coach, runId, { ...naming([gym.ada, gym.ben, gym.cy], 'key-own'), pageId: 'page-1' }))
      .toEqual({ marked: [gym.ada, gym.ben, gym.cy] });
    // The tap records when it wrote the marks, exactly as written.
    const [tapRecord] = await noShowTaps(gym, runId);
    const { rows: stamps } = await client.query<{ same: boolean }>(
      `select bool_and(updated_at = $3::timestamptz) as same from pilot.scheduler_attendance where organization_id = $1 and class_id = $2`,
      [gym.organizationId, gym.klass, tapRecord.marked_at],
    );
    expect(stamps[0].same).toBe(true);
    await letTheClockMove();

    // Ben's here tap, kept on the same page, reads as made a minute ago, before the no-shows tap
    // landed: on one page it came after the no-shows tap, so it still flips him.
    expect(await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.ben, present: true, tappedAt: minutesAgo(1), pageId: 'page-1' }))
      .toMatchObject({ register: { effect: 'flipped', previous_status: 'absent' } });
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'present' });

    // Ada's Absent was saved again on the register since (still Absent, a new time): that later change wins.
    await client.query(
      `update pilot.scheduler_attendance set note = 'rang home', updated_at = now() where organization_id = $1 and athlete_id = $2`,
      [gym.organizationId, gym.ada],
    );
    expect(await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.ada, present: true, tappedAt: minutesAgo(1), pageId: 'page-1' }))
      .toMatchObject({ register: { effect: 'register_newer', status: 'absent' } });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'absent' });

    // Cy's mark is no longer that Absent (Excused, even at the same time): it is not the tap's.
    await client.query(
      `update pilot.scheduler_attendance set status = 'excused' where organization_id = $1 and athlete_id = $2`,
      [gym.organizationId, gym.cy],
    );
    expect(await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.cy, present: true, tappedAt: minutesAgo(1), pageId: 'page-1' }))
      .toMatchObject({ register: { effect: 'register_newer', status: 'excused' } });
  });

  // #2182 round 12, reviewer A: each tab keeps its own queue, so tap order holds only on one page. A
  // here tap from the coach's other tab or device, made before the no-shows tap's Absent, loses to it
  // (condition 1), as does one sent with no page id.
  test('a here tap from another page, or with no page id, made before the run\'s own no-shows Absent, does not flip it', async () => {
    const gym = await newGym('other-page-no-shows');
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    expect(await markSessionNoShowsAbsent(gym.coach, runId, { ...naming([gym.ada, gym.ben], 'key-page'), pageId: 'page-1' }))
      .toEqual({ marked: [gym.ada, gym.ben] });
    const [tapRecord] = await noShowTaps(gym, runId);
    expect(tapRecord).toMatchObject({ page_id: 'page-1' });
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    expect(await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.ben, present: true, tappedAt: minuteAgo, pageId: 'page-2' }))
      .toMatchObject({ register: { effect: 'register_newer', status: 'absent' } });
    expect(await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.ada, present: true, tappedAt: minuteAgo }))
      .toMatchObject({ register: { effect: 'register_newer', status: 'absent' } });
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'absent' });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'absent' });
  });

  test('another run\'s no-shows Absent is not this run\'s: a here tap made before a change to it does not flip it', async () => {
    const gym = await newGym('other-run-no-shows');
    const first = await start(gym, gym.coach);
    await startedAnHourAgo(gym, first.run_id);
    expect(await markSessionNoShowsAbsent(gym.coach, first.run_id, { ...naming([gym.ben], 'key-first'), pageId: 'page-1' })).toEqual({ marked: [gym.ben] });
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, first.run_id, { runState: 'completed' });
    await letTheClockMove();
    const second = await start(gym, gym.coach);
    await startedAnHourAgo(gym, second.run_id);
    // A tap on the second run made before the first run's Absent was written.
    expect(await setRunAthletePresent({
      actor: gym.coach, runId: second.run_id, athleteId: gym.ben, present: true, tappedAt: new Date(Date.now() - 60 * 60_000 + 1000).toISOString(), pageId: 'page-1',
    })).toMatchObject({ register: { effect: 'register_newer', status: 'absent' } });
  });

  test('an Absent the run\'s no-shows tap did not mark is not the tap\'s, even at the same moment', async () => {
    const gym = await newGym('not-the-taps');
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    expect(await markSessionNoShowsAbsent(gym.coach, runId, { ...naming([gym.ben], 'key-ben'), pageId: 'page-1' })).toEqual({ marked: [gym.ben] });
    const [tapRecord] = await noShowTaps(gym, runId);
    // An Absent for Ada written elsewhere, by chance stamped at the tap's very moment.
    await client.query(
      `insert into pilot.scheduler_attendance
         (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role, checked_in_by_account_id, note, checked_in_at, updated_at)
       values ($1, 'att-ada', $2, $3, 'absent', 'admin_override', 'organization_admin', $4, '', $5::timestamptz, $5::timestamptz)`,
      [gym.organizationId, gym.klass, gym.ada, gym.admin.accountId, tapRecord.marked_at],
    );
    expect(await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.ada, present: true, tappedAt: new Date(Date.now() - 60_000).toISOString(), pageId: 'page-1' }))
      .toMatchObject({ register: { effect: 'register_newer', status: 'absent' } });

    // Round 14, reviewer A: Ben's Absent on another class, by chance at the tap's moment, is not the
    // tap's either, once the run is tied to that class.
    await addClass(gym.organizationId, 'class-two', gym.coach.accountId);
    await client.query(
      `insert into pilot.scheduler_attendance
         (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role, checked_in_by_account_id, note, checked_in_at, updated_at)
       values ($1, 'att-two-ben', 'class-two', $2, 'absent', 'admin_override', 'organization_admin', $3, '', $4::timestamptz, $4::timestamptz)`,
      [gym.organizationId, gym.ben, gym.admin.accountId, tapRecord.marked_at],
    );
    await setSessionRunClass(gym.coach, runId, 'class-two');
    expect(await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.ben, present: true, tappedAt: new Date(Date.now() - 60_000).toISOString(), pageId: 'page-1' }))
      .toMatchObject({ register: { effect: 'register_newer', status: 'absent' } });
    expect(await register(gym, gym.ben, 'class-two')).toMatchObject({ status: 'absent' });
  });

  test('a tap for a class the session is no longer tied to marks nobody: refused, and not recorded', async () => {
    const gym = await newGym('moved-no-shows');
    await addClass(gym.organizationId, 'class-two', gym.coach.accountId);
    await client.query(
      `insert into pilot.scheduler_registrations
         (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
       values ($1, 'reg-two-ben', 'class-two', $2, 'coach', $3, 'registered')`,
      [gym.organizationId, gym.ben, gym.coach.accountId],
    );
    const { run_id: runId } = await start(gym, gym.coach);
    // Shown Ada and Ben for today's class; tied to class two from another device before the tap lands.
    await setSessionRunClass(gym.coach, runId, 'class-two');
    expect(await refusal(markSessionNoShowsAbsent(gym.coach, runId, naming([gym.ada, gym.ben], 'key-moved', gym.klass))))
      .toMatchObject({ message: 'SESSION_NO_SHOWS_CLASS_CHANGED', status: 409 });
    expect(await register(gym, gym.ben, 'class-two')).toBeUndefined();
    expect(await register(gym, gym.ben)).toBeUndefined();
    expect(await noShowTaps(gym, runId)).toEqual([]);
  });
});

// W4 item 7, Overwatch condition 1 on #2158; OD-2026-10-21-004 ruling 1, "Here wins ... a later
// register change still wins". A tap kept in the open page while the wifi was down reaches the server
// late, carrying when it was tapped (setRunAthletePresent tappedAt). On a tied session the register
// treats it as a tap made then: an Absent or Excused set AFTER that time is the later register change
// and wins; one set BEFORE it is overruled as any tap overrules it. A tap without a time is made now,
// as before.
describe('a late here tap carries when it was tapped', () => {
  /** The register row set to `status` by another coach, as last changed at `at`. */
  async function registerSetAt(gym: Gym, athleteId: string, status: 'absent' | 'excused', at: string) {
    await staffMark(gym, athleteId, status);
    await client.query(
      `update pilot.scheduler_attendance set checked_in_at = $4::timestamptz, updated_at = $4::timestamptz
        where organization_id = $1 and class_id = $2 and athlete_id = $3`,
      [gym.organizationId, gym.klass, athleteId, at],
    );
  }

  function lateTap(by: ActorIdentity, runId: string, athleteId: string, tappedAt?: string) {
    return setRunAthletePresent({ actor: by, runId, athleteId, present: true, ...(tappedAt ? { tappedAt } : {}) });
  }

  test('Absent or Excused set on the register after the tap: the late tap answers register_newer and the register stands', async () => {
    const gym = await newGym('late-newer');
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    const now = Date.now();
    const tappedAt = new Date(now - 60_000).toISOString();
    const registerChangedAt = new Date(now - 30_000).toISOString();
    await registerSetAt(gym, gym.ada, 'absent', registerChangedAt);
    await registerSetAt(gym, gym.ben, 'excused', registerChangedAt);
    const ada = await register(gym, gym.ada);
    const ben = await register(gym, gym.ben);

    expect(await lateTap(gym.coach, runId, gym.ada, tappedAt)).toEqual({ outcome: 'marked', register: { effect: 'register_newer', status: 'absent' } });
    expect(await lateTap(gym.coach, runId, gym.ben, tappedAt)).toEqual({ outcome: 'marked', register: { effect: 'register_newer', status: 'excused' } });
    // The register rows exactly as they were: status, marker, updated_at.
    expect(await register(gym, gym.ada)).toEqual(ada);
    expect(await register(gym, gym.ben)).toEqual(ben);
    expect(ada).toMatchObject({ status: 'absent', by: gym.otherCoach.accountId });
    expect(ben).toMatchObject({ status: 'excused', by: gym.otherCoach.accountId });
    // Nothing written on the register, so nothing audited there and no register mark for an untap to undo.
    expect(await registerAudit(gym)).toEqual([]);
    for (const athleteId of [gym.ada, gym.ben]) {
      expect(await pointer(gym, runId, athleteId)).toMatchObject({ removed: false, register_class_id: null, written_at: null });
    }
  });

  test('the same Absent or Excused set before the tap: the late tap flips it to Present', async () => {
    const gym = await newGym('late-older');
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    const now = Date.now();
    const tappedAt = new Date(now - 60_000).toISOString();
    const registerChangedAt = new Date(now - 90_000).toISOString();
    await registerSetAt(gym, gym.ada, 'absent', registerChangedAt);
    await registerSetAt(gym, gym.ben, 'excused', registerChangedAt);

    expect(await lateTap(gym.coach, runId, gym.ada, tappedAt)).toEqual({ outcome: 'marked', register: { effect: 'flipped', previous_status: 'absent' } });
    expect(await lateTap(gym.coach, runId, gym.ben, tappedAt)).toEqual({ outcome: 'marked', register: { effect: 'flipped', previous_status: 'excused' } });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present', method: 'coach_override', by: gym.coach.accountId });
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'present', method: 'coach_override', by: gym.coach.accountId });
    expect((await registerAudit(gym)).map((row) => [row.entity_id, row.details.effect, row.details.previous_status])).toEqual([
      [`${gym.klass}:${gym.ada}`, 'flipped', 'absent'],
      [`${gym.klass}:${gym.ben}`, 'flipped', 'excused'],
    ]);
  });

  test('a tap without a tap time over an Absent or Excused changed after that same moment still flips it, as before', async () => {
    const gym = await newGym('late-none');
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    // The register changed 30 seconds ago, as in the register_newer case; with no tap time the tap is made now.
    const registerChangedAt = new Date(Date.now() - 30_000).toISOString();
    await registerSetAt(gym, gym.ada, 'absent', registerChangedAt);
    await registerSetAt(gym, gym.ben, 'excused', registerChangedAt);

    expect(await lateTap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'flipped', previous_status: 'absent' } });
    expect(await lateTap(gym.coach, runId, gym.ben)).toEqual({ outcome: 'marked', register: { effect: 'flipped', previous_status: 'excused' } });
    expect(await register(gym, gym.ada)).toMatchObject({ status: 'present', by: gym.coach.accountId });
    expect(await register(gym, gym.ben)).toMatchObject({ status: 'present', by: gym.coach.accountId });
  });
});

// A tap or take-back kept in the open page and sent late carries its tap time (W4 item 7; Overwatch
// condition 1 on #2158). The mark records that time (never before the run began), so a class tie
// made after it lands copies it as a tap made then. Two changes to one mark still apply in the order
// they arrive.
describe('a late tap or take-back keeps its tap time on the session mark', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const lateTap = (by: ActorIdentity, runId: string, athleteId: string, present: boolean, tappedAt: string) =>
    setRunAthletePresent({ actor: by, runId, athleteId, present, tappedAt });

  async function markTimes(gym: Gym, runId: string, athleteId: string) {
    const { rows } = await client.query<{ marked_at: string; removed_at: string | null }>(
      `select marked_at, removed_at from pilot.session_run_athletes
        where organization_id = $1 and run_id = $2 and athlete_id = $3`,
      [gym.organizationId, runId, athleteId],
    );
    return rows[0];
  }

  async function markAudit(gym: Gym) {
    const { rows } = await client.query<{ event_type: string; details: Record<string, unknown> }>(
      `select event_type, details from pilot.audit_events
        where organization_id = $1 and entity_type = 'session_run_athlete' order by audit_id`,
      [gym.organizationId],
    );
    return rows;
  }

  test('the mark records the tap time, and the audit row says when it was tapped', async () => {
    const gym = await newGym('late-stamp');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await startedAnHourAgo(gym, runId);
    const tappedAt = ago(60_000);

    expect(await lateTap(gym.coach, runId, gym.ada, true, tappedAt)).toEqual({ outcome: 'marked' });
    expect(new Date((await markTimes(gym, runId, gym.ada)).marked_at).toISOString()).toBe(tappedAt);
    expect((await markAudit(gym)).map((row) => row.details.tapped_at)).toEqual([tappedAt]);
  });

  test('untied when it lands, tied later: an Absent set on the register after the tap stands (register_newer)', async () => {
    const gym = await newGym('late-then-tie');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await startedAnHourAgo(gym, runId);
    await lateTap(gym.coach, runId, gym.ada, true, ago(60_000));
    // Another coach marks Ada Absent 30 seconds ago, after the tap was made, before the tie.
    await staffMark(gym, gym.ada, 'absent');
    await client.query(
      `update pilot.scheduler_attendance set checked_in_at = $3::timestamptz, updated_at = $3::timestamptz
        where organization_id = $1 and athlete_id = $2`,
      [gym.organizationId, gym.ada, ago(30_000)],
    );
    const absent = await register(gym, gym.ada);

    expect(await setSessionRunClass(gym.coach, runId, gym.klass)).toEqual({
      class_id: gym.klass,
      copied: [{ athlete_id: gym.ada, effect: 'register_newer', status: 'absent' }],
      released: [],
    });
    expect(await register(gym, gym.ada)).toEqual(absent);
    expect(await registerAudit(gym)).toEqual([]);
  });

  test('a quick correction applies in the order it arrives, even when its tap time reads earlier than the mark it corrects', async () => {
    // Review of #2165 (N1): each tap time is worked out from its own request, so a slow first
    // request can make a correction sent a second later read as older. The page sends one at a
    // time, in order, so the order of arrival is the order of the taps.
    const gym = await newGym('late-quick-fix');
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    await tap(gym.coach, runId, gym.ada);
    const markedAt = (await markTimes(gym, runId, gym.ada)).marked_at;
    const earlier = new Date(new Date(markedAt).getTime() - 1_000).toISOString();

    expect(await lateTap(gym.coach, runId, gym.ada, false, earlier)).toEqual({ outcome: 'unmarked', register: { effect: 'removed' } });
    expect(await pointer(gym, runId, gym.ada)).toMatchObject({ removed: true });
    expect(await register(gym, gym.ada)).toBeUndefined();

    const removedAt = (await markTimes(gym, runId, gym.ada)).removed_at as string;
    const beforeThat = new Date(new Date(removedAt).getTime() - 1_000).toISOString();
    expect(await lateTap(gym.coach, runId, gym.ada, true, beforeThat)).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    expect(await pointer(gym, runId, gym.ada)).toMatchObject({ removed: false });
  });

  test('a late re-mark records its tap time too, and a take-back never reads earlier than the mark it takes back', async () => {
    const gym = await newGym('late-remark');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await startedAnHourAgo(gym, runId);
    await tap(gym.coach, runId, gym.ada);
    const markedAt = (await markTimes(gym, runId, gym.ada)).marked_at;
    // A take-back whose tap time reads before the mark (a slow first request): removed_at is the mark's time, not earlier.
    await lateTap(gym.coach, runId, gym.ada, false, new Date(new Date(markedAt).getTime() - 5_000).toISOString());
    expect((await markTimes(gym, runId, gym.ada)).removed_at).toEqual(markedAt);

    const retappedAt = ago(10_000);
    expect(await lateTap(gym.coach, runId, gym.ada, true, retappedAt)).toEqual({ outcome: 'marked' });
    expect(new Date((await markTimes(gym, runId, gym.ada)).marked_at).toISOString()).toBe(retappedAt);
    // Tied afterwards: an Absent set on the register after the re-tap stands (condition 1 on the re-mark path).
    await staffMark(gym, gym.ada, 'absent');
    await client.query(
      `update pilot.scheduler_attendance set checked_in_at = $3::timestamptz, updated_at = $3::timestamptz
        where organization_id = $1 and athlete_id = $2`,
      [gym.organizationId, gym.ada, ago(5_000)],
    );
    expect(await setSessionRunClass(gym.coach, runId, gym.klass)).toEqual({
      class_id: gym.klass,
      copied: [{ athlete_id: gym.ada, effect: 'register_newer', status: 'absent' }],
      released: [],
    });
  });

  test('a tap time from before the run began is taken as the run\'s start', async () => {
    const gym = await newGym('late-before-start');
    const { run_id: runId } = await start(gym, gym.coach, null);
    const { rows } = await client.query<{ started_at: string }>(
      `select started_at from pilot.session_script_runs where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId],
    );
    const startedAt = new Date(rows[0].started_at).toISOString();

    expect(await lateTap(gym.coach, runId, gym.ada, true, ago(6 * 60 * 60 * 1000))).toEqual({ outcome: 'marked' });
    const markedAt = new Date((await markTimes(gym, runId, gym.ada)).marked_at).getTime();
    // The run's start, rounded up to a whole millisecond.
    expect(markedAt - new Date(startedAt).getTime()).toBeGreaterThanOrEqual(0);
    expect(markedAt - new Date(startedAt).getTime()).toBeLessThanOrEqual(1);
    // Compared in the database, to the microsecond: never before the run began.
    const order = await client.query<{ ok: boolean }>(
      `select m.marked_at >= r.started_at as ok from pilot.session_run_athletes m
         join pilot.session_script_runs r on r.organization_id = m.organization_id and r.run_id = m.run_id
        where m.organization_id = $1 and m.run_id = $2 and m.athlete_id = $3`,
      [gym.organizationId, runId, gym.ada],
    );
    expect(order.rows[0].ok).toBe(true);
    expect((await markAudit(gym)).map((row) => row.details.tapped_at)).toEqual([new Date(markedAt).toISOString()]);
  });

  test('changes made after the mark still land: a late take-back made after the tap, then a late tap made after that take-back', async () => {
    const gym = await newGym('late-in-order');
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    await lateTap(gym.coach, runId, gym.ada, true, ago(90_000));
    const takenBackAt = ago(60_000);

    expect(await lateTap(gym.coach, runId, gym.ada, false, takenBackAt)).toEqual({ outcome: 'unmarked', register: { effect: 'removed' } });
    expect(new Date((await markTimes(gym, runId, gym.ada)).removed_at as string).toISOString()).toBe(takenBackAt);

    const retappedAt = ago(30_000);
    expect(await lateTap(gym.coach, runId, gym.ada, true, retappedAt)).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    expect(await markTimes(gym, runId, gym.ada)).toMatchObject({ removed_at: null });
    expect((await markAudit(gym)).map((row) => [row.event_type, row.details.present, row.details.tapped_at])).toEqual([
      ['create', true, expect.any(String)],
      ['update', false, takenBackAt],
      ['update', true, retappedAt],
    ]);
  });

  test('without a tap time, a tap after a take-back re-marks and a take-back after a tap removes, exactly as before', async () => {
    const gym = await newGym('late-none-order');
    const { run_id: runId } = await start(gym, gym.coach);
    await startedAnHourAgo(gym, runId);
    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    expect(await tap(gym.coach, runId, gym.ada, false)).toEqual({ outcome: 'unmarked', register: { effect: 'removed' } });
    expect(await tap(gym.coach, runId, gym.ada)).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    expect((await markAudit(gym)).every((row) => !('tapped_at' in row.details))).toBe(true);
  });
});

// OVERWATCH 7170099938 on #2178 (Codex P2 4698738015): a kept run action or tie decides whether its own
// earlier send landed by its request key, recorded on the run's audit event with the action, never by
// the run's state matching what it asked, which another tab or device making the same change also gives.
describe('a kept run action or tie is decided by its own request key', () => {
  const asCoach = (gym: Gym) => ({ organizationId: gym.organizationId, accountId: gym.coach.accountId, role: gym.coach.role });
  const keyed = (gym: Gym, runId: string, key: string, asked: RunActionAsked) => keyedSessionScriptRunAction(asCoach(gym), runId, key, asked);
  const finishing = (runState: 'completed' | 'abandoned', deviationNote?: string): RunActionAsked => ({ action: 'finish', input: { runState, deviationNote } });

  /** The run actions recorded on a run, oldest first. */
  async function runActions(gym: Gym, runId: string) {
    const { rows } = await client.query<{ details: Record<string, unknown> }>(
      `select details from pilot.audit_events
        where organization_id = $1 and entity_type = 'session_script_run' and entity_id = $2 and details->>'action' = 'run_action'
        order by audit_id`,
      [gym.organizationId, runId],
    );
    return rows.map((row) => row.details);
  }

  /** The ties recorded on a run, oldest first. */
  async function ties(gym: Gym, runId: string) {
    const { rows } = await client.query<{ details: Record<string, unknown> }>(
      `select details from pilot.audit_events
        where organization_id = $1 and entity_type = 'session_script_run' and entity_id = $2 and details->>'action' = 'tie_class'
        order by audit_id`,
      [gym.organizationId, runId],
    );
    return rows.map((row) => row.details);
  }

  /** A three-block plan, so a run has blocks to move between. */
  async function withPlan(gym: Gym) {
    // The plan's discipline (boxing, the default) must be one of the gym's.
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact') on conflict do nothing`,
      [gym.organizationId],
    );
    await client.query(
      `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, created_by_account_id)
       values ($1, 'scr-keys', 'scr-keys', 1, 'Plan', $2)`,
      [gym.organizationId, gym.coach.accountId],
    );
    for (const [index, blockId] of ['blk-k1', 'blk-k2', 'blk-k3'].entries()) {
      await client.query(
        `insert into pilot.session_script_blocks
           (organization_id, block_id, script_id, block_order, start_offset_min, end_offset_min, block_label, what_to_say)
         values ($1, $2, 'scr-keys', $3, $4, $5, $6, 'cue')`,
        [gym.organizationId, blockId, index + 1, index * 10, (index + 1) * 10, `block ${index + 1}`],
      );
    }
    return startSessionScriptRun(gym.organizationId, gym.coach.accountId, { scriptId: 'scr-keys', classId: null, actorRole: gym.coach.role });
  }

  test('a run action whose answer is lost: the resend is replayed with the run now and writes nothing, and two resends at once write nothing', async () => {
    const gym = await newGym('keys-lost');
    const { run_id: runId } = await withPlan(gym);

    const first = await keyed(gym, runId, 'key-pause', { action: 'pause' });
    expect(first).toMatchObject({ replayed: false, run: { run_id: runId, is_paused: true } });
    expect(await runActions(gym, runId)).toEqual([{ run_id: runId, action: 'run_action', request_key: 'key-pause', asked: { run_action: 'pause' } }]);
    const landed = await gymState(gym, runId);
    await letTheClockMove();

    const resent = await Promise.all([
      keyed(gym, runId, 'key-pause', { action: 'pause' }),
      keyed(gym, runId, 'key-pause', { action: 'pause' }),
    ]);
    for (const answer of resent) expect(answer).toMatchObject({ replayed: true, run: { run_id: runId, is_paused: true } });
    expect(await gymState(gym, runId)).toEqual(landed);
  });

  test('two first sends of one key at once: one writes and records it, the other waits on the run and is replayed', async () => {
    const gym = await newGym('keys-race');
    const { run_id: runId } = await withPlan(gym);
    const answers = await Promise.all([
      keyed(gym, runId, 'key-move', { action: 'advance', toBlockId: 'blk-k3' }),
      keyed(gym, runId, 'key-move', { action: 'advance', toBlockId: 'blk-k3' }),
    ]);
    expect(answers.map((answer) => answer.replayed).sort()).toEqual([false, true]);
    expect(await runActions(gym, runId)).toHaveLength(1);
  });

  test.each<[string, RunActionAsked, (gym: Gym, runId: string) => Promise<unknown>]>([
    ['advance', { action: 'advance', toBlockId: 'blk-k3' }, (gym, runId) => keyed(gym, runId, 'key-b', { action: 'advance', toBlockId: 'blk-k3' })],
    ['pause', { action: 'pause' }, (gym, runId) => pauseSessionScriptRun(gym.organizationId, gym.coach.accountId, runId)],
    ['show_on_wall', { action: 'show_on_wall', show: true }, (gym, runId) => keyed(gym, runId, 'key-b', { action: 'show_on_wall', show: true })],
    ['finish', finishing('completed'), (gym, runId) => finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' })],
  ])('%s: another tab or device makes the same change first, and the session ends; this send, never landed, is refused, never replayed', async (_action, asked, sameChange) => {
    const gym = await newGym(`keys-same-${asked.action}`);
    const { run_id: runId } = await withPlan(gym);
    await sameChange(gym, runId);
    if (asked.action !== 'finish') await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' });
    const before = await gymState(gym, runId);

    // The run shows what this send asked, but its key was never recorded: refused after the lookup.
    expect(await refusal(keyed(gym, runId, 'key-a', asked))).toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
    expect(await gymState(gym, runId)).toEqual(before);
    expect((await runActions(gym, runId)).map((details) => details.request_key)).not.toContain('key-a');
  });

  test('resume: another device resumes first; this send, landing later on the live run, is its own and recorded; once the session ends a key never sent is refused', async () => {
    const gym = await newGym('keys-same-resume');
    const { run_id: runId } = await withPlan(gym);
    await pauseSessionScriptRun(gym.organizationId, gym.coach.accountId, runId);
    await keyed(gym, runId, 'key-b', { action: 'resume' });
    // This send reaches the live run after the other device's: a no-op on the run, but this key's own.
    expect(await keyed(gym, runId, 'key-a', { action: 'resume' })).toMatchObject({ replayed: false, run: { is_paused: false } });
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' });
    // Its resend after the end is replayed, with no live run to show; a key never sent is refused.
    expect(await keyed(gym, runId, 'key-a', { action: 'resume' })).toEqual({ run: null, replayed: true });
    expect(await refusal(keyed(gym, runId, 'key-c', { action: 'resume' }))).toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
    expect((await runActions(gym, runId)).map((details) => details.request_key)).toEqual(['key-b', 'key-a']);
  });

  test('a finish whose answer is lost: the resend is replayed with the run it settled, coach notes never recorded in the audit', async () => {
    const gym = await newGym('keys-finish');
    const { run_id: runId } = await withPlan(gym);
    const first = await keyed(gym, runId, 'key-end', finishing('abandoned', 'cut short'));
    expect(first).toMatchObject({ replayed: false, run: { run_state: 'abandoned', deviation_note: 'cut short' } });
    const settled = await gymState(gym, runId);
    expect(await keyed(gym, runId, 'key-end', finishing('abandoned', 'cut short'))).toEqual({ run: first.run, replayed: true });
    expect(await gymState(gym, runId)).toEqual(settled);
    expect(await runActions(gym, runId)).toEqual([
      { run_id: runId, action: 'run_action', request_key: 'key-end', asked: { run_action: 'finish', run_state: 'abandoned' } },
    ]);
  });

  test('the same key for another action or target is refused and writes nothing; a key is the run\'s own; another coach gets not-found', async () => {
    const gym = await newGym('keys-reuse');
    const { run_id: runId } = await withPlan(gym);
    await keyed(gym, runId, 'key-1', { action: 'show_on_wall', show: true });
    const before = await gymState(gym, runId);
    for (const asked of [
      { action: 'show_on_wall', show: false },
      { action: 'pause' },
      { action: 'advance', toBlockId: 'blk-k2' },
      finishing('completed'),
    ] as RunActionAsked[]) {
      expect(await refusal(keyed(gym, runId, 'key-1', asked))).toMatchObject({ message: 'SESSION_RUN_KEY_REUSED', status: 409 });
    }
    expect(await gymState(gym, runId)).toEqual(before);
    // Another coach's run, with a key recorded on it, reads as missing.
    const theirs = { organizationId: gym.organizationId, accountId: gym.otherCoach.accountId, role: gym.otherCoach.role };
    expect(await refusal(keyedSessionScriptRunAction(theirs, runId, 'key-1', { action: 'show_on_wall', show: true })))
      .toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    // The same key on the coach's next run is that run's own: written, not replayed.
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' });
    const next = await startSessionScriptRun(gym.organizationId, gym.coach.accountId, { scriptId: 'scr-keys', classId: null, actorRole: gym.coach.role });
    expect(await keyed(gym, next.run_id, 'key-1', { action: 'show_on_wall', show: true })).toMatchObject({ replayed: false, run: { show_on_wall: true } });
  });

  test('a refusal before the action is written records no key: a block of no plan here, or a plain session\'s move', async () => {
    const gym = await newGym('keys-refused');
    const { run_id: runId } = await withPlan(gym);
    expect(await refusal(keyed(gym, runId, 'key-x', { action: 'advance', toBlockId: 'blk-elsewhere' }))).toMatchObject({ status: 422 });
    expect(await runActions(gym, runId)).toEqual([]);
    expect(await keyed(gym, runId, 'key-x', { action: 'advance', toBlockId: 'blk-k2' })).toMatchObject({ replayed: false, run: { current_block_id: 'blk-k2' } });
    const plain = await start(gym, gym.otherCoach, null);
    const theirs = { organizationId: gym.organizationId, accountId: gym.otherCoach.accountId, role: gym.otherCoach.role };
    expect(await refusal(keyedSessionScriptRunAction(theirs, plain.run_id, 'key-y', { action: 'advance', toBlockId: 'blk-k2' })))
      .toMatchObject({ message: 'SESSION_RUN_HAS_NO_SCRIPT', status: 409 });
    expect(await runActions(gym, plain.run_id)).toEqual([]);
  });

  test('a tie whose answer is lost: the resend is replayed with the first answer and writes nothing; the same key for another class is refused', async () => {
    const gym = await newGym('keys-tie');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await tap(gym.coach, runId, gym.ada);

    const answer = { class_id: gym.klass, copied: [{ athlete_id: gym.ada, effect: 'created' }], released: [] };
    expect(await setSessionRunClass(gym.coach, runId, gym.klass, 'key-tie')).toEqual(answer);
    const tied = await gymState(gym, runId);
    await letTheClockMove();
    const resent = await Promise.all([
      setSessionRunClass(gym.coach, runId, gym.klass, 'key-tie'),
      setSessionRunClass(gym.coach, runId, gym.klass, 'key-tie'),
    ]);
    for (const again of resent) expect(again).toEqual({ ...answer, replayed: true, live: true });
    expect(await gymState(gym, runId)).toEqual(tied);
    expect(await refusal(setSessionRunClass(gym.coach, runId, null, 'key-tie'))).toMatchObject({ message: 'SESSION_RUN_KEY_REUSED', status: 409 });
    expect(await gymState(gym, runId)).toEqual(tied);
    expect(await ties(gym, runId)).toEqual([{
      run_id: runId, class_id: gym.klass, previous_class_id: null, action: 'tie_class', request_key: 'key-tie',
      copied: [{ athlete_id: gym.ada, effect: 'created' }], released: [],
    }]);
  });

  test('another tab or device ties the same class first: this send is a no-op on the run but its own, recorded; once the session ends a key never recorded is refused', async () => {
    const gym = await newGym('keys-tie-same');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await setSessionRunClass(gym.coach, runId, gym.klass, 'key-b');
    expect(await setSessionRunClass(gym.coach, runId, gym.klass, 'key-a')).toEqual({ class_id: gym.klass, copied: [], released: [] });
    expect(await setSessionRunClass(gym.coach, runId, gym.klass, 'key-a')).toEqual({ class_id: gym.klass, copied: [], released: [], replayed: true, live: true });

    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' });
    // The run still holds the class asked for, but this key was never recorded: refused after the lookup.
    expect(await refusal(setSessionRunClass(gym.coach, runId, gym.klass, 'key-c'))).toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
    // A key recorded before the end is replayed after it, saying the run is no longer live.
    expect(await setSessionRunClass(gym.coach, runId, gym.klass, 'key-a')).toEqual({ class_id: gym.klass, copied: [], released: [], replayed: true, live: false });
    expect((await ties(gym, runId)).map((details) => details.request_key)).toEqual(['key-b', 'key-a']);
  });

  test('a replayed tie whose class was changed since answers the class the run holds now, without the first send\'s copies', async () => {
    const gym = await newGym('keys-tie-changed');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await tap(gym.coach, runId, gym.ada);
    await setSessionRunClass(gym.coach, runId, gym.klass, 'key-tie');
    // Another device unties it after this tie landed.
    await setSessionRunClass(gym.coach, runId, null, 'key-other');
    const untied = await gymState(gym, runId);
    expect(await setSessionRunClass(gym.coach, runId, gym.klass, 'key-tie')).toEqual({ class_id: null, copied: [], released: [], replayed: true, live: true });
    // Not tied again: the other device's later change stands.
    expect(await gymState(gym, runId)).toEqual(untied);
  });

  test('a tie without a key is as before: a no-op writes nothing, and a tie records its answer with no key', async () => {
    const gym = await newGym('keys-tie-none');
    const { run_id: runId } = await start(gym, gym.coach, null);
    await setSessionRunClass(gym.coach, runId, gym.klass);
    const tied = await gymState(gym, runId);
    await setSessionRunClass(gym.coach, runId, gym.klass);
    expect(await gymState(gym, runId)).toEqual(tied);
    expect(await ties(gym, runId)).toEqual([{
      run_id: runId, class_id: gym.klass, previous_class_id: null, action: 'tie_class', request_key: null, copied: [], released: [],
    }]);
  });
});

// OVERWATCH 7170099938 on #2178, carried to OQ-4's kept here taps: whether a tap's earlier send landed is
// decided by its own request key, recorded on the run with the tap's first answer, never by the mark
// matching the tap, which another tab or device tapping the same athlete would also give.
describe('a kept here tap is decided by its own request key', () => {
  const keyedTap = (by: ActorIdentity, runId: string, athleteId: string, requestKey: string, present = true) =>
    setRunAthletePresent({ actor: by, runId, athleteId, present, requestKey });

  /** The here taps' key records on a run, oldest first. */
  async function hereTaps(gym: Gym, runId: string) {
    const { rows } = await client.query<{ details: Record<string, unknown> }>(
      `select details from pilot.audit_events
        where organization_id = $1 and entity_type = 'session_script_run' and entity_id = $2 and details->>'action' = 'here_tap'
        order by audit_id`,
      [gym.organizationId, runId],
    );
    return rows.map((row) => row.details);
  }

  test('a tap whose answer is lost: the resend is answered with the first answer, replayed, and two resends at once write nothing', async () => {
    const gym = await newGym('tap-key-lost');
    const { run_id: runId } = await start(gym, gym.coach);
    const first = await keyedTap(gym.coach, runId, gym.ada, 'key-ada');
    expect(first).toEqual({ outcome: 'marked', register: { effect: 'created' } });
    const landed = await gymState(gym, runId);
    await letTheClockMove();
    const resent = await Promise.all([keyedTap(gym.coach, runId, gym.ada, 'key-ada'), keyedTap(gym.coach, runId, gym.ada, 'key-ada')]);
    for (const again of resent) expect(again).toEqual({ ...first, replayed: true, live: true });
    expect(await gymState(gym, runId)).toEqual(landed);
    // The record keeps the athlete nested: it is not read as activity on the athlete's own session.
    expect(await hereTaps(gym, runId)).toEqual([{
      run_id: runId, action: 'here_tap', request_key: 'key-ada', asked: { athlete_id: gym.ada, present: true }, answer: first,
    }]);
  });

  test('another tab or device marks the same athlete first: this send, landing later, is its own no-op, recorded and replayed', async () => {
    const gym = await newGym('tap-key-same');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    expect(await keyedTap(gym.coach, runId, gym.ada, 'key-a')).toEqual({ outcome: 'unchanged' });
    expect(await keyedTap(gym.coach, runId, gym.ada, 'key-a')).toEqual({ outcome: 'unchanged', replayed: true, live: true });
    expect((await hereTaps(gym, runId)).map((details) => details.request_key)).toEqual(['key-a']);
  });

  test('another tab or device marks the same athlete and the session ends: a key never recorded is refused, never replayed', async () => {
    const gym = await newGym('tap-key-ended');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' });
    const before = await gymState(gym, runId);
    expect(await refusal(keyedTap(gym.coach, runId, gym.ada, 'key-never'))).toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
    expect(await gymState(gym, runId)).toEqual(before);
  });

  test('a tap that landed before the session ended is replayed after it, saying the run is no longer live', async () => {
    const gym = await newGym('tap-key-after');
    const { run_id: runId } = await start(gym, gym.coach, null);
    expect(await keyedTap(gym.coach, runId, gym.ada, 'key-ada')).toEqual({ outcome: 'marked' });
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' });
    expect(await keyedTap(gym.coach, runId, gym.ada, 'key-ada')).toEqual({ outcome: 'marked', replayed: true, live: false });
  });

  test('the same key for another athlete or the other way is refused and writes nothing; another coach gets not-found', async () => {
    const gym = await newGym('tap-key-reuse');
    const { run_id: runId } = await start(gym, gym.coach);
    await keyedTap(gym.coach, runId, gym.ada, 'key-1');
    const before = await gymState(gym, runId);
    expect(await refusal(keyedTap(gym.coach, runId, gym.ben, 'key-1'))).toMatchObject({ message: 'SESSION_RUN_KEY_REUSED', status: 409 });
    expect(await refusal(keyedTap(gym.coach, runId, gym.ada, 'key-1', false))).toMatchObject({ message: 'SESSION_RUN_KEY_REUSED', status: 409 });
    expect(await gymState(gym, runId)).toEqual(before);
    expect(await refusal(keyedTap(gym.otherCoach, runId, gym.ada, 'key-1'))).toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    // The same key on the coach's next run is that run's own: written there, not replayed.
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, { runState: 'completed' });
    const { run_id: nextRunId } = await start(gym, gym.coach, null);
    expect(await keyedTap(gym.coach, nextRunId, gym.ada, 'key-1')).toEqual({ outcome: 'marked' });
  });

  test('a take-back keyed and resent writes once; a keyless tap is as before and records no key', async () => {
    const gym = await newGym('tap-key-untap');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    const first = await keyedTap(gym.coach, runId, gym.ada, 'key-off', false);
    expect(first).toEqual({ outcome: 'unmarked', register: { effect: 'removed' } });
    const after = await gymState(gym, runId);
    expect(await keyedTap(gym.coach, runId, gym.ada, 'key-off', false)).toEqual({ ...first, replayed: true, live: true });
    expect(await gymState(gym, runId)).toEqual(after);
    expect((await hereTaps(gym, runId)).map((details) => details.request_key)).toEqual(['key-off']);
  });
});

// #2182 round 13, both reviewers: a kept staff note's resend looks its key up before the write locks the
// athlete's mark. A first send of the same key still being written then, whose commit is followed by a
// take-back of the mark from another device, makes the resend's write refuse as not present although the
// note was written. The key is looked up again after that refusal, so the resend reads as landed.
describe('a kept staff note refused as not present is looked up again by its key', () => {
  /** Waits until at least `count` lock requests in this database are waiting. */
  async function waiters(count: number) {
    for (let tries = 0; tries < 200; tries += 1) {
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_locks l join pg_stat_activity a on a.pid = l.pid
          where not l.granted and a.datname = current_database()`,
      );
      if (rows[0].n >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`test bug: ${count} lock waiters never appeared`);
  }

  test('a first send that committed before a take-back is found, and the resend answers as landed', async () => {
    const gym = await newGym('note-key-race');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);

    // The first send, still being written: the mark row locked and the note inserted, not yet committed.
    const first = new Client({ connectionString: activeConnectionString as string });
    await first.connect();
    try {
      await first.query('BEGIN');
      await first.query(
        `select removed_at from pilot.session_run_athletes where organization_id = $1 and run_id = $2 and athlete_id = $3 for update`,
        [gym.organizationId, runId, gym.ada],
      );
      await first.query(
        `insert into pilot.session_staff_notes
           (organization_id, note_id, run_id, athlete_id, author_account_id, author_role, note, request_key)
         values ($1, '00000000-0000-4000-8000-000000000001', $2, $3, $4, 'coach', 'Wrist taped.', 'key-note')`,
        [gym.organizationId, runId, gym.ada, gym.coach.accountId],
      );
      // Another device takes the mark back: it waits on the first send's lock.
      const takeBack = tap(gym.coach, runId, gym.ada, false);
      await waiters(1);
      // The resend: its key lookup misses (not committed yet), then its write waits behind the take-back.
      const resend = createRunStaffNote({ actor: gym.coach, runId, athleteId: gym.ada, note: 'Wrist taped.', requestKey: 'key-note' });
      await waiters(2);
      await first.query('COMMIT');
      expect(await takeBack).toMatchObject({ outcome: 'unmarked' });
      // Refused as not present by its write, then found by its key: the first send's note, replayed.
      expect(await resend).toMatchObject({ note_id: '00000000-0000-4000-8000-000000000001', replayed: true });
    } finally {
      await first.end();
    }
    const { rows } = await client.query(
      `select note_id from pilot.session_staff_notes where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId],
    );
    expect(rows).toEqual([{ note_id: '00000000-0000-4000-8000-000000000001' }]);
  });

  test('a note refused as not present with no note under its key is still refused', async () => {
    const gym = await newGym('note-key-none');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    await tap(gym.coach, runId, gym.ada, false);
    await expect(createRunStaffNote({ actor: gym.coach, runId, athleteId: gym.ada, note: 'Wrist taped.', requestKey: 'key-none' }))
      .rejects.toMatchObject({ code: 'SESSION_STAFF_NOTE_ATHLETE_NOT_PRESENT' });
  });
});

// ---------------------------------------------------------------------------
// WHO THE CLASS SCREEN CHECKS FOR A HOLD OR A RESTRICTION (OPEN-1)
// ---------------------------------------------------------------------------

describe('who a live session checks for a hold or a restriction before a tap', () => {
  const who = async (by: ActorIdentity, runId: string) => (await athletesToCheckInOwnRun(by, runId)).sort();
  const setRegistration = (gym: Gym, athleteId: string, status: string) => client.query(
    `update pilot.scheduler_registrations set status = $3 where organization_id = $1 and athlete_id = $2`,
    [gym.organizationId, athleteId, status],
  );

  test('those signed up, then an athlete who checks in by themselves, then a walk-in marked here', async () => {
    const gym = await newGym('tags-who');
    const { run_id: runId } = await start(gym, gym.coach);
    expect(await who(gym.coach, runId)).toEqual([gym.ada, gym.ben]);
    await setRegistration(gym, gym.ada, 'waitlisted');
    await setRegistration(gym, gym.ben, 'cancelled');
    expect(await who(gym.coach, runId)).toEqual([]);
    await staffMark(gym, gym.ada, 'present', 'self');
    await staffMark(gym, gym.ben, 'absent');
    await tap(gym.coach, runId, gym.cy);
    expect(await who(gym.coach, runId)).toEqual([gym.ada, gym.cy]);
    await tap(gym.coach, runId, gym.cy, false);
    expect(await who(gym.coach, runId)).toEqual([gym.ada]);
  });

  test('a session tied to no class: those marked here only', async () => {
    const gym = await newGym('tags-untied');
    const { run_id: runId } = await start(gym, gym.coach, null);
    expect(await who(gym.coach, runId)).toEqual([]);
    await tap(gym.coach, runId, gym.cy);
    expect(await who(gym.coach, runId)).toEqual([gym.cy]);
  });

  test('a deleted athlete is never in it, marked here or signed up', async () => {
    const gym = await newGym('tags-deleted');
    const { run_id: runId } = await start(gym, gym.coach);
    await tap(gym.coach, runId, gym.ada);
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = any($2::text[])`, [gym.organizationId, [gym.ada, gym.ben]]);
    expect(await who(gym.coach, runId)).toEqual([]);
  });

  // Both gyms use the same class and athlete ids: only the gym tells their rows apart.
  test("another gym's sign-ups and marks never count", async () => {
    const gym = await newGym('tags-gym-a');
    const other = await newGym('tags-gym-b');
    const { run_id: runId } = await start(gym, gym.coach);
    await start(other, other.coach);
    await staffMark(other, other.cy, 'present', 'self');
    await setRegistration(gym, gym.ben, 'cancelled');
    expect(await who(gym.coach, runId)).toEqual([gym.ada]);
  });

  test("another coach, an admin, another gym's coach, a coach whose membership ended and a run that is over are refused, never answered with nobody", async () => {
    const gym = await newGym('tags-refused');
    const other = await newGym('tags-refused-b');
    const { run_id: runId } = await start(gym, gym.coach);
    for (const by of [gym.otherCoach, gym.admin, other.coach, { ...gym.coach, role: 'parent' as const }]) {
      expect(await refusal(athletesToCheckInOwnRun(by, runId))).toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    }
    const setMember = (active: boolean) => client.query(
      `update pilot.organization_memberships set active_flag = $3 where organization_id = $1 and account_id = $2`,
      [gym.organizationId, gym.coach.accountId, active],
    );
    await setMember(false);
    expect(await refusal(athletesToCheckInOwnRun(gym.coach, runId))).toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    await setMember(true);
    await client.query(`update pilot.session_script_runs set run_state = 'completed', ended_at = now() where organization_id = $1 and run_id = $2`, [gym.organizationId, runId]);
    expect(await refusal(athletesToCheckInOwnRun(gym.coach, runId))).toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
  });
});

// ---------------------------------------------------------------------------
// WHO THE COACH'S HOME TAGS (GET /api/pilot/coach/safety-tags)
// ---------------------------------------------------------------------------

describe("the coach's home: who in the gym is on a hold or a restriction", () => {
  const read = async (by: ActorIdentity) => {
    (requirePrincipal as jest.Mock).mockResolvedValue({ ...by, sessionToken: 't' });
    const response = await coachSafetyTagsGET(new NextRequest('http://localhost/api/pilot/coach/safety-tags'));
    const body = await response.json() as Record<string, string[]>;
    return response.status === 200
      ? { held: [...body.held].sort(), restricted: [...body.restricted].sort(), covered: [...body.covered].sort() }
      : response.status;
  };
  const hold = (gym: Gym, athleteId: string) => placeTrainingHold({
    organizationId: gym.organizationId, athleteId, scope: 'contact_only', reasonCategory: 'medical', reasonText: 'Sample reason.',
    athleteExplanation: 'Rest first.', liftConditionText: 'A doctor says so.', placedByAccountId: gym.coach.accountId, placedByRole: 'coach',
  });
  const restrict = (gym: Gym, athleteId: string) => client.query(
    `insert into pilot.medical_restrictions
       (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date, minimum_end_date, note, recorded_by_account_id, recorded_by_role)
     values ($1, gen_random_uuid(), $2, 'ringside_affidavit', 'none', current_date - 5, current_date + 10, 'seeded', $3, 'coach')`,
    [gym.organizationId, athleteId, gym.coach.accountId],
  );
  const ALL = ['athlete-ada', 'athlete-ben', 'athlete-cy'];

  test('an acknowledged notice whose hold is still active keeps its tag; the hold lifted, it is gone', async () => {
    const gym = await newGym('home-ack');
    // Signed up for nothing and marked nowhere: the home draws them all the same.
    const placed = await hold(gym, gym.cy);
    const { rows } = await client.query(`select escalation_id from pilot.safety_escalations where organization_id = $1 and source_id = $2`, [gym.organizationId, placed.hold_id]);
    expect(await acknowledgeEscalation(gym.organizationId, rows[0].escalation_id, gym.admin.accountId)).toMatchObject({ status: 'acknowledged' });
    for (const by of [gym.coach, gym.otherCoach, gym.admin]) expect(await read(by)).toEqual({ held: [gym.cy], restricted: [], covered: ALL });
    await liftTrainingHold(gym.organizationId, placed.hold_id, gym.admin.accountId, 'Cleared.');
    expect(await read(gym.coach)).toEqual({ held: [], restricted: [], covered: ALL });
  });

  test('a deleted athlete whose hold is still active is in no list', async () => {
    const gym = await newGym('home-deleted');
    await hold(gym, gym.ada);
    await restrict(gym, gym.ada);
    expect(await read(gym.coach)).toEqual({ held: [gym.ada], restricted: [gym.ada], covered: ALL });
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [gym.organizationId, gym.ada]);
    const { rows } = await client.query(`select status from pilot.training_holds where organization_id = $1`, [gym.organizationId]);
    expect(rows).toEqual([{ status: 'active' }]);
    expect(await read(gym.coach)).toEqual({ held: [], restricted: [], covered: [gym.ben, gym.cy] });
  });

  // Both gyms use the same athlete ids: only the gym tells their rows apart.
  test("another gym's hold and restriction are not in it; a coach whose membership ended is refused", async () => {
    const gym = await newGym('home-gym-a');
    const other = await newGym('home-gym-b');
    await hold(other, other.ada);
    await restrict(other, other.ben);
    expect(await read(gym.coach)).toEqual({ held: [], restricted: [], covered: ALL });
    expect(await read(other.coach)).toEqual({ held: [other.ada], restricted: [other.ben], covered: ALL });
    expect(await read({ ...other.coach, organizationId: gym.organizationId })).toBe(403);
    await client.query(`update pilot.organization_memberships set active_flag = false where organization_id = $1 and account_id = $2`, [gym.organizationId, gym.coach.accountId]);
    expect(await read(gym.coach)).toBe(403);
  });
});
