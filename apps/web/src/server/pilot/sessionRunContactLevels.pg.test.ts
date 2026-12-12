// Real PostgreSQL-backed suite for SP-14's save (D-SP14; lane SP14, PR SP14-2a): the contact level a
// session reached, and each member marked in it, saved with End session's finish in its one
// transaction (sessionRunAthletes.ts contactLevelsOnFinish, handed to sessionScriptRuns.ts
// finishSessionScriptRunWith and keyedSessionScriptRunAction by the run route).
//
// What needs a real database to prove:
//
// 1. WHAT IS STORED. Each member's level on their mark, the session's on the run; a member left at
//    "Not set" (not sent) stays null. Nothing else is written: not pilot.activity_log, not the
//    register, not any attendance table.
// 2. WHO. Only a member with a standing mark on this run, live, of this gym (one answer for every
//    other case); only the delivering coach's own live run; only an actor still staff here.
// 3. P22 ON THE SESSION'S DAY (the run's start). At a sparring level a restricted member is not
//    saved and is listed with P22's words while the rest save and the run settles; below sparring the
//    level saves with P22's note; at "Not set" nothing, and no note.
// 4. THE REQUEST KEY. The same key with the same levels writes nothing and answers what is stored;
//    with other levels it is refused.
// 5. BEFORE THE MIGRATION. The run settles, and the answer says the levels were not saved.
// 6. LOCKS. A mark taken back while the finish waits for it is not saved, whatever the database's
//    default isolation.
//
// Spins up the same disposable, local-only embedded Postgres the other suites use. It NEVER connects
// to production or staging.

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

// Each transaction on a connection of its own, with a real BEGIN/COMMIT: the locking case below
// needs two transactions that can wait on each other.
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
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
}));

import type { ActorIdentity } from './access';
import type { PilotRole } from './contracts';
import { gymDayOf } from './medicalRestrictions';
import {
  type AskedContactLevels,
  type ContactLevelsAnswer,
  contactLevelsOnFinish,
  latestFinishAnswer,
  PresentNotShownError,
  presentShownOnFinish,
  setRunAthletePresent,
} from './sessionRunAthletes';
import {
  type FinishExtra,
  finishSessionScriptRun,
  finishSessionScriptRunWith,
  keyedSessionScriptRunAction,
  startSessionScriptRun,
} from './sessionScriptRuns';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-session-run-contact-levels-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_sp14_levels';
/** The same schema with SP14-1's two columns dropped (their checks go with them): before the migration. */
const BEFORE_DATABASE_NAME = 'ppbf_test_sp14_levels_before';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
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
  ada: string;
  ben: string;
  cy: string;
}

function actor(organizationId: string, accountId: string, role: PilotRole): ActorIdentity {
  return { organizationId, accountId, role, athleteId: null };
}

/** A fresh gym: two coaches with active memberships, and three athletes (ids repeat across gyms). */
async function newGym(label: string, db: Client = client): Promise<Gym> {
  gymCount += 1;
  const organizationId = `org-sp14-${label}-${gymCount}`;
  const coachId = `coach@${organizationId}`;
  const otherCoachId = `coach2@${organizationId}`;
  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [organizationId],
  );
  for (const accountId of [coachId, otherCoachId]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, 'coach', $2)`, [accountId, organizationId]);
    await db.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
      [accountId, organizationId],
    );
  }
  for (const athleteId of ['athlete-ada', 'athlete-ben', 'athlete-cy']) {
    await db.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [organizationId, athleteId, coachId],
    );
  }
  return {
    organizationId,
    coach: actor(organizationId, coachId, 'coach'),
    otherCoach: actor(organizationId, otherCoachId, 'coach'),
    ada: 'athlete-ada',
    ben: 'athlete-ben',
    cy: 'athlete-cy',
  };
}

/** A plain session, live, delivered by this coach, with these athletes marked present. */
async function liveRunWith(gym: Gym, athleteIds: string[]): Promise<string> {
  const run = await startSessionScriptRun(gym.organizationId, gym.coach.accountId, {});
  for (const athleteId of athleteIds) {
    await setRunAthletePresent({ actor: gym.coach, runId: run.run_id, athleteId, present: true });
  }
  return run.run_id;
}

const FINISH = { runState: 'completed' as const };

function finishWith(gym: Gym, runId: string, levels: AskedContactLevels, by: ActorIdentity = gym.coach) {
  return finishSessionScriptRunWith(gym.organizationId, by.accountId, runId, FINISH, contactLevelsOnFinish(by, levels));
}

function keyedFinish(gym: Gym, runId: string, key: string, levels?: AskedContactLevels) {
  const by = { organizationId: gym.organizationId, accountId: gym.coach.accountId, role: gym.coach.role };
  const asked = { action: 'finish' as const, input: FINISH };
  return levels
    ? keyedSessionScriptRunAction(by, runId, key, asked, contactLevelsOnFinish(gym.coach, levels))
    : keyedSessionScriptRunAction(by, runId, key, asked);
}

const members = (...rows: Array<[string, string]>) => rows.map(([athlete_id, contact_level]) => ({ athlete_id, contact_level }));

/** Each mark's stored level, and the run's, as the database holds them. */
async function stored(gym: Gym, runId: string, db: Client = client) {
  const marks = await db.query<{ athlete_id: string; contact_level: string | null }>(
    `select athlete_id, contact_level from pilot.session_run_athletes
      where organization_id = $1 and run_id = $2 order by athlete_id`,
    [gym.organizationId, runId],
  );
  const run = await db.query<{ run_state: string; contact_level_reached: string | null }>(
    `select run_state, contact_level_reached from pilot.session_script_runs where organization_id = $1 and run_id = $2`,
    [gym.organizationId, runId],
  );
  return { run: run.rows[0], marks: Object.fromEntries(marks.rows.map((row) => [row.athlete_id, row.contact_level])) };
}

/** Everything SP-14 must NOT write, counted for one gym. */
async function elsewhere(gym: Gym) {
  const { rows } = await client.query(
    `select (select count(*)::int from pilot.activity_log where organization_id = $1) as activity_log,
            (select count(*)::int from pilot.scheduler_attendance where organization_id = $1) as scheduler_attendance,
            (select count(*)::int from pilot.attendance where organization_id = $1) as attendance,
            (select count(*)::int from pilot.attendance_reconciled where organization_id = $1) as reconciled,
            (select count(*)::int from pilot.sessions where organization_id = $1) as sessions,
            (select count(*)::int from pilot.athlete_check_ins where organization_id = $1) as check_ins,
            (select count(*)::int from pilot.shadow_events where organization_id = $1) as shadow_events,
            (select count(*)::int from pilot.app_note_events where organization_id = $1) as app_note_events`,
    [gym.organizationId],
  );
  return rows[0];
}

async function levelAudits(gym: Gym) {
  const { rows } = await client.query<{ actor_role: string; details: Record<string, unknown> }>(
    `select actor_role, details from pilot.audit_events
      where organization_id = $1 and entity_type = 'session_script_run' and details->>'action' = 'contact_levels'
      order by audit_id`,
    [gym.organizationId],
  );
  return rows;
}

/** Every audit event of the gym: a resend that writes nothing adds none. */
async function auditCount(gym: Gym) {
  const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from pilot.audit_events where organization_id = $1`, [gym.organizationId]);
  return rows[0].n;
}

