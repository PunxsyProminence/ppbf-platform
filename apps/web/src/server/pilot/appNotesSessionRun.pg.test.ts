// Real PostgreSQL-backed suite for SP-14's notes (D-SP14; lane SP14, PR SP14-2b): the P14 notes on
// End session's finish, for each member whose level saved at a sparring level with no sparring segment
// on the session's day (appNotes.ts sessionRunNotes, called by the run route after the finish commits).
// The run route runs as written; only the session (requirePrincipal) and the pool (db.ts, pointed at
// the embedded server) are stand-ins.
//
// What needs a real database to prove:
//
// 1. WHO. A member saved at controlled_sparring or open_sparring with no segment that day has the
//    five notes evaluated and the shown ones recorded under the run (source session_run, the run id);
//    the pairing note is listed as not recorded. None for a member with a segment that day (its own
//    session_date, or the linked activity's day), below sparring, at Not set, or not saved by P22.
// 2. THE DAY. The session's gym day (its start's), not the start's UTC date or delivered_on.
// 3. PK-01. Full, then a badge at a later session the same week.
// 4. THE RESEND. A resend of a keyed finish answers the same notes, the same showings, and records
//    nothing.
// 5. NEVER BLOCKING. A notes read that fails leaves the run settled and the levels saved; the answer
//    says the notes could not be checked (null), or lists the note it could not check.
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

import { NextRequest } from 'next/server';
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

// Each transaction on a connection of its own, with a real BEGIN/COMMIT, as the pool gives them.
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

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { PATCH } from '../../../app/api/pilot/session-scripts/runs/[runId]/route';
import { sessionRunNotes } from './appNotes';
import { recordPhysical } from './athletePhysicals';
import { requirePrincipal } from './http';
import { gymDayOf } from './medicalRestrictions';
import { setRunAthletePresent } from './sessionRunAthletes';
import { startSessionScriptRun } from './sessionScriptRuns';

jest.setTimeout(240_000);

const mockPrincipal = requirePrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-app-notes-session-run-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_sp14_notes';
/** The same schema without pilot.sparring_exposure: the segment read fails. */
const NO_SEGMENTS_DATABASE_NAME = 'ppbf_test_sp14_notes_no_segments';
/** The same schema without pilot.athlete_physicals: one input of the notes cannot be read. */
const NO_PHYSICALS_DATABASE_NAME = 'ppbf_test_sp14_notes_no_physicals';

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
  coachId: string;
  ada: string;
  ben: string;
  cy: string;
}

/**
 * A fresh gym: a coach with an active membership, and three athletes born in 2012 with no physical
 * and no USA Boxing membership on file, so two of the five notes show for each (no current physical;
 * not covered by USA Boxing insurance) and none of the age-bound ones. Ids repeat across gyms.
 */
