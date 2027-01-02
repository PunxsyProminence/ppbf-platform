// Real PostgreSQL test for scripts/pilot-load-made-up-lesson-history.ts (issue 3005, the lesson loader).
//
// What needs a real database to prove: that every guard of the tables takes the rows; that the engine and the real nightly save
// answer "established" from them; that a dry run and a refusal leave the database exactly as it was; and that an APPLY changes
// nobody else's rows. The target guards are pilot-load-made-up-lesson-history.test.ts's, so the rows are written here without them.
// Disposable local embedded Postgres only, triggers and foreign keys on. Every name, id and number is invented.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { addGymDays, formatGymClock24, gymDayIso, parseInstantAsGymTime } from '../src/lib/gymTime';
import { createBehaviourKey, readBehaviourReadingsWithReplaced, recordBehaviourObservation } from '../src/server/pilot/behaviourObservations';
import { closePool, withTransaction } from '../src/server/pilot/db';
import { reviewOutcome } from '../src/server/pilot/interventionEvidence';
import { closeExecution, correctExecution, startExecution } from '../src/server/pilot/interventionExecutions';
import { createProtocol } from '../src/server/pilot/interventionProtocols';
import { runKnowledgeLadderSweep } from '../src/server/pilot/knowledgeLadderSweep';
import { lastClosedReviewPoint } from '../src/server/pilot/knowledgeLadderWriter';
import { type LearningPolicyRow, listActiveLearningPolicies, ratifyLearningPolicy } from '../src/server/pilot/learningPolicies';
import { APPROVED_CITATIONS_V1, APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from '../src/server/pilot/learningPolicyApprovedV1';
import { evaluateLessons } from '../src/server/pilot/lessonEvaluator';
import { judgeLessons } from '../src/server/pilot/lessonJudgement';
import { APPROVED_LESSON_POLICY_V2, APPROVED_LESSON_POLICY_V2_CITATIONS } from '../src/server/pilot/lessonPolicyApprovedV2';
import * as store from '../src/server/pilot/patterns/fromStore';
import { recordDecision } from '../src/server/pilot/shadowDecisions';
import { loadMadeUpLessonHistory, MADE_UP_BEHAVIOUR_KEY, madeUpAthlete, madeUpCoaches, REPORTS_PER_ATHLETE } from './pilot-made-up-lesson-history-rows';

jest.setTimeout(300_000);
jest.mock('../src/server/pilot/patterns/fromStore', () => {
  const actual = jest.requireActual('../src/server/pilot/patterns/fromStore');
  return { ...actual, evaluateStoredPatternStanding: jest.fn(actual.evaluateStoredPatternStanding) };
});
const evaluate = jest.mocked(store.evaluateStoredPatternStanding);
// The one thing in the app that holds lesson rows (lessonRowsHeld.ts), replaced, so that one test can look past it.
const mockHold = { held: true };
jest.mock('../src/server/pilot/lessonRowsHeld', () => ({ get LESSON_ROWS_HELD() { return mockHold.held; } }));

const DATA_DIR = path.join(os.tmpdir(), `ppbf-made-up-history-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, 'test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, 'lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../infra/azure');
const DATABASE = 'ppbf_test_made_up_history';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

/** Each gym has an admin, a coach and an athlete of its own who were there before. */
const GYM = 'org-mh-1';
const TAKEN = 'org-mh-taken';
const OTHER = 'org-mh-other';
const LESSONS = 'org-mh-lessons';
const BARS: Record<string, Array<'pattern_formation' | 'observer_calibration'>> = {
  [GYM]: ['pattern_formation', 'observer_calibration'],
  [TAKEN]: ['pattern_formation', 'observer_calibration'],
  [OTHER]: ['pattern_formation', 'observer_calibration'],
  [LESSONS]: ['pattern_formation', 'observer_calibration'],
  'org-mh-no-bars': [], 'org-mh-no-pattern': ['observer_calibration'], 'org-mh-no-calibration': ['pattern_formation'],
};

let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;

const rows = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows;
/** Every row of every table of the app, as text, so any change anywhere shows. */
async function everything(): Promise<Set<string>> {
  const tables = await rows(`select tablename from pg_tables where schemaname = 'pilot' order by 1`);
  const all = new Set<string>();
  for (const { tablename } of tables) {
    for (const { row } of await rows(`select t::text as row from pilot.${tablename} t`)) all.add(`${tablename} ${row}`);
  }
  return all;
}
const gone = (before: Set<string>, after: Set<string>) => [...before].filter((row) => !after.has(row));
const load = (organizationId: string, athletes: number, apply: boolean) => loadMadeUpLessonHistory({ organizationId, athletes, apply });
const answer = (athlete: number, result: string, over: object = {}) => ({
  athlete, result, standing: 'established', saved_standing: 'none', first_saved_bars_in_force: null, ...over,
});
/** A bar of the gym put in force as its admin does in the app; a second one replaces the first. */
const putInForce = (org: string, kind: 'pattern_formation' | 'observer_calibration') => ratifyLearningPolicy({
  organizationId: org, kind, parameters: kind === 'pattern_formation' ? APPROVED_PATTERN_FORMATION_V1 : APPROVED_OBSERVER_CALIBRATION_V1,
  citations: APPROVED_CITATIONS_V1[kind], ratifiedByAccountId: `organization_admin-${org}`, ratifiedByRole: 'organization_admin',
});

beforeAll(async () => {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('Could not determine a free port'))));
    });
  });
  server = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  server.stderr.on('data', (chunk) => { stderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: server.stdout });
    const timeout = setTimeout(() => reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderr}`)), 280_000);
    lines.on('line', (line) => {
      if (!line.includes('EMBEDDED_PG_READY')) return;
      clearTimeout(timeout);
      lines.close();
      // Keep draining the server's stdout, where its log goes: unread, the pipe fills and Postgres blocks (#2967 round 6).
      server.stdout.resume();
      resolve();
    });
    server.once('exit', (code) => reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderr}`)));
  });
  const url = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;
  const admin = new Client({ connectionString: url('postgres') });
  await admin.connect();
  await admin.query(`create database ${DATABASE}`);
  await admin.end();
  db = new Client({ connectionString: url(DATABASE) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts: { infraDir: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });
  process.env.AZURE_POSTGRES_CONNECTION_STRING = url(DATABASE);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  for (const [org, kinds] of Object.entries(BARS)) {
    await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    for (const role of ['coach', 'organization_admin']) {
      await db.query('insert into pilot.accounts (account_id, role, organization_id) values ($1, $2, $3)', [`${role}-${org}`, role, org]);
      await db.query('insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, $3)', [`${role}-${org}`, org, role]);
    }
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Somebody Else', '2012-05-05', 'n/a', 'active', 'n/a', true, $3, now(), now())`,
      [org, org === TAKEN ? madeUpAthlete(1).id : 'ath-there-before', `coach-${org}`],
    );
    for (const kind of kinds) await putInForce(org, kind);
  }
}, 600_000);