/** The record saveContactLevels writes of a save (staff only), as levelAudits returns it. */
function levelRecord(runId: string, record: { state?: string; session: string | null; saved: unknown[]; notSaved?: unknown[] }) {
  return {
    actor_role: 'coach',
    details: {
      run_id: runId,
      action: 'contact_levels',
      state: record.state ?? 'saved',
      contact_level_reached: record.session,
      saved: record.saved,
      not_saved: record.notSaved ?? [],
    },
  };
}

/** What P22 says to a person, which no audit record may carry. */
const P22_TEXT = /USA Boxing|sparring until|physician|on_file|release_needed|minimum_end_date|message/;

const gymDayBefore = (days: number) => gymDayOf(new Date(Date.now() - days * 86_400_000));
const gymDayAfter = (days: number) => gymDayOf(new Date(Date.now() + days * 86_400_000));

/** A USA Boxing restriction on this member, in force from `start` to `end` (no release on file). */
async function restrict(gym: Gym, athleteId: string, start = gymDayBefore(5), end = gymDayAfter(10)) {
  await client.query(
    `insert into pilot.medical_restrictions
       (organization_id, restriction_id, athlete_id, source, loss_of_consciousness,
        start_date, minimum_end_date, note, recorded_by_account_id, recorded_by_role)
     values ($1, gen_random_uuid(), $2, 'ringside_affidavit', 'none', $3::date, $4::date, 'seeded', $5, 'coach')`,
    [gym.organizationId, athleteId, start, end, gym.coach.accountId],
  );
  return end;
}

async function refusal(action: Promise<unknown>): Promise<{ message: string; status?: number }> {
  const error = await action.then(
    () => null,
    (caught: unknown) => caught as { message: string; status?: number },
  );
  if (!error) throw new Error('expected a refusal, and the call succeeded');
  return { message: error.message, status: error.status };
}

const P22_WORDS = /^Not saved: A USA Boxing medical restriction is on file for this member\. No sparring until /;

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
  const applyFullSchema = helper.applyFullSchema as (db: Client, opts?: { infraDir?: string }) => Promise<unknown>;

  const adminClient = new Client({ connectionString: connectionStringFor('postgres') });
  await adminClient.connect();
  for (const name of [DATABASE_NAME, BEFORE_DATABASE_NAME]) await adminClient.query(`drop database if exists ${name}`);
  await adminClient.query(`create database ${DATABASE_NAME}`);
  // The whole schema production runs, the session-run-contact-level migration included.
  const building = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await building.connect();
  await applyFullSchema(building, { infraDir: INFRA_DIR });
  await building.end();
  await adminClient.query(`create database ${BEFORE_DATABASE_NAME} template ${DATABASE_NAME}`);
  await adminClient.end();

  const before = new Client({ connectionString: connectionStringFor(BEFORE_DATABASE_NAME) });
  await before.connect();
  await before.query('alter table pilot.session_script_runs drop column contact_level_reached');
  await before.query('alter table pilot.session_run_athletes drop column contact_level');
  await before.end();

  client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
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

describe('what the finish stores', () => {
  test('each member\'s level on their mark and the session\'s on the run; a member at Not set stays null; nothing else is written', async () => {
    const gym = await newGym('store');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy]);
    const before = await elsewhere(gym);

    const answer = await finishWith(gym, runId, {
      session: 'conditioned',
      // Out of order on purpose: the answer and the record are in athlete id order.
      members: members([gym.ben, 'light_technical'], [gym.ada, 'controlled_sparring']),
    });

    expect(answer.run.run_state).toBe('completed');
    expect(answer.extra).toEqual({
      contact_levels: {
        state: 'saved',
        saved: members([gym.ada, 'controlled_sparring'], [gym.ben, 'light_technical']),
        not_saved: [],
      },
      medical_restriction_notes: [],
    });
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'completed', contact_level_reached: 'conditioned' },
      marks: { [gym.ada]: 'controlled_sparring', [gym.ben]: 'light_technical', [gym.cy]: null },
    });
    // Not attendance, not activity, no shadow mirror, no note showing.
    expect(await elsewhere(gym)).toEqual(before);
    // One staff-only audit record of the save, the athletes nested.
    expect(await levelAudits(gym)).toEqual([
      levelRecord(runId, { session: 'conditioned', saved: members([gym.ada, 'controlled_sparring'], [gym.ben, 'light_technical']) }),
    ]);
  });

  test('the session at Not set writes nothing on the run; with no member sent, nothing on any mark', async () => {
    const gym = await newGym('not-set');
    const runId = await liveRunWith(gym, [gym.ada]);
    const answer = await finishWith(gym, runId, { session: null, members: [] });
    expect(answer.extra).toEqual({ contact_levels: { state: 'saved', saved: [], not_saved: [] }, medical_restriction_notes: [] });
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'completed', contact_level_reached: null },
      marks: { [gym.ada]: null },
    });
    // The save ran and wrote nothing: its record says so.
    expect(await levelAudits(gym)).toEqual([levelRecord(runId, { session: null, saved: [] })]);
  });

  test('on a session tied to a class, the register is left exactly as the taps wrote it', async () => {
    const gym = await newGym('tied');
    await client.query(
      `insert into pilot.scheduler_classes
         (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
       values ($1, 'class-today', 'Youth boxing', now(), now() + interval '1 hour', 'Main floor', 20, $2, $2, 'open')`,
      [gym.organizationId, gym.coach.accountId],
    );
    for (const athleteId of [gym.ada, gym.ben]) {
      await client.query(
        `insert into pilot.scheduler_registrations
           (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
         values ($1, $2, 'class-today', $3, 'coach', $4, 'registered')`,
        [gym.organizationId, `reg-${athleteId}`, athleteId, gym.coach.accountId],
      );
    }
    const run = await startSessionScriptRun(gym.organizationId, gym.coach.accountId, { classId: 'class-today', actorRole: 'coach' });
    for (const athleteId of [gym.ada, gym.ben]) {
      await setRunAthletePresent({ actor: gym.coach, runId: run.run_id, athleteId, present: true });
    }
    const registerRows = async () => (await client.query(
      `select to_jsonb(r) as row from pilot.scheduler_attendance r where organization_id = $1 order by athlete_id`,
      [gym.organizationId],
    )).rows;
    const before = await registerRows();
    expect(before).toHaveLength(2);

    const answer = await finishWith(gym, run.run_id, { session: 'conditioned', members: members([gym.ada, 'conditioned'], [gym.ben, 'none']) });

    expect(answer.extra.contact_levels.saved).toEqual(members([gym.ada, 'conditioned'], [gym.ben, 'none']));
    expect(await registerRows()).toEqual(before);
  });

  test('a finish without levels is untouched: both columns stay null', async () => {
    const gym = await newGym('plain');
    const runId = await liveRunWith(gym, [gym.ada]);
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, FINISH);
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'completed', contact_level_reached: null },
      marks: { [gym.ada]: null },
    });
  });
});