async function newGym(label: string, db: Client = client): Promise<Gym> {
  gymCount += 1;
  const organizationId = `org-sp14n-${label}-${gymCount}`;
  const coachId = `coach-${organizationId}`;
  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [organizationId],
  );
  await db.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, 'coach', $2)`, [coachId, organizationId]);
  await db.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
    [coachId, organizationId],
  );
  for (const athleteId of ['athlete-ada', 'athlete-ben', 'athlete-cy']) {
    await db.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [organizationId, athleteId, coachId],
    );
  }
  return { organizationId, coachId, ada: 'athlete-ada', ben: 'athlete-ben', cy: 'athlete-cy' };
}

const coachActor = (gym: Gym) => ({ organizationId: gym.organizationId, accountId: gym.coachId, role: 'coach' as const, athleteId: null });

/** A plain session, live, delivered by this coach, with these athletes marked present. */
async function liveRunWith(gym: Gym, athleteIds: string[]): Promise<string> {
  const run = await startSessionScriptRun(gym.organizationId, gym.coachId, {});
  for (const athleteId of athleteIds) {
    await setRunAthletePresent({ actor: coachActor(gym), runId: run.run_id, athleteId, present: true });
  }
  return run.run_id;
}

/** The session's gym day: its start's, as P22 and the notes read it. */
async function runDay(gym: Gym, runId: string): Promise<string> {
  const { rows } = await client.query<{ started_at: Date }>(
    `select started_at from pilot.session_script_runs where organization_id = $1 and run_id = $2`,
    [gym.organizationId, runId],
  );
  return gymDayOf(rows[0].started_at);
}

const dayBefore = (day: string, days = 1) => {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
};
const dayAfter = (day: string) => dayBefore(day, -1);

interface FinishAnswer {
  run: { run_state: string };
  contact_levels: { state: string; saved: unknown[]; not_saved: unknown[] };
  app_notes?: {
    notes: Array<{ key: string; athlete_id: string; display: string; event_id: string | null; text: string }>;
    unchecked: Array<{ key: string; athlete_id: string; reason: string; detail: string }>;
  } | null;
  replayed?: boolean;
}

/** End session through the run route, as the coach's screen sends it. */
async function finish(gym: Gym, runId: string, body: Record<string, unknown>): Promise<FinishAnswer> {
  mockPrincipal.mockResolvedValue({
    accountId: gym.coachId, organizationId: gym.organizationId, role: 'coach', athleteId: null,
    sessionToken: 'test-token', authProvider: 'microsoft',
  });
  const request = new NextRequest(`http://localhost/api/pilot/session-scripts/runs/${runId}`, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'finish', ...body }),
    headers: { 'content-type': 'application/json' },
  });
  const response = await PATCH(request, { params: Promise.resolve({ runId }) });
  const answer = await response.json();
  if (response.status !== 200) throw new Error(`finish answered ${response.status}: ${JSON.stringify(answer)}`);
  return answer as FinishAnswer;
}

const levels = (...rows: Array<[string, string]>) => rows.map(([athlete_id, contact_level]) => ({ athlete_id, contact_level }));

/**
 * A sparring segment for this member on `day`: on its own session_date, or (`via: 'activity'`) linked
 * to an activity on that day, with no session_date of its own unless `ownDate` gives one (which then
 * wins, as countHardOrOpenSparringDays reads it). `stage` is its contact stage; null when not given.
 */