afterAll(async () => {
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    timer.unref();
    server.once('exit', () => { clearTimeout(timer); resolve(); });
    server.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

describe('nothing is kept', () => {
  let before: Set<string>;
  beforeEach(async () => { before = await everything(); });
  afterEach(async () => { expect(await everything()).toEqual(before); });

  test('a dry run writes the rows, says the engine\'s answer for each athlete, and rolls back', async () => {
    const points = [lastClosedReviewPoint(new Date())!.asOf];
    expect(await load(GYM, 2, false)).toEqual({ refused: null, lines: [answer(1, 'would_load'), answer(2, 'would_load')] });
    // Asked as of the review point the nightly save would use now (two, should midnight fall in between).
    points.push(lastClosedReviewPoint(new Date())!.asOf);
    expect(points).toContain(evaluate.mock.lastCall![0].asOf);
  });

  test('APPLY, when the engine does not answer "established"', async () => {
    evaluate.mockImplementationOnce((input) => {
      const real = jest.requireActual<typeof store>('../src/server/pilot/patterns/fromStore').evaluateStoredPatternStanding(input);
      return { ...real, evaluation: { ...real.evaluation!, tier: 'pattern' } };
    });
    expect(await load(GYM, 1, true)).toEqual({ refused: null, lines: [answer(1, 'refused', { reason: 'NOT_ESTABLISHED', standing: 'pattern' })] });
  });

  test('APPLY, when the made-up athlete\'s id is somebody else\'s', async () => {
    expect(await load(TAKEN, 1, true)).toEqual({
      refused: null, lines: [answer(1, 'refused', { reason: 'MADE_UP_ID_HOLDS_SOMETHING_ELSE', standing: 'none' })],
    });
  });

  test.each([
    ['org-mh-no-bars', 'PATTERN_AND_CALIBRATION_BARS_NOT_IN_FORCE'], ['org-mh-no-pattern', 'PATTERN_BAR_NOT_IN_FORCE'],
    ['org-mh-no-calibration', 'CALIBRATION_BAR_NOT_IN_FORCE'], ['org-nowhere', 'NO_SUCH_ACTIVE_GYM'],
  ])('%s: %s', async (org, refused) => {
    for (const apply of [false, true]) expect(await load(org, 1, apply)).toEqual({ refused, lines: [] });
  });
});

describe('APPLY', () => {
  test('two athletes, then three: only made-up rows are added, and a second run leaves the first ones alone', async () => {
    const before = await everything();
    expect(await load(GYM, 2, true)).toEqual({ refused: null, lines: [answer(1, 'loaded'), answer(2, 'loaded')] });
    const two = await everything();
    expect(gone(before, two)).toEqual([]);
    const added = (from: Set<string>, to: Set<string>) => {
      const count: Record<string, number> = {};
      for (const row of gone(to, from)) { const table = row.split(' ')[0]; count[table] = (count[table] ?? 0) + 1; }
      return count;
    };
    expect(added(before, two)).toEqual({
      accounts: 2, organization_memberships: 2, account_profiles: 2, behaviour_keys: 1, athletes: 2, behaviour_observations: 2 * REPORTS_PER_ATHLETE.history,
    });

    expect(await load(GYM, 3, true)).toEqual({ refused: null, lines: [answer(1, 'already_there'), answer(2, 'already_there'), answer(3, 'loaded')] });
    const three = await everything();
    expect(gone(two, three)).toEqual([]);
    expect(added(two, three)).toEqual({ athletes: 1, behaviour_observations: REPORTS_PER_ATHLETE.history });
  });

  test('every name says made up, every athlete is an adult, and nobody can sign in as the coaches', async () => {
    const athletes = await rows(
      `select full_name, dob <= current_date - interval '18 years' as adult from pilot.athletes where organization_id = $1 and athlete_id like 'made-up-%' order by 1`, [GYM],
    );
    expect(athletes).toEqual([1, 2, 3].map((number) => ({ full_name: `Madeupathlete 0${number}`, adult: true })));
    const coaches = await rows(
      `select p.staff_display_name, a.login_email, a.pin_hash, a.password_hash, a.microsoft_oid, a.is_platform_owner, a.has_master_shadow_access
         from pilot.accounts a join pilot.account_profiles p using (organization_id, account_id) where a.account_id = any($1) order by 1`, [madeUpCoaches(GYM)],
    );
    const shut = { login_email: null, pin_hash: null, password_hash: null, microsoft_oid: null, is_platform_owner: false, has_master_shadow_access: false };
    expect(coaches).toEqual([{ staff_display_name: 'Madeup A', ...shut }, { staff_display_name: 'Madeup B', ...shut }]);
    // A purge blanks every word of a deleted person's name with three letters or more in the whole gym's notes: none is a word
    // that a note would hold.
    const words = [...athletes, ...coaches].flatMap((row) => String(row.full_name ?? row.staff_display_name).split(' ')).filter((word) => word.length > 2);
    expect([...new Set(words)]).toEqual(['Madeupathlete', 'Madeup']);
    expect(await rows('select label, improvement_direction from pilot.behaviour_keys where organization_id = $1', [GYM]))
      .toEqual([{ label: 'Made-up: lead hand drops after the jab', improvement_direction: 'decrease' }]);
  });

  test('a report is the row the app\'s own writer files', async () => {
    const SAME = `task_context_key, task_constraint, fatigue_context, polarity, attribution_target, attribution_certainty, source_type, source_quality,
      interpretation, author_role, supersedes_observation_id, note, deidentified_at, draft_id, draft_chance`;
    const key = (await createBehaviourKey({
      organizationId: OTHER, label: 'Guard stays up', skillId: 'SK-JAB-01', improvementDirection: 'decrease', createdByAccountId: `coach-${OTHER}`, createdByRole: 'coach',
    })).behaviour_key;
    const [mine] = await rows(
      `select *, ${SAME} from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2 order by observed_at, observer_account_id limit 1`, [GYM, madeUpAthlete(1).id],
    );
    const filed = await recordBehaviourObservation({
      organizationId: OTHER, athleteId: 'ath-there-before', behaviourKey: key, observerAccountId: `coach-${OTHER}`, authorRole: 'coach',
      session: { date: mine.session_key.slice('day:'.length) }, context: { attemptContext: mine.task_context_key.slice('context:'.length) },
      taskConstraint: 'live', polarity: 'occurrence', attributionTarget: 'athlete', attributionCertainty: 'probable', observedAt: mine.observed_at.toISOString(),
    });
    const [theirs] = await rows('select * from pilot.behaviour_observations where observation_id = $1', [filed.observation_id]);
    const own = ['organization_id', 'observation_id', 'athlete_id', 'behaviour_key', 'episode_id', 'observer_account_id', 'created_at'];
    const shape = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([name]) => !own.includes(name)));
    expect(shape(mine)).toEqual(shape(theirs));
    expect(mine.episode_id).toMatch(/^ep:[0-9a-f]{8}-[0-9a-f]{4}-4/);
  });

  test('the real nightly save then stores "established" for each athlete, and a later run of the loader says so', async () => {
    const saved = await runKnowledgeLadderSweep({ apply: true, env: { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'true' } });
    expect(saved).toMatchObject({ failed: 0, outcomes: { written: 4 } });
    expect(await rows(
      `select athlete_id, tier from pilot.knowledge_ladder_snapshots where organization_id = $1 and behaviour_key = $2 order by 1`, [GYM, MADE_UP_BEHAVIOUR_KEY],
    )).toEqual([1, 2, 3].map((number) => ({ athlete_id: madeUpAthlete(number).id, tier: 'established' })));
    const seen = (bars: boolean) => ({ refused: null, lines: [answer(1, 'already_there', { saved_standing: 'established', first_saved_bars_in_force: bars })] });
    expect(await load(GYM, 1, false)).toEqual(seen(true));
    // A new bar, the same numbers: a lesson begun under the saved standing can carry no label any more, and the run says so.
    await putInForce(GYM, 'observer_calibration');
    expect(await load(GYM, 1, false)).toEqual(seen(false));
  });

  // What the history is for. The days after the load cannot be stored yet, so the stored reports are judged with made-up ones added.
  test('each report is on its session\'s gym day at six in the evening, and a lesson the next day can be judged from them', async () => {
    const stored = (await withTransaction((client) => readBehaviourReadingsWithReplaced(client, GYM, MADE_UP_BEHAVIOUR_KEY)))
      .filter((row) => row.athlete_id === madeUpAthlete(1).id);
    expect(stored).toHaveLength(REPORTS_PER_ATHLETE.history);
    for (const row of stored) {
      expect([row.session_key, formatGymClock24(row.observed_at)]).toEqual([`day:${gymDayIso(row.observed_at)}`, expect.stringMatching(/^18:0[0-5]$/)]);
    }

    const now = new Date();
    const dayAfter = (days: number) => gymDayIso(addGymDays(now, days))!;
    const startedAt = parseInstantAsGymTime(`${dayAfter(1)}T12:00:00`)!.toISOString();
    const last = stored.filter((row) => row.session_key === stored.at(-1)!.session_key);
    const after = [2, 5, 9, 12, 16].flatMap((days) => last.map((row, index) => ({
      ...row, observation_id: `after-${days}-${index}`, episode_id: `after-${days}-${row.episode_id}`, session_key: `day:${dayAfter(days)}`,
      polarity: 'counterexample' as const, observed_at: parseInstantAsGymTime(`${dayAfter(days)}T${formatGymClock24(row.observed_at)}:00`)!.toISOString(),
    })));
    const reviewPoint = lastClosedReviewPoint(addGymDays(now, 18)!)!.asOf;
    const active = await listActiveLearningPolicies(GYM);
    const judged = judgeLessons({
      organizationId: GYM, athleteId: madeUpAthlete(1).id, behaviourKey: MADE_UP_BEHAVIOUR_KEY, improvementDirection: 'decrease', reviewPoint,
      activePolicies: [...active, { ...active[0], policy_id: 'lesson-bar', policy_kind: 'athlete_lesson', parameters: APPROVED_LESSON_POLICY_V2 } as LearningPolicyRow],
      gymReadings: [...stored, ...after],
      executions: [{
        executionId: 'lesson', protocolId: 'protocol', behaviourKey: MADE_UP_BEHAVIOUR_KEY, startedAt, endedAt: startedAt, adherence: 'delivered_as_planned',
        patternSnapshotId: 'snapshot', patternEstablishedWhenBegun: true,
        inputs: {
          gaps: [],
          intervention: {
            organizationId: GYM, athleteId: madeUpAthlete(1).id, behaviourKey: MADE_UP_BEHAVIOUR_KEY, interventionId: 'lesson', decisionId: 'decision',
            startedAt, endedAt: startedAt, trainedTaskContextKey: 'context:session', description: 'A made-up lesson', adherence: 'delivered_as_planned',
          },
          outcome: { outcomeId: 'outcome', interventionId: 'lesson', matchState: 'match', reviewedByAccountId: `coach-${GYM}`, reviewedAt: new Date(Date.parse(reviewPoint) - 1000).toISOString() },
        },
      }],
      firstEstablishedCutoff: lastClosedReviewPoint(now)!.asOf, savedTakeBacks: new Map(), everLabelled: new Map(), visitDays: [],
    });
    expect(judged).toMatchObject({
      state: 'judged',
      lessons: [{ state: 'looked', look: { evaluation: { blockers: [] } }, watch: { state: 'watched', standing: 'standing', decision: { label: 'improved_after' } } }],
    });
  });

  test('a second gym of the test site can have its own', async () => {
    expect(await load(OTHER, 1, true)).toEqual({ refused: null, lines: [answer(1, 'loaded')] });
  });

  // Each change is made by hand after the load above, and undone.
  const [coach] = madeUpCoaches(OTHER);
  const TAKEN_OVER = { refused: null, lines: [answer(1, 'refused', { reason: 'MADE_UP_ID_HOLDS_SOMETHING_ELSE', standing: 'none' })] };
  test.each([
    ['a made-up coach has another name', `account_profiles set staff_display_name = $1 where account_id = '${coach}'`, 'Somebody', 'Madeup A', TAKEN_OVER],
    ['the made-up athlete was deleted', `athletes set deleted_at = $1::timestamptz where organization_id = '${OTHER}' and athlete_id = '${madeUpAthlete(1).id}'`, '2026-12-01', null, TAKEN_OVER],
    ['the made-up athlete has another name', `athletes set full_name = $1 where organization_id = '${OTHER}' and athlete_id = '${madeUpAthlete(1).id}'`, 'Somebody', 'Madeupathlete 01', TAKEN_OVER],
    ['the gym is suspended', `organizations set status = $1 where organization_id = '${OTHER}'`, 'suspended', 'active', { refused: 'NO_SUCH_ACTIVE_GYM', lines: [] }],
  ])('a later run refuses when %s', async (_, change, to, back, refusal) => {
    await db.query(`update pilot.${change}`, [to]);
    const before = await everything();
    expect(await load(OTHER, 1, true)).toEqual(refusal);
    expect(await everything()).toEqual(before);
    await db.query(`update pilot.${change}`, [back]);
    expect(await load(OTHER, 1, false)).toEqual({ refused: null, lines: [answer(1, 'already_there')] });
  });
});