describe('who a level is saved for', () => {
  test('only a member with a standing mark: a mark taken back, never marked, deleted, another gym\'s or unknown is not_marked_present', async () => {
    const gym = await newGym('who');
    const elsewhereGym = await newGym('who-other');
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, 'athlete-zed', 'athlete-zed', '2012-01-01', '100', 'active', 'contact', true, $2, now(), now())`,
      [elsewhereGym.organizationId, elsewhereGym.coach.accountId],
    );
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy]);
    await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.ben, present: false });
    await client.query(
      `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
      [gym.organizationId, gym.cy],
    );

    const answer = await finishWith(gym, runId, {
      session: 'none',
      members: members([gym.ada, 'none'], [gym.ben, 'none'], [gym.cy, 'none'], ['athlete-zed', 'none'], ['no-such-athlete', 'none']),
    });

    expect(answer.extra.contact_levels).toEqual({
      state: 'saved',
      saved: members([gym.ada, 'none']),
      not_saved: [gym.ben, gym.cy, 'athlete-zed', 'no-such-athlete'].sort().map((athlete_id) => ({ athlete_id, reason: 'not_marked_present' })),
    });
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'completed', contact_level_reached: 'none' },
      marks: { [gym.ada]: 'none', [gym.ben]: null, [gym.cy]: null },
    });
  });

  test('another coach\'s run reads as missing, and a settled run is refused: nothing is written either way', async () => {
    const gym = await newGym('owner');
    const runId = await liveRunWith(gym, [gym.ada]);
    const levels = { session: 'open_sparring', members: members([gym.ada, 'open_sparring']) };

    expect(await refusal(finishWith(gym, runId, levels, gym.otherCoach))).toEqual({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'in_progress', contact_level_reached: null },
      marks: { [gym.ada]: null },
    });

    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, FINISH);
    expect(await refusal(finishWith(gym, runId, levels))).toEqual({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'completed', contact_level_reached: null },
      marks: { [gym.ada]: null },
    });
    expect(await levelAudits(gym)).toEqual([]);
  });

  test('a coach no longer staff here: the run settles as before, no level is written and each member is not_permitted', async () => {
    const gym = await newGym('staff');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await client.query(
      `update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2`,
      [gym.coach.accountId, gym.organizationId],
    );

    const answer = await finishWith(gym, runId, { session: 'conditioned', members: members([gym.ada, 'none'], [gym.ben, 'none']) });

    expect(answer.run.run_state).toBe('completed');
    expect(answer.extra).toEqual({
      contact_levels: {
        state: 'not_saved',
        saved: [],
        not_saved: [{ athlete_id: gym.ada, reason: 'not_permitted' }, { athlete_id: gym.ben, reason: 'not_permitted' }],
      },
      medical_restriction_notes: [],
    });
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'completed', contact_level_reached: null },
      marks: { [gym.ada]: null, [gym.ben]: null },
    });
  });
});

describe('P22 on the session\'s day', () => {
  test.each(['controlled_sparring', 'open_sparring'])(
    'a restricted member at %s is not saved, with P22\'s own words; the others save and the run settles',
    async (level) => {
      const gym = await newGym('p22-gated');
      const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
      const end = await restrict(gym, gym.ada);

      const answer = await finishWith(gym, runId, { session: level, members: members([gym.ada, level], [gym.ben, level]) });

      expect(answer.run.run_state).toBe('completed');
      expect(answer.extra.contact_levels.state).toBe('saved');
      expect(answer.extra.contact_levels.saved).toEqual(members([gym.ben, level]));
      expect(answer.extra.contact_levels.not_saved).toEqual([
        { athlete_id: gym.ada, reason: 'MEDICAL_RESTRICTION', message: expect.stringMatching(P22_WORDS) },
      ]);
      expect(answer.extra.contact_levels.not_saved[0].message).toContain(`(${end})`);
      expect(answer.extra.medical_restriction_notes).toEqual([]);
      // The session's own level is the coach's statement about the session: P22 does not gate it.
      expect(await stored(gym, runId)).toEqual({
        run: { run_state: 'completed', contact_level_reached: level },
        marks: { [gym.ada]: null, [gym.ben]: level },
      });
      // The record names each member not saved by reason code only: never P22's words, dates or note.
      const audits = await levelAudits(gym);
      expect(audits).toEqual([
        levelRecord(runId, { session: level, saved: members([gym.ben, level]), notSaved: [{ athlete_id: gym.ada, reason: 'MEDICAL_RESTRICTION' }] }),
      ]);
      expect(JSON.stringify(audits)).not.toMatch(P22_TEXT);
      expect(JSON.stringify(audits)).not.toContain(end);
    },
  );

  test.each(['none', 'light_technical', 'conditioned'])('a restricted member at %s saves, with P22\'s note', async (level) => {
    const gym = await newGym('p22-below');
    const runId = await liveRunWith(gym, [gym.ada]);
    const end = await restrict(gym, gym.ada);

    const answer = await finishWith(gym, runId, { session: null, members: members([gym.ada, level]) });

    expect(answer.extra).toEqual({
      contact_levels: { state: 'saved', saved: members([gym.ada, level]), not_saved: [] },
      medical_restriction_notes: [{
        athlete_id: gym.ada,
        on_file: true,
        minimum_end_date: end,
        release_needed: true,
        message: expect.stringMatching(/^A USA Boxing medical restriction is on file for this member\./),
      }],
    });
    expect((await stored(gym, runId)).marks).toEqual({ [gym.ada]: level });
    // The note goes back to the coach and nowhere else: the record holds the level only.
    const audits = await levelAudits(gym);
    expect(audits).toEqual([levelRecord(runId, { session: null, saved: members([gym.ada, level]) })]);
    expect(JSON.stringify(audits)).not.toMatch(P22_TEXT);
    expect(JSON.stringify(audits)).not.toContain(end);
  });

  test('a restricted member left at Not set gets nothing written and no note', async () => {
    const gym = await newGym('p22-not-set');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await restrict(gym, gym.ada);

    const answer = await finishWith(gym, runId, { session: 'open_sparring', members: members([gym.ben, 'none']) });

    expect(answer.extra).toEqual({
      contact_levels: { state: 'saved', saved: members([gym.ben, 'none']), not_saved: [] },
      medical_restriction_notes: [],
    });
    expect((await stored(gym, runId)).marks).toEqual({ [gym.ada]: null, [gym.ben]: 'none' });
  });

  test('the day checked is the gym day the run started: not today, not delivered_on, not the start\'s UTC date', async () => {
    const gym = await newGym('p22-day');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    const sessionDay = gymDayBefore(3);
    const nextDay = gymDayBefore(2);
    // Started at 10pm in the gym on sessionDay, which in UTC is already nextDay; delivered_on says nextDay too.
    await client.query(
      `update pilot.session_script_runs
          set started_at = ($3::date + time '22:00') at time zone 'America/New_York', delivered_on = $4::date
        where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId, sessionDay, nextDay],
    );
    const { rows } = await client.query<{ utc_day: string }>(
      `select to_char(started_at at time zone 'UTC', 'YYYY-MM-DD') as utc_day from pilot.session_script_runs where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId],
    );
    expect(rows[0].utc_day).toBe(nextDay);
    // ada's restriction starts the day after the session (so it blocks today, delivered_on and the UTC
    // date); ben's covers the session's day.
    await restrict(gym, gym.ada, nextDay, gymDayAfter(10));
    await restrict(gym, gym.ben, gymDayBefore(6), gymDayAfter(10));

    const answer = await finishWith(gym, runId, { session: null, members: members([gym.ada, 'open_sparring'], [gym.ben, 'open_sparring']) });

    expect(answer.extra.contact_levels.saved).toEqual(members([gym.ada, 'open_sparring']));
    expect(answer.extra.contact_levels.not_saved).toEqual([
      { athlete_id: gym.ben, reason: 'MEDICAL_RESTRICTION', message: expect.stringMatching(P22_WORDS) },
    ]);
  });
});