async function segment(
  gym: Gym,
  athleteId: string,
  day: string,
  options: { via?: 'session_date' | 'activity'; ownDate?: string; stage?: string } = {},
) {
  gymCount += 1;
  const exposureId = `exp-${gymCount}`;
  let activityId: string | null = null;
  if (options.via === 'activity') {
    activityId = `act-${gymCount}`;
    const personId = `acct-${athleteId}-${gymCount}`;
    await client.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, 'athlete', $2)`, [personId, gym.organizationId]);
    await client.query(
      `insert into pilot.activity_log
         (organization_id, activity_id, person_account_id, athlete_id, activity_domain, activity_type,
          occurred_on, duration_minutes, capture_method, recorded_by_role, recorded_by_account_id)
       values ($1, $2, $3, $4, 'boxing_training', 'sparring_session', $5::date, 60, 'door_terminal', 'coach', $6)`,
      [gym.organizationId, activityId, personId, athleteId, day, gym.coachId],
    );
  }
  const sessionDate = options.via === 'activity' ? options.ownDate ?? null : day;
  await client.query(
    `insert into pilot.sparring_exposure
       (organization_id, exposure_id, activity_id, athlete_id, session_date, segment_number, sparring_type,
        time_under_impact_sec, coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, contact_stage)
     values ($1, $2, $3, $4, $5::date, 1, 'play', 20, 'light', 'none', $6, $7)`,
    [gym.organizationId, exposureId, activityId, athleteId, sessionDate, gym.coachId, options.stage ?? null],
  );
}

/** Another member in this gym, live, with the same fixture facts as the three newGym makes. */
async function addAthlete(gym: Gym, athleteId: string) {
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
        coach_id, created_at, updated_at)
     values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
    [gym.organizationId, athleteId, gym.coachId],
  );
  return athleteId;
}

/** A current USA Boxing athlete physical for this member, examined on `examDate`. */
async function physicalOn(gym: Gym, athleteId: string, examDate: string) {
  await recordPhysical({
    organizationId: gym.organizationId, athleteId, formKind: 'usab_athlete', examDate, signerCredential: 'MD',
    outcome: 'cleared_without_restriction', eyeExamOn: null, ekgResult: null, ekgOn: null, note: '',
    actorAccountId: gym.coachId, actorRole: 'coach',
  });
}

const deleteAthletes = (gym: Gym, athleteIds: string[]) => client.query(
  `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = any($2::text[])`,
  [gym.organizationId, athleteIds],
);

/** The run's state and each member's stored level, read from the database, not the answer. */
async function storedRun(gym: Gym, runId: string, db: Client = client) {
  const { rows: runs } = await db.query<{ run_state: string }>(
    `select run_state from pilot.session_script_runs where organization_id = $1 and run_id = $2`,
    [gym.organizationId, runId],
  );
  const { rows: marks } = await db.query<{ athlete_id: string; contact_level: string | null }>(
    `select athlete_id, contact_level from pilot.session_run_athletes where organization_id = $1 and run_id = $2 order by athlete_id`,
    [gym.organizationId, runId],
  );
  return { run_state: runs[0]?.run_state, marks: Object.fromEntries(marks.map((m) => [m.athlete_id, m.contact_level])) };
}

async function showings(gym: Gym, db: Client = client) {
  const { rows } = await db.query<{
    event_id: string; note_key: string; athlete_id: string; source_kind: string; source_id: string; display: string; shown_to_account_id: string;
  }>(
    `select event_id::text as event_id, note_key, athlete_id, source_kind, source_id, display, shown_to_account_id
       from pilot.app_note_events where organization_id = $1 order by shown_at, athlete_id, note_key`,
    [gym.organizationId],
  );
  return rows;
}

/** A USA Boxing restriction on this member, in force on `day` (no release on file). */
async function restrict(gym: Gym, athleteId: string, day: string) {
  await client.query(
    `insert into pilot.medical_restrictions
       (organization_id, restriction_id, athlete_id, source, loss_of_consciousness,
        start_date, minimum_end_date, note, recorded_by_account_id, recorded_by_role)
     values ($1, gen_random_uuid(), $2, 'ringside_affidavit', 'none', $3::date - 5, $3::date + 10, 'seeded', $4, 'coach')`,
    [gym.organizationId, athleteId, day, gym.coachId],
  );
}

const NO_PARTNER = { key: 'usab_pairing', reason: 'not_recorded', detail: 'No partner is named on this entry.' };
/** The two notes each member here shows, in the engine's order. */
const SHOWN = ['no_current_physical', 'not_covered_usab'];

/** The notes' keys, members and showings as the answer gives them. */
const shownIn = (answer: FinishAnswer) => (answer.app_notes?.notes ?? []).map(({ key, athlete_id, display }) => ({ key, athlete_id, display }));

async function onDatabase<T>(name: string, run: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: connectionStringFor(name) });
  await db.connect();
  const saved = { activeClient, activeConnectionString };
  activeClient = db;
  activeConnectionString = connectionStringFor(name);
  try {
    return await run(db);
  } finally {
    activeClient = saved.activeClient;
    activeConnectionString = saved.activeConnectionString;
    await db.end();
  }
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
  const applyFullSchema = helper.applyFullSchema as (db: Client, opts?: { infraDir?: string }) => Promise<unknown>;

  const adminClient = new Client({ connectionString: connectionStringFor('postgres') });
  await adminClient.connect();
  for (const name of [DATABASE_NAME, NO_SEGMENTS_DATABASE_NAME, NO_PHYSICALS_DATABASE_NAME]) {
    await adminClient.query(`drop database if exists ${name}`);
  }
  await adminClient.query(`create database ${DATABASE_NAME}`);
  // The whole schema production runs, SP14-1's migrations included.
  const building = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await building.connect();
  await applyFullSchema(building, { infraDir: INFRA_DIR });
  await building.end();
  await adminClient.query(`create database ${NO_SEGMENTS_DATABASE_NAME} template ${DATABASE_NAME}`);
  await adminClient.query(`create database ${NO_PHYSICALS_DATABASE_NAME} template ${DATABASE_NAME}`);
  await adminClient.end();

  for (const [name, table] of [[NO_SEGMENTS_DATABASE_NAME, 'pilot.sparring_exposure'], [NO_PHYSICALS_DATABASE_NAME, 'pilot.athlete_physicals']]) {
    const copy = new Client({ connectionString: connectionStringFor(name) });
    await copy.connect();
    await copy.query(`drop table ${table} cascade`);
    await copy.end();
  }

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
    const finished = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finished, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finished);
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
});

describe('who has notes at the finish', () => {
  test.each(['controlled_sparring', 'open_sparring'])(
    'a member saved at %s with no segment that day: the notes, recorded under the run; the pairing listed as not recorded',
    async (level) => {
      const gym = await newGym(`who-${level}`);
      const runId = await liveRunWith(gym, [gym.ada]);

      const answer = await finish(gym, runId, { athlete_contact_levels: levels([gym.ada, level]) });

      expect(answer.run.run_state).toBe('completed');
      expect(answer.contact_levels.saved).toEqual(levels([gym.ada, level]));
      expect(shownIn(answer)).toEqual(SHOWN.map((key) => ({ key, athlete_id: gym.ada, display: 'full' })));
      expect(answer.app_notes?.unchecked).toEqual([{ ...NO_PARTNER, athlete_id: gym.ada }]);
      const rows = await showings(gym);
      expect(rows.map(({ note_key, athlete_id, source_kind, source_id, display, shown_to_account_id }) => (
        { note_key, athlete_id, source_kind, source_id, display, shown_to_account_id }
      ))).toEqual(SHOWN.map((note_key) => ({
        note_key, athlete_id: gym.ada, source_kind: 'session_run', source_id: runId, display: 'full', shown_to_account_id: gym.coachId,
      })));
      // Each note carries its own showing, for the one-tap "seen".
      expect(answer.app_notes?.notes.map((note) => note.event_id)).toEqual(rows.map((row) => row.event_id));
    },
  );

  test('a member with a segment that day, at any stage, has none (its own day or its activity\'s); another day or another gym does not count', async () => {
    const gym = await newGym('segment');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy]);
    const day = await runDay(gym, runId);
    // ada: her segment's own date is the day before; the activity it is linked to is on the day. Its own date wins.
    await segment(gym, gym.ada, day, { via: 'activity', ownDate: dayBefore(day) });
    // The same member id in another gym (ids repeat across gyms) with a segment on the day.
    const elsewhere = await newGym('segment-elsewhere');
    await segment(elsewhere, elsewhere.ada, day);
    // ben: a segment that day at a stage below sparring still counts; cy: one by its activity's day.
    await segment(gym, gym.ben, day, { stage: 'light_technical' });
    await segment(gym, gym.cy, day, { via: 'activity' });

    const answer = await finish(gym, runId, {
      athlete_contact_levels: levels([gym.ada, 'open_sparring'], [gym.ben, 'open_sparring'], [gym.cy, 'controlled_sparring']),
    });

    expect(answer.contact_levels.saved).toHaveLength(3);
    expect(shownIn(answer)).toEqual(SHOWN.map((key) => ({ key, athlete_id: gym.ada, display: 'full' })));
    expect(answer.app_notes?.unchecked).toEqual([{ ...NO_PARTNER, athlete_id: gym.ada }]);
    expect((await showings(gym)).map((row) => row.athlete_id)).toEqual([gym.ada, gym.ada]);
  });

  test('below sparring, at Not set (not sent), or with only the session at sparring: no notes, nothing recorded, and no notes field', async () => {
    const gym = await newGym('below');
    const dee = await addAthlete(gym, 'athlete-dee');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy, dee]);

    // dee is marked here and left at Not set: the screen sends no level for her.
    const answer = await finish(gym, runId, {
      contact_level_reached: 'open_sparring',
      athlete_contact_levels: levels([gym.ada, 'conditioned'], [gym.ben, 'light_technical'], [gym.cy, 'none']),
    });

    expect(answer.contact_levels.saved).toHaveLength(3);
    expect((await storedRun(gym, runId)).marks[dee]).toBeNull();
    expect(answer).not.toHaveProperty('app_notes');
    expect(await showings(gym)).toEqual([]);
  });

  test('a member P22 did not save has no notes; the others at sparring do', async () => {
    const gym = await newGym('p22');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    await restrict(gym, gym.ada, await runDay(gym, runId));

    const answer = await finish(gym, runId, { athlete_contact_levels: levels([gym.ada, 'open_sparring'], [gym.ben, 'open_sparring']) });

    expect(answer.contact_levels.not_saved).toEqual([expect.objectContaining({ athlete_id: gym.ada, reason: 'MEDICAL_RESTRICTION' })]);
    expect(shownIn(answer)).toEqual(SHOWN.map((key) => ({ key, athlete_id: gym.ben, display: 'full' })));
    expect((await showings(gym)).map((row) => row.athlete_id)).toEqual([gym.ben, gym.ben]);
  });

  test('a coach no longer staff here saves nothing, and has no notes', async () => {
    const gym = await newGym('staff');
    const runId = await liveRunWith(gym, [gym.ada]);
    await client.query(
      `update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2`,
      [gym.coachId, gym.organizationId],
    );

    const answer = await finish(gym, runId, { athlete_contact_levels: levels([gym.ada, 'open_sparring']) });

    expect(answer.contact_levels.state).toBe('not_saved');
    expect(answer).not.toHaveProperty('app_notes');
    expect(await showings(gym)).toEqual([]);
  });
});

describe('the day', () => {
  test('a segment on the gym day the session started counts; one on the start\'s UTC date or delivered_on does not', async () => {
    const gym = await newGym('day');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy]);
    const sessionDay = dayBefore(await runDay(gym, runId), 3);
    const nextDay = dayAfter(sessionDay);
    // delivered_on two days on, so that no reading of it (as a date, or as a UTC midnight in the gym) is sessionDay or nextDay.
    const deliveredDay = dayAfter(nextDay);
    // Started at 10pm in the gym on sessionDay, which in UTC is already nextDay.
    await client.query(
      `update pilot.session_script_runs
          set started_at = ($3::date + time '22:00') at time zone 'America/New_York', delivered_on = $4::date
        where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId, sessionDay, deliveredDay],
    );
    const { rows } = await client.query<{ utc_day: string }>(
      `select to_char(started_at at time zone 'UTC', 'YYYY-MM-DD') as utc_day from pilot.session_script_runs where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId],
    );
    expect(rows[0].utc_day).toBe(nextDay);
    await segment(gym, gym.ada, sessionDay);
    await segment(gym, gym.ben, nextDay);
    await segment(gym, gym.cy, deliveredDay);

    const answer = await finish(gym, runId, {
      athlete_contact_levels: levels([gym.ada, 'open_sparring'], [gym.ben, 'open_sparring'], [gym.cy, 'open_sparring']),
    });

    expect(shownIn(answer)).toEqual([gym.ben, gym.cy].flatMap((athlete_id) => SHOWN.map((key) => ({ key, athlete_id, display: 'full' }))));
  });

  test('the notes are judged on the session\'s day: a physical examined after it does not count, one before it does', async () => {
    const gym = await newGym('day-facts');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    const today = await runDay(gym, runId);
    const sessionDay = dayBefore(today, 3);
    await client.query(
      `update pilot.session_script_runs
          set started_at = ($3::date + time '18:00') at time zone 'America/New_York', delivered_on = $3::date
        where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId, sessionDay],
    );
    // ada's physical is current today but was examined after the session; ben's was current on the session's day.
    await physicalOn(gym, gym.ada, dayBefore(today, 1));
    await physicalOn(gym, gym.ben, dayBefore(sessionDay, 30));

    const answer = await finish(gym, runId, { athlete_contact_levels: levels([gym.ada, 'open_sparring'], [gym.ben, 'open_sparring']) });

    expect(shownIn(answer)).toEqual([
      { key: 'no_current_physical', athlete_id: gym.ada, display: 'full' },
      { key: 'not_covered_usab', athlete_id: gym.ada, display: 'full' },
      { key: 'not_covered_usab', athlete_id: gym.ben, display: 'full' },
    ]);
  });
});

