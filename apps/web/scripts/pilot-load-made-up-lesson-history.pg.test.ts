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
import { runKnowledgeLadderSweep } from '../src/server/pilot/knowledgeLadderSweep';
import { lastClosedReviewPoint } from '../src/server/pilot/knowledgeLadderWriter';
import { type LearningPolicyRow, listActiveLearningPolicies, ratifyLearningPolicy } from '../src/server/pilot/learningPolicies';
import { APPROVED_CITATIONS_V1, APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from '../src/server/pilot/learningPolicyApprovedV1';
import { judgeLessons } from '../src/server/pilot/lessonJudgement';
import { APPROVED_LESSON_POLICY_V2 } from '../src/server/pilot/lessonPolicyApprovedV2';
import * as store from '../src/server/pilot/patterns/fromStore';
import { loadMadeUpLessonHistory, MADE_UP_BEHAVIOUR_KEY, madeUpAthlete, madeUpCoaches, REPORTS_PER_ATHLETE } from './pilot-made-up-lesson-history-rows';

jest.setTimeout(300_000);
jest.mock('../src/server/pilot/patterns/fromStore', () => {
  const actual = jest.requireActual('../src/server/pilot/patterns/fromStore');
  return { ...actual, evaluateStoredPatternStanding: jest.fn(actual.evaluateStoredPatternStanding) };
});
const evaluate = jest.mocked(store.evaluateStoredPatternStanding);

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
const BARS: Record<string, Array<'pattern_formation' | 'observer_calibration'>> = {
  [GYM]: ['pattern_formation', 'observer_calibration'],
  [TAKEN]: ['pattern_formation', 'observer_calibration'],
  [OTHER]: ['pattern_formation', 'observer_calibration'],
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
      accounts: 2, organization_memberships: 2, account_profiles: 2, behaviour_keys: 1, athletes: 2, behaviour_observations: 2 * REPORTS_PER_ATHLETE,
    });

    expect(await load(GYM, 3, true)).toEqual({ refused: null, lines: [answer(1, 'already_there'), answer(2, 'already_there'), answer(3, 'loaded')] });
    const three = await everything();
    expect(gone(two, three)).toEqual([]);
    expect(added(two, three)).toEqual({ athletes: 1, behaviour_observations: REPORTS_PER_ATHLETE });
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
    expect(stored).toHaveLength(REPORTS_PER_ATHLETE);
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
