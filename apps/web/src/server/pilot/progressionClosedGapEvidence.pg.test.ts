/**
 * TRAIN-3 PR c, against real PostgreSQL (30C-F1): a gap the coach marked done is not suggested again
 * from evidence older than the day it was closed. Dated evidence (Rule 5 loss date, Rule 3 due date)
 * must be later than the close day; each rolling-window rule waits until its own window holds only
 * days after the close day (Overwatch ruling 1 B on #2672). "Time travel" is a back-dated
 * updated_at on the completed gap; the closed day is read by the real getClosedGapDays.
 *
 * Spins up the same disposable, local-only embedded Postgres the other migration suites use. It NEVER
 * connects to production or staging.
 */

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

// Routes every query into the one embedded database this suite seeds.
// Declared before the imports so jest's mock hoisting sees it.
let activeClient: Client | null = null;

jest.mock('./db', () => ({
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
  // A real BEGIN/COMMIT/ROLLBACK, so recordCompletion's lock-then-insert runs
  // its production transaction shape -- the refusal below has to roll back a
  // real transaction, not return from a stub.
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

import {
  assignDrill,
  moveProgressionGap,
} from './progression';
import {
  deriveSuggestions,
  getClosedGapDays,
  getCompetitionLosses,
  getOpenGapTypes,
  getStalledAssignments,
  LOAD_SIGNAL_WINDOW_DAYS,
  type GapSuggestion,
} from './progressionSuggestions';
import { GYM_TIME_ZONE, gymDayIso } from '../../lib/gymTime';
import { TRANSFER_WINDOW_DAYS } from './falseProgress';
import { PERFORMANCE_WINDOW_DAYS_DEFAULT, type AthletePerformanceRow } from './performanceAnalytics';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-progression-closedevidence-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_progression_closedevidence';

const ORG_ID = 'org-closedev';
const COACH_ID = 'acct-closedev-coach';
const ATHLETE_ID = 'ATH-CLOSEDEV-1';

/* The gym's one drill; assignDrill requires an active operational drill. */
const DRILL_ID = 'drill-closedev-guard';
const DRILL_NAME = 'Guard discipline';
const DRILL_FOCUS = 'Three rounds mirror work';
const DRILL_CATEGORY = 'defense';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let seededClient: Client;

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

/**
 * The whole schema, then the gym: one organization, one coach, one athlete,
 * one drill.
 *
 * THE WHOLE SCHEMA, not a hand-picked subset (see scripts/lib/full-schema.mjs).
 * The projection these writers return joins pilot.drills, which arrives with
 * the drills migration, on top of the progression migration -- and picking

 * existed anywhere.
 */
async function seededDatabase(): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active')`,
    [ORG_ID],
  );
  await client.query(
    `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
     values ($1, $1 || '@ppbf.test', 'coach', $2, 'microsoft')`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
        active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Dispute Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
  await client.query(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues)
     values ($1, $2, $3, $4, $5, 'intermediate', true, '{"Fixture cue"}')`,
    [ORG_ID, DRILL_ID, DRILL_NAME, DRILL_CATEGORY, DRILL_FOCUS],
  );

  return client;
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

  seededClient = await seededDatabase();
  activeClient = seededClient;
});

afterAll(async () => {
  activeClient = null;
  await seededClient?.end().catch(() => {});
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




let athleteSeq = 0;
async function newAthlete(): Promise<string> {
  athleteSeq += 1;
  const id = `ATH-CLOSEDEV-N${athleteSeq}`;
  await seededClient.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
        active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Closed Evidence', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, id, COACH_ID],
  );
  return id;
}

/** A completed gap of `type`, closed `daysAgo` days ago (the move is real; the clock is back-dated). */
async function closedGap(athleteId: string, type: string, daysAgo: number): Promise<string> {
  const gapId = `gap-closedev-${athleteId}-${type}-${daysAgo}`;
  await seededClient.query(
    `insert into pilot.progression_gaps
       (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, $5, 'Closed by the coach', 'coach_observation')`,
    [gapId, ORG_ID, athleteId, COACH_ID, type],
  );
  await moveProgressionGap({
    organizationId: ORG_ID, gapId, athleteId, action: 'complete', actorAccountId: COACH_ID, actorRole: 'coach',
  });
  await seededClient.query(
    `update pilot.progression_gaps set updated_at = ${gymNoonSql('$1')} where gap_id = $2`,
    [dayOffset(-daysAgo), gapId],
  );
  return gapId;
}

/* The instant that is noon at the gym on the gym day `dayParam` (a 'YYYY-MM-DD' parameter). The app
   names a back-dated row's day with gymDayIso(updated_at), so the fixture is placed on a gym day
   directly. `now() - make_interval(days => N)` is N x 24 hours, which is N gym days only while the
   gym's UTC offset is unchanged: between the 04:00Z and 05:00Z hour each night it lands on the
   wrong gym day for any N that reaches back past the November clock change (about 60 days from
   mid-December until 1 January). Noon is hours from gym midnight and from the offset change, so the day is the same on every date and in
   either season. The database's own clock is not read for the placement. */
function gymNoonSql(dayParam: string): string {
  return `((${dayParam}::date + time '12:00') at time zone '${GYM_TIME_ZONE}')`;
}

function dayOffset(days: number): string {
  const at = new Date(`${gymDayIso()}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

async function lostEntry(
  athleteId: string, competitionDay: string, key: string, opts: { enteredDaysAgo?: number; status?: 'entered' | 'withdrawn' } = {},
): Promise<void> {
  await seededClient.query(
    `insert into pilot.external_competitions (organization_id, competition_id, competition_name, competition_date, created_by_account_id)
     values ($1, $2, 'Regional', $3, $4)`,
    [ORG_ID, `comp-${key}`, competitionDay, COACH_ID],
  );
  await seededClient.query(
    `insert into pilot.external_competition_entries
       (organization_id, entry_id, competition_id, athlete_id, created_by_account_id, result, lesson_note)
     values ($1, $2, $3, $4, $5, 'lost', 'Hands dropped in round two')`,
    [ORG_ID, `entry-${key}`, `comp-${key}`, athleteId, COACH_ID],
  );
  // The loss's entered day is its updated_at (31D-F1): back-date it, or withdraw the entry, as asked.
  if (opts.enteredDaysAgo !== undefined || opts.status) {
    await seededClient.query(
      `update pilot.external_competition_entries
          set updated_at = ${gymNoonSql('$1')}, status = $2
        where organization_id = $3 and entry_id = $4`,
      [dayOffset(-(opts.enteredDaysAgo ?? 0)), opts.status ?? 'entered', ORG_ID, `entry-${key}`],
    );
  }
}

interface Inputs {
  rollup?: AthletePerformanceRow[];
  transfer?: { athlete_id: string; metric_kind: string; controlled_makes: number; controlled_misses: number; live_makes: number; live_misses: number }[];
  loads?: { athlete_id: string; ratio: number; acute_load: number; usual_weekly_load: number; prior_weeks_with_load: number; rest_weeks_marked: number; back_from_rest: boolean }[];
}

async function suggestionsFor(athleteId: string, inputs: Inputs = {}): Promise<GapSuggestion[]> {
  const [losses, stalled, open, closed] = await Promise.all([
    getCompetitionLosses(ORG_ID, [athleteId]),
    getStalledAssignments(ORG_ID, [athleteId]),
    getOpenGapTypes(ORG_ID, [athleteId]),
    getClosedGapDays(ORG_ID, [athleteId]),
  ]);
  return deriveSuggestions(
    inputs.rollup ?? [], stalled, open, inputs.transfer ?? [], losses,
    (inputs.loads ?? []) as unknown as Parameters<typeof deriveSuggestions>[5], [], closed,
  );
}

const rules = (list: GapSuggestion[]) => list.map((s) => s.rule);

describe('a completed gap is not suggested again from evidence older than its close day (30C-F1)', () => {
  test('Rule 5: a loss dated before the close day stays quiet; one after it speaks; no closed gap speaks as before', async () => {
    const before = await newAthlete();
    await lostEntry(before, dayOffset(-3), `b-${before}`, { enteredDaysAgo: 3 });
    await closedGap(before, 'technique', 0);
    expect(rules(await suggestionsFor(before))).not.toContain('competition_loss_unresolved');

    const after = await newAthlete();
    await closedGap(after, 'technique', 10);
    await lostEntry(after, dayOffset(-3), `a-${after}`);
    expect(rules(await suggestionsFor(after))).toContain('competition_loss_unresolved');

    // Evidence dated the very day the gap was closed is not later than it: quiet.
    const sameDay = await newAthlete();
    await closedGap(sameDay, 'technique', 0);
    await lostEntry(sameDay, dayOffset(0), `s-${sameDay}`);
    expect(rules(await suggestionsFor(sameDay))).not.toContain('competition_loss_unresolved');

    const control = await newAthlete();
    await lostEntry(control, dayOffset(-3), `c-${control}`);
    expect(rules(await suggestionsFor(control))).toContain('competition_loss_unresolved');
  });

  test('Rule 5 (31D-F1): a loss typed in late for a bout before the close day speaks, naming the bout day; a withdrawn loss neither counts nor comes back', async () => {
    const late = await newAthlete();
    await closedGap(late, 'technique', 10);
    await lostEntry(late, dayOffset(-20), `l-${late}`); // bout 20 days ago, entered today, gap closed 10 days ago
    const found = (await suggestionsFor(late)).find((s) => s.rule === 'competition_loss_unresolved');
    expect(found).toBeDefined();
    expect(found?.suggested_description).toContain(`(${dayOffset(-20)})`);

    const withdrawn = await newAthlete();
    await closedGap(withdrawn, 'technique', 10);
    await lostEntry(withdrawn, dayOffset(-20), `w-${withdrawn}`, { enteredDaysAgo: 30 });
    expect(rules(await suggestionsFor(withdrawn))).not.toContain('competition_loss_unresolved');
    // Withdrawing it today moves updated_at past the close day; it still must not speak.
    await seededClient.query(
      `update pilot.external_competition_entries set status = 'withdrawn', updated_at = now() where entry_id = $1`,
      [`entry-w-${withdrawn}`],
    );
    expect(rules(await suggestionsFor(withdrawn))).not.toContain('competition_loss_unresolved');
    expect(await getCompetitionLosses(ORG_ID, [withdrawn])).toEqual([]);
  });

  test('Rule 3: drills due before the close day stay quiet; one due after it speaks', async () => {
    const athlete = await newAthlete();
    await seededClient.query(
      `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
       values ($1, $2, $3, $4, 'technique', 'x', 'coach_observation')`,
      [`gap-closedev-${athlete}-seed`, ORG_ID, athlete, COACH_ID],
    );
    const old = await assignDrill({
      organizationId: ORG_ID, gapId: `gap-closedev-${athlete}-seed`, athleteId: athlete,
      assignedByAccountId: COACH_ID, drillId: DRILL_ID, dueDate: dayOffset(-20),
    });
    expect(old.assignment_id).toBeTruthy();
    await closedGap(athlete, 'mental', 5);
    expect(rules(await suggestionsFor(athlete))).not.toContain('assignments_stalled');

    await assignDrill({
      organizationId: ORG_ID, gapId: `gap-closedev-${athlete}-seed`, athleteId: athlete,
      assignedByAccountId: COACH_ID, drillId: DRILL_ID, dueDate: dayOffset(-2),
    });
    expect(rules(await suggestionsFor(athlete))).toContain('assignments_stalled');
  });

  const droppingTrainingDays = (athleteId: string) =>
    ({
      athlete_id: athleteId,
      training_days_recorded_late: 4,
      training_days_early: 6,
      training_days_late: 1,
      readiness_early_avg: null,
      readiness_late_avg: null,
      readiness_early_count: 0,
      readiness_late_count: 0,
    }) as unknown as AthletePerformanceRow;

  test('a rolling-window rule (Rule 2): closed yesterday with the signal still in the window is quiet; closed N days ago it speaks, N-1 days ago it is quiet', async () => {
    const yesterday = await newAthlete();
    await closedGap(yesterday, 'mental', 1);
    expect(rules(await suggestionsFor(yesterday, { rollup: [droppingTrainingDays(yesterday)] }))).not.toContain('training_days_dropping');

    const longAgo = await newAthlete();
    await closedGap(longAgo, 'mental', PERFORMANCE_WINDOW_DAYS_DEFAULT);
    expect(rules(await suggestionsFor(longAgo, { rollup: [droppingTrainingDays(longAgo)] }))).toContain('training_days_dropping');

    // The exact edge: a window of N days is today and the N-1 days before it, so a gap closed N-1 days
    // ago is still inside it (quiet) and one closed N days ago is not (speaks).
    const edge = await newAthlete();
    await closedGap(edge, 'mental', PERFORMANCE_WINDOW_DAYS_DEFAULT - 1);
    expect(rules(await suggestionsFor(edge, { rollup: [droppingTrainingDays(edge)] }))).not.toContain('training_days_dropping');

    const control = await newAthlete();
    expect(rules(await suggestionsFor(control, { rollup: [droppingTrainingDays(control)] }))).toContain('training_days_dropping');
  });

  test("each rule waits for its own window: Rule 4 for the transfer window, Rule 6 for the load window", async () => {
    const failure = (athleteId: string) => ({
      athlete_id: athleteId, metric_kind: 'jab', controlled_makes: 9, controlled_misses: 1, live_makes: 1, live_misses: 9,
    });
    const jump = (athleteId: string) => ({
      athlete_id: athleteId, ratio: 3, acute_load: 900, usual_weekly_load: 300, prior_weeks_with_load: 4, rest_weeks_marked: 0, back_from_rest: false,
    });

    const inside = await newAthlete();
    await closedGap(inside, 'skill', TRANSFER_WINDOW_DAYS);
    expect(rules(await suggestionsFor(inside, { transfer: [failure(inside)] }))).not.toContain('transfer_check_failed');
    const outside = await newAthlete();
    await closedGap(outside, 'skill', TRANSFER_WINDOW_DAYS + 1);
    expect(rules(await suggestionsFor(outside, { transfer: [failure(outside)] }))).toContain('transfer_check_failed');

    const loadInside = await newAthlete();
    await closedGap(loadInside, 'endurance', LOAD_SIGNAL_WINDOW_DAYS - 1);
    expect(rules(await suggestionsFor(loadInside, { loads: [jump(loadInside)] }))).not.toContain('load_jumped');
    const loadOutside = await newAthlete();
    await closedGap(loadOutside, 'endurance', LOAD_SIGNAL_WINDOW_DAYS);
    expect(rules(await suggestionsFor(loadOutside, { loads: [jump(loadOutside)] }))).toContain('load_jumped');
  });

  test('a closed recovery gap keeps Rule 6 and Rule 1 quiet where Rule 7 would have spoken', async () => {
    const athlete = await newAthlete();
    await closedGap(athlete, 'recovery', 3);
    const jump = { athlete_id: athlete, ratio: 3, acute_load: 900, usual_weekly_load: 300, prior_weeks_with_load: 4, rest_weeks_marked: 0, back_from_rest: false };
    const dropped = {
      athlete_id: athlete, readiness_early_avg: 7, readiness_late_avg: 4, readiness_early_count: 3, readiness_late_count: 3,
      training_days_recorded_late: 0, training_days_early: 0, training_days_late: 0,
    } as unknown as AthletePerformanceRow;
    const list = rules(await suggestionsFor(athlete, { rollup: [dropped], loads: [jump] }));
    expect(list).not.toContain('load_jumped');
    expect(list).not.toContain('readiness_falling');
    expect(list).not.toContain('load_up_wellness_down');
  });
});