describe('full, then a badge', () => {
  test('a later session the same week shows the same member\'s notes as a badge, recorded under that run', async () => {
    const gym = await newGym('badge');
    const first = await liveRunWith(gym, [gym.ada]);
    await finish(gym, first, { athlete_contact_levels: levels([gym.ada, 'open_sparring']) });
    const second = await liveRunWith(gym, [gym.ada]);

    const answer = await finish(gym, second, { athlete_contact_levels: levels([gym.ada, 'controlled_sparring']) });

    expect(shownIn(answer)).toEqual(SHOWN.map((key) => ({ key, athlete_id: gym.ada, display: 'badge' })));
    expect((await showings(gym)).map(({ source_id, display }) => ({ source_id, display }))).toEqual([
      { source_id: first, display: 'full' },
      { source_id: first, display: 'full' },
      { source_id: second, display: 'badge' },
      { source_id: second, display: 'badge' },
    ]);
  });
});

describe('a resend of a keyed finish', () => {
  test('answers the same notes and the same showings, each member\'s own, and records nothing', async () => {
    const gym = await newGym('resend');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben, gym.cy]);
    const body = {
      athlete_contact_levels: levels([gym.ada, 'open_sparring'], [gym.ben, 'controlled_sparring'], [gym.cy, 'conditioned']),
      request_key: 'key-1',
    };

    const first = await finish(gym, runId, body);
    const recorded = await showings(gym);
    expect(recorded).toHaveLength(4);
    const ownRow = ({ key, athlete_id }: { key: string; athlete_id: string }) => (
      { key, athlete_id, event_id: recorded.find((row) => row.athlete_id === athlete_id && row.note_key === key)?.event_id }
    );
    // Each note's showing is the row for that member and key.
    expect(first.app_notes?.notes.map(({ key, athlete_id, event_id }) => ({ key, athlete_id, event_id }))).toEqual(first.app_notes?.notes.map(ownRow));

    const again = await finish(gym, runId, body);

    expect(again.replayed).toBe(true);
    expect(again.app_notes).toEqual(first.app_notes);
    expect(await showings(gym)).toEqual(recorded);
  });

  test('a member shown notes keeps them on a resend after a segment is saved for that day; a member deleted since has none', async () => {
    const gym = await newGym('resend-changed');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    const body = { athlete_contact_levels: levels([gym.ada, 'open_sparring'], [gym.ben, 'open_sparring']), request_key: 'key-1' };
    const first = await finish(gym, runId, body);
    const recorded = await showings(gym);
    expect(recorded).toHaveLength(4);
    // The coach logs ada's sparring for the day before the resend lands (the first answer was lost), and ben is deleted.
    await segment(gym, gym.ada, await runDay(gym, runId));
    await deleteAthletes(gym, [gym.ben]);

    const again = await finish(gym, runId, body);

    expect(again.replayed).toBe(true);
    expect(again.app_notes).toEqual({
      notes: first.app_notes?.notes.filter((note) => note.athlete_id === gym.ada),
      unchecked: [{ ...NO_PARTNER, athlete_id: gym.ada }],
    });
    expect(await showings(gym)).toEqual(recorded);
  });

  test('a note whose showing was never recorded is shown in full again, still unrecorded', async () => {
    const gym = await newGym('resend-unrecorded');
    const runId = await liveRunWith(gym, [gym.ada]);
    const body = { athlete_contact_levels: levels([gym.ada, 'open_sparring']), request_key: 'key-1' };
    const first = await finish(gym, runId, body);
    const [kept, lost] = await showings(gym);
    // As if the second showing could not be recorded the first time. The table's guard refuses any
    // delete, so it is set aside for this one statement, on this test's own connection.
    await client.query(`set session_replication_role = replica`);
    try {
      await client.query(`delete from pilot.app_note_events where organization_id = $1 and event_id = $2::uuid`, [gym.organizationId, lost.event_id]);
    } finally {
      await client.query(`set session_replication_role = origin`);
    }

    const again = await finish(gym, runId, body);

    expect(again.app_notes?.notes.map(({ key, display, event_id }) => ({ key, display, event_id }))).toEqual([
      { key: kept.note_key, display: 'full', event_id: kept.event_id },
      { key: lost.note_key, display: 'full', event_id: null },
    ]);
    expect(first.app_notes?.notes.map((note) => note.key)).toEqual([kept.note_key, lost.note_key]);
    expect(await showings(gym)).toHaveLength(1);
  });

  test('reuses only this run\'s showings: a later run\'s resend keeps its badges, not an earlier run\'s full showings', async () => {
    const gym = await newGym('resend-own-run');
    const earlier = await liveRunWith(gym, [gym.ada]);
    await finish(gym, earlier, { athlete_contact_levels: levels([gym.ada, 'open_sparring']) });
    const later = await liveRunWith(gym, [gym.ada]);
    const body = { athlete_contact_levels: levels([gym.ada, 'open_sparring']), request_key: 'key-1' };
    await finish(gym, later, body);
    const recorded = await showings(gym);
    const own = recorded.filter((row) => row.source_id === later);
    expect(own.map((row) => row.display)).toEqual(['badge', 'badge']);

    const again = await finish(gym, later, body);

    expect(again.replayed).toBe(true);
    expect(again.app_notes?.notes.map(({ key, display, event_id }) => ({ key, display, event_id }))).toEqual(
      own.map((row) => ({ key: row.note_key, display: 'badge', event_id: row.event_id })),
    );
    expect(await showings(gym)).toEqual(recorded);
  });
});

