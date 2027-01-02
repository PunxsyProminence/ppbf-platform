// Real PostgreSQL test for the lesson evaluator's reads and the rows its answers make (lessonEvaluator.ts, lessonRow.ts; issue
// 3005's lesson-evaluator item, PRs 5b and 6b).
//
// What needs a real database to prove: which executions, reports, visits and snapshots the reads hand to the judging and which
// they leave out; that all of them are of one snapshot, read-only; that a stored record is judged end to end; that no report
// is read when the bars or the behaviour's direction already stop it; that no lesson row can be saved while lesson rows are held;
// and, with both holds out of the way, that the table takes the row of every answer and the next night goes on from it, and that the
// saving keeps nothing judged from a record that has moved since. What the judging makes of a record is lessonJudgement.test.ts.
//
// Rows are seeded with triggers and foreign keys off (session_replication_role), because a pattern snapshot's own guard takes
// its time from the clock and these lessons began months ago. The app's own connections have them on. Each test has an athlete
// and a behaviour of its own. Disposable local embedded Postgres only. Every name, id and number is invented.

import { type ChildProcessByStdio, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { parseInstantAsGymTime } from '../../lib/gymTime';
import { readBehaviourReadingsForEvaluation, windowEpisodeId } from './behaviourObservations';
import { closePool, withTransaction } from './db';
import { insertLadderSnapshot, KNOWLEDGE_LADDER_WRITER_ENV, LESSON_ALGORITHM_VERSION, type LadderSnapshotRow } from './knowledgeLadderWriter';
import * as policies from './learningPolicies';
import { APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from './learningPolicyApprovedV1';
import { evaluateLessons, readLessonRecord, saveLessons, type LessonSaveOptions, type LessonSubject } from './lessonEvaluator';
import * as judgement from './lessonJudgement';
import { APPROVED_LESSON_POLICY_V2 } from './lessonPolicyApprovedV2';
import type { LessonRowEvaluation } from './lessonRow';

jest.setTimeout(300_000);
jest.mock('./learningPolicies', () => {
  const actual = jest.requireActual('./learningPolicies');
  return { ...actual, listActiveLearningPolicies: jest.fn(actual.listActiveLearningPolicies) };
});
// The writer's hold, replaced: lessonRowsHeld.ts is the one thing in the app that holds lesson rows (F6).
const mockHold = { held: true };
jest.mock('./lessonJudgement', () => {
  const actual = jest.requireActual('./lessonJudgement');
  return { ...actual, judgeLessons: jest.fn(actual.judgeLessons) };
});
jest.mock('./lessonRowsHeld', () => ({ get LESSON_ROWS_HELD() { return mockHold.held; } }));
const listPolicies = jest.mocked(policies.listActiveLearningPolicies);
const readPolicies = jest.requireActual<typeof policies>('./learningPolicies').listActiveLearningPolicies;

const DATA_DIR = path.join(os.tmpdir(), `ppbf-lesson-evaluator-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE = 'ppbf_test_lesson_evaluator';
/** Ends every connection to the database but its own and KEEP's: run in a process of its own, while this one is busy. */
const CUT_THE_POOL = `const { Client } = require('pg'); (async () => {
  const client = new Client({ connectionString: process.env.AZURE_POSTGRES_CONNECTION_STRING });
  await client.connect();
  await client.query("select pg_terminate_backend(pid) from pg_stat_activity where backend_type = 'client backend' and pid not in (pg_backend_pid(), $1)".replace('$1', Number(process.env.KEEP)));
  await client.end();
})().catch(() => process.exit(1));`;
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const ORG = 'org-le-1';
/** A gym with a pattern and a calibration bar and no lesson bar. */
const NO_BAR_ORG = 'org-le-2';
const TEAMMATE = 'ath-le-teammate';
interface Bars { lesson: string; pattern: string; calibration: string }
const BARS: Bars = { lesson: '', pattern: '', calibration: '' };

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;

/** Day 0 is 1 May 2026. */
const dayOf = (day: number): string => new Date(Date.UTC(2026, 4, 1) + day * 86_400_000).toISOString().slice(0, 10);
const at = (day: number, clock = '18:00:00'): string => parseInstantAsGymTime(`${dayOf(day)}T${clock}`)!.toISOString();
const plus = (time: string, minutes: number): string => new Date(Date.parse(time) + minutes * 60_000).toISOString();
const endOf = (day: number): string => new Date(Date.parse(at(day + 1, '00:00:00')) - 1).toISOString();

const insert = async (table: string, row: Record<string, unknown>): Promise<void> => {
  const names = Object.keys(row);
  await db.query(`insert into pilot.${table} (${names.join(', ')}) values (${names.map((_, index) => `$${index + 1}`).join(', ')})`, Object.values(row));
};

interface Report { org?: string; athlete: string; key: string; day: number; episode?: string; coach?: string; shown?: boolean; setting?: string; over?: Record<string, unknown> }
async function report({ org = ORG, athlete, key, day, episode = `ep:${randomUUID()}`, coach = 'coach-a', shown = true, setting = 'context:session', over = {} }: Report): Promise<string> {
  const id = randomUUID();
  await insert('behaviour_observations', {
    observation_id: id, organization_id: org, athlete_id: athlete, behaviour_key: key, episode_id: episode, session_key: `day:${dayOf(day)}`,
    task_context_key: setting, task_constraint: 'live', polarity: shown ? 'occurrence' : 'counterexample', attribution_target: 'athlete',
    attribution_certainty: 'probable', source_type: 'coach_tag', source_quality: 'moderate', interpretation: 'human_observed',
    observer_account_id: coach, author_role: 'coach', observed_at: at(day), ...over,
  });
  return id;
}
const SETTINGS = ['context:session', 'context:open_floor', 'context:assessment', 'context:session', 'context:open_floor', 'context:assessment'];
/** Six chances a minute apart, coded alike by two coaches; `faults` of them show it. */
async function session(athlete: string, key: string, day: number, faults: number, org = ORG): Promise<void> {
  for (const [chance, setting] of SETTINGS.entries()) {
    const episode = `ep:${randomUUID()}`;
    for (const coach of ['coach-a', 'coach-b']) await report({ org, athlete, key, day, episode, coach, setting, shown: chance < faults, over: { observed_at: plus(at(day), chance) } });
  }
}

const KINDS = {
  lesson: ['athlete_lesson', APPROVED_LESSON_POLICY_V2], pattern: ['pattern_formation', APPROVED_PATTERN_FORMATION_V1],
  calibration: ['observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1],
} as const;
/** Puts a bar in force; a second version takes the place of the first. */
async function ratify(org: string, bar: keyof Bars, parameters: unknown = KINDS[bar][1]): Promise<string> {
  const [id, kind] = [randomUUID(), KINDS[bar][0]];
  const earlier = (await db.query<{ policy_id: string }>(
    "update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_kind = $2 and status = 'active' returning policy_id", [org, kind],
  )).rows[0];
  await insert('learning_policies', {
    policy_id: id, organization_id: org, policy_kind: kind, version: earlier ? 2 : 1, status: 'active', parameters: JSON.stringify(parameters), citations: '["made-up"]',
    ratified_by_account_id: 'office', ratified_by_role: 'organization_admin', ratified_at: at(-200), supersedes_policy_id: earlier?.policy_id ?? null,
  });
  return id;
}
/** A gym with these bars in force. */
async function gym(org: string, bars: readonly (keyof Bars)[] = ['lesson', 'pattern', 'calibration']): Promise<Bars> {
  await insert('organizations', { organization_id: org, organization_name: org, status: 'active' });
  const ids: Bars = { lesson: '', pattern: '', calibration: '' };
  for (const bar of bars) ids[bar] = await ratify(org, bar);
  return ids;
}

let made = 0;
/** An athlete and a behaviour nobody else has, better when it shows less often. */
async function subject(over: { org?: string; direction?: string | null; reviewPoint?: string } = {}): Promise<LessonSubject> {
  made += 1;
  const { org = ORG, direction = 'decrease', reviewPoint = endOf(50) } = over;
  await insert('behaviour_keys', {
    organization_id: org, behaviour_key: `behaviour_${made}`, label: `Behaviour ${made}`, skill_id: 'SK-JAB-01', created_by_account_id: 'coach-a', improvement_direction: direction,
  });
  await insert('athletes', {
    organization_id: org, athlete_id: `ath-le-${made}`, full_name: 'Made Up', dob: '2012-01-01', weight_class: 'n/a', gym_status: 'active', emergency_contact: 'n/a',
    active_flag: true, coach_id: 'coach-a', created_at: at(-200), updated_at: at(-200),
  });
  return { organizationId: org, athleteId: `ath-le-${made}`, behaviourKey: `behaviour_${made}`, reviewPoint };
}
async function protocol(of: LessonSubject, key: string | null = of.behaviourKey): Promise<string> {
  const id = `protocol-${randomUUID()}`;
  await insert('intervention_protocols', {
    organization_id: of.organizationId, protocol_id: id, lineage_id: id, title: 'A drill', target_problem: 'p', hypothesis: 'h',
    intervention_description: 'd', expected_outcome: 'o', created_by_account_id: 'coach-a', behaviour_key: key,
  });
  return id;
}
async function execution(of: LessonSubject, id: string, over: Record<string, unknown> = {}): Promise<string> {
  await insert('intervention_executions', {
    organization_id: of.organizationId, execution_id: id, lineage_id: `lineage-${id}`, athlete_id: of.athleteId, decision_id: randomUUID(),
    protocol_id: over.protocol_id ?? await protocol(of), protocol_version: 1, recorded_by_account_id: 'coach-a', actual_start: at(32),
    actual_end: at(32, '18:30:00'), status: 'completed', adherence: 'delivered_as_planned', trained_task_context_key: SETTINGS[0], ...over,
  });
  return id;
}
async function snapshot(of: LessonSubject, savedAt: string, over: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await insert('knowledge_ladder_snapshots', {
    snapshot_id: id, organization_id: of.organizationId, athlete_id: of.athleteId, behaviour_key: of.behaviourKey, policy_kind: 'pattern_formation',
    policy_id: BARS.pattern, policy_version: 1, calibration_policy_id: BARS.calibration, calibration_policy_version: 1, evidence_cutoff: savedAt,
    algorithm_version: 'made-up', admitted_observation_ids: [randomUUID()], tier: 'established', evaluation: '{}', created_at: savedAt, ...over,
  });
  return id;
}
const recordOf = (of: LessonSubject) => withTransaction(async (client) => {
  await client.query('set transaction isolation level repeatable read, read only');
  return readLessonRecord(client, of);
});

beforeAll(async () => {
  port = await new Promise((resolve, reject) => {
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

  await db.query('set session_replication_role = replica');
  Object.assign(BARS, await gym(ORG));
  await gym(NO_BAR_ORG, ['pattern', 'calibration']);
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
afterEach(() => { listPolicies.mockImplementation(readPolicies); });

/** The whole record of a lesson that meets everything: the same one as lessonJudgement.test.ts's control. */
async function lessonThatWorked(over: Parameters<typeof subject>[0] = {}, bars: Bars = BARS): Promise<LessonSubject> {
  const of = await subject(over);
  const [org, key] = [of.organizationId, of.behaviourKey];
  for (const day of [-3, 1, 8, 15, 22, 29, 36, 43, 50, 57]) await session(TEAMMATE, key, day, 3, org);
  for (const day of [0, 3, 7, 10, 14, 17, 21, 24, 28, 31]) await session(of.athleteId, key, day, 6, org);
  for (const day of [35, 38, 42, 45, 49]) await session(of.athleteId, key, day, 0, org);
  await snapshot(of, endOf(28), { policy_id: bars.pattern, calibration_policy_id: bars.calibration });
  await execution(of, `lesson-${of.athleteId}`);
  await insert('intervention_outcome_reviews', {
    organization_id: of.organizationId, review_id: `review-${of.athleteId}`, execution_id: `lesson-${of.athleteId}`, performance_result: 'improved',
    performance_notes: 'n', hypothesis_result: 'supported', learning_signal: 'prior_belief_strengthened', reviewed_by_account_id: 'coach-a', reviewed_at: at(49, '20:00:00'), status: 'active',
  });
  return of;
}

test('a stored record is judged end to end: the lesson that meets everything stands as "improved after"', async () => {
  const of = await lessonThatWorked();
  const answer = await evaluateLessons(of);
  if (answer.state !== 'judged' || answer.lessons[0]?.state !== 'looked') throw new Error(JSON.stringify(answer));
  const { executionId, look, watch } = answer.lessons[0];
  expect(executionId).toBe(`lesson-${of.athleteId}`);
  expect(look.evaluation.blockers).toEqual([]);
  expect(look.baselineFrom).toBe(at(-53, '00:00:00'));
  expect(watch).toMatchObject({ state: 'watched', standing: 'standing', decision: { label: 'improved_after' } });
});

describe('which executions', () => {
  test('every current one on the behaviour begun by the review point or at no known time, and every one whose protocol names none', async () => {
    const of = await subject();
    const [mine, unnamed, another] = [await protocol(of), await protocol(of, null), await protocol(of, 'another_behaviour')];
    await execution(of, 'e-delivered', { protocol_id: mine, actual_start: at(10) });
    await execution(of, 'e-undelivered', { protocol_id: mine, actual_start: at(20), adherence: 'not_delivered' });
    await execution(of, 'e-running', { protocol_id: mine, actual_start: endOf(50), actual_end: null, status: 'in_progress' });
    await execution(of, 'e-no-start', { protocol_id: mine, actual_start: null, actual_end: null, status: 'in_progress' });
    await execution(of, 'e-unreadable', { protocol_id: mine, actual_start: 'infinity', actual_end: null });
    await execution(of, 'e-unnamed', { protocol_id: unnamed, actual_start: at(5) });
    // Not these: replaced by a correction, after the review point, on another behaviour, another athlete's, another gym's.
    await execution(of, 'e-replaced', { protocol_id: mine, status: 'superseded' });
    await execution(of, 'e-tomorrow', { protocol_id: mine, actual_start: at(51, '00:00:00'), actual_end: null });
    await execution(of, 'e-elsewhere', { protocol_id: another });
    await execution({ ...of, athleteId: 'someone-else' }, 'e-someone', { protocol_id: mine });
    await execution({ ...of, organizationId: NO_BAR_ORG }, 'e-other-gym');
    const { executions } = await recordOf(of);
    expect(executions.map(({ executionId, protocolId, behaviourKey, startedAt, endedAt, adherence, inputs }) => (
      [executionId, protocolId === mine, behaviourKey, startedAt, endedAt, adherence, inputs.gaps]))).toEqual([
      ['e-unnamed', false, null, at(5), at(32, '18:30:00'), 'delivered_as_planned', ['NO_BEHAVIOUR_KEY']],
      ['e-delivered', true, of.behaviourKey, at(10), at(32, '18:30:00'), 'delivered_as_planned', []],
      ['e-undelivered', true, of.behaviourKey, at(20), at(32, '18:30:00'), 'not_delivered', []],
      ['e-running', true, of.behaviourKey, endOf(50), null, 'delivered_as_planned', []],
      ['e-unreadable', true, of.behaviourKey, 'Infinity', null, 'delivered_as_planned', ['NO_ACTUAL_START']],
      ['e-no-start', true, of.behaviourKey, null, null, 'delivered_as_planned', ['NO_ACTUAL_START']],
    ]);
  });

  test('each with the pattern snapshot current when it began, replaced since or not, and whether that was established', async () => {
    const of = await subject();
    const mine = await protocol(of);
    // Saved first, and established, but a teammate's, of another behaviour, or another gym's.
    for (const other of [{ athlete_id: TEAMMATE }, { behaviour_key: 'another_behaviour' }, { organization_id: NO_BAR_ORG }]) {
      await snapshot(of, at(1), { evidence_cutoff: endOf(0), ...other });
    }
    const emerging = await snapshot(of, at(5), { tier: 'emerging' });
    const first = await snapshot(of, at(15), { evidence_cutoff: endOf(14) });
    const lapsed = await snapshot(of, at(25), { tier: null });
    await snapshot(of, at(30), { evidence_cutoff: endOf(29) });
    await insert('knowledge_ladder_supersessions', { organization_id: ORG, superseded_snapshot_id: first, superseding_snapshot_id: lapsed });
    for (const [id, day] of [['p-before', 2], ['p-emerging', 10], ['p-established', 20], ['p-lapsed', 27]] as const) await execution(of, id, { protocol_id: mine, actual_start: at(day) });
    const record = await recordOf(of);
    expect(record.executions.map((each) => [each.executionId, each.patternSnapshotId, each.patternEstablishedWhenBegun])).toEqual([
      ['p-before', null, false], ['p-emerging', emerging, false], ['p-established', first, true], ['p-lapsed', lapsed, false],
    ]);
    // The bars an established one was saved under are those in force, which is what makes the database answer yes.
    const under = { pattern: BARS.pattern, calibration: BARS.calibration };
    expect(record.executions.map((each) => each.establishedUnder)).toEqual([null, null, under, null]);
    // The first established one ever saved, though it was replaced and another came after it.
    expect(record.firstEstablishedCutoff).toBe(endOf(14));
  });

  test('none on the behaviour itself: nothing is answered and no report is read', async () => {
    const of = await subject();
    await report({ athlete: of.athleteId, key: of.behaviourKey, day: 3 });
    await execution(of, 'only-unnamed', { protocol_id: await protocol(of, null) });
    expect(await recordOf(of)).toMatchObject({ executions: [], gymReadings: [] });
    expect(await evaluateLessons(of)).toEqual({ state: 'judged', lessons: [], rows: [] });
  });
});

test('which reports: the gym\'s of this behaviour, with the replaced ones and what names them; not the hidden, the de-identified or another gym\'s', async () => {
  const of = await subject();
  await execution(of, `reports-${of.athleteId}`);
  const mine = { athlete: of.athleteId, key: of.behaviourKey };
  const original = await report({ ...mine, day: 3 });
  const revision = await report({ ...mine, day: 3, shown: false, over: { supersedes_observation_id: original } });
  const failed = await report({ ...mine, day: 3, over: { supersedes_observation_id: revision, source_quality: 'failed' } });
  const teammate = await report({ ...mine, athlete: TEAMMATE, day: 4, over: { fatigue_context: 'fatigued' } });
  await report({ ...mine, athlete: `anon_${randomUUID()}`, day: 5, over: { deidentified_at: at(6) } });
  await report({ ...mine, key: 'another_behaviour', day: 5 });
  await report({ ...mine, org: NO_BAR_ORG, day: 5 });
  // A tap of a window still open, and one of a window that was closed.
  const taps: string[] = [];
  for (const closed_at of [null, at(8)]) {
    const window_id = randomUUID();
    await insert('behaviour_observations_windows', {
      organization_id: ORG, window_id, athlete_id: TEAMMATE, behaviour_key: of.behaviourKey, run_id: 'run', context_kind: 'context', context_id: 'session',
      task_constraint: 'live', chances: 10, opened_by_role: 'coach', opened_at: at(7), closed_at,
    });
    taps.push(await report({ ...mine, athlete: TEAMMATE, day: 7, episode: windowEpisodeId(ORG, window_id, 10) }));
  }
  // A tap of a pose draft still open.
  const draft_id = randomUUID();
  await insert('behaviour_observations_drafts', {
    organization_id: ORG, draft_id, athlete_id: TEAMMATE, behaviour_key: of.behaviourKey, video_session_id: 'video', clip_sha256: 'a'.repeat(64), rule: 'made-up-1',
    model_name: 'made-up', model_sha256: 'b'.repeat(64), model_precision: 'fp32', model_runtime: 'made-up', crop_from: 'truth', altered: [], ontology_version: 'boxing-ontology-1.0',
    run_file_sha256: 'c'.repeat(64), chances_from: 'generator', synthetic: true, filmed_on: dayOf(7), task_context_key: 'context:session', task_constraint: 'live',
  });
  await report({ ...mine, athlete: TEAMMATE, day: 7, over: { draft_id, draft_chance: 1 } });
  const { gymReadings } = await recordOf(of);
  expect(gymReadings.map((row) => row.observation_id).sort()).toEqual([original, revision, failed, teammate, taps[1]].sort());
  expect(gymReadings.find((row) => row.observation_id === failed)).toMatchObject({ supersedes_observation_id: revision, source_quality: 'failed', athlete_id: of.athleteId });
  // Every report the pattern evaluation reads too comes as that read gives it, field by field.
  const evaluated = await withTransaction((client) => readBehaviourReadingsForEvaluation(client, ORG, of.behaviourKey));
  expect(evaluated.map((row) => row.observation_id)).toContain(teammate);
  expect(evaluated).toEqual(gymReadings.filter((row) => evaluated.some((each) => each.observation_id === row.observation_id)));
});

test('which visits: the days marked present, not the excused, from the first lesson\'s day to the review point', async () => {
  const of = await subject();
  const mine = await protocol(of);
  await execution(of, `visits-${of.athleteId}`, { protocol_id: mine, actual_start: at(32) });
  await execution(of, `visits-first-${of.athleteId}`, { protocol_id: mine, actual_start: at(20, '23:30:00') });
  for (const [day, status] of [[18, 'present'], [19, 'present'], [20, 'present'], [25, 'absent'], [26, 'excused'], [50, 'present'], [51, 'present']] as const) {
    await insert('attendance', { organization_id: ORG, attendance_id: randomUUID(), athlete_id: of.athleteId, attendance_date: dayOf(day), status });
  }
  // Neither is this athlete's visit to this gym: a teammate's, and one at another gym under the same athlete id.
  for (const [organization_id, athlete_id, day] of [[ORG, TEAMMATE, 30], [NO_BAR_ORG, of.athleteId, 31]] as const) {
    await insert('attendance', { organization_id, attendance_id: randomUUID(), athlete_id, attendance_date: dayOf(day), status: 'present' });
  }
  expect([...(await recordOf(of)).visitDays!].sort()).toEqual([dayOf(20), dayOf(50)]);
  // One whose protocol names no behaviour sets the first day too.
  await execution(of, `visits-unnamed-${of.athleteId}`, { protocol_id: await protocol(of, null), actual_start: at(19) });
  expect([...(await recordOf(of)).visitDays!].sort()).toEqual([dayOf(19), dayOf(20), dayOf(50)]);
  // A start in the first century, which only a direct write could store, reads as that year and takes no visit away.
  await execution(of, `visits-old-${of.athleteId}`, { protocol_id: mine, actual_start: '0012-12-30T22:00:00Z' });
  expect([...(await recordOf(of)).visitDays!].sort()).toEqual([dayOf(18), dayOf(19), dayOf(20), dayOf(50)]);
});

/** Every statement the app's own connections send while `run` is going. */
async function statements(run: () => Promise<unknown>): Promise<string[]> {
  const sent = jest.spyOn(Client.prototype, 'query');
  try {
    await run();
    return sent.mock.calls.map(([text], index) => (sent.mock.contexts[index] === db ? '' : typeof text === 'string' ? text : '')).filter(Boolean);
  } finally {
    sent.mockRestore();
  }
}

describe('the one transaction', () => {
  // The lessons that have a row are looked up by it, so the row can be replaced; there is none here.
  test('no lesson bar in force, or a behaviour that is not better less often: said by name, and no report is read, nor a lesson but its id', async () => {
    // The same behaviour name in another gym, better less often there and stored first, says nothing here.
    for (const next of [made + 2, made + 3]) {
      await insert('behaviour_keys', {
        organization_id: NO_BAR_ORG, behaviour_key: `behaviour_${next}`, label: `behaviour_${next}`, skill_id: 'SK-JAB-01', created_by_account_id: 'coach-a', improvement_direction: 'decrease',
      });
    }
    const [noBar, more, unknown] = [await subject({ org: NO_BAR_ORG }), await subject({ direction: 'increase' }), await subject({ direction: null })];
    for (const [of, reason] of [[noBar, 'NO_LESSON_BAR_IN_FORCE'], [more, 'BETTER_IS_NOT_LESS_OFTEN'], [unknown, 'BETTER_IS_NOT_LESS_OFTEN']] as const) {
      await execution(of, `stopped-${of.athleteId}`);
      const sent = await statements(async () => expect(await evaluateLessons(of)).toMatchObject({ state: 'not_judged', reason }));
      expect(sent.filter((text) => /behaviour_observations/.test(text))).toEqual([]);
      expect(sent.filter((text) => /from pilot\.intervention_executions/.test(text))).toEqual(
        reason === 'NO_LESSON_BAR_IN_FORCE' ? [] : [expect.stringMatching(/^select e\.execution_id from pilot\.intervention_executions/)]);
      expect(sent.filter((text) => /knowledge_ladder_snapshots/.test(text))).toHaveLength(reason === 'NO_LESSON_BAR_IN_FORCE' ? 0 : 1);
    }
  });

  test('it is one read-only snapshot: a report saved while it reads is not in it, and nothing can be written on it', async () => {
    const of = await subject();
    await execution(of, `snapshot-${of.athleteId}`);
    const before = await report({ athlete: of.athleteId, key: of.behaviourKey, day: 3 });
    let refusal: unknown;
    listPolicies.mockImplementation(async (organizationId) => {
      const rows = await readPolicies(organizationId);
      // Another connection commits a report and a lesson after the first read.
      await report({ athlete: of.athleteId, key: of.behaviourKey, day: 4 });
      await execution(of, `snapshot-late-${of.athleteId}`);
      return rows;
    });
    const sent = await statements(async () => {
      const record = await recordOf(of);
      expect(record.gymReadings.map((row) => row.observation_id)).toEqual([before]);
      expect(record.executions).toHaveLength(1);
    });
    expect(sent.slice(0, 2)).toEqual(['BEGIN', 'set transaction isolation level repeatable read, read only']);
    listPolicies.mockImplementation(readPolicies);
    const real = await statements(() => evaluateLessons(of));
    expect(real[0]).toBe('begin isolation level repeatable read, read only');
    expect(real.filter((text) => /^begin/i.test(text))).toHaveLength(1);
    expect(real.at(-1)).toBe('commit');
    await withTransaction(async (client) => {
      await client.query('set transaction isolation level repeatable read, read only');
      refusal = await client.query('delete from pilot.behaviour_observations').catch((error: { code?: string }) => error.code);
      throw new Error('rolled back');
    }).catch(() => undefined);
    expect(refusal).toBe('25006');
  });
});

/** Saves rows through the real writer, each in place of its lesson's current rows, in one transaction. */
const save = (rows: readonly LadderSnapshotRow[]) => withTransaction(async (client) => {
  for (const row of rows) {
    const current = await client.query<{ snapshot_id: string }>(
      `select s.snapshot_id from pilot.knowledge_ladder_snapshots s
         join pilot.intervention_executions e on e.organization_id = s.organization_id and e.execution_id = s.intervention_id
         join pilot.intervention_executions mine on mine.organization_id = e.organization_id and mine.lineage_id = e.lineage_id
        where mine.organization_id = $1 and mine.execution_id = $2 and s.policy_kind = 'athlete_lesson'
          and not exists (select 1 from pilot.knowledge_ladder_supersessions x where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)`,
      [row.organizationId, row.lesson!.interventionId],
    );
    const id = await insertLadderSnapshot(client, row);
    for (const { snapshot_id } of current.rows) {
      await client.query('insert into pilot.knowledge_ladder_supersessions (organization_id, superseded_snapshot_id, superseding_snapshot_id) values ($1, $2, $3)', [row.organizationId, snapshot_id, id]);
    }
  }
});
const lessonRows = async (org: string): Promise<number> => (await db.query<{ n: number }>(
  "select count(*)::int as n from pilot.knowledge_ladder_snapshots where policy_kind = 'athlete_lesson' and organization_id = $1", [org],
)).rows[0].n;
const evaluationOf = (row: LadderSnapshotRow) => row.evaluation as LessonRowEvaluation;
/** The one row the lessons of a subject make as of a review point. */
async function rowAt(of: LessonSubject, day: number): Promise<LadderSnapshotRow> {
  const { rows } = await evaluateLessons({ ...of, reviewPoint: endOf(day) });
  expect(rows).toHaveLength(1);
  return rows[0];
}
const HOLD = 'pilot_knowledge_ladder_snapshots_lesson_hold_check';

test('held: the writer refuses every row a lesson makes, the table refuses one with a label or a decided verdict without it, and nothing is kept', async () => {
  const of = await lessonThatWorked();
  const { rows } = await evaluateLessons(of);
  expect(rows.map((row) => row.lesson?.label)).toEqual(['improved_after']);
  const bare = { ...rows[0], lesson: { ...rows[0].lesson!, label: null, verdicts: null } };
  await expect(save(rows)).rejects.toThrow('KNOWLEDGE_LADDER_LESSON_ROWS_HELD');
  mockHold.held = false;
  try {
    await expect(save(rows)).rejects.toMatchObject({ code: '23514', constraint: HOLD });
    // The same with no label: both tests said "effect", which the table holds on its own.
    await expect(save([{ ...rows[0], lesson: { ...rows[0].lesson!, label: null } }])).rejects.toMatchObject({ constraint: HOLD });
    // A row with neither the table would take, so the writer alone holds it (rolled back here).
    await expect(withTransaction(async (client) => {
      await insertLadderSnapshot(client, bare);
      throw new Error('the table took it');
    })).rejects.toThrow('the table took it');
  } finally {
    mockHold.held = true;
  }
  await expect(save([bare])).rejects.toThrow('KNOWLEDGE_LADDER_LESSON_ROWS_HELD');
  expect(await lessonRows(ORG)).toBe(0);
});

// Both holds out of the way, in this disposable database only: the app's by its module, the table's by its constraint, put back after.
describe('with both holds out of the way: what is saved, and the next night from it', () => {
  let definition = '';
  beforeAll(async () => {
    definition = (await db.query<{ definition: string }>('select pg_get_constraintdef(oid) as definition from pg_constraint where conname = $1', [HOLD])).rows[0].definition;
    await db.query(`alter table pilot.knowledge_ladder_snapshots drop constraint ${HOLD}`);
    mockHold.held = false;
  });
  afterAll(async () => {
    mockHold.held = true;
    await db.query(`alter table pilot.knowledge_ladder_snapshots add constraint ${HOLD} ${definition} not valid`);
  });

  let gyms = 0;
  async function ownGym(): Promise<{ org: string; bars: Bars }> {
    gyms += 1;
    return { org: `org-le-own-${gyms}`, bars: await gym(`org-le-own-${gyms}`) };
  }
  /** Three sessions of faults. The third in a row takes the label back, at its third chance on day 52, and so does each session the run goes on in. */
  const relapse = async (of: LessonSubject) => { for (const day of [52, 55, 59]) await session(of.athleteId, of.behaviourKey, day, 6, of.organizationId); };
  const lessonOf = (of: LessonSubject) => `lesson-${of.athleteId}`;
  /** A correction, as interventionExecutions.ts correctExecution leaves it: a new current execution of the same lineage, with the review moved to it. */
  async function corrected(of: LessonSubject, over: Record<string, unknown> = {}): Promise<string> {
    const [from, id] = [lessonOf(of), `${lessonOf(of)}-v2`];
    const { protocol_id } = (await db.query<{ protocol_id: string }>(
      "update pilot.intervention_executions set status = 'superseded' where organization_id = $1 and execution_id = $2 returning protocol_id", [of.organizationId, from])).rows[0];
    await execution(of, id, { lineage_id: `lineage-${from}`, version: 2, supersedes_execution_id: from, correction_reason: 'made up', protocol_id, ...over });
    await db.query('update pilot.intervention_outcome_reviews set execution_id = $3 where organization_id = $1 and execution_id = $2', [of.organizationId, from, id]);
    return id;
  }

  test('a label that stands: every column, and the same answer the next night is the same row but for its cutoff', async () => {
    const { org, bars } = await ownGym();
    const of = await lessonThatWorked({ org }, bars);
    const row = await rowAt(of, 50);
    const compared = (await db.query<{ id: string }>(
      "select observation_id as id from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2 and observed_at >= $3", [org, of.athleteId, at(-53, '00:00:00')])).rows.map(({ id }) => id);
    await save([row]);
    const [stored] = (await db.query("select * from pilot.knowledge_ladder_snapshots where organization_id = $1 and policy_kind = 'athlete_lesson'", [org])).rows;
    expect(stored).toMatchObject({
      athlete_id: of.athleteId, behaviour_key: of.behaviourKey, policy_id: bars.lesson, policy_version: 1, calibration_policy_id: bars.calibration, calibration_policy_version: 1,
      algorithm_version: LESSON_ALGORITHM_VERSION, tier: null, intervention_id: lessonOf(of), outcome_id: `review-${of.athleteId}`, lesson_label: 'improved_after',
      ruling_c_verdict: 'effect_supported', mann_whitney_nap_verdict: 'effect_supported', dual_criterion_verdict: 'effect', evidence_cutoff: new Date(endOf(50)),
    });
    expect(stored.pattern_snapshot_id).toBe(row.lesson!.patternSnapshotId);
    // One report stands for each chance in the two series: 15 sessions of six.
    expect(stored.admitted_observation_ids).toHaveLength(90);
    expect(stored.admitted_observation_ids.every((id: string) => compared.includes(id))).toBe(true);
    expect(stored.evaluation).toEqual(JSON.parse(JSON.stringify(row.evaluation)));
    expect(stored.evaluation).toMatchObject({
      standing: 'standing', datesMoved: false, reasons: [], look: { at: endOf(49), baselineFrom: at(-53, '00:00:00') }, judgedUnder: bars, labelled: true,
      patternEstablishedWhenBegun: true, takeBacks: [], alsoWithheld: [],
    });
    expect(stored.evaluation.steps.map((step: { state: string }) => step.state)).toEqual(['reached', 'not_enough_yet', 'not_enough_yet']);
    expect(await rowAt(of, 51)).toEqual({ ...row, evidenceCutoff: endOf(51).replace('Z', '999Z') });
  });

  test.each(['lesson', 'pattern', 'calibration'] as const)('the %s bar is replaced: the label is judged under its own three bars, and a relapse after that is found', async (bar) => {
    const { org, bars } = await ownGym();
    const [of, unsaved] = [await lessonThatWorked({ org }, bars), await lessonThatWorked({ org }, bars)];
    await save([await rowAt(of, 50)]);
    const inForce = { ...bars, [bar]: await ratify(org, bar) };
    const next = await rowAt(of, 51);
    expect(evaluationOf(next)).toMatchObject({ standing: 'standing', judgedUnder: bars, labelled: true, patternEstablishedWhenBegun: true });
    // And so says the lesson's own answer beside the row.
    expect((await evaluateLessons({ ...of, reviewPoint: endOf(51) }))).toMatchObject({ state: 'judged', lessons: [{ state: 'looked', watch: { standing: 'standing' } }] });
    // It stands, and is never written again as a label: the row's columns can name only the bars in force.
    expect(next).toMatchObject({ policyId: inForce.lesson, calibrationPolicyId: inForce.calibration, lesson: { label: null } });
    await expect(save([{ ...next, lesson: { ...next.lesson!, label: 'improved_after' } }])).rejects.toMatchObject(
      bar === 'pattern' ? { constraint: 'pilot_knowledge_ladder_snapshots_established_when_begun' } : { message: 'KNOWLEDGE_LADDER_LESSON_ROW_NOT_ITS_ANSWER' });
    // The same lesson with no label saved, in the same week, is judged under the bars in force: with another pattern or calibration bar it stands on none.
    const fresh = await rowAt(unsaved, 51);
    expect(evaluationOf(fresh)).toMatchObject({ judgedUnder: inForce, patternEstablishedWhenBegun: bar === 'lesson' });
    expect(fresh.lesson?.label).toBe(bar === 'lesson' ? 'improved_after' : null);

    await relapse(of);
    const taken = await rowAt(of, 60);
    expect(evaluationOf(taken)).toMatchObject({ standing: 'taken_back', judgedUnder: bars, labelled: true, takenBack: [52, 55, 59].map((day) => ({ rule: 'FAULTS_IN_A_ROW', week: null, sessionId: `day:${dayOf(day)}` })) });
    expect(evaluationOf(taken).takenBack[0].at).toBe(at(52, '18:02:00'));
    expect(taken.lesson?.label).toBeNull();
    // Saved with no label, it keeps the bars, so the night after reads the same.
    await save([taken]);
    expect(await rowAt(of, 61)).toEqual({ ...taken, evidenceCutoff: endOf(61).replace('Z', '999Z') });
  });

  test('a new lesson bar the converter refuses: a label goes on under its own, a row without one says so, and a lesson with no row gets none', async () => {
    const { org, bars } = await ownGym();
    const [labelled, without, unsaved] = [await lessonThatWorked({ org }, bars), await lessonThatWorked({ org }, bars), await lessonThatWorked({ org }, bars)];
    await db.query("update pilot.intervention_outcome_reviews set hypothesis_result = 'unresolved' where organization_id = $1 and execution_id = $2", [org, lessonOf(without)]);
    for (const of of [labelled, without]) await save([await rowAt(of, 50)]);
    await ratify(org, 'lesson', {});
    expect(evaluationOf(await rowAt(labelled, 51))).toMatchObject({ standing: 'standing', judgedUnder: bars });
    expect(evaluationOf(await rowAt(without, 51))).toMatchObject({ standing: 'not_answered', reasons: ['LESSON_BAR_REFUSED'], labelled: false });
    expect(await evaluateLessons(unsaved)).toMatchObject({ state: 'not_judged', reason: 'LESSON_BAR_REFUSED', rows: [] });
  });

  test('a corrected lesson goes on from the row of the one it replaced: its take-backs, its bars, and one current row for both', async () => {
    const { org, bars } = await ownGym();
    const of = await lessonThatWorked({ org }, bars);
    await save([await rowAt(of, 50)]);
    await relapse(of);
    const taken = await rowAt(of, 60);
    await save([taken]);
    const id = await corrected(of);
    const { savedTakeBacks } = await recordOf({ ...of, reviewPoint: endOf(61) });
    expect([...savedTakeBacks]).toEqual([[id, evaluationOf(taken).takeBacks]]);
    const next = await rowAt(of, 61);
    expect(next.lesson).toEqual({ ...taken.lesson, interventionId: id });
    expect(evaluationOf(next)).toMatchObject({ standing: 'taken_back', labelled: true, judgedUnder: bars, takeBacks: evaluationOf(taken).takeBacks });
    await save([next]);
    expect((await recordOf({ ...of, reviewPoint: endOf(61) })).saved).toHaveLength(1);
  });

  test('two current rows of one lesson lose nothing between them: the bars of the one that had the label, and the take-backs of both', async () => {
    const { org, bars } = await ownGym();
    const of = await lessonThatWorked({ org }, bars);
    await save([await rowAt(of, 50)]);
    await relapse(of);
    const taken = await rowAt(of, 60);
    const [first, second, third] = evaluationOf(taken).takeBacks;
    await save([{ ...taken, evaluation: { ...evaluationOf(taken), takeBacks: [first, second] } }]);
    const other = { ...evaluationOf(taken), labelled: false, judgedUnder: { ...bars, pattern: null }, takeBacks: [second, third] };
    await withTransaction((client) => insertLadderSnapshot(client, { ...taken, evaluation: other }));
    const { saved } = await recordOf({ ...of, reviewPoint: endOf(60) });
    const both = { executionId: lessonOf(of), onThisBehaviour: true, labelled: true, judgedUnder: bars, patternEstablishedWhenBegun: true, takeBacks: [first, second, third] };
    expect(saved).toMatchObject([both]);
    expect(saved[0].current).toHaveLength(2);
    // Of two that had a label, the later.
    await withTransaction((client) => insertLadderSnapshot(client, { ...taken, evaluation: { ...other, labelled: true } }));
    expect((await recordOf({ ...of, reviewPoint: endOf(60) })).saved).toMatchObject([{ ...both, judgedUnder: other.judgedUnder }]);
  });

  /** A stored row with some columns changed, put in beside it as no writer would: this connection runs no trigger and no foreign key. */
  async function copied(of: LessonSubject, over: Record<string, unknown>): Promise<void> {
    const row: Record<string, unknown> = (await db.query(
      "select * from pilot.knowledge_ladder_snapshots where organization_id = $1 and athlete_id = $2 and behaviour_key = $3 and policy_kind = 'athlete_lesson'",
      [of.organizationId, of.athleteId, of.behaviourKey])).rows[0];
    for (const own of ['snapshot_id', 'ladder_sequence']) delete row[own];
    await insert('knowledge_ladder_snapshots', { ...row, evaluation: JSON.stringify(row.evaluation), ...over });
  }

  test('only this athlete\'s rows, on this behaviour, in this gym are read back', async () => {
    const [{ org, bars }, elsewhere] = [await ownGym(), await ownGym()];
    const of = await lessonThatWorked({ org }, bars);
    const row = await rowAt(of, 50);
    await save([row]);
    const another = JSON.stringify({ ...evaluationOf(row), judgedUnder: { ...bars, pattern: null } });
    await copied(of, { evaluation: another, athlete_id: TEAMMATE });
    await copied(of, { evaluation: another, behaviour_key: 'another_behaviour' });
    // The other gym has the same athlete id, behaviour and lineage, and its lesson ended on another day.
    const there = { ...of, organizationId: elsewhere.org };
    await execution(there, 'lesson-elsewhere', { lineage_id: `lineage-${lessonOf(of)}`, actual_end: at(33) });
    await copied(of, { evaluation: another, organization_id: elsewhere.org, intervention_id: 'lesson-elsewhere' });
    expect((await recordOf(of)).saved).toEqual([{
      executionId: lessonOf(of), onThisBehaviour: true, labelled: true, labelledEnd: at(32, '18:30:00'), judgedUnder: bars, patternEstablishedWhenBegun: true, takeBacks: [], current: [expect.objectContaining({ later: false })],
    }]);
  });

  test('a stored evaluation that is not in the row\'s shape stops the whole answer', async () => {
    const { org, bars } = await ownGym();
    const of = await lessonThatWorked({ org }, bars);
    const row = await rowAt(of, 50);
    await save([row]);
    await copied(of, { evaluation: JSON.stringify({ ...evaluationOf(row), note: 'made up' }) });
    await expect(evaluateLessons(of)).rejects.toThrow('KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES');
  });

  test('a pattern saved as established under a newer bar is not established under the bars a label was given under', async () => {
    const { org, bars } = await ownGym();
    const of = await lessonThatWorked({ org }, bars);
    await save([await rowAt(of, 50)]);
    // As after a start corrected to a day by which the pattern had been saved again under the newer bar.
    await snapshot(of, endOf(30), { policy_id: await ratify(org, 'pattern'), calibration_policy_id: bars.calibration });
    const next = await rowAt(of, 51);
    expect(evaluationOf(next)).toMatchObject({ standing: 'no_label', judgedUnder: bars, labelled: true, patternEstablishedWhenBegun: false });
    expect(next.lesson?.label).toBeNull();
  });

  const gone = [
    ['no coach\'s review stands', 'REVIEW_MISSING', (of: LessonSubject) => db.query("update pilot.intervention_outcome_reviews set status = 'superseded' where execution_id = $1", [lessonOf(of)])],
    ['the start is corrected past the look', 'NO_LOOK_YET', (of: LessonSubject) => corrected(of, { actual_start: at(47), actual_end: at(47, '18:30:00') })],
    ['the compared reports after the lesson are de-identified', 'NO_LOOK_YET', (of: LessonSubject) => (
      db.query(
        'update pilot.behaviour_observations set deidentified_at = now(), athlete_id = $3 where organization_id = $1 and athlete_id = $2 and observed_at > $4',
        [of.organizationId, of.athleteId, `anon_${randomUUID()}`, at(34)]))],
    ['the start is corrected to after the review point', 'NOT_BEGUN_BY_REVIEW_POINT', (of: LessonSubject) => corrected(of, { actual_start: at(61), actual_end: at(61, '18:30:00') })],
    ['the lesson is no longer one on this behaviour', 'LESSON_ON_ANOTHER_BEHAVIOUR', async (of: LessonSubject) => corrected(of, { protocol_id: await protocol(of, 'another_behaviour') })],
    ['the behaviour is no longer better less often', 'BETTER_IS_NOT_LESS_OFTEN', (of: LessonSubject) => (
      db.query("update pilot.behaviour_keys set improvement_direction = 'increase' where organization_id = $1 and behaviour_key = $2", [of.organizationId, of.behaviourKey]))],
  ] as const;
  test.each(gone)('%s: a lesson with a row gets one that says so, with its take-backs whole, and one without gets none (N1)', async (_name, code, change) => {
    const { org, bars } = await ownGym();
    const [of, unsaved] = [await lessonThatWorked({ org }, bars), await lessonThatWorked({ org }, bars)];
    await save([await rowAt(of, 50)]);
    await relapse(of);
    const taken = await rowAt(of, 60);
    expect(evaluationOf(taken).takeBacks).toHaveLength(3);
    await save([taken]);
    for (const each of [of, unsaved]) await change(each);
    const row = await rowAt(of, 60);
    expect(row.lesson).toEqual({
      // The one the table can take: the current execution, or the old one when that is a lesson on another behaviour.
      interventionId: ['NO_LOOK_YET', 'NOT_BEGUN_BY_REVIEW_POINT'].includes(code) && _name.includes('start') ? `${lessonOf(of)}-v2` : lessonOf(of),
      outcomeId: null, patternSnapshotId: null, label: null, verdicts: null,
    });
    expect(row.admittedObservationIds).toEqual([]);
    expect(evaluationOf(row)).toMatchObject({ standing: 'not_answered', reasons: [code], look: null, labelled: true, judgedUnder: bars, patternEstablishedWhenBegun: true, takeBacks: evaluationOf(taken).takeBacks });
    // The table takes it, and the night after reads the same.
    await save([row]);
    expect(await rowAt(of, 60)).toEqual(row);
    expect((await evaluateLessons({ ...unsaved, reviewPoint: endOf(60) })).rows).toEqual([]);
  });

  /** Faults on three days, marked by a coach who counts only through a teammate that another coach coded too. */
  async function relapseOneCoachSaw({ organizationId: org, athleteId: athlete, behaviourKey: key }: LessonSubject, faults = true): Promise<void> {
    for (const day of faults ? [52, 55, 59] : []) {
      for (const [chance, setting] of SETTINGS.entries()) await report({ org, athlete, key, day, coach: 'coach-c', setting, over: { observed_at: plus(at(day), chance) } });
    }
    for (const day of [30, 36]) {
      for (let chance = 0; chance < 36; chance += 1) {
        const episode = `ep:${randomUUID()}`;
        for (const coach of ['coach-c', 'coach-d']) await report({ org, athlete: 'ath-gone', key, day, episode, coach, shown: chance % 2 === 0, over: { observed_at: plus(at(day), chance) } });
      }
    }
  }
  /** That teammate's account is deleted, so the coach no longer counts. */
  const teammateGone = (org: string) => db.query(
    "update pilot.behaviour_observations set deidentified_at = now(), athlete_id = $2 where organization_id = $1 and athlete_id = 'ath-gone'", [org, `anon_${randomUUID()}`]);

  /**
   * A lesson whose look counts as dated only: with each session on one day, 40 short ones of a teammate's, coded by one coach, are after the
   * lesson too, and the two coaches of the look code too few together. The coach of the faults counts only through that teammate.
   */
  async function lookLostOnOneDay(faults: boolean): Promise<LessonSubject> {
    const { org, bars } = await ownGym();
    const of = await lessonThatWorked({ org }, bars);
    const key = of.behaviourKey;
    await relapseOneCoachSaw(of, faults);
    for (let each = 0; each < 40; each += 1) for (const day of [31, 33, 33]) await report({ org, athlete: 'ath-gone', key, day, over: { session_key: `run:${each}` } });
    return of;
  }

  test('a take-back found before the look gets a row of its own, so that it still holds once it cannot be found again (8303775239)', async () => {
    const of = await lookLostOnOneDay(true);
    const row = await rowAt(of, 60);
    expect(row).toMatchObject({ admittedObservationIds: [], lesson: { interventionId: lessonOf(of), outcomeId: null, patternSnapshotId: null, label: null, verdicts: null } });
    expect(evaluationOf(row)).toMatchObject({ standing: 'not_answered', datesMoved: true, reasons: ['NO_LOOK_YET'], look: null, labelled: false, alsoWithheld: [] });
    expect(evaluationOf(row).takeBacks.map(({ sessionId }) => sessionId)).toEqual([52, 55, 59].map((day) => `day:${dayOf(day)}`));
    // Without the row the label stands, and with it the label stays taken back.
    await teammateGone(of.organizationId);
    expect((await rowAt(of, 60)).lesson?.label).toBe('improved_after');
    await save([row]);
    const next = await rowAt(of, 60);
    expect(next.lesson?.label).toBeNull();
    expect(evaluationOf(next)).toMatchObject({ standing: 'taken_back', takeBacks: evaluationOf(row).takeBacks });
  });

  test('the same record with nothing taken back gets no row before the look', async () => {
    const of = await lookLostOnOneDay(false);
    expect(await evaluateLessons({ ...of, reviewPoint: endOf(60) })).toMatchObject({ state: 'judged', lessons: [{ state: 'no_look', reasons: ['NO_LOOK_YET'], takeBacks: [] }], rows: [] });
  });

  test.each(['pattern', 'calibration'] as const)('a lesson that never had a label, which the night does not read: what its row said of the pattern is kept under a new lesson bar and not under a new %s bar', async (newer) => {
    const { org, bars } = await ownGym();
    const of = await lessonThatWorked({ org }, bars);
    await db.query("update pilot.intervention_outcome_reviews set hypothesis_result = 'unresolved' where execution_id = $1", [lessonOf(of)]);
    const unlabelled = await rowAt(of, 50);
    expect(evaluationOf(unlabelled)).toMatchObject({ standing: 'no_label', labelled: false, judgedUnder: bars, patternEstablishedWhenBegun: true });
    await save([unlabelled]);
    const id = await corrected(of, { actual_start: at(61), actual_end: at(61, '18:30:00') });
    // For this start the row says what the database says.
    let inForce = bars;
    for (const [bar, kept] of [[null, true], ['lesson', true], [newer, false]] as const) {
      if (bar) inForce = { ...inForce, [bar]: await ratify(org, bar) };
      const { said } = (await db.query<{ said: boolean }>('select pilot.knowledge_ladder_established_when_begun($1, $2) as said', [org, id])).rows[0];
      expect([bar, evaluationOf(await rowAt(of, 60)), said]).toEqual([
        bar, expect.objectContaining({ standing: 'not_answered', judgedUnder: inForce, patternEstablishedWhenBegun: kept }), kept,
      ]);
    }
  });

  describe('the saving', () => {
    const ON = { env: { [KNOWLEDGE_LADDER_WRITER_ENV]: 'true' } };
    const saveAt = (of: LessonSubject, day: number, options: LessonSaveOptions = {}) => saveLessons({ ...of, reviewPoint: endOf(day) }, { ...ON, ...options });
    const saved = (over: Partial<Awaited<ReturnType<typeof saveLessons>>>) => ({ outcome: 'written', rows: 1, standingUnderReplacedBars: 0, outOfTime: 0, answers: expect.any(Object), ...over });
    /** The lesson rows of an athlete, oldest first. */
    const rowsOf = async (of: LessonSubject) => (await db.query<{ label: string | null; current: boolean; evaluation: LessonRowEvaluation }>(
      `select lesson_label as label, evaluation, not exists (select 1 from pilot.knowledge_ladder_supersessions x
                where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id) as current
         from pilot.knowledge_ladder_snapshots s where organization_id = $1 and athlete_id = $2 and policy_kind = 'athlete_lesson' order by ladder_sequence`,
      [of.organizationId, of.athleteId])).rows;
    async function worked(): Promise<{ of: LessonSubject; org: string; bars: Bars }> {
      const { org, bars } = await ownGym();
      return { of: await lessonThatWorked({ org }, bars), org, bars };
    }

    test('a new answer takes the place of the current row, the same one is not saved again, and an earlier night replaces nothing (CG-03, CG-04)', async () => {
      const { of } = await worked();
      expect(await saveAt(of, 50)).toEqual(saved({}));
      for (const day of [50, 51]) expect(await saveAt(of, day)).toEqual(saved({ outcome: 'unchanged', rows: 0 }));
      await relapse(of);
      const taken = await rowAt(of, 60);
      expect(await saveAt(of, 60)).toEqual(saved({}));
      const rows = await rowsOf(of);
      expect(rows.map(({ label, current }) => [label, current])).toEqual([['improved_after', false], [null, true]]);
      expect(rows[1].evaluation).toEqual(JSON.parse(JSON.stringify(taken.evaluation)));
      expect(await saveAt(of, 59)).toEqual(saved({ outcome: 'later_review_point_stands', rows: 0 }));
      expect(await rowsOf(of)).toEqual(rows);
    });

    test('two lessons are saved together or not at all, and a later row of one stops both', async () => {
      const { of } = await worked();
      await saveAt(of, 50);
      // A lesson beside it that has a row, and no look tonight.
      const other = await execution(of, `other-${of.athleteId}`, { actual_start: at(58), actual_end: at(58, '18:30:00') });
      await copied(of, { intervention_id: other });
      await relapse(of);
      await db.query(`alter table pilot.knowledge_ladder_snapshots add constraint made_up_refusal check (intervention_id is distinct from '${other}') not valid`);
      try {
        // The record has not moved, so the row is what is wrong: an error at the first try, and not `busy`.
        const tries: number[] = [];
        await expect(saveAt(of, 60, { beforeTransaction: (attempt) => { tries.push(attempt); } })).rejects.toMatchObject({ constraint: 'made_up_refusal' });
        expect(tries).toEqual([1]);
        expect(await rowsOf(of)).toHaveLength(2);
      } finally {
        await db.query('alter table pilot.knowledge_ladder_snapshots drop constraint made_up_refusal');
      }
      expect(await saveAt(of, 60)).toEqual(saved({ rows: 2 }));
      expect((await rowsOf(of)).map(({ current, evaluation }) => [current, evaluation.standing, evaluation.reasons])).toEqual([
        [false, 'standing', []], [false, 'standing', []], [true, 'taken_back', expect.any(Array)], [true, 'not_answered', ['NO_LOOK_YET']],
      ]);
      expect(await saveAt(of, 60)).toEqual(saved({ outcome: 'unchanged', rows: 0 }));
      // One of the two has a row of the next night.
      await save((await evaluateLessons({ ...of, reviewPoint: endOf(61) })).rows.filter((row) => row.lesson!.interventionId === other));
      await db.query('update pilot.behaviour_observations set deidentified_at = now(), athlete_id = $3 where organization_id = $1 and athlete_id = $2', [of.organizationId, of.athleteId, `anon_${randomUUID()}`]);
      expect(await saveAt(of, 60)).toEqual(saved({ outcome: 'later_review_point_stands', rows: 0 }));
    });

    test('a row that says the same of the steps in another order, or is one of two current ones, is replaced', async () => {
      const { of } = await worked();
      await relapse(of);
      const row = await rowAt(of, 60);
      await save([{ ...row, evaluation: { ...evaluationOf(row), steps: [...evaluationOf(row).steps].reverse() } }]);
      expect(await saveAt(of, 60)).toEqual(saved({}));
      await withTransaction((client) => insertLadderSnapshot(client, row));
      expect(await saveAt(of, 60)).toEqual(saved({}));
      expect((await rowsOf(of)).map(({ current }) => current)).toEqual([false, false, false, true]);
    });

    test('a row that differs in its reports alone, its review, its engine or the bars it names, is saved again, once', async () => {
      const { of, org } = await worked();
      await saveAt(of, 50);
      const [{ id, episode }] = (await db.query<{ id: string; episode: string }>(
        `select observation_id as id, episode_id as episode from pilot.behaviour_observations
          where observation_id = (select admitted_observation_ids[1] from pilot.knowledge_ladder_snapshots where organization_id = $1 and policy_kind = 'athlete_lesson')`, [org])).rows;
      // A failed capture that names a compared report takes it out of the row, and changes no answer.
      await report({ org, athlete: of.athleteId, key: of.behaviourKey, day: 50, episode, over: { supersedes_observation_id: id, source_quality: 'failed' } });
      const savedOnce = async (day: number) => { for (const over of [{}, { outcome: 'unchanged', rows: 0 } as const]) expect(await saveAt(of, day)).toEqual(saved(over)); };
      await savedOnce(51);
      // The same review again, under an id of its own.
      await db.query("update pilot.intervention_outcome_reviews set review_id = review_id || '-v2' where organization_id = $1", [org]);
      await savedOnce(51);
      await save([{ ...await rowAt(of, 51), algorithmVersion: 'lessons@1+000000000000' }]);
      await savedOnce(51);
      await relapse(of);
      await saveAt(of, 60);
      // A label taken back is judged under its own bars, and its row names the bars in force.
      for (const bar of ['lesson', 'calibration'] as const) {
        await ratify(org, bar);
        await savedOnce(60);
      }
      // Five say one thing of the label that stands, and three of the label taken back.
      const said = (await rowsOf(of)).map(({ evaluation }) => JSON.stringify(evaluation));
      expect(said.map((each) => said.indexOf(each))).toEqual([0, 0, 0, 0, 0, 5, 5, 5]);
    });

    test('held, it says so and keeps nothing, and a dry run says the same; not held, a dry run says what it would save and keeps nothing', async () => {
      const { of } = await worked();
      mockHold.held = true;
      try {
        for (const dryRun of [false, true]) expect(await saveAt(of, 50, { dryRun })).toEqual(saved({ outcome: 'held' }));
      } finally {
        mockHold.held = false;
      }
      const sent = await statements(async () => expect(await saveAt(of, 50, { dryRun: true })).toEqual(saved({ outcome: 'would_write' })));
      // All of it in transactions that can write nothing.
      expect(sent.filter((text) => /^begin|^set transaction/i.test(text))).toEqual(['begin isolation level repeatable read, read only', 'begin isolation level read committed read only']);
      expect(await rowsOf(of)).toEqual([]);
      expect(await saveAt(of, 50)).toEqual(saved({}));
    });

    test('nothing to save, no lesson bar in force, and the writer turned off', async () => {
      const { org, bars } = await ownGym();
      const none = await lessonThatWorked({ org }, bars);
      await corrected(none, { actual_start: at(47), actual_end: at(47, '18:30:00') });
      expect(await saveAt(none, 50)).toEqual(saved({ outcome: 'nothing_to_save', rows: 0 }));
      expect(await saveAt(await subject({ org: NO_BAR_ORG }), 50)).toEqual(saved({ outcome: 'no_lesson_bar_in_force', rows: 0 }));
      await expect(saveLessons(none, { env: {} })).rejects.toThrow('KNOWLEDGE_LADDER_WRITER_OFF');
      // It is put into a statement as it is.
      for (const lockTimeoutMs of [0, 1.5, Number.NaN]) await expect(saveAt(none, 50, { lockTimeoutMs })).rejects.toThrow('KNOWLEDGE_LADDER_LOCK_TIMEOUT_INVALID');
    });

    // Each from another connection: after the judging, under the lock before the first insert, and after the last one. What the saved row
    // names is held by the table's guards from the insert on (`held`), so a change to it waits until the save is done.
    const moved: readonly [string, boolean, (of: LessonSubject, org: string) => Promise<unknown>][] = [
      ['a report of 00:10 on the next gym day', false, (of, org) => report({ org, athlete: of.athleteId, key: of.behaviourKey, day: 51, over: { observed_at: at(51, '00:10:00'), session_key: `day:${dayOf(49)}` } })],
      ['a teammate\'s report', false, (of, org) => report({ org, athlete: TEAMMATE, key: of.behaviourKey, day: 40 })],
      ['a report taken back', true, (of, org) => db.query("update pilot.behaviour_observations set deidentified_at = now(), athlete_id = $3 where organization_id = $1 and athlete_id = $2 and observed_at > $4", [org, of.athleteId, `anon_${randomUUID()}`, at(49)])],
      ['a revised review', true, (of, org) => db.query("update pilot.intervention_outcome_reviews set hypothesis_result = 'unresolved' where organization_id = $1 and execution_id = $2", [org, lessonOf(of)])],
      ['a corrected start', true, (of) => corrected(of, { actual_start: at(34), actual_end: at(34, '18:30:00') })],
      ['another lesson', false, (of) => execution(of, `other-${of.athleteId}`, { actual_start: at(40), actual_end: at(40, '18:30:00') })],
      ['the behaviour is no longer better less often', false, (of, org) => (
        db.query("update pilot.behaviour_keys set improvement_direction = 'increase' where organization_id = $1 and behaviour_key = $2", [org, of.behaviourKey]))],
      ['a visit', false, (of, org) => insert('attendance', { organization_id: org, attendance_id: randomUUID(), athlete_id: of.athleteId, attendance_date: dayOf(40), status: 'present' })],
      ['the day the pattern was first established', false, (of, org) => db.query(
        "update pilot.knowledge_ladder_snapshots set evidence_cutoff = $3 where organization_id = $1 and athlete_id = $2 and policy_kind = 'pattern_formation'", [org, of.athleteId, endOf(27)])],
      ['a new lesson bar', true, (_of, org) => ratify(org, 'lesson')],
      ['a new pattern bar', true, (_of, org) => ratify(org, 'pattern')],
    ];
    describe.each(['beforeTransaction', 'beforeInsert', 'beforeLastRead'] as const)('the record moves (%s)', (hook) => {
      test.each(moved)('%s: what was judged before it is not saved over it', async (_name, held, change) => {
        const { of, org } = await worked();
        const waits = held && hook === 'beforeLastRead';
        const tries: number[] = [];
        const result = await saveAt(of, 50, { [hook]: async (attempt: number) => {
          tries.push(attempt);
          if (attempt > 1) return;
          await db.query("set lock_timeout = '200ms'");
          await (waits ? expect(change(of, org)).rejects.toMatchObject({ code: '55P03' }) : change(of, org)).finally(() => db.query('reset lock_timeout'));
        } });
        const { rows } = await evaluateLessons({ ...of, reviewPoint: endOf(50) });
        expect(result).toEqual(saved(rows.length ? {} : { outcome: 'nothing_to_save', rows: 0 }));
        expect(tries).toEqual(waits || rows.length === 0 ? [1] : [1, 2]);
        expect((await rowsOf(of)).map(({ evaluation }) => evaluation)).toEqual(rows.map((row) => JSON.parse(JSON.stringify(row.evaluation))));
      });
    });

    test.each([['beforeTransaction', [1, 2]], ['beforeInsert', [1, 2]], ['beforeLastRead', [1]]] as const)('a lesson that is not judged tonight is corrected meanwhile (%s): one current row, of the execution that was current', async (hook, expected) => {
      const { of, org } = await worked();
      await saveAt(of, 50);
      await db.query("update pilot.behaviour_keys set improvement_direction = 'increase' where organization_id = $1 and behaviour_key = $2", [org, of.behaviourKey]);
      const tries: number[] = [];
      expect(await saveAt(of, 51, { [hook]: async (attempt: number) => {
        tries.push(attempt);
        if (attempt > 1) return;
        await db.query("set lock_timeout = '200ms'");
        // Once its row is written the execution it names is held, and the correction waits.
        await (hook === 'beforeLastRead' ? expect(corrected(of)).rejects.toMatchObject({ code: '55P03' }) : corrected(of)).finally(() => db.query('reset lock_timeout'));
      } })).toEqual(saved({}));
      expect(tries).toEqual(expected);
      const current = (await db.query(`select intervention_id from pilot.knowledge_ladder_snapshots s where organization_id = $1 and policy_kind = 'athlete_lesson'
        and not exists (select 1 from pilot.knowledge_ladder_supersessions x where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)`, [org])).rows;
      expect(current).toEqual([{ intervention_id: hook === 'beforeLastRead' ? lessonOf(of) : `${lessonOf(of)}-v2` }]);
    });

    test('a record that moves at every try, or a subject another connection holds, is busy, and nothing is saved', async () => {
      const { of, org } = await worked();
      const tries: number[] = [];
      const busy = saved({ outcome: 'busy', rows: 0 });
      expect(await saveAt(of, 50, { beforeLastRead: async (attempt) => { tries.push(attempt); await report({ org, athlete: TEAMMATE, key: of.behaviourKey, day: 40 }); } })).toEqual(busy);
      expect(tries).toEqual([1, 2, 3]);
      await db.query('begin');
      try {
        await db.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [org, of.athleteId, of.behaviourKey]);
        expect(await saveAt(of, 50, { lockTimeoutMs: 20 })).toEqual(busy);
      } finally {
        await db.query('rollback');
      }
      expect(await rowsOf(of)).toEqual([]);
    });

    test('another run saves the same night first: its row is read, and not saved again', async () => {
      const { of } = await worked();
      expect(await saveAt(of, 50, { beforeTransaction: async (attempt) => { if (attempt === 1) expect(await saveAt(of, 50)).toEqual(saved({})); } })).toEqual(saved({ outcome: 'unchanged', rows: 0 }));
      expect(await rowsOf(of)).toHaveLength(1);
    });

    test('two runs at once: the second waits for the first, and then has nothing to save', async () => {
      const { of } = await worked();
      let second: ReturnType<typeof saveLessons> | null = null;
      expect(await saveAt(of, 50, { beforeInsert: async () => {
        second = saveAt(of, 50, { lockTimeoutMs: 20_000 });
        await new Promise((resolve) => { setTimeout(resolve, 1_500); });
      } })).toEqual(saved({}));
      expect(await second).toEqual(saved({ outcome: 'unchanged', rows: 0 }));
      expect(await rowsOf(of)).toHaveLength(1);
    });

    test('a row saved after this one was judged is judged from: its take-back is not lost', async () => {
      const { of } = await worked();
      await relapse(of);
      const taken = await rowAt(of, 60);
      const [first] = evaluationOf(taken).takeBacks;
      // One that tonight's record does not show by itself.
      const unseen = { ...first, sessionId: `day:${dayOf(49)}`, at: at(49) };
      expect(await saveAt(of, 60, { beforeTransaction: async (attempt) => {
        if (attempt === 1) await save([{ ...taken, evaluation: { ...evaluationOf(taken), takeBacks: [unseen] } }]);
      } })).toEqual(saved({}));
      const rows = await rowsOf(of);
      expect(rows.map(({ current }) => current)).toEqual([false, true]);
      expect(rows[1].evaluation.takeBacks.map(({ sessionId }) => sessionId)).toEqual(expect.arrayContaining([49, 59].map((day) => `day:${dayOf(day)}`)));
    });

    /** Ends the connection that is in a transaction and asks nothing at this moment. */
    const cut = async () => { await db.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and state = 'idle in transaction'"); };
    test('a connection lost between two statements of the first read fails that one save, and the next one is whole', async () => {
      const { of } = await worked();
      listPolicies.mockImplementationOnce(async (organizationId) => {
        const rows = await readPolicies(organizationId);
        await cut();
        // Node hears of it while nothing is asked: with nobody listening this ends the process.
        await new Promise((resolve) => setTimeout(resolve, 100));
        return rows;
      });
      await expect(saveAt(of, 50)).rejects.toThrow(/terminating connection|connection error|Connection terminated/);
      expect(await rowsOf(of)).toEqual([]);
      expect(await saveAt(of, 50)).toEqual(saved({}));
    });

    test('a connection lost while the rows are being saved fails that one save, and the next one is whole', async () => {
      const { of } = await worked();
      // The server's own words, or the client's when it has already closed.
      await expect(saveAt(of, 50, { beforeLastRead: cut })).rejects.toThrow(/terminating connection|connection error|Connection terminated/);
      expect(await rowsOf(of)).toEqual([]);
      expect(await saveAt(of, 50)).toEqual(saved({}));
    });

    test.each(['lesson', 'pattern', 'calibration'] as const)('the %s bar is replaced: the row with the label is left while it stands, and a relapse leaves one with no label', async (bar) => {
      const { of, org } = await worked();
      await saveAt(of, 50);
      await ratify(org, bar);
      expect(await saveAt(of, 51)).toEqual(saved({ outcome: 'unchanged', rows: 0, standingUnderReplacedBars: 1 }));
      await relapse(of);
      expect(await saveAt(of, 60)).toEqual(saved({}));
      expect(await saveAt(of, 61)).toEqual(saved({ outcome: 'unchanged', rows: 0 }));
      expect((await rowsOf(of)).map(({ label, current, evaluation }) => [label, current, evaluation.standing])).toEqual([['improved_after', false, 'standing'], [null, true, 'taken_back']]);
    });

    test.each([
      ['it is still being given', { status: 'in_progress', actual_end: null }, false], ['it is, and a bar was replaced since', { status: 'in_progress', actual_end: null }, true],
      ['it was closed on the screen, which made that moment its end', { actual_end: at(51) }, false],
    ])('a relapse in a reopened lesson is kept: its label does not stand again when the coach who marked it no longer counts (8305699818); %s', async (_name, over, replaced) => {
      const { of, org } = await worked();
      // Given over five days, and the fault was seen once in them, in the setting it was given in.
      await db.query('update pilot.intervention_executions set actual_end = $2 where execution_id = $1', [lessonOf(of), at(36)]);
      await db.query("update pilot.behaviour_observations set polarity = 'occurrence' where organization_id = $1 and athlete_id = $2 and observed_at = $3", [org, of.athleteId, at(35)]);
      expect(await saveAt(of, 50)).toEqual(saved({}));
      expect((await rowsOf(of))[0].label).toBe('improved_after');
      if (replaced) await ratify(org, 'calibration');
      // A label of its own from before that one, and one of another lesson from after it, each on another end and neither current: its first row and its last.
      for (const [id, lineage, sequence] of [['first', `lineage-${lessonOf(of)}`, -1000], ['another', 'another', 1000]] as const) {
        await execution(of, `${id}-${of.athleteId}`, { lineage_id: lineage, status: 'superseded', actual_end: at(34) });
        await db.query(
          `with copy as (insert into pilot.knowledge_ladder_snapshots overriding system value
             select (jsonb_populate_record(s, jsonb_build_object('snapshot_id', gen_random_uuid(), 'intervention_id', $3::text, 'ladder_sequence', s.ladder_sequence + $4::int))).*
               from pilot.knowledge_ladder_snapshots s where s.organization_id = $1 and s.intervention_id = $2 returning organization_id, snapshot_id)
           insert into pilot.knowledge_ladder_supersessions (organization_id, superseded_snapshot_id, superseding_snapshot_id) select organization_id, snapshot_id, gen_random_uuid() from copy`,
          [org, lessonOf(of), `${id}-${of.athleteId}`, sequence]);
      }
      // As interventionExecutions.ts reopens one: a new version with no end, and its review retired. Then closed, given its true end, and reviewed again.
      const reopened = await corrected(of, over);
      const review = (status: string) => db.query('update pilot.intervention_outcome_reviews set status = $2 where execution_id = $1', [reopened, status]);
      await review('superseded');
      await relapseOneCoachSaw(of);
      // The second of these nights goes on from the first one's row, which names the version that was reopened.
      for (const day of [57, 60]) expect(await saveAt(of, day)).toEqual(saved({}));
      const [, , first, waiting] = await rowsOf(of);
      for (const [row, days] of [[first, [52, 55]], [waiting, [52, 55, 59]]] as const) {
        expect(row).toMatchObject({ label: null, evaluation: { standing: 'not_answered', reasons: ['REVIEW_MISSING'], look: null, takenBack: [], alsoWithheld: [] } });
        expect(row.evaluation.takeBacks.map(({ sessionId }) => sessionId)).toEqual(days.map((day) => `day:${dayOf(day)}`));
      }
      expect(await saveAt(of, 60)).toEqual(saved({ outcome: 'unchanged', rows: 0 }));
      await teammateGone(of.organizationId);
      await db.query("update pilot.intervention_executions set status = 'completed', actual_end = $2 where execution_id = $1", [reopened, at(36)]);
      await review('active');
      expect(await saveAt(of, 61)).toEqual(saved({}));
      expect((await rowsOf(of))[4]).toMatchObject({ label: null, current: true, evaluation: { standing: 'taken_back', takeBacks: waiting.evaluation.takeBacks } });
    });

    test('a lesson that never had a label is not watched on while its review is missing, whatever its row holds', async () => {
      const of = await lookLostOnOneDay(true);
      const held = await rowAt(of, 60);
      await save([held]);
      await db.query("update pilot.intervention_outcome_reviews set status = 'superseded' where execution_id = $1", [lessonOf(of)]);
      for (const [chance, setting] of SETTINGS.entries()) {
        await report({ org: of.organizationId, athlete: of.athleteId, key: of.behaviourKey, day: 62, coach: 'coach-c', setting, over: { observed_at: plus(at(62), chance) } });
      }
      const takeBacksWhen = async ({ labelled }: { labelled: boolean }) => {
        await db.query("update pilot.knowledge_ladder_snapshots set evaluation = jsonb_set(evaluation, '{labelled}', to_jsonb($2::boolean)) where organization_id = $1 and policy_kind = 'athlete_lesson'", [of.organizationId, labelled]);
        return evaluationOf(await rowAt(of, 63)).takeBacks;
      };
      expect(await takeBacksWhen({ labelled: false })).toEqual(evaluationOf(held).takeBacks);
      expect((await takeBacksWhen({ labelled: true })).length).toBeGreaterThan(3);
    });

    test('a label under a bar since replaced whose watch the next lesson ends leaves one row with no label', async () => {
      const { of, org } = await worked();
      await saveAt(of, 50);
      await ratify(org, 'calibration');
      await execution(of, `next-${of.athleteId}`, { actual_start: at(52), actual_end: at(52, '18:30:00') });
      expect(await saveAt(of, 53)).toEqual(saved({}));
      expect(await saveAt(of, 53)).toEqual(saved({ outcome: 'unchanged', rows: 0 }));
      expect((await rowsOf(of)).map(({ label, current, evaluation }) => [label, current, evaluation.standing])).toEqual([['improved_after', false, 'standing'], [null, true, 'watch_ended']]);
      // The next lesson turns out to begin later: the label stands again, and the row that said it had ended does not stay.
      await db.query('update pilot.intervention_executions set actual_start = $2, actual_end = $3 where execution_id = $1', [`next-${of.athleteId}`, at(70), at(70, '18:30:00')]);
      expect(await saveAt(of, 54)).toEqual(saved({}));
      expect(await saveAt(of, 54)).toEqual(saved({ outcome: 'unchanged', rows: 0, standingUnderReplacedBars: 1 }));
      // Two rows at once, one of which says it has ended.
      await copied(of, { lesson_label: null, evaluation: JSON.stringify((await rowsOf(of))[1].evaluation) });
      expect(await saveAt(of, 54)).toEqual(saved({}));
      expect((await rowsOf(of)).map(({ label, current, evaluation }) => [label, current, evaluation.standing]).slice(2)).toEqual([
        [null, false, 'standing'], [null, false, 'watch_ended'], [null, true, 'standing']]);
    });

    test('a label that no longer stands as high under a bar since replaced is not left, and no weaker one is written', async () => {
      const { of, org } = await worked();
      await saveAt(of, 50);
      // As if the record had once given the next label too.
      await db.query(`update pilot.knowledge_ladder_snapshots set lesson_label = 'likely_worked', evaluation = jsonb_set(evaluation, '{steps,1,state}', '"reached"')
        where organization_id = $1 and policy_kind = 'athlete_lesson'`, [org]);
      await ratify(org, 'calibration');
      expect(await saveAt(of, 51)).toEqual(saved({}));
      expect(await saveAt(of, 51)).toEqual(saved({ outcome: 'unchanged', rows: 0, standingUnderReplacedBars: 1 }));
      expect((await rowsOf(of)).map(({ label, current, evaluation }) => [label, current, evaluation.standing])).toEqual([['likely_worked', false, 'standing'], [null, true, 'standing']]);
    });

    test('a label that stands higher than when it was saved is left under a bar since replaced', async () => {
      const { of, org } = await worked();
      await saveAt(of, 50);
      await ratify(org, 'calibration');
      // As if the record now gave the next label too.
      const judging = jest.mocked(judgement.judgeLessons);
      const judge = judging.getMockImplementation()!;
      const steps: string[][] = [];
      judging.mockImplementation((...asked) => JSON.parse(JSON.stringify(judge(...asked)), (key, value) => {
        if (key !== 'standings') return value;
        const raised = value.map((each: { state: string }, index: number) => (index === 1 ? { ...each, state: 'reached' } : each));
        steps.push(raised.map((each: { state: string }) => each.state));
        return raised;
      }));
      try {
        expect(await saveAt(of, 51)).toEqual(saved({ outcome: 'unchanged', rows: 0, standingUnderReplacedBars: 1 }));
      } finally {
        judging.mockImplementation(judge);
      }
      expect(steps).toContainEqual(['reached', 'reached', 'not_enough_yet']);
    });

    test('a label that stands under a bar since replaced, but with more in its take-backs, is not left: they are kept, and it ends', async () => {
      const { of, org } = await worked();
      await saveAt(of, 50);
      await relapse(of);
      await saveAt(of, 60);
      // The coaches had it wrong: no fault was shown on those days. So the label stands again, with the take-back still stored.
      await db.query("update pilot.behaviour_observations set polarity = 'counterexample' where organization_id = $1 and athlete_id = $2 and observed_at > $3", [org, of.athleteId, at(51)]);
      await saveAt(of, 60);
      expect(await saveAt(of, 60)).toEqual(saved({ outcome: 'unchanged', rows: 0 }));
      await ratify(org, 'calibration');
      expect(await saveAt(of, 61)).toEqual(saved({ outcome: 'unchanged', rows: 0, standingUnderReplacedBars: 1 }));
      await report({ org, athlete: of.athleteId, key: of.behaviourKey, day: 52, shown: false });
      expect(await saveAt(of, 61)).toEqual(saved({}));
      const [before, now] = (await rowsOf(of)).slice(-2);
      expect([before, now]).toMatchObject([{ label: 'improved_after', evaluation: { standing: 'standing' } }, { label: null, current: true, evaluation: { standing: 'standing' } }]);
      expect(now.evaluation.takeBacks[0].restedOn.length).toBeGreaterThan(before.evaluation.takeBacks[0].restedOn.length);
    });

    describe('a judging that runs out of time', () => {
      /** Each time it is asked, `step` milliseconds later. */
      const clock = (step: number) => { let time = 0; return () => { time += step; return time; }; };
      const SLOW = { now: clock(1_000), judgingLimitMs: 500 };

      test('leaves the code on a lesson that has a row, with its take-backs, and no row on one that has none; the next night its label stands again', async () => {
        const { of } = await worked();
        expect(await saveAt(of, 50, SLOW)).toEqual(saved({ outcome: 'nothing_to_save', rows: 0, outOfTime: 1 }));
        await saveAt(of, 50);
        expect(await saveAt(of, 51, SLOW)).toEqual(saved({ outOfTime: 1 }));
        expect(await saveAt(of, 51, SLOW)).toEqual(saved({ outcome: 'unchanged', rows: 0, outOfTime: 1 }));
        expect((await rowsOf(of))[1]).toMatchObject({ label: null, evaluation: { standing: 'not_answered', reasons: ['TIME_LIMIT'], look: null, labelled: true, takeBacks: [] } });
        expect(await saveAt(of, 52)).toEqual(saved({}));
        expect((await rowsOf(of)).map(({ label, current }) => [label, current])).toEqual([['improved_after', false], [null, false], ['improved_after', true]]);
      });

      test('leaves a label under a bar since replaced as it is', async () => {
        const { of, org } = await worked();
        await saveAt(of, 50);
        await ratify(org, 'calibration');
        expect(await saveAt(of, 51, SLOW)).toEqual(saved({ outcome: 'nothing_to_save', rows: 0, outOfTime: 1 }));
        expect(await rowsOf(of)).toMatchObject([{ label: 'improved_after', current: true }]);
      });

      test('each set of bars has the whole time, and an error is no time limit', async () => {
        const { of, org } = await worked();
        await saveAt(of, 50);
        await ratify(org, 'calibration');
        // Two judgings, of a part each.
        let asked = 0;
        await saveAt(of, 51, { dryRun: true, now: () => { asked += 1; return 0; } });
        expect(await saveAt(of, 51, { now: clock(1), judgingLimitMs: Math.ceil(asked * 0.75) })).toEqual(saved({ outcome: 'unchanged', rows: 0, standingUnderReplacedBars: 1 }));
        let left = 3;
        const broken = () => { left -= 1; if (left < 0) throw new TypeError('made up'); return 0; };
        await expect(saveAt(of, 51, { now: broken })).rejects.toThrow('made up');
        expect(await rowsOf(of)).toHaveLength(1);
      });

      test('the caller\'s own limit stops a judging wherever it is asked, with the caller\'s error, and saves nothing', async () => {
        const { of } = await worked();
        let asked = 0;
        expect(await saveAt(of, 50, { dryRun: true, mayGoOn: () => { asked += 1; } })).toEqual(saved({ outcome: 'would_write' }));
        expect(asked).toBeGreaterThan(10);
        class Over extends Error {}
        for (const last of [0, Math.floor(asked / 2), asked - 1]) {
          let left = last;
          await expect(saveAt(of, 50, { mayGoOn: () => { if (left === 0) throw new Over(); left -= 1; } })).rejects.toBeInstanceOf(Over);
        }
        expect(await rowsOf(of)).toEqual([]);
        expect(await saveAt(of, 50, { mayGoOn: () => undefined })).toEqual(saved({}));
      });

      test('the answer counts what each lesson got: looked at, its review missing, or why there was no look; and no label', async () => {
        const { of, org } = await worked();
        expect(await saveAt(of, 50)).toEqual(saved({ answers: { looked: 1 } }));
        await execution(of, `next-${of.athleteId}`, { actual_start: at(52), actual_end: at(52, '18:30:00') });
        expect(await saveAt(of, 53, { dryRun: true })).toMatchObject({ answers: { looked: 1, NO_LOOK_YET: 1 } });
        await db.query("update pilot.intervention_outcome_reviews set status = 'superseded' where execution_id = $1", [lessonOf(of)]);
        expect(await saveAt(of, 53, { dryRun: true })).toMatchObject({ answers: { review_missing: 1, NO_LOOK_YET: 1 } });
        // Where nothing can be judged, both are counted, the one with a row and the one without, and none that begins later or is on another behaviour.
        await execution(of, `elsewhere-${of.athleteId}`, { protocol_id: await protocol(of, 'another_behaviour') });
        await execution(of, `later-${of.athleteId}`, { actual_start: at(54), actual_end: null, status: 'in_progress', adherence: 'unknown' });
        await db.query("update pilot.behaviour_keys set improvement_direction = 'increase' where organization_id = $1 and behaviour_key = $2", [org, of.behaviourKey]);
        expect((await saveAt(of, 53, { dryRun: true })).answers).toEqual({ BETTER_IS_NOT_LESS_OFTEN: 2 });
        // With no lesson bar in force nothing is judged, so nothing is counted.
        await db.query("update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_kind = 'athlete_lesson'", [org]);
        expect(await saveAt(of, 53, { dryRun: true })).toEqual(saved({ outcome: 'no_lesson_bar_in_force', rows: 0, answers: {} }));
      });

      test('a connection lost while one athlete\'s lesson is judged is an error of the next, and after it lessons are answered again', async () => {
        const { of } = await worked();
        let times = 0;
        // The judging holds no connection, and node hears of the loss only after it, when the pool has handed that connection out again.
        const cut = () => {
          times += 1;
          if (times === 2) execFileSync(process.execPath, ['-e', CUT_THE_POOL], { env: { ...process.env, KEEP: String((db as unknown as { processID: number }).processID) } });
          return 0;
        };
        expect(await saveAt(of, 30, { now: cut })).toMatchObject({ outcome: 'nothing_to_save' });
        expect(times).toBe(2);
        await expect(saveAt(of, 50)).rejects.toMatchObject({ code: '57P01' });
        // Once node has heard of it the pool lends a whole one. Without this wait the same lost connection can be lent once more.
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(await saveAt(of, 50)).toEqual(saved({ answers: { looked: 1 } }));
      });

      test('on a second try, by what the first had used, is busy and saves no code', async () => {
        const { of, org } = await worked();
        await saveAt(of, 50);
        let time = 0;
        const change = async (attempt: number) => { time += 600; if (attempt === 1) await report({ org, athlete: TEAMMATE, key: of.behaviourKey, day: 40 }); };
        expect(await saveAt(of, 51, { now: () => time, judgingLimitMs: 500, beforeTransaction: change })).toEqual(saved({ outcome: 'busy', rows: 0, outOfTime: 1 }));
        expect(await rowsOf(of)).toHaveLength(1);
      });
    });
  });

  test('a compared report named by a failed capture is left out of the admitted ids, which the table would refuse, and a take-back may name a revised one (F3)', async () => {
    const { org, bars } = await ownGym();
    const of = await lessonThatWorked({ org }, bars);
    const row = await rowAt(of, 50);
    const [named] = row.admittedObservationIds;
    const { episode_id } = (await db.query<{ episode_id: string }>('select episode_id from pilot.behaviour_observations where observation_id = $1', [named])).rows[0];
    await report({ org, athlete: of.athleteId, key: of.behaviourKey, day: 50, episode: episode_id, over: { supersedes_observation_id: named, source_quality: 'failed' } });
    await expect(save([row])).rejects.toMatchObject({ constraint: 'pilot_knowledge_ladder_snapshots_admitted_evidence' });
    const next = await rowAt(of, 50);
    expect(next.lesson?.label).toBe('improved_after');
    expect(next.admittedObservationIds).toEqual(row.admittedObservationIds.slice(1));
    await save([next]);
    await relapse(of);
    const taken = await rowAt(of, 60);
    expect(evaluationOf(taken).takeBacks[0].restedOn.map((one) => one.observationId)).toContain(named);
    await save([taken]);
  });

  test('a row that names what is not this athlete\'s, or a label its answer does not give, is refused', async () => {
    const { org, bars } = await ownGym();
    const [of, other] = [await lessonThatWorked({ org }, bars), await lessonThatWorked({ org }, bars)];
    await save([await rowAt(of, 50)]);
    await relapse(of);
    const taken = await rowAt(of, 60);
    const [takeBack] = evaluationOf(taken).takeBacks;
    // Each of these is one step from being the athlete's own: a teammate's report of this very behaviour, the athlete's of another one, and
    // the reports and the lesson of an athlete with the same id in another gym.
    const elsewhere = { ...of, organizationId: NO_BAR_ORG };
    const theirs: string[] = [];
    for (const over of [{ athlete: TEAMMATE }, { key: 'another_behaviour' }, { org: NO_BAR_ORG }]) {
      theirs.push(await report({ org, athlete: of.athleteId, key: of.behaviourKey, day: 5, ...over }));
    }
    await execution(elsewhere, `elsewhere-${of.athleteId}`);
    const restedOn = (over: Partial<(typeof takeBack.restedOn)[number]>) => ({ takeBacks: [{ ...takeBack, restedOn: [{ ...takeBack.restedOn[0], ...over }, ...takeBack.restedOn.slice(1)] }] });
    const said = (row: LadderSnapshotRow) => {
      const { standing, datesMoved, reasons, about, steps, takenBack, watchEnded, relapsed } = evaluationOf(row);
      return { standing, datesMoved, reasons, about, steps, takenBack, watchEnded, relapsed };
    };
    const withEvaluation = (over: Partial<LessonRowEvaluation>): LadderSnapshotRow => ({ ...taken, evaluation: { ...evaluationOf(taken), ...over } });
    const refusals: readonly LadderSnapshotRow[] = [
      ...theirs.map((observationId) => withEvaluation(restedOn({ observationId, sessionId: `day:${dayOf(5)}` }))),
      // Its own report, under another of the athlete's own sessions.
      withEvaluation(restedOn({ sessionId: takeBack.restedOn.find((one) => one.sessionId !== takeBack.restedOn[0].sessionId)!.sessionId })),
      // The same again, beside the right one.
      withEvaluation({ takeBacks: [{ ...takeBack, restedOn: [{ ...takeBack.restedOn[0], sessionId: takeBack.restedOn.find((one) => one.sessionId !== takeBack.restedOn[0].sessionId)!.sessionId }, ...takeBack.restedOn] }] }),
      withEvaluation({ takeBacks: [{ ...takeBack, sessionId: 'day:2020-01-01' }] }),
      withEvaluation({ takenBack: [{ rule: 'FAULTS_IN_A_ROW', week: null, at: at(59), sessionId: 'run:made-up' }] }),
      withEvaluation({ about: [`elsewhere-${of.athleteId}`] }), withEvaluation({ about: [lessonOf(other)] }), withEvaluation({ relapsed: ['Somebody'] }),
      withEvaluation({ steps: evaluationOf(taken).steps.map((step) => ({ ...step, demonstrations: [lessonOf(other)] })) }),
      withEvaluation({ alsoWithheld: [{ standing: 'refused', datesMoved: false, reasons: ['LOOK_OUT_OF_DATE'], about: [lessonOf(other)], steps: [], takenBack: [], watchEnded: null, relapsed: [] }] }),
      withEvaluation({ alsoWithheld: [{ ...said(taken), takenBack: [{ rule: 'FAULTS_IN_A_ROW', week: null, at: at(59), sessionId: 'run:made-up' }] }] }),
      ...(['lesson', 'pattern', 'calibration'] as const).map((bar) => withEvaluation({ judgedUnder: { ...bars, [bar]: BARS[bar] } })),
      { ...taken, lesson: { ...taken.lesson!, label: 'improved_after' } },
    ];
    // And a row whose label is another than its answer gives, or that its answer gives no longer.
    const stands = await rowAt(other, 50);
    const over = (answer: Partial<LessonRowEvaluation>): LadderSnapshotRow => ({ ...stands, evaluation: { ...evaluationOf(stands), ...answer } });
    const withheld = { standing: 'refused', datesMoved: true, reasons: ['LOOK_OUT_OF_DATE'], about: [], steps: [], takenBack: [], watchEnded: null, relapsed: [] } as const;
    const unearned = [
      { ...stands, lesson: { ...stands.lesson!, label: 'worked_replicated' as const } },
      over({ standing: 'no_label', steps: evaluationOf(stands).steps.map((step) => ({ ...step, state: 'not_reached' })) }),
      over({ look: null }), over({ labelled: false }), over({ patternEstablishedWhenBegun: false }), over({ alsoWithheld: [withheld] }),
    ];
    // And one that waits for the review, with anything of its look.
    await db.query("update pilot.intervention_outcome_reviews set status = 'superseded' where execution_id = $1", [lessonOf(of)]);
    const waiting = await rowAt(of, 60);
    expect(evaluationOf(waiting)).toMatchObject({ standing: 'not_answered', reasons: ['REVIEW_MISSING'], look: null, alsoWithheld: [] });
    const { outcomeId, patternSnapshotId, verdicts } = taken.lesson!;
    const telling = [
      { ...waiting, admittedObservationIds: taken.admittedObservationIds.slice(0, 1) },
      ...[{ outcomeId }, { patternSnapshotId }, { verdicts }].map((column) => ({ ...waiting, lesson: { ...waiting.lesson!, ...column } })),
      ...[{ look: evaluationOf(taken).look }, { alsoWithheld: [withheld] }].map((more) => ({ ...waiting, evaluation: { ...evaluationOf(waiting), ...more } })),
    ];
    expect([outcomeId, patternSnapshotId, verdicts, evaluationOf(taken).look]).not.toContain(null);
    // One with no answer that waits for nothing may hold its other answers.
    const manyLooks: LadderSnapshotRow = { ...waiting, evaluation: { ...evaluationOf(waiting), reasons: ['TOO_MANY_POSSIBLE_LOOKS'], alsoWithheld: [withheld] } };
    for (const row of [...refusals, ...unearned, ...telling]) await expect(save([row])).rejects.toThrow('KNOWLEDGE_LADDER_LESSON_ROW_NOT_ITS_ANSWER');
    await save([taken]);
    await save([stands]);
    await save([waiting]);
    await save([manyLooks]);
  });
});