// The whole path, 17 days ago: the history, the saved standing, and a lesson recorded by the app's own functions. Each test changes one
// fact by hand, with the table's triggers off, and puts it back.
describe('the five sessions after a lesson', () => {
  const now = new Date();
  const dayOf = (days: number) => gymDayIso(addGymDays(now, days - 17))!;
  const at = (days: number, clock: string) => parseInstantAsGymTime(`${dayOf(days)}T${clock}`)!;
  const after = (athletes: number, apply: boolean, when = now) => loadMadeUpLessonHistory({ organizationId: LESSONS, athletes, apply, part: 'after-lesson', now: when });
  const line = (athlete: number, result: string, over: object = {}) => ({ athlete, result, first_session: dayOf(0), fifth_session: dayOf(14), ...over });
  const byHand = async (sql: string, values: unknown[] = []) => {
    await db.query("set session_replication_role = 'replica'");
    try { await db.query(sql, values); } finally { await db.query("set session_replication_role = 'origin'"); }
  };
  const lessonOf: string[] = [];
  const admin = `organization_admin-${LESSONS}`;

  async function recordLesson(number: number, behaviourKey: string | null = MADE_UP_BEHAVIOUR_KEY): Promise<string> {
    const of = { organizationId: LESSONS, athleteId: madeUpAthlete(number).id };
    const protocol = await createProtocol({
      ...of, title: 'Made-up lesson', targetProblem: 'made up', hypothesis: 'made up', interventionDescription: 'made up', expectedOutcome: 'made up', behaviourKey, createdByAccountId: admin,
    });
    const { decision_id: decisionId } = await recordDecision({ ...of, decisionText: 'Made up', expectedOutcome: 'made up', decidedByAccountId: admin, decidedByRole: 'organization_admin' });
    const started = await startExecution({
      ...of, protocolId: protocol!.protocol_id, decisionId, actualStart: at(0, '14:00:00').toISOString(), trainedTaskContextKey: 'context:session', recordedByAccountId: admin,
    });
    const executionId = started!.execution_id;
    await closeExecution({ organizationId: LESSONS, executionId, outcome: 'completed', actualEnd: at(0, '14:30:00').toISOString(), adherence: 'delivered_as_planned' });
    return executionId;
  }

  beforeAll(async () => {
    const loaded = await loadMadeUpLessonHistory({ organizationId: LESSONS, athletes: 3, apply: true, now: at(0, '09:00:00') });
    expect(loaded.lines.map(({ result }) => result)).toEqual(['loaded', 'loaded', 'loaded']);
    await runKnowledgeLadderSweep({ apply: true, now: at(0, '10:00:00'), env: { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'true' } });
    await byHand('update pilot.knowledge_ladder_snapshots set created_at = $2 where organization_id = $1', [LESSONS, at(0, '11:00:00')]);
    lessonOf[1] = await recordLesson(1);
    lessonOf[2] = await recordLesson(2);
  });

  /** Lesson 1, its plan and the reports as they were. */
  let was: unknown;
  let before: Set<string>;
  beforeAll(async () => {
    [{ row: was }] = await rows('select to_jsonb(e) as row from pilot.intervention_executions e where execution_id = $1', [lessonOf[1]]);
    before = await everything();
  });
  const putBack = async () => {
    await byHand(`update pilot.intervention_executions e set (status, stop_change_reason, adherence, deviations, deviation_reason, actual_start, actual_end, decision_id, trained_task_context_key)
      = (x.status, x.stop_change_reason, x.adherence, x.deviations, x.deviation_reason, x.actual_start, x.actual_end, x.decision_id, x.trained_task_context_key)
      from jsonb_populate_record(null::pilot.intervention_executions, $2) x where e.execution_id = $1`, [lessonOf[1], was]);
    await byHand('update pilot.intervention_protocols set behaviour_key = $2 where protocol_id = (select protocol_id from pilot.intervention_executions where execution_id = $1)', [lessonOf[1], MADE_UP_BEHAVIOUR_KEY]);
    await byHand("delete from pilot.behaviour_observations where note = 'by hand'");
  };
  const NO_DAYS = { first_session: null, fifth_session: null };

  test('a dry run says what it would load, and one athlete without a lesson does not stop the next; nothing is kept', async () => {
    expect(await after(4, false)).toEqual({ refused: null, lines: [
      line(1, 'would_load'), line(2, 'would_load'), line(3, 'refused', { reason: 'NO_LESSON', ...NO_DAYS }), line(4, 'refused', { reason: 'ATHLETE_NOT_LOADED', ...NO_DAYS }),
    ] });
    expect(await everything()).toEqual(before);
  });

  const stamp = (days: number, clock: string) => `'${at(days, clock).toISOString()}'::timestamptz`;
  const lesson = (change: string) => `update pilot.intervention_executions set ${change} where execution_id = $1`;
  const reported = (days: number, clock: string) => `insert into pilot.behaviour_observations
      (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity, attribution_target, attribution_certainty,
       source_type, source_quality, interpretation, observer_account_id, author_role, note, observed_at)
    select organization_id, athlete_id, '${MADE_UP_BEHAVIOUR_KEY}', 'ep:' || gen_random_uuid(), 'day:${dayOf(days)}', 'context:session', 'live', 'counterexample', 'athlete', 'probable',
       'coach_tag', 'moderate', 'human_observed', 'coach-${LESSONS}', 'coach', 'by hand', ${stamp(days, clock)} from pilot.intervention_executions where execution_id = $1`;
  test.each<readonly [string, string, string | null, object]>([
    ['it has no start', lesson('actual_start = null'), 'LESSON_HAS_NO_START', NO_DAYS],
    ['its plan names no behaviour', 'update pilot.intervention_protocols set behaviour_key = null where protocol_id = (select protocol_id from pilot.intervention_executions where execution_id = $1)', 'LESSON_NAMES_NO_BEHAVIOUR', {}],
    ['it has no decision', lesson('decision_id = null'), 'LESSON_HAS_NO_DECISION', {}],
    ['it has no setting', lesson('trained_task_context_key = null'), 'LESSON_SETTING_NOT_IN_THE_REPORTS', {}],
    ['its setting is in no report', lesson("trained_task_context_key = 'context:competition'"), 'LESSON_SETTING_NOT_IN_THE_REPORTS', {}],
    ['it is in progress', lesson("status = 'in_progress'"), 'LESSON_NOT_FINISHED', {}],
    ['it was stopped', lesson("status = 'stopped', stop_change_reason = 'made up'"), 'LESSON_NOT_FINISHED', {}],
    ['it has no end', lesson('actual_end = null'), 'LESSON_NOT_FINISHED', {}],
    ['it was not delivered as planned', lesson("adherence = 'delivered_with_deviations', deviations = 'made up', deviation_reason = 'made up'"), 'LESSON_NOT_DELIVERED_AS_PLANNED', {}],
    ['it ended less than a day before the fifth session', lesson(`actual_end = ${stamp(13, '18:00:01')}`), 'LESSON_ENDED_TOO_LATE', {}],
    ['it ended a day before the fifth session', lesson(`actual_end = ${stamp(13, '18:00:00')}`), null, {}],
    ['it began before the standing was saved', lesson(`actual_start = ${stamp(0, '10:59:59')}`), 'NOT_ESTABLISHED_WHEN_THE_LESSON_BEGAN', {}],
    ['there is a report of that morning', reported(0, '09:00:00'), 'REPORTS_SINCE_THE_LESSON', {}],
    ['there is a report after it', reported(5, '18:00:00'), 'REPORTS_SINCE_THE_LESSON', {}],
    ['a coach reported it between the history and the lesson', reported(-5, '18:00:00'), 'REPORTS_BESIDE_THE_HISTORY', {}],
    ['it began a second before six', lesson(`actual_start = ${stamp(0, '17:59:59')}, actual_end = ${stamp(0, '19:00:00')}`), null, {}],
    ['it began at six, so its sessions are a day later', lesson(`actual_start = ${stamp(0, '18:00:00')}, actual_end = ${stamp(0, '19:00:00')}`), null, { first_session: dayOf(1), fifth_session: dayOf(15) }],
  ])('the athlete\'s own facts: %s', async (_name, change, reason, days) => {
    await byHand(change, [lessonOf[1]]);
    const changed = await everything();
    const result = await after(2, false);
    if (reason) expect(await after(1, true)).toEqual({ refused: null, lines: [result.lines[0]] });
    expect(await everything()).toEqual(changed);
    await putBack();
    expect(await everything()).toEqual(before);
    expect(result.lines).toEqual([line(1, reason ? 'refused' : 'would_load', { ...(reason && { reason }), ...days }), line(2, 'would_load')]);
  });

  test.each(['pattern_formation', 'observer_calibration'] as const)('the %s bar was replaced after the lesson began', async (kind) => {
    const bars = await rows('select policy_id, status from pilot.learning_policies where organization_id = $1', [LESSONS]);
    await putInForce(LESSONS, kind);
    expect((await after(1, true)).lines).toEqual([line(1, 'refused', { reason: 'NOT_ESTABLISHED_WHEN_THE_LESSON_BEGAN' })]);
    await byHand('delete from pilot.learning_policies where organization_id = $1 and policy_id <> all($2::uuid[])', [LESSONS, bars.map(({ policy_id }) => policy_id)]);
    await byHand("update pilot.learning_policies set status = 'active' where organization_id = $1", [LESSONS]);
    expect(await everything()).toEqual(before);
  });

  test.each([['on the behaviour', MADE_UP_BEHAVIOUR_KEY], ['that names no behaviour', null]])('a second lesson %s', async (_name, key) => {
    const second = await recordLesson(1, key);
    expect((await after(1, true)).lines).toEqual([line(1, 'refused', { reason: 'MORE_THAN_ONE_LESSON', ...NO_DAYS })]);
    await byHand('update pilot.intervention_executions set athlete_id = $2 where execution_id = $1', [second, 'ath-there-before']);
    expect((await after(1, false)).lines).toEqual([line(1, 'would_load')]);
    before = await everything();
  });

  test('a lesson of the athlete with the same id in another gym, and a report of another behaviour, are not read', async () => {
    for (const table of ['intervention_protocols', 'intervention_executions']) {
      await byHand(`insert into pilot.${table} select (jsonb_populate_record(t, jsonb_build_object('organization_id', $2::text))).* from pilot.${table} t
        where organization_id = $1`, [LESSONS, GYM]);
    }
    await byHand(reported(5, '18:00:00'), [lessonOf[1]]);
    await byHand("update pilot.behaviour_observations set behaviour_key = 'another' where note = 'by hand'");
    expect((await after(1, false)).lines).toEqual([line(1, 'would_load')]);
    for (const table of ['intervention_protocols', 'intervention_executions']) await byHand(`delete from pilot.${table} where organization_id = $1`, [GYM]);
    await byHand("delete from pilot.behaviour_observations where note = 'by hand'");
    expect(await everything()).toEqual(before);
  });

  test('the fifth session has to be over, which is asked last, and its day is said', async () => {
    await byHand(lesson("status = 'in_progress'"), [lessonOf[1]]);
    expect((await after(1, true, at(10, '12:00:00'))).lines).toEqual([line(1, 'refused', { reason: 'LESSON_NOT_FINISHED' })]);
    await putBack();
    expect((await after(1, true, at(14, '18:04:59'))).lines).toEqual([line(1, 'refused', { reason: 'FIFTH_SESSION_NOT_OVER_YET' })]);
    expect((await after(1, false, at(14, '18:05:00'))).lines).toEqual([line(1, 'would_load')]);
    expect(await everything()).toEqual(before);
  });

  test('a lesson whose start was corrected is one lesson, and the sessions follow its new day; a second run finds them', async () => {
    const corrected = await correctExecution({
      organizationId: LESSONS, executionId: lessonOf[2], correctionReason: 'made up', actualStart: at(1, '14:00:00').toISOString(), actualEnd: at(1, '14:30:00').toISOString(), correctedByAccountId: admin,
    });
    lessonOf[2] = corrected!.execution_id;
    before = await everything();
    const days = { first_session: dayOf(1), fifth_session: dayOf(15) };
    expect(await after(2, true)).toEqual({ refused: null, lines: [line(1, 'loaded'), line(2, 'loaded', days)] });
    const loaded = await everything();
    expect(gone(before, loaded)).toEqual([]);
    expect(gone(loaded, before).map((row) => row.split(' ')[0])).toEqual(Array.from({ length: 2 * REPORTS_PER_ATHLETE['after-lesson'] }, () => 'behaviour_observations'));
    expect(await after(2, true)).toEqual({ refused: null, lines: [line(1, 'already_there'), line(2, 'already_there', days)] });
    expect(await everything()).toEqual(loaded);
    // A dry run keeps nothing, and a row it had to put back for a made-up coach neither.
    const [{ member }] = await rows('select to_jsonb(m) as member from pilot.organization_memberships m where account_id = $1', [madeUpCoaches(LESSONS)[0]]);
    await byHand('delete from pilot.organization_memberships where account_id = $1', [madeUpCoaches(LESSONS)[0]]);
    const without = await everything();
    expect((await after(2, false)).lines).toEqual([line(1, 'already_there'), line(2, 'already_there', days)]);
    expect((await loadMadeUpLessonHistory({ organizationId: LESSONS, athletes: 1, apply: false })).lines).toMatchObject([{ result: 'already_there' }]);
    expect(await everything()).toEqual(without);
    await byHand('insert into pilot.organization_memberships select * from jsonb_populate_record(null::pilot.organization_memberships, $1)', [member]);
    expect(await everything()).toEqual(loaded);
    expect(await rows(
      `select session_key as day, count(*)::int as reports, count(distinct episode_id)::int as chances, count(distinct observer_account_id)::int as coaches,
              count(*) filter (where polarity = 'occurrence')::int as faults
         from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2 and observed_at > $3 group by 1 order by 1`, [LESSONS, madeUpAthlete(1).id, at(0, '14:00:00')],
    )).toEqual([0, 2, 7, 9, 14].map((day) => ({ day: `day:${dayOf(day)}`, reports: 12, chances: 6, coaches: 2, faults: 0 })));
    // One of them is not there any more: it is not the same five sessions, and no more are added.
    await byHand("update pilot.behaviour_observations set polarity = 'occurrence' where organization_id = $1 and athlete_id = $2 and observed_at = $3", [LESSONS, madeUpAthlete(1).id, at(14, '18:05:00')]);
    expect((await after(1, true)).lines).toEqual([line(1, 'refused', { reason: 'REPORTS_SINCE_THE_LESSON' })]);
    await byHand("update pilot.behaviour_observations set polarity = 'counterexample' where organization_id = $1 and athlete_id = $2 and observed_at = $3", [LESSONS, madeUpAthlete(1).id, at(14, '18:05:00')]);
    expect(await everything()).toEqual(loaded);
    // Nor are five more when the lesson's start is put after them: they are beside the history then, and not since the lesson.
    await byHand(lesson(`actual_start = ${stamp(15, '14:00:00')}, actual_end = ${stamp(15, '14:30:00')}`), [lessonOf[1]]);
    expect((await after(1, true, at(40, '12:00:00'))).lines).toEqual([line(1, 'refused', { reason: 'REPORTS_BESIDE_THE_HISTORY', first_session: dayOf(15), fifth_session: dayOf(29) })]);
    await putBack();
    expect(await everything()).toEqual(loaded);
  });

  test('the app judges both lessons "improved after" from these rows, and neither with any one session a day sooner', async () => {
    await ratifyLearningPolicy({
      organizationId: LESSONS, kind: 'athlete_lesson', parameters: APPROVED_LESSON_POLICY_V2, citations: APPROVED_LESSON_POLICY_V2_CITATIONS, ratifiedByAccountId: admin, ratifiedByRole: 'organization_admin',
    });
    for (const executionId of lessonOf.slice(1)) {
      await reviewOutcome({
        organizationId: LESSONS, executionId, performanceResult: 'improved', performanceNotes: 'made up', hypothesisResult: 'supported', learningSignal: 'prior_belief_strengthened', reviewedByAccountId: admin,
      });
    }
    // The review was written a moment ago: the run of tomorrow reads it.
    const reviewPoint = lastClosedReviewPoint(addGymDays(now, 1))!.asOf;
    const judged = async (number: number) => {
      const answer = await evaluateLessons({ organizationId: LESSONS, athleteId: madeUpAthlete(number).id, behaviourKey: MADE_UP_BEHAVIOUR_KEY, reviewPoint });
      if (answer.state !== 'judged' || answer.lessons.length !== 1 || answer.lessons[0].state !== 'looked') return answer;
      const [{ look, watch }] = answer.lessons;
      return [look.evaluation.blockers, watch.state === 'watched' && watch.standing === 'standing' ? watch.decision.label : watch];
    };
    for (const number of [1, 2]) expect(await judged(number)).toEqual([[], 'improved_after']);
    for (const day of [2, 7, 9, 14]) {
      const shift = (days: number) => byHand(
        `update pilot.behaviour_observations set observed_at = observed_at + make_interval(days => $4), session_key = $5
          where organization_id = $1 and athlete_id = $2 and session_key = $3`,
        [LESSONS, madeUpAthlete(1).id, `day:${dayOf(days < 0 ? day : day - 1)}`, days, `day:${dayOf(days < 0 ? day - 1 : day)}`]);
      await shift(-1);
      expect(await judged(1)).toEqual([['CODED_MORE_OFTEN_THAN_TESTED'], expect.objectContaining({ standing: 'no_label' })]);
      await shift(1);
    }
    expect(await judged(1)).toEqual([[], 'improved_after']);
  });

  test('the nightly job finds and judges both by itself: held while lesson rows are, and each saved once when they are not', async () => {
    // Reviewed in time for the last day that is over.
    await byHand('update pilot.intervention_outcome_reviews set reviewed_at = $2 where organization_id = $1', [LESSONS, at(15, '12:00:00')]);
    const night = async (apply: boolean) => {
      const { failed, lessons } = await runKnowledgeLadderSweep({ apply, now, env: { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'true' } });
      expect({ failed, lessons }).toMatchObject({ failed: 0, lessons: { pairs: 3, answers: { looked: 2 }, failed: 0, out_of_time: 0, not_reached: { with_a_standing_label: 0, others: 0 } } });
      // The gym's other athlete has a lesson too, and it stands on no standing.
      expect(lessons.outcomes.nothing_to_save).toBe(1);
      return Object.entries({ ...lessons.outcomes, rows: lessons.rows }).filter(([name, count]) => name !== 'nothing_to_save' && count > 0);
    };
    const saved = () => rows(`select athlete_id, lesson_label from pilot.knowledge_ladder_snapshots where policy_kind = 'athlete_lesson' order by athlete_id`);
    for (const apply of [false, true]) expect(await night(apply)).toEqual([['held', 2], ['rows', 2]]);
    expect(await saved()).toEqual([]);
    await db.query('alter table pilot.knowledge_ladder_snapshots drop constraint pilot_knowledge_ladder_snapshots_lesson_hold_check');
    mockHold.held = false;
    try {
      expect(await night(false)).toEqual([['would_write', 2], ['rows', 2]]);
      expect(await saved()).toEqual([]);
      expect(await night(true)).toEqual([['written', 2], ['rows', 2]]);
      expect(await night(true)).toEqual([['unchanged', 2]]);
      expect(await saved()).toEqual([1, 2].map((number) => ({ athlete_id: madeUpAthlete(number).id, lesson_label: 'improved_after' })));
    } finally {
      mockHold.held = true;
    }
  });
});