describe('a member deleted after the save', () => {
  test('has no notes and no showing, even when the finish\'s answer still names them', async () => {
    const gym = await newGym('deleted');
    const runId = await liveRunWith(gym, [gym.ada, gym.ben]);
    const { rows } = await client.query<{ started_at: Date }>(
      `select started_at from pilot.session_script_runs where organization_id = $1 and run_id = $2`,
      [gym.organizationId, runId],
    );
    // As if ben were deleted between the finish's commit and its notes.
    await deleteAthletes(gym, [gym.ben]);

    const notes = await sessionRunNotes({
      organizationId: gym.organizationId,
      shownToAccountId: gym.coachId,
      runId,
      startedAt: rows[0].started_at,
      saved: levels([gym.ada, 'open_sparring'], [gym.ben, 'open_sparring']),
      replay: false,
    });

    expect(notes?.notes.map(({ key, athlete_id }) => ({ key, athlete_id }))).toEqual(SHOWN.map((key) => ({ key, athlete_id: gym.ada })));
    expect(notes?.unchecked).toEqual([{ ...NO_PARTNER, athlete_id: gym.ada }]);
    expect((await showings(gym)).map((row) => row.athlete_id)).toEqual([gym.ada, gym.ada]);
  });
});

describe('the notes never block the finish', () => {
  test('when the segment read fails, the run settles and the levels save; the answer says the notes could not be checked', async () => {
    await onDatabase(NO_SEGMENTS_DATABASE_NAME, async (db) => {
      const gym = await newGym('no-segments', db);
      const runId = await liveRunWith(gym, [gym.ada]);

      const answer = await finish(gym, runId, { athlete_contact_levels: levels([gym.ada, 'open_sparring']) });

      expect(answer.run.run_state).toBe('completed');
      expect(answer.contact_levels).toEqual({ state: 'saved', saved: levels([gym.ada, 'open_sparring']), not_saved: [] });
      expect(await storedRun(gym, runId, db)).toEqual({ run_state: 'completed', marks: { [gym.ada]: 'open_sparring' } });
      expect(answer.app_notes).toBeNull();
      expect(await showings(gym, db)).toEqual([]);
      // The notes call itself answers null rather than throwing; the route's catch is only a second line.
      await expect(sessionRunNotes({
        organizationId: gym.organizationId, shownToAccountId: gym.coachId, runId, startedAt: null,
        saved: levels([gym.ada, 'open_sparring']), replay: false,
      })).resolves.toBeNull();
    });
  });

  test('when one input cannot be read, the run settles and that note is listed as not checked; the rest show', async () => {
    await onDatabase(NO_PHYSICALS_DATABASE_NAME, async (db) => {
      const gym = await newGym('no-physicals', db);
      const runId = await liveRunWith(gym, [gym.ada]);

      const answer = await finish(gym, runId, { athlete_contact_levels: levels([gym.ada, 'open_sparring']) });

      expect(answer.run.run_state).toBe('completed');
      expect(await storedRun(gym, runId, db)).toEqual({ run_state: 'completed', marks: { [gym.ada]: 'open_sparring' } });
      expect(shownIn(answer)).toEqual([{ key: 'not_covered_usab', athlete_id: gym.ada, display: 'full' }]);
      expect(answer.app_notes?.unchecked).toEqual([
        { key: 'no_current_physical', athlete_id: gym.ada, reason: 'could_not_read', detail: 'Could not read this member\'s physicals.' },
        { ...NO_PARTNER, athlete_id: gym.ada },
      ]);
      expect((await showings(gym, db)).map((row) => row.note_key)).toEqual(['not_covered_usab']);
    });
  });
});