describe('a finish sent with a request key', () => {
  test('the same key with the same levels, in any order, writes nothing and answers what is stored; other levels are refused', async () => {
    const gym = await newGym('key');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await restrict(gym, gym.ada);
    const levels = { session: 'controlled_sparring', members: members([gym.ada, 'controlled_sparring'], [gym.ben, 'conditioned']) };

    const first = await keyedFinish(gym, runId, 'key-1', levels);
    expect(first.replayed).toBe(false);
    expect(first.extra).toEqual({
      contact_levels: {
        state: 'saved',
        saved: members([gym.ben, 'conditioned']),
        not_saved: [{ athlete_id: gym.ada, reason: 'MEDICAL_RESTRICTION', message: expect.stringMatching(P22_WORDS) }],
      },
      medical_restriction_notes: [],
    });
    const after = { stored: await stored(gym, runId), audits: await auditCount(gym) };

    // A resend, the members in another order: the same ask. Nothing is written, the same answer.
    const again = await keyedFinish(gym, runId, 'key-1', { ...levels, members: [...levels.members].reverse() });
    expect(again.replayed).toBe(true);
    expect(again.run?.run_state).toBe('completed');
    expect(again.extra).toEqual(first.extra);
    expect({ stored: await stored(gym, runId), audits: await auditCount(gym) }).toEqual(after);

    // Answered from what this finish recorded and stored, not worked out again: with ada's restriction
    // voided since and ben's level changed under it, ada is still the member P22 held back (P22 has no
    // words for her now), and ben's level reads as stored.
    await client.query(
      `update pilot.medical_restrictions set voided_at = now(), voided_by_account_id = $3, voided_by_role = 'organization_admin', void_reason = 'test'
        where organization_id = $1 and athlete_id = $2`,
      [gym.organizationId, gym.ada, gym.coach.accountId],
    );
    await client.query(
      `update pilot.session_run_athletes set contact_level = 'none' where organization_id = $1 and run_id = $2 and athlete_id = $3`,
      [gym.organizationId, runId, gym.ben],
    );
    const changed = { stored: await stored(gym, runId), audits: await auditCount(gym) };
    const third = await keyedFinish(gym, runId, 'key-1', levels);
    expect(third.replayed).toBe(true);
    expect(third.extra).toEqual({
      contact_levels: {
        state: 'saved',
        saved: members([gym.ben, 'none']),
        not_saved: [{ athlete_id: gym.ada, reason: 'MEDICAL_RESTRICTION' }],
      },
      medical_restriction_notes: [],
    });
    expect({ stored: await stored(gym, runId), audits: await auditCount(gym) }).toEqual(changed);

    for (const other of [
      { ...levels, session: 'open_sparring' },
      { ...levels, members: members([gym.ben, 'none']) },
      undefined,
    ]) {
      expect(await refusal(keyedFinish(gym, runId, 'key-1', other))).toEqual({ message: 'SESSION_RUN_KEY_REUSED', status: 409 });
    }
  });

  test('a key first sent without levels is refused when sent again with them', async () => {
    const gym = await newGym('key-plain');
    const runId = await liveRunWith(gym, [gym.ada]);
    await keyedFinish(gym, runId, 'key-1');
    expect(await refusal(keyedFinish(gym, runId, 'key-1', { session: 'none', members: [] }))).toEqual({
      message: 'SESSION_RUN_KEY_REUSED',
      status: 409,
    });
    expect(await stored(gym, runId)).toEqual({ run: { run_state: 'completed', contact_level_reached: null }, marks: { [gym.ada]: null } });
  });

  test.each([
    ['the session level alone', { session: 'conditioned', members: [] }],
    ['a member', { session: null, members: members(['athlete-ada', 'none']) }],
  ])('a keyed finish with %s by a coach no longer staff here answers not_permitted, and so does its resend', async (_label, levels) => {
    const gym = await newGym('key-staff');
    const runId = await liveRunWith(gym, [gym.ada]);
    await client.query(
      `update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2`,
      [gym.coach.accountId, gym.organizationId],
    );
    const expected = {
      contact_levels: { state: 'not_saved', saved: [], not_saved: levels.members.map(({ athlete_id }) => ({ athlete_id, reason: 'not_permitted' })) },
      medical_restriction_notes: [],
    };
    const first = await keyedFinish(gym, runId, 'key-1', levels);
    expect(first.extra).toEqual(expected);
    const again = await keyedFinish(gym, runId, 'key-1', levels);
    expect(again.replayed).toBe(true);
    expect(again.extra).toEqual(expected);
    expect(await stored(gym, runId)).toEqual({ run: { run_state: 'completed', contact_level_reached: null }, marks: { [gym.ada]: null } });
    expect(await levelAudits(gym)).toEqual([]);
  });

  test('a finish refused as not staff stays refused on a resend after access is back: nothing was saved', async () => {
    const gym = await newGym('key-staff-back');
    const runId = await liveRunWith(gym, [gym.ada]);
    const setActive = (on: boolean) => client.query(
      `update pilot.organization_memberships set active_flag = $3 where account_id = $1 and organization_id = $2`,
      [gym.coach.accountId, gym.organizationId, on],
    );
    const levels = { session: 'conditioned', members: members([gym.ada, 'none']) };
    const expected = {
      contact_levels: { state: 'not_saved', saved: [], not_saved: [{ athlete_id: gym.ada, reason: 'not_permitted' }] },
      medical_restriction_notes: [],
    };
    await setActive(false);
    expect((await keyedFinish(gym, runId, 'key-1', levels)).extra).toEqual(expected);
    await setActive(true);
    const audits = await auditCount(gym);

    const again = await keyedFinish(gym, runId, 'key-1', levels);
    expect(again.replayed).toBe(true);
    expect(again.extra).toEqual(expected);
    expect(await auditCount(gym)).toBe(audits);
    expect(await stored(gym, runId)).toEqual({ run: { run_state: 'completed', contact_level_reached: null }, marks: { [gym.ada]: null } });
  });

  test('a resend after the coach stops being staff here answers not_permitted: no level read back, no P22 words', async () => {
    const gym = await newGym('key-staff-later');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await restrict(gym, gym.ben);
    const levels = { session: 'conditioned', members: members([gym.ada, 'none'], [gym.ben, 'open_sparring']) };
    const first = await keyedFinish(gym, runId, 'key-1', levels);
    expect((first.extra as ContactLevelsAnswer).contact_levels.state).toBe('saved');
    const audits = await auditCount(gym);
    await client.query(
      `update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2`,
      [gym.coach.accountId, gym.organizationId],
    );

    const again = await keyedFinish(gym, runId, 'key-1', levels);
    expect(again.replayed).toBe(true);
    expect(again.extra).toEqual({
      contact_levels: {
        state: 'not_saved',
        saved: [],
        not_saved: [{ athlete_id: gym.ada, reason: 'not_permitted' }, { athlete_id: gym.ben, reason: 'not_permitted' }],
      },
      medical_restriction_notes: [],
    });
    expect(await auditCount(gym)).toBe(audits);
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'completed', contact_level_reached: 'conditioned' },
      marks: { [gym.ada]: 'none', [gym.ben]: null },
    });
  });

  test('a resend after members are deleted leaves them out: no level read back, no P22 words or notes', async () => {
    const gym = await newGym('key-deleted');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy]);
    await restrict(gym, gym.ben);
    await restrict(gym, gym.cy);
    const levels = { session: 'conditioned', members: members([gym.ada, 'none'], [gym.ben, 'open_sparring'], [gym.cy, 'light_technical']) };
    const first = await keyedFinish(gym, runId, 'key-1', levels);
    expect(first.extra).toEqual({
      contact_levels: {
        state: 'saved',
        saved: members([gym.ada, 'none'], [gym.cy, 'light_technical']),
        not_saved: [{ athlete_id: gym.ben, reason: 'MEDICAL_RESTRICTION', message: expect.stringMatching(P22_WORDS) }],
      },
      medical_restriction_notes: [expect.objectContaining({ athlete_id: gym.cy, on_file: true })],
    });
    const after = { stored: await stored(gym, runId), audits: await auditCount(gym) };
    await client.query(
      `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = any($2::text[])`,
      [gym.organizationId, [gym.ben, gym.cy]],
    );

    const again = await keyedFinish(gym, runId, 'key-1', levels);
    expect(again.replayed).toBe(true);
    expect(again.extra).toEqual({
      contact_levels: { state: 'saved', saved: members([gym.ada, 'none']), not_saved: [] },
      medical_restriction_notes: [],
    });
    expect({ stored: await stored(gym, runId), audits: await auditCount(gym) }).toEqual(after);
  });

  test('a keyed finish saves exactly as the plain one does, notes included', async () => {
    const gym = await newGym('key-save');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await restrict(gym, gym.ben);
    const answer = await keyedFinish(gym, runId, 'key-1', { session: 'light_technical', members: members([gym.ada, 'none'], [gym.ben, 'light_technical']) });
    expect(answer.extra).toEqual({
      contact_levels: { state: 'saved', saved: members([gym.ada, 'none'], [gym.ben, 'light_technical']), not_saved: [] },
      medical_restriction_notes: [expect.objectContaining({ athlete_id: gym.ben, on_file: true })],
    });
    expect(await stored(gym, runId)).toEqual({
      run: { run_state: 'completed', contact_level_reached: 'light_technical' },
      marks: { [gym.ada]: 'none', [gym.ben]: 'light_technical' },
    });
  });
});

// FLOOR-1 (27D-F3): a member marked here after the class screen's levels list was read (another
// device) refuses End session, naming them, before anything is written.
describe('who the levels list showed', () => {
  const by = (gym: Gym) => ({ organizationId: gym.organizationId, accountId: gym.coach.accountId, role: gym.coach.role });
  const extraFor = (gym: Gym, shown: string[] | null, levels?: AskedContactLevels): FinishExtra<object> => (levels
    ? contactLevelsOnFinish(gym.coach, levels, shown)
    : presentShownOnFinish(gym.coach, shown ?? []));
  const finishShown = (gym: Gym, runId: string, shown: string[] | null, levels?: AskedContactLevels) =>
    finishSessionScriptRunWith(gym.organizationId, gym.coach.accountId, runId, FINISH, extraFor(gym, shown, levels));
  const keyedShown = (gym: Gym, runId: string, key: string, shown: string[], levels?: AskedContactLevels) =>
    keyedSessionScriptRunAction(by(gym), runId, key, { action: 'finish', input: FINISH }, extraFor(gym, shown, levels));
  async function refusedFor(action: Promise<unknown>) {
    const error = await action.then(() => null, (caught: unknown) => caught);
    if (!(error instanceof PresentNotShownError)) throw new Error(`expected PresentNotShownError, got ${String(error)}`);
    return { message: error.message, status: error.status, athleteIds: [...error.athleteIds] };
  }
  const NOT_SHOWN = (...athleteIds: string[]) => ({ message: 'SESSION_RUN_PRESENT_NOT_SHOWN', status: 409, athleteIds });

  test('with levels: a member marked but not shown refuses the finish and nothing is written; shown at Not set, it settles', async () => {
    const gym = await newGym('shown-levels');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    const levels = { session: 'conditioned', members: members([gym.ada, 'conditioned']) };
    const before = { stored: await stored(gym, runId), audits: await auditCount(gym), elsewhere: await elsewhere(gym) };

    expect(await refusedFor(finishShown(gym, runId, [gym.ada], levels))).toEqual(NOT_SHOWN(gym.ben));
    expect({ stored: await stored(gym, runId), audits: await auditCount(gym), elsewhere: await elsewhere(gym) }).toEqual(before);
    expect(before.stored.run.run_state).toBe('in_progress');

    // The screen read the marks again: ben is shown, left at Not set, and saves as Not set.
    const done = await finishShown(gym, runId, [gym.ada, gym.ben], levels);
    expect(done.run.run_state).toBe('completed');
    expect((done.extra as ContactLevelsAnswer).contact_levels).toEqual({ state: 'saved', saved: members([gym.ada, 'conditioned']), not_saved: [] });
    expect((await stored(gym, runId)).marks).toEqual({ [gym.ada]: 'conditioned', [gym.ben]: null });
  });

  test('without levels: only the check, which writes no level record', async () => {
    const gym = await newGym('shown-plain');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy]);
    const audits = await auditCount(gym);
    expect(await refusedFor(finishShown(gym, runId, [gym.ben]))).toEqual(NOT_SHOWN(gym.ada, gym.cy));
    expect(await auditCount(gym)).toBe(audits);
    expect((await stored(gym, runId)).run.run_state).toBe('in_progress');

    const done = await finishShown(gym, runId, [gym.ada, gym.ben, gym.cy]);
    expect(done.run.run_state).toBe('completed');
    expect(done.extra).toEqual({});
    expect(await levelAudits(gym)).toEqual([]);
  });

  test('not said (no levels_shown): settles as before, whoever is marked', async () => {
    const gym = await newGym('shown-unsaid');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    const done = await finishShown(gym, runId, null, { session: null, members: members([gym.ada, 'none']) });
    expect(done.run.run_state).toBe('completed');
    expect((await stored(gym, runId)).marks).toEqual({ [gym.ada]: 'none', [gym.ben]: null });
  });

  test('a mark taken back, or a deleted athlete, does not refuse the finish', async () => {
    const gym = await newGym('shown-gone');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy]);
    await setRunAthletePresent({ actor: gym.coach, runId, athleteId: gym.ben, present: false });
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [gym.organizationId, gym.cy]);
    expect((await finishShown(gym, runId, [gym.ada])).run.run_state).toBe('completed');
  });

  test('another gym\'s marks of the same ids and run are not read', async () => {
    const gym = await newGym('shown-org');
    const other = await newGym('shown-org-other');
    const runId = await liveRunWith(gym, [gym.ada]);
    await liveRunWith(other, [other.ada, other.ben, other.cy]);
    expect((await finishShown(gym, runId, [gym.ada])).run.run_state).toBe('completed');
  });

  test('an actor no longer staff here is shown nobody and not checked', async () => {
    const gym = await newGym('shown-staff');
    const runId = await liveRunWith(gym, [gym.ada]);
    await client.query(
      `update pilot.organization_memberships set active_flag = false where organization_id = $1 and account_id = $2`,
      [gym.organizationId, gym.coach.accountId],
    );
    expect((await finishShown(gym, runId, [])).run.run_state).toBe('completed');
  });

  test('keyed: a refused finish records no key; the next send settles; a resend of it replays without the check', async () => {
    const gym = await newGym('shown-key');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    const levels = { session: null, members: members([gym.ada, 'light_technical']) };
    const audits = await auditCount(gym);
    expect(await refusedFor(keyedShown(gym, runId, 'shown-1', [gym.ada], levels))).toEqual(NOT_SHOWN(gym.ben));
    expect(await auditCount(gym)).toBe(audits);

    // The same key, now with ben shown (a kept finish is a new save with its own key; this also holds).
    const first = await keyedShown(gym, runId, 'shown-1', [gym.ada, gym.ben], levels);
    expect(first.replayed).toBe(false);
    expect(first.run?.run_state).toBe('completed');
    const after = { stored: await stored(gym, runId), audits: await auditCount(gym) };

    // A resend of the landed key replays whatever it says was shown: the settled run is not checked again.
    const again = await keyedShown(gym, runId, 'shown-1', [], levels);
    expect(again.replayed).toBe(true);
    expect(again.extra).toEqual(first.extra);
    expect({ stored: await stored(gym, runId), audits: await auditCount(gym) }).toEqual(after);

    // Check only, keyed: the key records the same ask as a finish without levels_shown, so an older
    // page's kept finish with this key still replays.
    const plain = await newGym('shown-key-plain');
    const plainRun = await liveRunWith(plain, [plain.ada]);
    expect(await refusedFor(keyedShown(plain, plainRun, 'shown-2', []))).toEqual(NOT_SHOWN(plain.ada));
    const settled = await keyedShown(plain, plainRun, 'shown-2', [plain.ada]);
    expect(settled.replayed).toBe(false);
    expect((await keyedFinish(plain, plainRun, 'shown-2')).replayed).toBe(true);
  });
});

// FLOOR-1 (27D-F5): the finish answer read back after a reload, for the caller's own last session only.
describe('the finish answer after a reload', () => {
  async function appNoteEvents(gym: Gym) {
    const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from pilot.app_note_events where organization_id = $1`, [gym.organizationId]);
    return rows[0].n;
  }

  test('the caller\'s last settled session with levels: what was stored, without P22\'s words read again, nothing written', async () => {
    const gym = await newGym('latest');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await restrict(gym, gym.ada);
    const finished = await finishWith(gym, runId, { session: 'controlled_sparring', members: members([gym.ada, 'controlled_sparring'], [gym.ben, 'conditioned']) });
    const before = { audits: await auditCount(gym), notes: await appNoteEvents(gym), stored: await stored(gym, runId) };

    const latest = await latestFinishAnswer(gym.coach);
    expect(latest).toEqual({
      run_id: runId,
      run_state: 'completed',
      started_at: expect.anything(),
      ended_at: expect.anything(),
      answer: {
        contact_levels: {
          state: 'saved',
          saved: members([gym.ben, 'conditioned']),
          not_saved: [{ athlete_id: gym.ada, reason: 'MEDICAL_RESTRICTION' }],
        },
        medical_restriction_notes: [],
      },
    });
    // The finish said more (P22's words, read when it ran); the reload says only what was stored.
    expect((finished.extra as ContactLevelsAnswer).contact_levels.not_saved[0]).toEqual(expect.objectContaining({ message: expect.stringMatching(P22_WORDS) }));
    expect({ audits: await auditCount(gym), notes: await appNoteEvents(gym), stored: await stored(gym, runId) }).toEqual(before);
  });

  test('a restriction recorded after the finish adds no words and no note the finish did not show', async () => {
    const gym = await newGym('latest-after');
    const runId = await liveRunWith(gym, [gym.ada]);
    await finishWith(gym, runId, { session: null, members: members([gym.ada, 'conditioned']) });
    await restrict(gym, gym.ada, gymDayBefore(1));
    expect((await latestFinishAnswer(gym.coach))?.answer).toEqual({
      contact_levels: { state: 'saved', saved: members([gym.ada, 'conditioned']), not_saved: [] },
      medical_restriction_notes: [],
    });
  });

  test('levels saved, then another session abandoned without levels: nothing (the latest is that one)', async () => {
    const gym = await newGym('latest-abandoned');
    const first = await liveRunWith(gym, [gym.ada]);
    await finishWith(gym, first, { session: null, members: members([gym.ada, 'none']) });
    const second = await liveRunWith(gym, []);
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, second, { runState: 'abandoned' });
    expect(await latestFinishAnswer(gym.coach)).toBeNull();
  });

  test('a newer session started: nothing of the last one', async () => {
    const gym = await newGym('latest-newer');
    const runId = await liveRunWith(gym, [gym.ada]);
    await finishWith(gym, runId, { session: null, members: members([gym.ada, 'none']) });
    await liveRunWith(gym, []);
    expect(await latestFinishAnswer(gym.coach)).toBeNull();
  });

  test('a finish that sent no level (or no session at all): nothing', async () => {
    const gym = await newGym('latest-plain');
    expect(await latestFinishAnswer(gym.coach)).toBeNull();
    const runId = await liveRunWith(gym, [gym.ada]);
    await finishSessionScriptRun(gym.organizationId, gym.coach.accountId, runId, FINISH);
    expect(await latestFinishAnswer(gym.coach)).toBeNull();
  });

  test('another coach of the gym reads nothing of it, and their own last session is theirs', async () => {
    const gym = await newGym('latest-other');
    const runId = await liveRunWith(gym, [gym.ada]);
    await finishWith(gym, runId, { session: null, members: members([gym.ada, 'none']) });
    expect(await latestFinishAnswer(gym.otherCoach)).toBeNull();
    expect((await latestFinishAnswer(gym.coach))?.run_id).toBe(runId);
  });

  test('another gym\'s sessions are never read, whatever their ids', async () => {
    const gym = await newGym('latest-org');
    const other = await newGym('latest-org-other');
    const otherRun = await liveRunWith(other, [other.ada]);
    await finishWith(other, otherRun, { session: null, members: members([other.ada, 'open_sparring']) });
    expect(await latestFinishAnswer(gym.coach)).toBeNull();
    // The same account id acting in this gym reads this gym only.
    expect(await latestFinishAnswer({ ...other.coach, organizationId: gym.organizationId })).toBeNull();
  });

  test('an actor no longer staff here reads nothing', async () => {
    const gym = await newGym('latest-staff');
    const runId = await liveRunWith(gym, [gym.ada]);
    await finishWith(gym, runId, { session: null, members: members([gym.ada, 'none']) });
    await client.query(
      `update pilot.organization_memberships set active_flag = false where organization_id = $1 and account_id = $2`,
      [gym.organizationId, gym.coach.accountId],
    );
    expect(await latestFinishAnswer(gym.coach)).toBeNull();
  });

  test('a member deleted since is left out, their level and P22\'s words with them', async () => {
    const gym = await newGym('latest-deleted');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await restrict(gym, gym.ada);
    await finishWith(gym, runId, { session: null, members: members([gym.ada, 'open_sparring'], [gym.ben, 'none']) });
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [gym.organizationId, gym.ada]);
    expect((await latestFinishAnswer(gym.coach))?.answer.contact_levels).toEqual({ state: 'saved', saved: members([gym.ben, 'none']), not_saved: [] });
  });
});

describe('before the migration is applied', () => {
  test('the run settles, nothing is saved and the answer says so; a resend answers the same', async () => {
    const before = new Client({ connectionString: connectionStringFor(BEFORE_DATABASE_NAME) });
    await before.connect();
    const saved = { activeClient, activeConnectionString };
    activeClient = before;
    activeConnectionString = connectionStringFor(BEFORE_DATABASE_NAME);
    try {
      const gym = await newGym('before', before);
      const runId = await liveRunWith(gym, [gym.ada]);
      const levels = { session: 'conditioned', members: members([gym.ada, 'conditioned'], [gym.ben, 'none']) };

      const first = await keyedFinish(gym, runId, 'key-1', levels);
      const expected = {
        contact_levels: {
          state: 'not_saved',
          saved: [],
          not_saved: [{ athlete_id: gym.ada, reason: 'not_available' }, { athlete_id: gym.ben, reason: 'not_marked_present' }],
        },
        medical_restriction_notes: [],
      };
      expect(first.extra).toEqual(expected);
      expect(first.run?.run_state).toBe('completed');
      const run = await before.query(`select run_state from pilot.session_script_runs where organization_id = $1 and run_id = $2`, [gym.organizationId, runId]);
      expect(run.rows[0].run_state).toBe('completed');

      const again = await keyedFinish(gym, runId, 'key-1', levels);
      expect(again.replayed).toBe(true);
      expect(again.extra).toEqual(expected);

      // The session at Not set: the member's write alone meets the missing column, and the run still settles.
      const memberOnly = await liveRunWith(gym, [gym.ada]);
      const plain = await finishWith(gym, memberOnly, { session: null, members: members([gym.ada, 'conditioned']) });
      expect(plain.run.run_state).toBe('completed');
      expect(plain.extra).toEqual({
        contact_levels: { state: 'not_saved', saved: [], not_saved: [{ athlete_id: gym.ada, reason: 'not_available' }] },
        medical_restriction_notes: [],
      });
      // Each record says nothing was saved.
      const records = await before.query<{ details: Record<string, unknown> }>(
        `select details from pilot.audit_events
          where organization_id = $1 and details->>'action' = 'contact_levels' order by audit_id`,
        [gym.organizationId],
      );
      expect(records.rows.map((row) => row.details)).toEqual([
        { run_id: runId, action: 'contact_levels', state: 'not_saved', contact_level_reached: null, saved: [], not_saved: expected.contact_levels.not_saved },
        { run_id: memberOnly, action: 'contact_levels', state: 'not_saved', contact_level_reached: null, saved: [], not_saved: [{ athlete_id: gym.ada, reason: 'not_available' }] },
      ]);
    } finally {
      activeClient = saved.activeClient;
      activeConnectionString = saved.activeConnectionString;
      await before.end();
    }
  });
});

/** Polls until a backend of the test database waits on a lock (10s at most); whether one did. */
async function untilOneWaits(): Promise<boolean> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'`,
      [DATABASE_NAME],
    );
    if (rows[0].n > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

describe('locks', () => {
  // LOCK ORDER (sessionStaffNotes.ts lockStaffMembership): the actor's account and membership before
  // the run. A login being turned off holds the account row; the finish must wait for it holding
  // nothing of the run's, or a tap that holds the account and waits on the run would close a cycle.
  test.each([
    ['plain', 'account'],
    ['plain', 'membership'],
    ['keyed', 'account'],
    ['keyed', 'membership'],
  ])('a %s finish with levels waits on the actor\'s %s holding nothing of the run\'s', async (path, held) => {
    const gym = await newGym(`order-${path}-${held}`);
    const runId = await liveRunWith(gym, [gym.ada]);
    const holder = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
    const probe = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
    await holder.connect();
    await probe.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        held === 'account'
          ? 'select 1 from pilot.accounts where account_id = $1 for update'
          : 'select 1 from pilot.organization_memberships where account_id = $1 and organization_id = $2 for update',
        held === 'account' ? [gym.coach.accountId] : [gym.coach.accountId, gym.organizationId],
      );
      const levels = { session: 'none', members: members([gym.ada, 'none']) };
      const finishing = path === 'plain' ? finishWith(gym, runId, levels) : keyedFinish(gym, runId, 'key-1', levels);
      expect(await untilOneWaits()).toBe(true);
      // While it waits there, the run's row is free.
      await probe.query('BEGIN');
      const run = await probe.query(
        'select 1 from pilot.session_script_runs where organization_id = $1 and run_id = $2 for update nowait',
        [gym.organizationId, runId],
      );
      expect(run.rowCount).toBe(1);
      await probe.query('ROLLBACK');
      await holder.query('COMMIT');
      expect(((await finishing).extra as ContactLevelsAnswer | undefined)?.contact_levels).toEqual({ state: 'saved', saved: members([gym.ada, 'none']), not_saved: [] });
    } finally {
      await probe.query('ROLLBACK').catch(() => {});
      await holder.query('ROLLBACK').catch(() => {});
      await probe.end();
      await holder.end();
    }
  });

  test('a mark taken back while the finish waits for it is not saved', async () => {
    const gym = await newGym('lock');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    const holder = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `update pilot.session_run_athletes set removed_at = now(), removed_by_account_id = $3
          where organization_id = $1 and run_id = $2 and athlete_id = 'athlete-ada'`,
        [gym.organizationId, runId, gym.coach.accountId],
      );
      const finishing = finishWith(gym, runId, { session: null, members: members([gym.ada, 'none'], [gym.ben, 'none']) });
      // The finish is waiting on that mark's row, not already answered.
      expect(await untilOneWaits()).toBe(true);
      await holder.query('COMMIT');

      const answer = await finishing;
      expect(answer.extra.contact_levels).toEqual({
        state: 'saved',
        saved: members([gym.ben, 'none']),
        not_saved: [{ athlete_id: gym.ada, reason: 'not_marked_present' }],
      });
      expect((await stored(gym, runId)).marks).toEqual({ [gym.ada]: null, [gym.ben]: 'none' });
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      await holder.end();
    }
  });

  // FLOOR-1 (27D-F3): a mark on another device holds the run's row, as setRunAthletePresent does; the
  // finish waits on it, then sees the mark and is refused, never settling without it.
  test('a mark committed while the finish waits on the run refuses that finish, naming them', async () => {
    const gym = await newGym('lock-shown');
    const runId = await liveRunWith(gym, [gym.ada]);
    const holder = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`select 1 from pilot.session_script_runs where organization_id = $1 and run_id = $2 for update`, [gym.organizationId, runId]);
      await holder.query(
        `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role, marked_at)
         values ($1, $2, $3, $4, 'coach', now())`,
        [gym.organizationId, runId, gym.cy, gym.coach.accountId],
      );
      const finishing = finishSessionScriptRunWith(gym.organizationId, gym.coach.accountId, runId, FINISH, presentShownOnFinish(gym.coach, [gym.ada]))
        .then(() => null, (caught: unknown) => caught);
      expect(await untilOneWaits()).toBe(true);
      await holder.query('COMMIT');
      const error = await finishing;
      expect(error).toBeInstanceOf(PresentNotShownError);
      expect((error as PresentNotShownError).athleteIds).toEqual([gym.cy]);
      expect((await stored(gym, runId)).run.run_state).toBe('in_progress');
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      await holder.end();
    }
  });

  test.each(['plain', 'keyed'])('a %s finish reads that mark as it now stands where the database\'s default isolation is repeatable read', async (path) => {
    // The finish sets READ COMMITTED itself. Under a repeatable-read default it would refuse the whole
    // finish (could not serialize) rather than read the mark taken back while it waited.
    const gym = await newGym(`lock-rr-${path}`);
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await client.query(`alter database ${DATABASE_NAME} set default_transaction_isolation = 'repeatable read'`);
    const holder = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `update pilot.session_run_athletes set removed_at = now(), removed_by_account_id = $3
          where organization_id = $1 and run_id = $2 and athlete_id = 'athlete-ada'`,
        [gym.organizationId, runId, gym.coach.accountId],
      );
      const levels = { session: 'conditioned', members: members([gym.ada, 'none'], [gym.ben, 'none']) };
      const finishing = path === 'plain' ? finishWith(gym, runId, levels) : keyedFinish(gym, runId, 'key-1', levels);
      expect(await untilOneWaits()).toBe(true);
      await holder.query('COMMIT');

      const answer = await finishing;
      expect(answer.run?.run_state).toBe('completed');
      expect((answer.extra as ContactLevelsAnswer | undefined)?.contact_levels).toEqual({
        state: 'saved',
        saved: members([gym.ben, 'none']),
        not_saved: [{ athlete_id: gym.ada, reason: 'not_marked_present' }],
      });
      expect(await stored(gym, runId)).toEqual({
        run: { run_state: 'completed', contact_level_reached: 'conditioned' },
        marks: { [gym.ada]: null, [gym.ben]: 'none' },
      });
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      await holder.end();
      await client.query(`alter database ${DATABASE_NAME} reset default_transaction_isolation`);
    }
  });
});
