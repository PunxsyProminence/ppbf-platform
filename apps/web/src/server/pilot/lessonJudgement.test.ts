/**
 * The lesson evaluator's judging on whole records: stored rows in, through the real engines and the approved bars. Made-up
 * records only. The numbers of each rule are tested where the rule lives; here it is that each is asked, of the right readings.
 */

import { parseInstantAsGymTime } from '../../lib/gymTime';
import type { LearningPolicyRow } from './learningPolicies';
import { APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from './learningPolicyApprovedV1';
import { judgeLessons, type JudgedLesson, type LessonExecution, type LessonRecord } from './lessonJudgement';
import * as labelStep from './lessonLabelStep';
import { APPROVED_LESSON_POLICY_V2 } from './lessonPolicyApprovedV2';
import { APPROVED_LESSON_POLICY_SETS } from './lessonPolicyConverter';
import * as range from './lessonTestedRange';
import { evaluateStoredPatternStanding, type StoredBehaviourReading } from './patterns/fromStore';
import * as calibrationStep from './patterns/lessonCalibration';
import * as lessonsEngine from './patterns/lessons';
import * as tiersEngine from './patterns/tiers';

jest.mock('./lessonTestedRange', () => {
  const actual = jest.requireActual('./lessonTestedRange');
  return { ...actual, lastDaysTogether: jest.fn(actual.lastDaysTogether) };
});
jest.mock('./patterns/lessons', () => {
  const actual = jest.requireActual('./patterns/lessons');
  return { ...actual, evaluateValidatedAthleteLesson: jest.fn(actual.evaluateValidatedAthleteLesson) };
});
jest.mock('./patterns/tiers', () => {
  const actual = jest.requireActual('./patterns/tiers');
  return { ...actual, evaluatePatternTiers: jest.fn(actual.evaluatePatternTiers) };
});
jest.mock('./lessonLabelStep', () => {
  const actual = jest.requireActual('./lessonLabelStep');
  return { ...actual, watchLessonLabel: jest.fn(actual.watchLessonLabel) };
});
jest.mock('./patterns/lessonCalibration', () => {
  const actual = jest.requireActual('./patterns/lessonCalibration');
  return { ...actual, assessLessonCalibration: jest.fn(actual.assessLessonCalibration) };
});
const calibrations = jest.mocked(calibrationStep.assessLessonCalibration);
const engineRuns = jest.mocked(lessonsEngine.evaluateValidatedAthleteLesson);
const tierRuns = jest.mocked(tiersEngine.evaluatePatternTiers);
const watches = jest.mocked(labelStep.watchLessonLabel);
beforeEach(() => { for (const each of [engineRuns, tierRuns, watches, calibrations]) each.mockClear(); });

/** Whether the engine was given only a part of the session `across`, or its readings on both sides of the window's first midnight. */
function tornIn({ preObservations, postObservations }: Parameters<typeof lessonsEngine.evaluateValidatedAthleteLesson>[0]): boolean {
  const given = [...preObservations ?? [], ...postObservations].filter((each) => each.sessionId === 'across');
  return given.length > 0 && (given.length < 12 || new Set(given.map((each) => each.observedAt < at(-53, '00:00:00'))).size > 1);
}

const SCOPE = { organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'drops_lead_hand' };
/** Day 0 is 1 May 2026, so no clock change falls inside a test. */
const dayOf = (day: number): string => new Date(Date.UTC(2026, 4, 1) + day * 86_400_000).toISOString().slice(0, 10);
const at = (day: number, clock = '18:00:00'): string => parseInstantAsGymTime(`${dayOf(day)}T${clock}`)!.toISOString();
const plus = (time: string, minutes: number): string => new Date(Date.parse(time) + minutes * 60_000).toISOString();
const dayEnd = (day: number): string => new Date(Date.parse(at(day + 1, '00:00:00')) - 1).toISOString();

const policy = (policy_kind: LearningPolicyRow['policy_kind'], parameters: LearningPolicyRow['parameters'], status: LearningPolicyRow['status'] = 'active'): LearningPolicyRow => ({
  policy_id: `policy-${policy_kind}`, policy_kind, version: 1, status, parameters, citations: [], supersedes_policy_id: null,
  ratified_by_account_id: 'account-owner', ratified_by_role: 'organization_admin', ratified_at: at(-200),
});
const BARS = [
  policy('pattern_formation', APPROVED_PATTERN_FORMATION_V1), policy('observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1),
  policy('athlete_lesson', APPROVED_LESSON_POLICY_V2),
];

const CONTEXTS = ['context:mitts', 'context:sparring', 'context:bag', 'context:mitts', 'context:sparring', 'context:bag'];
/** One session of six chances a minute apart, each coded alike by two coaches; `faults` of them show it. */
function session(day: number, faults: number, over: Partial<StoredBehaviourReading> = {}, time = at(day)): StoredBehaviourReading[] {
  const athlete = over.athlete_id ?? 'athlete-1';
  return CONTEXTS.flatMap((context, chance) => ['coach-a', 'coach-b'].map((coach) => ({
    observation_id: `${athlete}/${day}/${chance}/${coach}`, organization_id: 'org-1', athlete_id: athlete, behaviour_key: 'drops_lead_hand',
    episode_id: `${athlete}/${day}/${chance}`, session_key: `${athlete}/${day}`, task_context_key: context, task_constraint: 'live' as const,
    fatigue_context: 'unknown' as const, polarity: chance < faults ? 'occurrence' as const : 'counterexample' as const,
    attribution_target: 'athlete' as const, attribution_certainty: 'probable' as const, source_type: 'coach_tag' as const,
    source_quality: 'moderate' as const, interpretation: 'human_observed' as const, observer_account_id: coach, supersedes_observation_id: null,
    observed_at: plus(time, chance), ...over,
  })));
}
/** Another athlete, coded by the same two coaches all along: what calibrates them. */
const PAIR = [-3, 1, 8, 15, 22, 29, 36, 43, 50, 57, 64, 71].flatMap((day) => session(day, 3, { athlete_id: 'athlete-2' }));
// Twice a week. The tier is first reached at day 28: 9 sessions, 28 days and 3 settings.
const BEFORE = [0, 3, 7, 10, 14, 17, 21, 24, 28, 31];
const AFTER = [35, 38, 42, 45, 49];
const FAULTS = BEFORE.flatMap((day) => session(day, 6));
const CLEAR = AFTER.flatMap((day) => session(day, 0));

/** The same without day 28, and with the last session of day 30 or of day 31, by one chance on each. No week has three sessions either way. */
const EITHER_DAY = [...FAULTS.filter((row) => !['athlete-1/28', 'athlete-1/31'].includes(row.session_key) || ['athlete-1/31/0', 'athlete-1/31/1'].includes(row.episode_id))]
  .map((row) => (row.episode_id === 'athlete-1/31/1' ? { ...row, observed_at: at(30) } : row));

function lesson(over: Partial<Omit<LessonExecution, 'inputs'>> & { settings?: string; review?: string | null } = {}): LessonExecution {
  const { settings = 'context:mitts', review = at(49, '20:00:00'), ...rest } = over;
  const facts = {
    executionId: 'lesson-1', protocolId: 'protocol-1', behaviourKey: 'drops_lead_hand' as string | null, startedAt: at(32) as string | null,
    endedAt: at(32, '18:30:00') as string | null, adherence: 'delivered_as_planned' as const, patternSnapshotId: 'snapshot-1', patternEstablishedWhenBegun: true, ...rest,
  };
  const { executionId, behaviourKey, startedAt, endedAt, adherence } = facts;
  const whole = behaviourKey !== null && startedAt !== null;
  return {
    ...facts,
    inputs: {
      intervention: whole ? {
        ...SCOPE, behaviourKey, interventionId: executionId, decisionId: 'decision-1', startedAt, endedAt, trainedTaskContextKey: settings, description: 'made up', adherence,
      } : null,
      gaps: whole ? [] : [behaviourKey === null ? 'NO_BEHAVIOUR_KEY' as const : 'NO_ACTUAL_START' as const],
      outcome: review === null ? null : {
        outcomeId: `review-${executionId}`, interventionId: executionId, matchState: 'match', reviewedByAccountId: 'coach-a', reviewedAt: review,
      },
    },
  };
}

const record = (over: Partial<LessonRecord> = {}): LessonRecord => ({
  ...SCOPE, improvementDirection: 'decrease', reviewPoint: dayEnd(50), activePolicies: BARS, gymReadings: [...PAIR, ...FAULTS, ...CLEAR],
  executions: [lesson()], firstEstablishedCutoff: null, savedTakeBacks: new Map(), everLabelled: new Map(), visitDays: [], ...over,
});
function judged(over: Partial<LessonRecord> = {}): readonly JudgedLesson[] {
  const answer = judgeLessons(record(over));
  if (answer.state !== 'judged') throw new Error(JSON.stringify(answer));
  return answer.lessons;
}
function looked(over: Partial<LessonRecord> = {}, executionId = 'lesson-1') {
  const found = judged(over).find((each) => each.executionId === executionId)!;
  if (found.state === 'no_look') throw new Error(JSON.stringify(found));
  return found;
}
const blockersOf = (over: Partial<LessonRecord> = {}) => looked(over).look.evaluation.blockers;
/** What an answer says: whether a label stands, or why not and whose trouble it is, and the same of each other judging that withholds. */
const said = (each: Omit<JudgedLesson, 'takeBacks'> & NonNullable<JudgedLesson['alsoWithheld']>[number]): unknown[] => [
  ...(each.state === 'no_look' ? each.reasons : [each.look.evaluation.blockers, ...(each.watch.state === 'refused' ? [...each.watch.reasons, each.watch.about] : [each.watch.standing, each.watch.decision.label])]),
  ...(each.alsoWithheld ?? []).map(said),
];

test('the control: a lesson that meets everything has its look, is eligible and stands as "improved after"', () => {
  const { state, look, watch, takeBacks } = looked();
  expect(look.evaluation.blockers).toEqual([]);
  expect(state).toBe('looked');
  expect(look).toMatchObject({ baselineFrom: at(-53, '00:00:00'), patternSnapshotId: 'snapshot-1', patternEstablishedWhenBegun: true });
  expect(look.evaluation).toMatchObject({ eligible: true, evaluatedAt: dayEnd(49) });
  expect(watch).toMatchObject({ state: 'watched', standing: 'standing', decision: { label: 'improved_after' } });
  expect(takeBacks).toEqual([]);
});

describe('when nothing is judged', () => {
  const reasonOf = (over: Partial<LessonRecord>) => judgeLessons(record(over));

  test('no lesson bar in force, or one that is no approved set, stops before any engine runs', () => {
    expect(reasonOf({ activePolicies: BARS.slice(0, 2) })).toEqual({ state: 'not_judged', reason: 'NO_LESSON_BAR_IN_FORCE', details: [] });
    expect(reasonOf({ activePolicies: [...BARS.slice(0, 2), policy('athlete_lesson', APPROVED_LESSON_POLICY_V2, 'superseded')] })).toMatchObject({ reason: 'NO_LESSON_BAR_IN_FORCE' });
    const refused = reasonOf({ activePolicies: [...BARS.slice(0, 2), policy('athlete_lesson', APPROVED_LESSON_POLICY_V2.bar)] });
    expect(refused).toMatchObject({ state: 'not_judged', reason: 'LESSON_BAR_REFUSED' });
    expect(refused.state === 'not_judged' && refused.details).toContain('minimumNonoverlap');
    expect(engineRuns).not.toHaveBeenCalled();
  });

  test('a behaviour that is better when it shows more, or with no direction recorded', () => {
    for (const improvementDirection of ['increase', null] as const) {
      expect(reasonOf({ improvementDirection })).toEqual({ state: 'not_judged', reason: 'BETTER_IS_NOT_LESS_OFTEN', details: [] });
    }
    expect(engineRuns).not.toHaveBeenCalled();
  });
});

test('a judging is asked whether it may go on before each run of an engine, of the calibration and of the label step; asking changes no answer, and a throw stops it there', () => {
  for (const over of [{}, { gymReadings: [...PAIR, ...EITHER_DAY, ...CLEAR], executions: [lesson({ executionId: 'earlier', startedAt: at(12), endedAt: at(12, '18:30:00') }), lesson()] }]) {
    const unasked = judgeLessons(record(over));
    for (const each of [engineRuns, tierRuns, watches, calibrations]) each.mockClear();
    const mayGoOn = jest.fn();
    expect(judgeLessons(record(over), mayGoOn)).toEqual(unasked);
    const ordersOf = (...mocks: readonly { readonly mock: { readonly invocationCallOrder: readonly number[] } }[]) => mocks.flatMap((each) => [...each.mock.invocationCallOrder]).sort((a, b) => a - b);
    const asks = ordersOf(mayGoOn);
    // Between one run of each and its next it is asked. So at most one run of each lies between two asks: the engine's asks its calibration.
    for (const runs of [engineRuns, tierRuns, watches, calibrations].map((each) => ordersOf(each))) {
      expect(runs.length).toBeGreaterThan(0);
      expect(runs.filter((run, index) => !asks.some((ask) => ask < run && ask > (runs[index - 1] ?? 0)))).toEqual([]);
    }
    const all = ordersOf(engineRuns, tierRuns, watches, calibrations).length;
    for (const stopAt of [1, asks.length]) {
      for (const each of [engineRuns, tierRuns, watches, calibrations]) each.mockClear();
      let asked = 0;
      expect(() => judgeLessons(record(over), () => { asked += 1; if (asked === stopAt) throw new Error('stopped'); })).toThrow('stopped');
      expect(ordersOf(engineRuns, tierRuns, watches, calibrations).length).toBeLessThan(all);
      expect(asked).toBe(stopAt);
    }
  }
});

describe('whose readings count', () => {
  test('the engine is always given a verdict for every reading it gets, at every run', () => {
    looked();
    // The fifth session is on day 49, and that day's one run is both the points and the answer.
    expect(engineRuns.mock.calls.map(([input]) => input.asOf)).toEqual([dayEnd(49)]);
    for (const [input] of engineRuns.mock.calls) {
      const given = [...input.preObservations!, ...input.postObservations].filter((each) => each.observedAt <= input.asOf);
      expect(given.length).toBeGreaterThan(0);
      expect(given.every((each) => input.calibration!.verdicts.has(each.observationId))).toBe(true);
    }
  });

  test('with no calibration bar in force, or one nobody can read, no reading counts: never all of them', () => {
    for (const bars of [[BARS[0], BARS[2]], [BARS[0], policy('observer_calibration', {} as never), BARS[2]]]) {
      expect(judged({ activePolicies: bars })).toMatchObject([{ state: 'no_look', executionId: 'lesson-1', reasons: ['NO_LOOK_YET'] }]);
    }
    expect(engineRuns.mock.calls.every(([input]) => input.calibration !== undefined)).toBe(true);
  });

  test('the calibration bar counts even when no pattern bar is in force, so the lesson is still looked at and closed', () => {
    expect(blockersOf({ activePolicies: BARS.slice(1) })).toEqual(['TIER_FIRST_REACHED_UNKNOWN']);
  });

  test('a pair that stops counting after the look leaves the look where it was, and the label is not shown as standing', () => {
    // From day 51 one coach codes alone, so too few sessions since the lesson are coded by both.
    const alone = Array.from({ length: 40 }, (_unused, index) => session(51, 3, { athlete_id: 'athlete-2', session_key: `alone-${index}` }, at(51))
      .filter((row) => row.observer_account_id === 'coach-a').map((row) => ({ ...row, observation_id: `alone-${index}-${row.observation_id}`, episode_id: `alone-${index}-${row.episode_id}` }))).flat();
    const { look, watch } = looked({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...alone], reviewPoint: dayEnd(52) });
    expect(look.evaluation).toMatchObject({ eligible: true, evaluatedAt: dayEnd(49) });
    expect(watch).toEqual({ state: 'refused', reasons: ['LOOK_READINGS_NOT_COUNTED'], about: ['lesson-1'] });
  });

  test('a reading in a held attempt is not counted by the watch, and neither is one beside a coach in no pair', () => {
    // A third coach, in no pair, reads one chance of day 52 the other way.
    const later = session(52, 0);
    const third = { ...later[0], observation_id: 'third', observer_account_id: 'coach-c', polarity: 'occurrence' as const };
    looked({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...later, third], reviewPoint: dayEnd(53) });
    const counting = watches.mock.calls[0][0].counting.get('lesson-1')!;
    expect(later.filter((row) => counting.has(row.observation_id)).map((row) => row.episode_id)).not.toContain(later[0].episode_id);
    expect(later.filter((row) => counting.has(row.observation_id))).toHaveLength(10);
    expect(counting.has('third')).toBe(false);
    // A model reads it the other way: the two coaches still count by themselves, and the attempt is held.
    watches.mockClear();
    const model = { ...third, observation_id: 'model', observer_account_id: null, interpretation: 'ai_proposed' as const };
    looked({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...later, model], reviewPoint: dayEnd(53) });
    expect(later.filter((row) => watches.mock.calls[0][0].counting.get('lesson-1')!.has(row.observation_id)).map((row) => row.episode_id)).not.toContain(later[0].episode_id);
  });
});

describe('the baseline window', () => {
  test('a session on its first day is in; one across its start is left out whole, and so is every older one', () => {
    const whole = session(-53, 6);
    const across = session(-53, 6, { session_key: 'across' }, plus(at(-53, '00:00:00'), -3)).map((row) => ({ ...row, observation_id: `across-${row.observation_id}`, episode_id: `across-${row.episode_id}` }));
    const older = session(-60, 6);
    const found = judged({ gymReadings: [...PAIR, ...older, ...across, ...whole, ...FAULTS, ...CLEAR] })[0];
    // Put on one day the session is in the window, and its times stop the lesson. As it is dated it is left out:
    expect(said(found)).toEqual([['SERIES_TIMING_DIFFERS'], 'no_label', null]);
    const evaluation = engineRuns.mock.results.map(({ value }) => value).find(({ compared }) => compared !== null)!;
    const sessions = new Set(evaluation.compared!.before.map((each: { sessionId: string }) => each.sessionId));
    expect(sessions.has('athlete-1/-53')).toBe(true);
    expect(sessions.has('across')).toBe(false);
    expect(sessions.has('athlete-1/-60')).toBe(false);
    expect(evaluation.eligible).toBe(true);
    expect(engineRuns.mock.calls.filter(([input]) => tornIn(input))).toEqual([]);
    // An attempt held in it, on a chance inside the window, is not the lesson's: it withholds the tier for as long as it is current there.
    const held = { ...across[8], observation_id: 'across-model', observer_account_id: null, interpretation: 'ai_proposed' as const, polarity: 'counterexample' as const };
    expect(said(judged({ gymReadings: [...PAIR, ...across, held, ...whole, ...FAULTS, ...CLEAR] })[0]).slice(0, 3)).toEqual([['TIER_FIRST_REACHED_UNKNOWN'], 'no_label', null]);
  });

  test('it is this athlete\'s own last session that sets it, not a teammate\'s', () => {
    const teammate = session(32, 3, { athlete_id: 'athlete-2' }, at(32, '10:00:00'));
    expect(looked({ gymReadings: [...PAIR, ...teammate, ...FAULTS, ...CLEAR] }).look.baselineFrom).toBe(at(-53, '00:00:00'));
  });

  test('no late date on the last session moves it past an old session that showed no effect (R3155-C06)', () => {
    const days = [-30, 0, 4, 7, 11, 14, 18, 21, 25, 28];
    const last = session(28, 6);
    const rows = [...PAIR, ...session(-55, 0), ...days.slice(0, -1).flatMap((day) => session(day, 6)), ...last, ...[35, 39, 42, 46, 49].flatMap((day) => session(day, 0))];
    const whole = blockersOf({ gymReadings: rows });
    expect(whole).toContain('SCD_NO_EFFECT_DETECTED');
    const late = rows.map((row) => (row.observation_id === last[0].observation_id ? { ...row, observed_at: at(31) } : row));
    expect(blockersOf({ gymReadings: late })).toContain('SCD_NO_EFFECT_DETECTED');
    expect(blockersOf({ gymReadings: [...rows, { ...last[0], observation_id: 'stray', episode_id: 'stray', observer_account_id: 'coach-c', observed_at: at(31) }] })).toEqual(['SESSION_DATED_DAYS_APART', ...whole]);
    // Two chances only, each coded by both coaches, and one of them dated day 31: as many readings on the wrong day as on the right.
    const two = rows.filter((row) => row.session_key !== 'athlete-1/28' || ['athlete-1/28/0', 'athlete-1/28/1'].includes(row.episode_id))
      .map((row) => (row.episode_id === 'athlete-1/28/1' ? { ...row, observed_at: at(31) } : row));
    const { look, watch } = looked({ gymReadings: two });
    expect(look.baselineFrom).toBe(at(-56, '00:00:00'));
    expect(look.evaluation.blockers).toContain('SCD_NO_EFFECT_DETECTED');
    expect(watch).toMatchObject({ standing: 'no_label' });
    // Which days it may have been held on is asked of the start its windows are cut at, whatever the execution's own row says (R3155-D3-02).
    expect(blockersOf({ gymReadings: two, executions: [{ ...lesson(), startedAt: at(20) }] })).toContain('SCD_NO_EFFECT_DETECTED');
    // Nor is a lesson that passes on one of its two days an earlier demonstration for the one after it. Its last session is of day 30 or
    // of day 31, and only the window of day 30 holds the clear session of day -54.
    const next = lesson({ executionId: 'lesson-2', startedAt: at(50), endedAt: at(50, '18:30:00'), review: at(67, '20:00:00') });
    const either = [...PAIR, ...session(-54, 0), ...EITHER_DAY, ...CLEAR, ...[53, 56, 60, 63, 67].flatMap((day) => session(day, 0))];
    const later = looked({ gymReadings: either, executions: [lesson(), next], reviewPoint: dayEnd(68) }, 'lesson-2').watch;
    if (later.state !== 'watched') throw new Error(JSON.stringify(later));
    expect(later.decision.notCounted.map(({ executionId, reasons }) => [executionId, reasons.includes('SCD_NO_EFFECT_DETECTED')])).toEqual([['lesson-1', true]]);
  });

  test('nor does an early one bring in the old session that makes the baseline long enough (the mirror case)', () => {
    // Nine sessions only with the one on day -58, which is inside 84 days of day 24 and outside those of day 28.
    const baseline = [-58, 0, 4, 8, 12, 16, 20, 24].flatMap((day) => session(day, 6));
    const last = session(28, 6).filter((row) => ['athlete-1/28/0', 'athlete-1/28/1'].includes(row.episode_id));
    const clear = [35, 39, 42, 46, 49].flatMap((day) => session(day, 0));
    const over = { executions: [lesson({ review: at(49, '20:00:00') })], firstEstablishedCutoff: dayEnd(24) };
    const judge = (rows: StoredBehaviourReading[]) => looked({ ...over, gymReadings: [...PAIR, ...baseline, ...rows, ...clear] });
    const early = (day: number) => last.map((row) => (row.episode_id === 'athlete-1/28/1' ? { ...row, observed_at: at(day) } : row));
    const answers = [judge(last), judge(early(-20))].map(({ look, watch }) => [look.evaluation.blockers, watch.state === 'watched' && watch.standing]);
    expect(answers).toEqual([[['BASELINE_SHORTER_THAN_TESTED'], 'no_label'], [['SESSION_DATED_DAYS_APART', 'BASELINE_SHORTER_THAN_TESTED'], 'no_label']]);
  });

  test('nor does one dated the day before: two days in a row are no proof of a session past midnight (R3155-C06)', () => {
    // Eight sessions rightly dated. The one on day -57 is outside the 84 days of day 28 and inside those of day 27.
    const baseline = [-57, 0, 4, 8, 12, 16, 20, 24].flatMap((day) => session(day, 6));
    const last = session(28, 6).filter((row) => ['athlete-1/28/0', 'athlete-1/28/1'].includes(row.episode_id));
    const clear = [35, 39, 42, 46, 49].flatMap((day) => session(day, 0));
    const over = { executions: [lesson({ review: at(49, '20:00:00') })], firstEstablishedCutoff: dayEnd(24) };
    const misdated = last.map((row) => (row.episode_id === 'athlete-1/28/1' ? { ...row, observed_at: at(27) } : row));
    for (const rows of [last, misdated]) {
      const { look, watch } = looked({ ...over, gymReadings: [...PAIR, ...baseline, ...rows, ...clear] });
      expect(look.evaluation.blockers).toEqual(['BASELINE_SHORTER_THAN_TESTED']);
      expect(watch).toMatchObject({ standing: 'no_label' });
    }
  });

  test('nor does one dated after the lesson began, which takes the last session from before it (8170746325)', () => {
    // Ten sessions rightly dated, of which day -59 and day -57 are outside the 84 days of day 28. Day -59 is inside those of day 24.
    const rows = [-59, -57, 0, 4, 8, 12, 16, 20, 24, 28].flatMap((day) => session(day, 6));
    const clear = [36, 40, 43, 47, 50].flatMap((day) => session(day, 0));
    const over = { executions: [lesson({ review: at(50, '20:00:00') })], reviewPoint: dayEnd(51), firstEstablishedCutoff: dayEnd(24) };
    // One of day 28's six chances.
    const misdated = rows.map((row) => (row.episode_id === 'athlete-1/28/1' ? { ...row, observed_at: at(33) } : row));
    for (const each of [rows, misdated]) {
      const { look, watch } = looked({ ...over, gymReadings: [...PAIR, ...each, ...clear] });
      expect(look.evaluation.blockers).toContain('BASELINE_SHORTER_THAN_TESTED');
      expect(watch).toMatchObject({ standing: 'no_label' });
    }
  });

  test('nor when that session was held on the lesson\'s own day, whenever the wrong date or time puts one chance after the start (8173066193)', () => {
    const rows = [-55, -53, 1, 5, 9, 13, 17, 21, 25, 32].flatMap((day) => session(day, 6, {}, at(day, '10:00:00')));
    const clear = [36, 40, 43, 47, 50].flatMap((day) => session(day, 0, {}, at(day, '10:00:00')));
    const over = { executions: [lesson({ review: at(50, '20:00:00') })], reviewPoint: dayEnd(51), firstEstablishedCutoff: dayEnd(21) };
    // At the very start, an hour and two hours later, which reads like a session under way, and the day after.
    const misdated = [at(32), at(32, '19:00:00'), at(32, '20:00:00'), at(33)].map((observed_at) => rows.map((row) => (row.episode_id === 'athlete-1/32/1' ? { ...row, observed_at } : row)));
    for (const each of [rows, ...misdated]) {
      const { look, watch } = looked({ ...over, gymReadings: [...PAIR, ...each, ...clear] });
      // The day after, nothing shows it was under way, and that is named too.
      expect(look.evaluation.blockers).toEqual([...(each === misdated[3] ? ['SESSION_DATED_ACROSS_START'] : []), 'BASELINE_SHORTER_THAN_TESTED']);
      expect(watch).toMatchObject({ standing: 'no_label' });
    }
  });

  describe('a session dated on both sides of the lesson that was not under way (8173586176)', () => {
    /** Weekly, with faults in three of six chances up to day 29, and all clear from day 43 on. */
    const weekly = [...[-27, -20, -13, -6, 1, 8, 15, 22, 29].flatMap((day) => session(day, 3)), ...[43, 50, 57, 64, 71].flatMap((day) => session(day, 0))];
    const pairs = [...PAIR, ...[-60, -45, -30, -15].flatMap((day) => session(day, 3, { athlete_id: 'athlete-2' }))];
    /** Day 36 shows the fault again, in every setting but the trained one. */
    const again = session(36, 0).map((row) => (row.task_context_key === 'context:mitts' ? row : { ...row, polarity: 'occurrence' as const }));
    /** Every session before the last shows all six faults, and no week has three sessions, whichever day the last is of. */
    const besideLast = (last: StoredBehaviourReading[]) => {
      const others = [...BEFORE.slice(0, -1).flatMap((day) => session(day, 6)), ...[38, 42, 45, 49, 52].flatMap((day) => session(day, 0))];
      const { look, watch } = looked({ gymReadings: [...PAIR, ...others, ...last], executions: [lesson({ review: at(52, '20:00:00') })], reviewPoint: dayEnd(53) });
      return [look.evaluation.blockers, watch.state === 'watched' && watch.standing];
    };
    const answer = (rows: StoredBehaviourReading[]) => {
      const { look, watch } = looked({ gymReadings: [...pairs, ...weekly, ...rows], executions: [lesson({ review: at(71, '20:00:00') })], reviewPoint: dayEnd(72), firstEstablishedCutoff: dayEnd(15) });
      return [look.evaluation.blockers, look.evaluation.eligible, watch.state === 'watched' && watch.standing];
    };

    test('one early date on the session that shows the fault again takes the session out, and does not earn the label', () => {
      expect(answer(again)).toEqual([['SCD_NO_EFFECT_DETECTED'], false, 'no_label']);
      const wrong = again.map((row) => (row.episode_id === 'athlete-1/36/1' ? { ...row, observed_at: at(32, '10:00:00') } : row));
      expect(answer(wrong)).toEqual([['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART'], false, 'no_label']);
    });

    test('nor does one late date on the last session before the lesson, when that is the clear one', () => {
      const clear = session(31, 0);
      expect(besideLast(clear)).toEqual([['SCD_NO_EFFECT_DETECTED'], 'no_label']);
      expect(besideLast(clear.map((row) => (row.episode_id === 'athlete-1/31/1' ? { ...row, observed_at: at(34) } : row)))).toEqual([['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART'], 'no_label']);
    });

    test('nor when the session is of the day after the lesson, or of its own day and over before it', () => {
      // The same fault shown again, on day 33, with one of its six chances dated that morning.
      const next = session(33, 0).map((row) => (row.task_context_key === 'context:mitts' ? row : { ...row, polarity: 'occurrence' as const }));
      expect(answer(next)).toEqual([['SCD_NO_EFFECT_DETECTED'], false, 'no_label']);
      expect(answer(next.map((row) => (row.episode_id === 'athlete-1/33/1' ? { ...row, observed_at: at(32, '10:00:00') } : row)))).toEqual([['SESSION_DATED_ACROSS_START'], false, 'no_label']);
      // The clear session at three on the lesson's own day, with one of its six chances dated the day after.
      const own = session(32, 0, {}, at(32, '15:00:00'));
      expect(besideLast(own)).toEqual([['SCD_NO_EFFECT_DETECTED'], 'no_label']);
      expect(besideLast(own.map((row) => (row.episode_id === 'athlete-1/32/1' ? { ...row, observed_at: at(33) } : row)))).toEqual([['SESSION_DATED_ACROSS_START'], 'no_label']);
    });

    test('nor does a session held after the look put one early date in the baseline', () => {
      const later = session(52, 6).map((row) => (row.episode_id === 'athlete-1/52/1' ? { ...row, observed_at: at(-10) } : row));
      expect(blockersOf({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...later], reviewPoint: dayEnd(53) })).toEqual(['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART']);
    });

    test('a session under way when the lesson was given is no contradiction, and the lesson keeps its label', () => {
      const underWay = session(32, 6, {}, plus(at(32), -3));
      const others = [...FAULTS, ...CLEAR].filter((row) => !['athlete-1/31', 'athlete-1/35'].includes(row.session_key));
      const { look, watch } = looked({ gymReadings: [...PAIR, ...others, ...underWay, ...session(52, 0)], executions: [lesson({ review: at(52, '20:00:00') })], reviewPoint: dayEnd(53) });
      expect(look.evaluation.blockers).toEqual([]);
      expect(watch).toMatchObject({ standing: 'standing', decision: { label: 'improved_after' } });
    });
  });

  describe('a session with readings on two days that are not next to each other (8187870826)', () => {
    const reviewedAt = (day: number) => ({ executions: [lesson({ review: at(day, '20:00:00') })] });
    /** One chance of a session, by both coaches, dated another day. */
    const dated = (rows: StoredBehaviourReading[], day: number, to: number) => rows.map((row) => (row.episode_id === `athlete-1/${day}/0` ? { ...row, observed_at: at(to) } : row));
    const answer = (over: Partial<LessonRecord>) => {
      const { look, watch } = looked(over);
      return [look.evaluation.blockers, watch.state === 'watched' && watch.standing];
    };

    test('a fault in the trained setting dated out of sight after the look does not earn the label (8174768504)', () => {
      const rows = [...PAIR, ...FAULTS, ...CLEAR.filter((row) => row.session_key !== 'athlete-1/42'), ...session(42, 1), ...session(53, 0), ...session(60, 0)];
      const over = { ...reviewedAt(60), reviewPoint: dayEnd(61) };
      expect(answer({ ...over, gymReadings: rows })).toEqual([['POST_INTERVENTION_REGRESSION'], 'no_label']);
      expect(answer({ ...over, gymReadings: dated(rows, 42, 60) })).toEqual([['SESSION_DATED_DAYS_APART'], 'no_label']);
    });

    /** Weekly after the lesson, clear but for what the test puts there. */
    const weekly = (...days: number[]) => [...PAIR, ...FAULTS, ...days.flatMap((day) => session(day, 0))];

    test('a relapse after the look is not hidden by its one clear chance dated before the look (R3155-04)', () => {
      const relapse = session(70, 0).map((row) => (row.episode_id === 'athlete-1/70/0' ? row : { ...row, polarity: 'occurrence' as const }));
      // Day 10 was clear once too, so the relapse is back in the baseline's range.
      const rows = [...weekly(35, 42, 49, 56, 63).filter((row) => row.session_key !== 'athlete-1/10'), ...session(10, 5), ...relapse];
      const over = { ...reviewedAt(63), reviewPoint: dayEnd(71) };
      expect(answer({ ...over, gymReadings: rows })).toEqual([[], 'taken_back']);
      expect(answer({ ...over, gymReadings: dated(rows, 70, 59) })).toEqual([['SESSION_DATED_DAYS_APART'], 'no_label']);
    });

    test('one early date on a clear session does not bring the look forward, to before the fault that blocks (R3155-D3-03)', () => {
      // Rightly dated, the fifth point is day 63, with its fault. One chance of day 70 is dated day 52, so the fifth is day 56.
      const rows = [...weekly(35, 42, 49, 56, 70), ...session(63, 1)];
      const over = { ...reviewedAt(63), reviewPoint: dayEnd(71) };
      expect(answer({ ...over, gymReadings: rows })).toEqual([['POST_INTERVENTION_REGRESSION'], 'no_label']);
      const early = looked({ ...over, gymReadings: dated(rows, 70, 52) });
      expect(early.look.evaluation).toMatchObject({ evaluatedAt: dayEnd(56), blockers: ['SESSION_DATED_DAYS_APART'] });
      expect(early.watch).toMatchObject({ standing: 'no_label' });
    });

    test('the clear baseline session is not dropped by one chance dated before the window (R3155-D-07)', () => {
      const rows = [...PAIR, ...FAULTS.filter((row) => row.session_key !== 'athlete-1/10'), ...session(10, 0), ...CLEAR];
      expect(answer({ gymReadings: rows })).toEqual([['SCD_NO_EFFECT_DETECTED'], 'no_label']);
      expect(answer({ gymReadings: dated(rows, 10, -60) })).toEqual([['SESSION_DATED_DAYS_APART'], 'no_label']);
      // Nor by one more reading of it, which a model proposed from film.
      const film = { ...rows.find((row) => row.episode_id === 'athlete-1/10/0')!, observation_id: 'film', observer_account_id: null, interpretation: 'ai_proposed' as const, observed_at: at(-60) };
      expect(answer({ gymReadings: [...rows, film] })).toEqual([['SESSION_DATED_DAYS_APART'], 'no_label']);
      // Nor by a year below 1000, whose days cannot be counted.
      const year = rows.map((row) => (row.episode_id === 'athlete-1/10/0' ? { ...row, observed_at: '0026-05-11T22:00:00.000Z' } : row));
      expect(answer({ gymReadings: year, firstEstablishedCutoff: dayEnd(28) })).toEqual([['SESSION_DATED_DAYS_APART'], 'no_label']);
    });

    test('a session that only ran past midnight is no contradiction, and the lesson keeps its label', () => {
      const late = (day: number, faults: number) => {
        const rows = session(day, faults, {}, at(day, '23:57:00'));
        expect(rows.filter((row) => String(row.observed_at) >= at(day + 1, '00:00:00'))).toHaveLength(6);
        return rows;
      };
      // After the look, in the watch.
      expect(answer({ reviewPoint: dayEnd(54), gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...late(52, 0)] })).toEqual([[], 'standing']);
      // In the baseline the timing rule stops it already, because half of it is of the other half of the day, and nothing more is named.
      const others = FAULTS.filter((row) => !['athlete-1/10', 'athlete-1/14'].includes(row.session_key));
      expect(answer({ gymReadings: [...PAIR, ...others, ...late(10, 6), ...CLEAR] })).toEqual([['SERIES_TIMING_DIFFERS'], 'no_label']);
    });

    test('it stops every lesson that reads the session, and none that does not', () => {
      // The window opens on day -53. A session wholly before it, days apart, is not read; with a reading on its first day it is.
      const old = (day: number) => dated(session(-80, 6), -80, day).filter((row) => ['athlete-1/-80/0', 'athlete-1/-80/1'].includes(row.episode_id));
      expect(answer({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...old(-54)] })).toEqual([[], 'standing']);
      expect(answer({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...old(-53)] })).toEqual([['SESSION_DATED_DAYS_APART'], 'no_label']);
      // A teammate's decides only who counts.
      expect(answer({ gymReadings: [...PAIR.map((row) => (row.episode_id === 'athlete-2/22/0' ? { ...row, observed_at: at(25) } : row)), ...FAULTS, ...CLEAR] })).toEqual([[], 'standing']);
    });

    test('of two lessons, both that read it are stopped; a later one that does not gets the label it earns by itself (R3155-D4-01)', () => {
      const pairs = Array.from({ length: 27 }, (_, each) => session(-31 + 6 * each, 3, { athlete_id: 'athlete-2' })).flat();
      // The fault comes back in the last two sessions before the second lesson, whose window opens on day 17.
      const some = (day: number) => session(day, 0).map((row) => (/\/[12]$/.test(row.episode_id) ? { ...row, polarity: 'occurrence' as const } : row));
      const since = [
        ...[31, 43, 54, 66, 77].flatMap(some), ...[90, 101].flatMap((day) => session(day, 6)), ...[105, 110, 114, 119, 125].flatMap((day) => session(day, 0)),
      ];
      const rows = [...[-10, -5, 0, 4, 8, 13, 17, 22, 27].flatMap((day) => session(day, 6)), ...since];
      const executions = [
        lesson({ startedAt: at(28), endedAt: at(28, '18:30:00'), review: at(77, '20:00:00') }),
        lesson({ executionId: 'lesson-2', startedAt: at(102), endedAt: at(102, '18:30:00'), review: at(125, '20:00:00') }),
      ];
      const both = (gymReadings: StoredBehaviourReading[]) => judged({ gymReadings: [...pairs, ...gymReadings], executions, reviewPoint: dayEnd(126), firstEstablishedCutoff: dayEnd(27) })
        .map((each) => each.state === 'looked' && [each.look.evaluation.blockers, each.watch.state === 'watched' && each.watch.decision.label]);
      expect(both(rows)).toEqual([[[], 'improved_after'], [[], 'likely_worked']]);
      expect(both(dated(rows, 22, 24))).toEqual(Array(2).fill([expect.arrayContaining(['SESSION_DATED_DAYS_APART']), null]));
      expect(both(dated(rows, 8, 10))).toEqual([[['SESSION_DATED_DAYS_APART'], null], [[], 'improved_after']]);
      // The review's own record: a chance of a session before the first lesson is dated between the two, at ten in the morning. The second stood on it.
      const near = [...[-1, 2, 6, 9, 13, 16, 20, 23, 27].flatMap((day) => session(day, 6)), ...since];
      expect(both(near)).toEqual([[[], 'improved_after'], [[], 'likely_worked']]);
      expect(both(near.map((row) => (row.episode_id === 'athlete-1/13/0' ? { ...row, observed_at: at(92, '10:00:00') } : row))))
        .toEqual([[['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART'], null], [['SESSION_DATED_DAYS_APART'], null]]);
    });

    describe('the reason may only withhold: it lets no label stand, or stand stronger, that the record without it does not give (8230344996)', () => {
      /** The first lesson is on day 28 and the second on day 102, whose window opens on day 17. The fault comes back for two sessions before the second. */
      const some = (day: number) => session(day, 0).map((row) => (/\/[12]$/.test(row.episode_id) ? { ...row, polarity: 'occurrence' as const } : row));
      const own = [
        ...[-10, -5, 0, 4, 8, 13, 17, 22, 27].flatMap((day) => session(day, 6)), ...[31, 43, 54, 66, 77].flatMap(some), ...[90, 101].flatMap((day) => session(day, 6)),
        ...[105, 110, 114, 119, 125].flatMap((day) => session(day, 0)),
      ];
      const executions = [
        lesson({ startedAt: at(28), endedAt: at(28, '18:30:00'), review: at(77, '20:00:00') }),
        lesson({ executionId: 'lesson-2', startedAt: at(102), endedAt: at(102, '18:30:00'), review: at(125, '20:00:00') }),
      ];
      const pairs = Array.from({ length: 27 }, (_, each) => session(-31 + 6 * each, 3, { athlete_id: 'athlete-2' })).flat();
      const night = (over: Partial<LessonRecord> = {}) => judged({ gymReadings: [...pairs, ...own], executions, reviewPoint: dayEnd(126), firstEstablishedCutoff: dayEnd(27), ...over });
      const apart = 'SESSION_DATED_DAYS_APART';
      /** The session of day 8 is the first lesson's only: one of its six chances is dated day 10. */
      const misdated = [...pairs, ...dated(own, 8, 10)];

      test('two wrong dates and a lapsed pair do not lift the refusal of the lesson after it (G-01)', () => {
        // The pair coded together for the first lesson's look. By tonight one coach has coded too many sessions alone.
        const mates = [
          ...[-10, -3, 4, 11, 18, 25].flatMap((day) => session(day, 3, { athlete_id: 'athlete-2' })), ...[17, 18, 19, 20].flatMap((day) => session(day, 3, { athlete_id: 'athlete-3' }, at(day, '12:00:00'))),
          ...Array.from({ length: 49 }, (_, each) => session(79 + (each % 22), 3, { athlete_id: 'athlete-4', session_key: `alone-${each}` }).filter((row) => row.observer_account_id === 'coach-a')
            .map((row) => ({ ...row, observation_id: `alone-${each}-${row.observation_id}`, episode_id: `alone-${each}-${row.episode_id}` }))).flat(),
        ];
        // One coach alone reports the first chance of days 8 and 125; on day 125 it is a fault in the trained setting.
        const rows = [...mates, ...own.filter((row) => row.session_key !== 'athlete-1/125'), ...session(125, 1)].filter((row) => !['athlete-1/8/0/coach-b', 'athlete-1/125/0/coach-b'].includes(row.observation_id));
        const both = (gymReadings: StoredBehaviourReading[]) => night({ gymReadings }).map(said);
        const lapsed = [[], 'LOOK_READINGS_NOT_COUNTED', ['lesson-1']];
        const regressed = [['POST_INTERVENTION_REGRESSION'], 'no_label', null];
        expect(both(rows)).toEqual([lapsed, regressed]);
        // Its wrong date is one day off. With that session on one day it still has the relapse against it.
        expect(both(dated(rows, 125, 126))).toEqual([lapsed, [...lapsed, regressed]]);
        const stopped = [[apart], 'no_label', null, lapsed];
        expect(both(dated(rows, 8, 10))).toEqual([stopped, [...regressed, regressed]]);
        expect(both(dated(dated(rows, 125, 126), 8, 10))).toEqual([stopped, [...lapsed, regressed]]);
        // The accepted cost: with that chance clear and rightly dated the second lesson earns the label by itself, and it stays refused.
        const clear = dated(rows, 8, 10).map((row) => (row.episode_id === 'athlete-1/125/0' ? { ...row, polarity: 'counterexample' as const } : row));
        expect(both(clear)).toEqual([stopped, lapsed]);
        expect(night({ gymReadings: clear, executions: [executions[1]] }).map(said)).toEqual([[[], 'standing', 'improved_after']]);
      });

      test('of two labels the weaker one is given, with the evidence of its own judging', () => {
        expect(night().map(said)).toEqual([[[], 'taken_back', 'improved_after'], [[], 'standing', 'likely_worked']]);
        watches.mockClear();
        const [first, second] = night({ gymReadings: misdated });
        // Judged on the same engine runs, once without the reason and once with it. Then once more with the session of day 8 put together.
        expect(watches.mock.calls.map(([input]) => input.executionId)).toEqual(['lesson-1', 'lesson-1', 'lesson-2', 'lesson-2', 'lesson-1', 'lesson-2']);
        const labels = watches.mock.results.slice(2, 4).map(({ value }) => value.decision.label);
        expect(labels).toEqual(['likely_worked', 'improved_after']);
        expect(said(second)).toEqual([[], 'standing', 'improved_after']);
        expect(second).toMatchObject({ watch: { decision: { behind: [{ executionId: 'lesson-2' }], notCounted: [{ executionId: 'lesson-1', reasons: ['LESSON_NOT_ELIGIBLE', apart] }] } } });
        // The first lesson's label was taken back already, so the other judging withholds it too, and keeps what took it back.
        expect(said(first)).toEqual([[apart], 'no_label', null, [[], 'taken_back', 'improved_after']]);
        expect(first.takeBacks).toContainEqual(expect.objectContaining({ rule: 'FAULTS_IN_A_ROW' }));
      });

      test('a stored take-back nobody can read still refuses the lesson that rests on it', () => {
        const savedTakeBacks = new Map([['lesson-1', [{ rule: 'FAULTS_IN_A_ROW' } as never]]]);
        const unread = [[], 'SAVED_TAKE_BACK_UNREADABLE', ['lesson-1']];
        expect(night({ savedTakeBacks }).map(said)).toEqual([unread, unread]);
        expect(night({ gymReadings: misdated, savedTakeBacks }).map(said)).toEqual([[[apart], ...unread.slice(1), unread], unread]);
      });

      test('when both judgings withhold, the answers of both are given whole, the stricter first', () => {
        // A third lesson has begun by tonight, so the second one's watch is over in either judging.
        const third = lesson({ executionId: 'lesson-3', startedAt: at(126, '09:00:00'), endedAt: at(126, '09:30:00'), review: null });
        const found = night({ gymReadings: misdated, executions: [...executions, third] });
        expect(said(found[1])).toEqual([[], 'watch_ended', 'improved_after', [[], 'watch_ended', 'likely_worked']]);
        // Every judging says the same of the third, so it is said once.
        expect(said(found[2])).toEqual(['NO_LOOK_YET']);
      });

      test('the record is judged twice only when a lesson has the reason, and the engine is not run again for it', () => {
        // The window opens on day -53. The session is also judged with both of its readings on either day, each time with a run of its own.
        for (const [day, times] of [[-54, 1], [-53, 2]] as const) {
          for (const each of [watches, engineRuns, tierRuns]) each.mockClear();
          const old = dated(session(-80, 6), -80, day).filter((row) => ['athlete-1/-80/0', 'athlete-1/-80/1'].includes(row.episode_id));
          const [found] = judged({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...old] });
          // Only one judging withholds, so there is one answer.
          expect(said(found)).toEqual(times === 1 ? [[], 'standing', 'improved_after'] : [[apart], 'no_label', null]);
          expect(watches).toHaveBeenCalledTimes(times + 2);
          expect(engineRuns).toHaveBeenCalledTimes(1 + 2);
        }
      });

      test('a lesson that reads the session on one of its two days only has the reason on both, beside what the other day says', () => {
        // Its last session is of day 30 or of day 31, and only the window of day 30 holds the last reading of the old session. A saved
        // take-back names every other baseline reading as not counting, so the lesson is refused under day 31.
        const old = dated(session(-80, 6), -80, -54);
        const rows = [...PAIR, ...EITHER_DAY, ...CLEAR, ...session(53, 6)];
        const restedOn = rows.filter((row) => row.athlete_id === 'athlete-1' && String(row.observed_at) < at(32)).map((row) => ({ observationId: row.observation_id, sessionId: row.session_key, counted: false }));
        const savedTakeBacks = new Map([['lesson-1', [{ rule: 'FAULTS_IN_A_ROW' as const, week: null, at: at(53), sessionId: 'gone', restedOn }]]]);
        const [found] = judged({ gymReadings: [...rows, ...old], savedTakeBacks, reviewPoint: dayEnd(54) });
        expect(said(found)).toEqual([[apart], 'no_label', null, [[], 'NO_BASELINE_SESSION_COUNTS', ['lesson-1']]]);
      });
    });
  });

  test('a label stands when the lesson gets it on every day the last session may have been held on, and at most one more judging a day is run', () => {
    // Nothing is coded near the window's start, so it is the same baseline from either day.
    const gymReadings = [...PAIR, ...EITHER_DAY, ...CLEAR];
    expect(looked({ gymReadings }).watch).toMatchObject({ standing: 'standing', decision: { label: 'improved_after' } });
    // One for each day, and one for the record with the session held wholly on each.
    expect(engineRuns).toHaveBeenCalledTimes(2 + 2);
  });

  describe('the strictest answer is kept, whichever day gives it', () => {
    // The last session is of day 30, or of day 31 by as many readings: its window opens on day -54 or on day -53.
    const tied = session(31, 6).filter((row) => ['athlete-1/31/0', 'athlete-1/31/1'].includes(row.episode_id))
      .map((row) => (row.episode_id === 'athlete-1/31/1' ? { ...row, observed_at: at(30) } : row));
    const base = [...PAIR, ...[-30, 0, 4, 7, 11, 14, 18, 21, 25].flatMap((day) => session(day, 6)), ...tied, ...CLEAR];
    /** Sessions of another athlete that one coach coded alone: with enough of them in the window the pair does not count. */
    const alone = (day: number, many: number) => Array.from({ length: many }, (_, each) => session(day, 3, {
      athlete_id: 'athlete-3', session_key: `alone/${day}/${each}`,
    }).filter((row) => row.observer_account_id === 'coach-a').map((row) => ({
      ...row, observation_id: `alone/${each}/${row.observation_id}`, episode_id: `alone/${each}/${row.episode_id}`,
    }))).flat();
    const only = (gymReadings: StoredBehaviourReading[], over: Partial<LessonRecord> = {}) => judged({ gymReadings, ...over })[0];

    test('the control: it stands on both', () => {
      expect(looked({ gymReadings: base }).watch).toMatchObject({ standing: 'standing', decision: { label: 'improved_after' } });
      // Then once more for the record with that session held wholly on each day.
      expect(watches).toHaveBeenCalledTimes(2 + 2);
    });

    test('no look on one day', () => {
      expect(only([...base, ...alone(-54, 160)])).toMatchObject({ state: 'no_look', reasons: ['NO_LOOK_YET'] });
    });

    test('taken back on one day', () => {
      // Day -54 was milder, so on that window the faults of days 53 and 56 are back inside the baseline range.
      const rows = [...base, ...session(-54, 4), ...session(53, 4), ...session(56, 4)];
      expect(looked({ gymReadings: rows, reviewPoint: dayEnd(57) }).watch).toMatchObject({ standing: 'taken_back' });
    });

    test('refused on one day', () => {
      // A saved take-back names every baseline reading but day -54's as not counting: only the window that holds that day has a baseline.
      const rows = [...base, ...session(-54, 6)];
      const restedOn = rows.filter((row) => row.athlete_id === 'athlete-1' && String(row.observed_at) < at(32) && row.session_key !== 'athlete-1/-54')
        .map((row) => ({ observationId: row.observation_id, sessionId: row.session_key, counted: false }));
      const saved = { rule: 'FAULTS_IN_A_ROW' as const, week: null, at: at(56), sessionId: 'gone', restedOn };
      expect(looked({ gymReadings: rows, reviewPoint: dayEnd(57), savedTakeBacks: new Map([['lesson-1', [saved]]]) }).watch)
        .toEqual({ state: 'refused', reasons: ['NO_BASELINE_SESSION_COUNTS'], about: ['lesson-1'] });
      expect(watches.mock.results.slice(0, 2).map(({ value }) => value.state).sort()).toEqual(['refused', 'watched']);
    });

    test('a session that several lessons share is one doubt, and one not delivered is none to the lessons after it (R3155-C07)', () => {
      const undelivered = (many: number) => Array.from({ length: many }, (_, each) => lesson({ executionId: `missed-${each}`, startedAt: at(27), endedAt: at(27, '18:30:00'), adherence: 'not_delivered' }));
      // The last session before those may be of day 23 or of day 24; the lesson's own is that of day 31. Without day 17 no week has three.
      const rows = [...PAIR, ...FAULTS.filter((row) => !['athlete-1/17', 'athlete-1/24'].includes(row.session_key) || ['athlete-1/24/0', 'athlete-1/24/1'].includes(row.episode_id))
        .map((row) => (row.episode_id === 'athlete-1/24/1' ? { ...row, observed_at: at(23) } : row)), ...CLEAR];
      for (const many of [0, 6, 7, 9]) {
        watches.mockClear();
        const found = judged({ gymReadings: rows, executions: [...undelivered(many), lesson()] });
        expect(found.at(-1)).toMatchObject({ executionId: 'lesson-1', watch: { standing: 'standing', decision: { label: 'improved_after' } } });
        // The doubt is there: each of the others is asked about under both of its days, and the lesson once. With that session held wholly
        // on either day there is none.
        expect(watches).toHaveBeenCalledTimes(many * 2 + 1 + 2 * (many + 1));
      }
      // Seven delivered at once on the same doubt: two days, not 128 ways.
      watches.mockClear();
      expect(judged({ gymReadings: base, executions: Array.from({ length: 7 }, (_, each) => lesson({ executionId: `lesson-${each}` })) }).every((each) => each.state === 'looked')).toBe(true);
      expect(watches).toHaveBeenCalledTimes(14 + 2 * 7);
    });

    test('another lesson given earlier bears on this one only by when it closed', () => {
      const next = lesson({ executionId: 'lesson-2', protocolId: 'protocol-2', startedAt: at(50), endedAt: at(50, '18:30:00'), review: null });
      const later = [52, 56, 59, 63, 66].flatMap((day) => session(day, 0));
      const answer = (rows: StoredBehaviourReading[], adherence: LessonExecution['adherence'] = 'delivered_as_planned') => {
        watches.mockClear();
        const { watch } = looked({ gymReadings: [...rows, ...later], executions: [{ ...lesson(), adherence }, next], reviewPoint: dayEnd(67) }, 'lesson-2');
        // Less the two of the record with that session held wholly on either day, which leaves no doubt.
        const asked = watches.mock.calls.filter(([input]) => input.executionId === 'lesson-2').length - 2;
        return [asked, watch.state === 'watched' && watch.decision.openAlongside];
      };
      // Closed at the same look on both of its days, and then on one of them never looked at, so never closed.
      expect(answer(base)).toEqual([1, []]);
      expect(answer([...base, ...alone(-54, 160)])).toEqual([2, ['lesson-1']]);
      // Not delivered, it is no lesson, whenever it closed.
      expect(answer([...base, ...alone(-54, 160)], 'not_delivered')).toEqual([1, []]);
    });

    describe('the ways the uncertain days are tried in', () => {
      // The same lesson seven times, each after a session of its own that may have been held on either of two days.
      const lessons = Array.from({ length: 7 }, (_, each) => lesson({ executionId: `lesson-${each + 1}`, startedAt: at(31 + 4 * each), endedAt: at(31 + 4 * each, '18:30:00'), review: null }));
      const own = lessons.flatMap((_, each) => session(30 + 4 * each, 3).map((row) => (Number(row.episode_id.split('/')[2]) < 3 ? { ...row, observed_at: plus(String(row.observed_at), -24 * 60) } : row)));
      const rows = [...PAIR, ...[0, 3, 7, 10, 14, 17, 21, 24].flatMap((day) => session(day, 6)), ...own, ...[58, 61, 65, 68, 72].flatMap((day) => session(day, 0))];
      const last = { startedAt: at(56), endedAt: at(56, '18:30:00'), review: null };
      const executions = [...lessons, lesson({ executionId: 'another', protocolId: 'protocol-2', ...last }), lesson({ executionId: 'no-start', startedAt: null, adherence: 'not_delivered' })];
      const asked = (executionId: string) => watches.mock.calls.filter(([input]) => input.executionId === executionId).length;
      const answers = (of: readonly LessonExecution[]) => {
        watches.mockClear();
        return judged({ gymReadings: rows, executions: of, reviewPoint: dayEnd(73) }).map((each) => (each.state === 'no_look' ? each.reasons : each.state));
      };
      const actual = jest.requireActual<typeof calibrationStep>('./patterns/lessonCalibration').assessLessonCalibration;
      afterEach(() => { calibrations.mockImplementation(actual); });
      /** For all but the seventh: on the earlier of a lesson's two days nothing counts of the session after it, so that its look is one session later and it closes then. */
      const closingTwice = () => calibrations.mockImplementation((input) => {
        const [answer, each] = [actual(input), lessons.slice(0, 6).findIndex(({ startedAt }) => startedAt === input.interventionStart)];
        return each < 0 || input.baselineFrom !== at(29 + 4 * each - 84, '00:00:00') ? answer
          : { ...answer, verdicts: new Map([...answer.verdicts].map(([id, verdict]) => [id, id.startsWith(`athlete-1/${34 + 4 * each}/`) ? 'unverified' as const : verdict])) };
      });

      test('a lesson that passed on no day and closes at one time can only refuse, and each of its days is asked about once (F1)', () => {
        expect(answers(executions)).toEqual([...Array.from({ length: 7 }, () => 'review_missing'), 'review_missing', ['NO_ACTUAL_START']]);
        // Less the two of the record with each of those sessions held wholly on either day.
        expect(lessons.map(({ executionId }) => asked(executionId) - 2)).toEqual([2, 4, 4, 4, 4, 4, 4]);
      });

      test('one that passed on one of its days is tried with every day of the others, because which of them count together depends on all their days', () => {
        const engine = jest.requireActual<typeof lessonsEngine>('./patterns/lessons').evaluateValidatedAthleteLesson;
        // The first passes on the earlier of its two days, and the second on the later of its two.
        const passes = [at(29 - 84, '00:00:00'), at(34 - 84, '00:00:00')];
        const from = new Map<string, string>();
        calibrations.mockImplementation((input) => { from.set(input.interventionStart, input.baselineFrom); return actual(input); });
        engineRuns.mockImplementation((input) => ({ ...engine(input), ...(passes.includes(from.get(input.intervention!.startedAt)!) ? { eligible: true, blockers: [] } : {}) }));
        try {
          judged({ gymReadings: rows, executions: lessons.slice(0, 3), reviewPoint: dayEnd(73) });
          const ways = watches.mock.calls.filter(([input]) => input.executionId === 'lesson-3')
            .map(([{ lessons: [first, second, third] }]) => [third.look!.baselineFrom, first.look!.evaluation.eligible, second.look!.evaluation.eligible].join());
          // Both, one, the other or neither, beside each of the third's own days.
          expect([...new Set(ways)].sort()).toEqual([37, 38].flatMap((day) => ['false,false', 'false,true', 'true,false', 'true,true'].map((passed) => `${at(day - 84, '00:00:00')},${passed}`)));
        } finally {
          engineRuns.mockImplementation(engine);
        }
      });

      test('otherwise they double with each uncertain session, and past 64 the lesson is not answered, and only that one', () => {
        closingTwice();
        expect(answers(lessons)).toEqual([...Array.from({ length: 6 }, () => 'review_missing'), ['TOO_MANY_POSSIBLE_LOOKS']]);
        // Past them its own watch is still asked, on each of its own days.
        expect(lessons.map(({ executionId }) => asked(executionId) - 2)).toEqual([2, 4, 8, 16, 32, 64, 2]);
        // The record held on one day leaves no doubt, and withholds the label too. The seventh is still not answered, and that goes with it (8230344996).
        const seventh = judged({ gymReadings: rows, executions: lessons, reviewPoint: dayEnd(73) })[6];
        expect(seventh).toMatchObject({ state: 'no_look', reasons: ['TOO_MANY_POSSIBLE_LOOKS'] });
        expect(seventh.alsoWithheld!.map((each) => [each.executionId, each.state, each.datesMoved])).toEqual([['lesson-7', 'review_missing', true], ['lesson-7', 'review_missing', true]]);
      });
    });
  });

  test('a session after the lesson with one chance dated before the window can still block: it is not left out', () => {
    // Day 42 shows the fault again, and a sixth session makes up for the point it loses.
    const more = session(52, 0);
    const [others, faults] = [[...PAIR, ...FAULTS, ...CLEAR.filter((row) => row.session_key !== 'athlete-1/42'), ...more], session(42, 6)];
    const misdated = (rows: StoredBehaviourReading[], chance: number) => rows.map((row) => (
      row.episode_id === `athlete-1/42/${chance}` ? { ...row, observed_at: plus(String(row.observed_at), -365 * 24 * 60) } : row
    ));
    const over = { executions: [lesson({ review: at(52, '20:00:00') })], reviewPoint: dayEnd(53) };
    const relapse = looked({ ...over, gymReadings: [...others, ...misdated(faults, 1)] });
    expect(relapse.look.evaluation.blockers).toContain('POST_INTERVENTION_REGRESSION');
    expect(relapse.watch).toMatchObject({ standing: 'no_label' });
    // So does an attempt held there: all of it clear, and one more reading, by a model, the other way.
    const clear = session(42, 0);
    const held = { ...clear[4], observation_id: 'model', observer_account_id: null, interpretation: 'ai_proposed' as const, polarity: 'occurrence' as const };
    expect(blockersOf({ ...over, gymReadings: [...others, ...misdated(clear, 1), held] })).toContain('LESSON_ATTEMPT_HELD');
    // In neither series, whichever way it reads.
    expect(relapse.look.evaluation.compared!.after.some((each) => each.sessionId === 'athlete-1/42')).toBe(false);
  });

  test('nothing in such a session counts for the lesson: no transfer, no retention, no point (R3155-C01)', () => {
    // Five sessions in the trained setting only, and one more, clear everywhere, with one chance dated a year early.
    const days = [35, 38, 42, 49, 53];
    const trained = days.flatMap((day) => session(day, 0)).filter((row) => row.task_context_key === 'context:mitts');
    const over = { executions: [lesson({ review: at(53, '20:00:00') })], reviewPoint: dayEnd(54) };
    const dated = (days_: number) => session(45, 0).map((row) => (row.episode_id === 'athlete-1/45/1' ? { ...row, observed_at: plus(String(row.observed_at), days_ * 24 * 60) } : row));
    const base = [...PAIR, ...FAULTS, ...trained];
    expect(blockersOf({ ...over, gymReadings: base })).toEqual(['NO_TRANSFER_EVIDENCE']);
    const { look, watch } = looked({ ...over, gymReadings: [...base, ...dated(-365)] });
    expect(look.evaluation).toMatchObject({ blockers: ['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART', 'NO_TRANSFER_EVIDENCE'], transfer: { count: 0 }, retention: looked({ ...over, gymReadings: base }).look.evaluation.retention });
    expect(watch).toMatchObject({ standing: 'no_label' });
    // Rightly dated, it is the transfer.
    expect(blockersOf({ ...over, gymReadings: [...base, ...dated(0)] })).toEqual([]);
    // Nor for the watch, tonight.
    const counting = watches.mock.calls.find(([input]) => input.readings.some((each) => each.observedAt < at(-300)))![0].counting.get('lesson-1')!;
    expect([...counting].some((id) => id.startsWith('athlete-1/45/'))).toBe(false);
  });

  test('a failed capture places no session, before the window or after the lesson (R3155-C02)', () => {
    // One clear session in the baseline is why there is no effect to see. It must not be possible to lose it.
    const baseline = FAULTS.map((row) => (row.session_key === 'athlete-1/10' ? { ...row, polarity: 'counterexample' as const } : row));
    const failed = (session_key: string, day: number) => ({ ...FAULTS[0], observation_id: `failed-${session_key}-${day}`, episode_id: `failed-${day}`, session_key, source_quality: 'failed' as const, observed_at: at(day) });
    const whole = blockersOf({ gymReadings: [...PAIR, ...baseline, ...CLEAR] });
    expect(whole).toContain('SCD_NO_EFFECT_DETECTED');
    expect(blockersOf({ gymReadings: [...PAIR, ...baseline, failed('athlete-1/10', -300), ...CLEAR] })).toEqual(whole);
    // A session begun before the window is left out, and a failed capture after the lesson does not bring it back in: its attempt would hold.
    const across = session(-53, 6, { session_key: 'across' }, plus(at(-53, '00:00:00'), -3)).map((row) => ({ ...row, observation_id: `across-${row.observation_id}`, episode_id: `across-${row.episode_id}` }));
    engineRuns.mockClear();
    looked({ gymReadings: [...PAIR, ...across, failed('across', 40), ...FAULTS, ...CLEAR] });
    expect(engineRuns.mock.calls.filter(([input]) => tornIn(input))).toEqual([]);
  });

  test('only a coach\'s own revision takes a fault away: not a failed capture\'s, another athlete\'s, another coach\'s or another moment\'s', () => {
    // One coach saw the fault come back in the trained setting on day 42.
    const fault = { ...CLEAR.find((row) => row.episode_id === 'athlete-1/42/0' && row.observer_account_id === 'coach-a')!, polarity: 'occurrence' as const };
    const rows = [...PAIR, ...FAULTS, ...CLEAR.map((row) => (row.observation_id === fault.observation_id ? fault : row)), ...session(53, 0)];
    const over = { executions: [lesson({ review: at(53, '20:00:00') })], reviewPoint: dayEnd(54) };
    const revised = (change: Partial<StoredBehaviourReading>) => blockersOf({
      ...over, gymReadings: [...rows, { ...fault, observation_id: 'revision', supersedes_observation_id: fault.observation_id, polarity: 'counterexample' as const, ...change }],
    });
    expect(blockersOf({ ...over, gymReadings: rows })).toContain('POST_INTERVENTION_REGRESSION');
    for (const change of [{ source_quality: 'failed' as const }, { athlete_id: 'athlete-2' }, { observer_account_id: 'coach-b' }, { observed_at: at(42, '18:20:00') }, { behaviour_key: 'other' }]) {
      expect(revised(change)).toContain('POST_INTERVENTION_REGRESSION');
    }
    // The coach's own does.
    expect(revised({})).toEqual([]);
  });

  test('a failed second report by the same coach takes no evidence against the lesson away', () => {
    // One coach's one clear chance on day 10 is the session that shows no effect, and that coach's second report of it failed.
    const one = FAULTS.find((row) => row.episode_id === 'athlete-1/10/0' && row.observer_account_id === 'coach-a')!;
    const clear = { ...one, polarity: 'counterexample' as const };
    const gymReadings = [...PAIR, ...FAULTS.filter((row) => row.session_key !== one.session_key), clear, ...CLEAR];
    const whole = blockersOf({ gymReadings });
    expect(whole).toContain('SCD_NO_EFFECT_DETECTED');
    const again = { ...clear, observation_id: 'again', supersedes_observation_id: clear.observation_id, source_quality: 'failed' as const };
    expect(blockersOf({ gymReadings: [...gymReadings, again] })).toEqual(whole);
  });

  test('a baseline session begun before the window stays out when only a reading after the look, or after tonight, reaches the lesson', () => {
    const moved = (chance: number, days: number) => (row: StoredBehaviourReading) => (
      row.episode_id === `athlete-1/10/${chance}` ? { ...row, observed_at: plus(String(row.observed_at), days * 24 * 60) } : row
    );
    // Day 50 is after the look and in the record tonight, so that is named too; day 55 is not here yet.
    for (const [day, named] of [[50, ['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART']], [55, ['SESSION_DATED_DAYS_APART']]] as const) {
      const gymReadings = [...PAIR, ...FAULTS.map(moved(1, -365)).map(moved(2, day - 10)), ...CLEAR];
      const { look, watch } = looked({ gymReadings, reviewPoint: dayEnd(51) });
      expect(look.evaluation.compared!.before.some((each) => each.sessionId === 'athlete-1/10')).toBe(false);
      expect(look.evaluation.blockers).toEqual(named);
      expect(watch).toMatchObject({ standing: 'no_label' });
      // Nor can an attempt held in it block the look later on. It withholds the tier today, so a saved snapshot shows the reach.
      const held = { ...FAULTS.find((row) => row.episode_id === 'athlete-1/10/4')!, observation_id: 'model', observer_account_id: null, interpretation: 'ai_proposed' as const, polarity: 'counterexample' as const };
      expect(blockersOf({ gymReadings: [...gymReadings, held], reviewPoint: dayEnd(51), firstEstablishedCutoff: dayEnd(28) })).toEqual(named);
    }
  });

  test('a lesson with no session before it has no window, so no look', () => {
    expect(judged({ executions: [lesson({ startedAt: at(-10), endedAt: at(-10) })] })).toMatchObject([{ state: 'no_look', executionId: 'lesson-1', reasons: ['NO_SESSION_BEFORE_LESSON'] }]);
  });
});

describe('the one look', () => {
  test('it is at the end of the day the fifth session counts by, and stays there however much is coded later', () => {
    expect(judged({ reviewPoint: dayEnd(48) })).toMatchObject([{ state: 'no_look', executionId: 'lesson-1', reasons: ['NO_LOOK_YET'] }]);
    const relapse = [52, 56, 59].flatMap((day) => session(day, 6));
    const { look, watch } = looked({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...relapse], reviewPoint: dayEnd(60) });
    expect(look).toEqual(looked().look);
    expect(watch).toMatchObject({ standing: 'taken_back' });
  });

  test('the coach\'s review may come after it, up to the review point', () => {
    const late = [lesson({ review: at(55) })];
    expect(looked({ executions: late, reviewPoint: dayEnd(55) })).toMatchObject({ state: 'looked', watch: { decision: { label: 'improved_after' } } });
    for (const executions of [late, [lesson({ review: null })]]) {
      const waiting = looked({ executions, reviewPoint: dayEnd(54) });
      expect(waiting).toMatchObject({ state: 'review_missing', watch: { standing: 'no_label' } });
      expect(waiting.look.evaluation).toMatchObject({ evaluatedAt: dayEnd(49), blockers: ['OUTCOME_NOT_HUMAN_REVIEWED'] });
    }
  });
});

describe('a lesson that was ever given a label is watched on while no review of it stands (8305699818)', () => {
  const everLabelled = new Map([['lesson-1', at(32, '18:30:00')]]);
  const night = { reviewPoint: dayEnd(57), gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...session(53, 6), ...session(56, 6)] };

  test('what would take the label back is kept, and the answer is still that no review stands', () => {
    const [reviewed] = judged(night);
    expect(reviewed).toMatchObject({ watch: { standing: 'taken_back' }, takeBacks: [{ sessionId: 'athlete-1/53' }, { sessionId: 'athlete-1/56' }] });
    for (const review of [null, at(58)]) {
      const [never] = judged({ ...night, executions: [lesson({ review })] });
      expect(never).toMatchObject({ state: 'review_missing', watch: { standing: 'no_label', takenBack: [] }, takeBacks: [] });
      expect(judged({ ...night, executions: [lesson({ review })], everLabelled })).toEqual([{ ...never, takeBacks: reviewed.takeBacks }]);
    }
    // One with a review is judged once, as before, and another lesson's label says nothing of this one.
    expect(judged({ ...night, everLabelled })).toEqual([reviewed]);
    expect(judged({ ...night, executions: [lesson({ review: null })], everLabelled: new Map([['lesson-2', null]]) })[0].takeBacks).toEqual([]);
  });

  test('one that was reopened, and closed again on another end, is judged with the end its label was given on', () => {
    // Given over five days, and the fault was seen once in them, in the setting it was given in.
    const gymReadings = [...PAIR, ...FAULTS, ...session(35, 1), ...CLEAR.filter((row) => row.session_key !== 'athlete-1/35'), ...session(53, 6), ...session(56, 6)];
    const [reviewed] = judged({ ...night, gymReadings, executions: [lesson({ endedAt: at(36) })] });
    expect(reviewed).toMatchObject({ watch: { standing: 'taken_back' }, takeBacks: [{ sessionId: 'athlete-1/53' }, { sessionId: 'athlete-1/56' }] });
    const reopened = (labelledEnd: string | null, endedAt: string | null = null, startedAt = at(32)) => (
      judged({ ...night, gymReadings, executions: [lesson({ startedAt, endedAt, review: null })], everLabelled: new Map([['lesson-1', labelledEnd]]) })[0]);
    expect(reopened(at(36))).toEqual({ ...reopened(null), takeBacks: reviewed.takeBacks });
    // Closed on the screen its end is that moment, after the look. An end from before its corrected start is not its end: it keeps its own.
    expect([reopened(at(36), at(51)).takeBacks, reopened(null, at(51)).takeBacks]).toEqual([reviewed.takeBacks, []]);
    expect(reopened(at(31), at(36)).takeBacks).toEqual(reviewed.takeBacks);
    // One at the start itself is its end: a lesson closed at once can have that.
    const atOnce = judged({ ...night, executions: [lesson({ endedAt: at(51), review: null })], everLabelled: new Map([['lesson-1', lesson().startedAt]]) })[0];
    expect(atOnce.takeBacks).toMatchObject([{ rule: 'FAULTS_IN_A_ROW' }, { rule: 'FAULTS_IN_A_ROW' }]);
    // The label step has that end too: its follow-ups are counted from it, and one of them can take a label back as well.
    watches.mockClear();
    reopened(at(36));
    expect(watches.mock.results.at(-1)!.value.followUps[0]).toMatchObject({ week: 1, state: 'held', reasons: ['TOO_FEW_SESSIONS_SINCE_LOOK'] });
    expect(reopened(null)).toMatchObject({ state: 'review_missing', takeBacks: [] });
  });

  test('each of two that wait keeps its own, in their order', () => {
    const earlier = { executionId: 'earlier', startedAt: at(12), endedAt: at(12, '18:30:00') };
    const reviewed = judged({ ...night, executions: [lesson(earlier), lesson()] });
    expect(reviewed.map(({ takeBacks }) => takeBacks.length)).toEqual([0, 2]);
    const waiting = judged({ ...night, executions: [lesson({ ...earlier, review: null }), lesson({ review: null })], everLabelled: new Map([['earlier', earlier.endedAt], ...everLabelled]) });
    expect(waiting.map(({ executionId, takeBacks }) => [executionId, takeBacks])).toEqual(reviewed.map(({ executionId, takeBacks }) => [executionId, takeBacks]));
  });

  test('so the label does not stand again once the coach who marked the relapse no longer counts', () => {
    // Coach C counts only through the sessions of another athlete that both coded.
    const both = [-3, 1, 8, 15, 22, 29, 36, 43, 50].flatMap((day) => session(day, 3, { athlete_id: 'athlete-3' }, at(day, '19:00:00')))
      .map((row) => (row.observer_account_id === 'coach-b' ? { ...row, observation_id: `${row.observation_id}/c`, observer_account_id: 'coach-c' } : row));
    const relapse = session(53, 6).filter((row) => row.observer_account_id === 'coach-a').map((row) => ({ ...row, observer_account_id: 'coach-c' }));
    const rows = [...PAIR, ...FAULTS, ...CLEAR, ...relapse];
    const [found] = judged({ reviewPoint: dayEnd(54), gymReadings: [...rows, ...both], executions: [lesson({ review: null })], everLabelled });
    expect(found.takeBacks).toMatchObject([{ rule: 'FAULTS_IN_A_ROW', sessionId: 'athlete-1/53' }]);
    const later = { reviewPoint: dayEnd(55), gymReadings: rows, everLabelled };
    expect(judged(later)).toMatchObject([{ watch: { standing: 'standing' } }]);
    expect(judged({ ...later, savedTakeBacks: new Map([['lesson-1', found.takeBacks]]) })).toMatchObject([{ watch: { standing: 'taken_back' }, takeBacks: found.takeBacks }]);
  });

  test('what was stored is kept, and the second judging can be stopped like the first', () => {
    const stored = judged(night)[0].takeBacks;
    const waiting = { reviewPoint: dayEnd(51), executions: [lesson({ review: null })], everLabelled, savedTakeBacks: new Map([['lesson-1', stored]]) };
    expect(judged(waiting)).toMatchObject([{ state: 'review_missing', takeBacks: stored }]);
    const asked = (over: Partial<LessonRecord>, most = Number.POSITIVE_INFINITY): number => {
      let times = 0;
      judgeLessons(record(over), () => { times += 1; if (times > most) throw new Error('stop'); });
      return times;
    };
    const once = asked({ ...waiting, everLabelled: new Map() });
    expect(asked(waiting)).toBe(2 * once);
    expect(asked({ ...waiting, executions: [lesson()] })).toBe(asked({ ...waiting, executions: [lesson()], everLabelled: new Map() }));
    expect(() => asked(waiting, once)).toThrow('stop');
  });
});

describe('a lesson outside what was tested is looked at, blocked by name and closed', () => {
  const outside = (over: Partial<LessonRecord>) => {
    const { look, watch } = looked(over);
    expect(look.evaluation.eligible).toBe(false);
    expect(watch).toMatchObject({ standing: 'no_label', decision: { label: null } });
    return look.evaluation.blockers;
  };

  test('begun more than 8 sessions after the tier: by the first saved snapshot when that is the earlier', () => {
    expect(blockersOf({ firstEstablishedCutoff: dayEnd(3) })).toEqual([]);
    expect(outside({ firstEstablishedCutoff: dayEnd(0) })).toEqual(['STARTED_LONGER_AFTER_TIER_THAN_TESTED']);
    // One of its chances dated long before does not take a session out of the count.
    const early = FAULTS.map((row) => (row.episode_id === 'athlete-1/14/1' ? { ...row, observed_at: plus(String(row.observed_at), -200 * 24 * 60) } : row));
    expect(outside({ firstEstablishedCutoff: dayEnd(0), gymReadings: [...PAIR, ...early, ...CLEAR] })).toContain('STARTED_LONGER_AFTER_TIER_THAN_TESTED');
  });

  test('begun more than 8 sessions after the tier: by today\'s record, every session counted', () => {
    // Nine more sessions between the one that reached it on day 28 and the lesson, which starts on day 63.
    const more = [31, 35, 38, 42, 45, 49, 52, 56, 59];
    const after = [66, 70, 73, 77, 80];
    const gymReadings = [...PAIR, ...FAULTS, ...more.slice(1).flatMap((day) => session(day, 6)), ...after.flatMap((day) => session(day, 0))];
    const executions = [lesson({ startedAt: at(63), endedAt: at(63, '18:30:00'), review: at(80, '20:00:00') })];
    expect(outside({ gymReadings, executions, reviewPoint: dayEnd(81) })).toEqual(['STARTED_LONGER_AFTER_TIER_THAN_TESTED']);
    // One fewer is inside.
    expect(blockersOf({ gymReadings: gymReadings.filter((row) => row.session_key !== 'athlete-1/45'), executions, reviewPoint: dayEnd(81) })).toEqual([]);
  });

  test('a tier nobody can show it reached', () => {
    // Two settings only, and the tier asks for three.
    const two = (rows: StoredBehaviourReading[]) => rows.filter((row) => row.task_context_key !== 'context:bag');
    expect(outside({ gymReadings: [...PAIR, ...two(FAULTS), ...two(CLEAR)] })).toEqual(['TIER_FIRST_REACHED_UNKNOWN']);
  });

  test('coded three times in a week, by any reading, counting or not', () => {
    // Day 40 by a coach in no pair: it adds no point, and the week from day 38 has three sessions.
    const third = session(40, 0, { observer_account_id: 'coach-c' }).filter((_row, index) => index % 2 === 0);
    expect(outside({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...third] })).toEqual(['CODED_MORE_OFTEN_THAN_TESTED']);
    // Nor does a wrong date on one of its readings take that session out of the week.
    expect(outside({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...third, { ...third[0], observation_id: 'stray', episode_id: 'stray', observed_at: at(-10) }] })).toContain('CODED_MORE_OFTEN_THAN_TESTED');
    // Before the lesson as well as after it, a session left out of the baseline too.
    expect(outside({ gymReadings: [...PAIR, ...FAULTS, ...session(5, 6), ...CLEAR] })).toEqual(['CODED_MORE_OFTEN_THAN_TESTED']);
    const across = session(-53, 6, { session_key: 'across' }, plus(at(-53, '00:00:00'), -3)).map((row) => ({ ...row, observation_id: `across-${row.observation_id}`, episode_id: `across-${row.episode_id}` }));
    expect(outside({ gymReadings: [...PAIR, ...across, ...session(-53, 6), ...session(-50, 6), ...FAULTS, ...CLEAR] })).toContain('CODED_MORE_OFTEN_THAN_TESTED');
    // Not after the look: a busy week then takes nothing from a lesson already judged.
    const busy = [52, 53, 54].flatMap((day) => session(day, 0));
    expect(looked({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...busy], reviewPoint: dayEnd(55) }).watch).toMatchObject({ standing: 'standing' });
  });

  test('a baseline of eight sessions, and eleven after points', () => {
    const eight = [0, 4, 8, 12, 16, 20, 24, 29].flatMap((day) => session(day, 6));
    expect(outside({ gymReadings: [...PAIR, ...eight, ...CLEAR] })).toEqual(['BASELINE_SHORTER_THAN_TESTED']);
    // Ten coded, and two of them by a coach in no pair: eight that count.
    const uncounted = FAULTS.filter((row) => !['athlete-1/10', 'athlete-1/17'].includes(row.session_key) || row.observer_account_id === 'coach-a')
      .map((row) => (['athlete-1/10', 'athlete-1/17'].includes(row.session_key) ? { ...row, observer_account_id: 'coach-c' } : row));
    expect(outside({ gymReadings: [...PAIR, ...uncounted, ...CLEAR] })).toEqual(['BASELINE_SHORTER_THAN_TESTED']);
    const sameDay = Array.from({ length: 6 }, (_unused, index) => session(49, 0).map((row) => ({
      ...row, observation_id: `${index}-${row.observation_id}`, episode_id: `${index}-${row.episode_id}`, session_key: `extra-${index}`,
    }))).flat();
    expect(outside({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...sameDay] })).toEqual(['CODED_MORE_OFTEN_THAN_TESTED', 'MORE_AFTER_POINTS_THAN_TESTED']);
  });

  test('a pattern that was not established when the lesson began', () => {
    expect(outside({ executions: [lesson({ patternEstablishedWhenBegun: false })] })).toEqual(['PATTERN_NOT_ESTABLISHED']);
  });
});

describe('the lessons beside it', () => {
  const second = (over: Parameters<typeof lesson>[0] = {}) => lesson({ executionId: 'lesson-2', startedAt: at(50), endedAt: at(50, '18:30:00'), review: null, ...over });
  const watchOf = (...others: LessonExecution[]) => looked({ executions: [lesson(), ...others], reviewPoint: dayEnd(51) }).watch;

  test('the next lesson on the behaviour ends the watch, and one that was not delivered does not', () => {
    expect(watchOf(second())).toMatchObject({ standing: 'watch_ended', watchEnded: { reason: 'WATCH_ENDED_BY_NEXT_LESSON' } });
    expect(watchOf(second({ adherence: 'not_delivered' }))).toMatchObject({ standing: 'standing' });
    expect(judged({ executions: [lesson(), second()] }).map(({ executionId, state }) => [executionId, state])).toEqual([['lesson-1', 'looked'], ['lesson-2', 'no_look']]);
  });

  test('each lesson with a look is handed to the others whole, with its own readings that count', () => {
    // Day -45 is inside the first lesson's window and older than the second's.
    const gymReadings = [...PAIR, ...session(-45, 6), ...FAULTS, ...CLEAR, ...[52, 56, 59, 63, 66].flatMap((day) => session(day, 0))];
    const executions = [lesson(), second({ startedAt: at(50), endedAt: at(50, '18:30:00'), protocolId: 'protocol-2' })];
    expect(judged({ gymReadings, executions, reviewPoint: dayEnd(67) }).map((each) => each.state)).toEqual(['looked', 'review_missing']);
    expect(watches).toHaveBeenCalledTimes(2);
    for (const [input] of watches.mock.calls) {
      expect(input.lessons.map(({ executionId, protocolId, startedAt, endedAt, look }) => [executionId, protocolId, startedAt, endedAt, look?.evaluation.evaluatedAt])).toEqual([
        ['lesson-1', 'protocol-1', at(32), at(32, '18:30:00'), dayEnd(49)], ['lesson-2', 'protocol-2', at(50), at(50, '18:30:00'), dayEnd(66)],
      ]);
      const counts = (executionId: string) => input.counting.get(executionId)!.has('athlete-1/-45/0/coach-a');
      expect([counts('lesson-1'), counts('lesson-2')]).toEqual([true, false]);
    }
  });

  test('the same lesson given after an uncertain one is asked about beside each of its looks, and keeps the strictest answer', () => {
    // The first lesson's last session may have been held on day 31 or on day 30. The two looks of it come out alike here, so the
    // label step's answer for the second lesson is written: a label beside one of them only.
    const [late, early] = [31, 30].map((day) => at(day - 84, '00:00:00'));
    const gymReadings = [...PAIR, ...EITHER_DAY, ...CLEAR, ...[52, 56, 59, 63, 66].flatMap((day) => session(day, 0))];
    const actual = jest.requireActual<typeof labelStep>('./lessonLabelStep').watchLessonLabel;
    try {
      for (const labelled of [late, early]) {
        const seen: (string | undefined)[] = [];
        watches.mockImplementation((input) => {
          const answer = actual(input);
          if (input.executionId !== 'lesson-2' || answer.state !== 'watched') return answer;
          const from = input.lessons.find((each) => each.executionId === 'lesson-1')!.look?.baselineFrom;
          seen.push(from);
          const label = from === labelled ? 'improved_after' as const : null;
          return { ...answer, standing: label ? 'standing' : 'no_label', decision: { ...answer.decision, label } };
        });
        const found = judged({ gymReadings, executions: [lesson(), second({ protocolId: 'protocol-1', review: at(66, '20:00:00') })], reviewPoint: dayEnd(67) });
        // Beside each of its two windows, and then once with its last session held wholly on either day.
        expect([...seen].sort()).toEqual([early, early, late, late]);
        expect(found[1]).toMatchObject({ watch: { standing: 'no_label' } });
      }
    } finally {
      watches.mockImplementation(actual);
    }
  });

  test('of two answers with the same label the one that no longer stands is kept, whichever day gives it', () => {
    const gymReadings = [...PAIR, ...EITHER_DAY, ...CLEAR];
    const actual = jest.requireActual<typeof labelStep>('./lessonLabelStep').watchLessonLabel;
    try {
      for (const taken of [31, 30]) {
        watches.mockImplementation((input) => {
          const answer = actual(input);
          return answer.state === 'watched' && input.lessons[0].look?.baselineFrom === at(taken - 84, '00:00:00') ? { ...answer, standing: 'taken_back' } : answer;
        });
        expect(looked({ gymReadings }).watch).toMatchObject({ standing: 'taken_back', decision: { label: 'improved_after' } });
      }
    } finally {
      watches.mockImplementation(actual);
    }
  });

  test('one the ledger cannot place is named by its gap and stays open', () => {
    const lessons = judged({ executions: [lesson(), second({ startedAt: null })] });
    expect(lessons[1]).toEqual({ state: 'no_look', executionId: 'lesson-2', reasons: ['NO_ACTUAL_START'], datesMoved: false, takeBacks: [] });
    expect(lessons[0]).toMatchObject({ watch: { standing: 'watch_ended', watchEnded: { reason: 'OTHER_LESSON_START_UNKNOWN' } } });
  });

  test('one whose protocol names no behaviour is a lesson with no known start while it was open from this one\'s start on (F11)', () => {
    const unnamed = (over: Parameters<typeof lesson>[0]) => second({ behaviourKey: null, ...over });
    const ends = { standing: 'watch_ended', watchEnded: { reason: 'OTHER_LESSON_START_UNKNOWN' } };
    expect(watchOf(unnamed({}))).toMatchObject(ends);
    expect(watchOf(unnamed({ startedAt: at(10), endedAt: null }))).toMatchObject(ends);
    expect(watchOf(unnamed({ startedAt: at(10), endedAt: at(32) }))).toMatchObject(ends);
    expect(watchOf(unnamed({ startedAt: at(10), endedAt: at(31) }))).toMatchObject({ standing: 'standing' });
    expect(watchOf(unnamed({ adherence: 'not_delivered' }))).toMatchObject({ standing: 'standing' });
    // Asked of each lesson by itself (R3155-C03): one that ran on days 40 to 45 is nothing to a lesson begun on day 50, and
    // still spoils the earlier lesson it overlapped as a demonstration for it.
    const gymReadings = [...PAIR, ...FAULTS, ...CLEAR, ...[52, 56, 59, 63, 66].flatMap((day) => session(day, 0))];
    const later = (...others: LessonExecution[]) => {
      const { watch } = looked({ gymReadings, executions: [lesson(), second({ review: at(66, '20:00:00') }), ...others], reviewPoint: dayEnd(67) }, 'lesson-2');
      if (watch.state !== 'watched') throw new Error(JSON.stringify(watch));
      const { standings, notCounted } = watch.decision;
      return { demonstrations: standings.find((each) => each.label === 'likely_worked')!.demonstrations, notCounted, ended: watch.watchEnded };
    };
    expect(later().demonstrations).toContain('lesson-1');
    const overlapping = later(unnamed({ executionId: 'unnamed', startedAt: at(40), endedAt: at(45) }));
    expect(overlapping.demonstrations).not.toContain('lesson-1');
    expect(overlapping.notCounted).toContainEqual({ executionId: 'lesson-1', reasons: ['OTHER_LESSON_START_UNKNOWN'] });
    expect(overlapping.ended).toBeNull();
    // It is no lesson on this behaviour itself.
    expect(judged({ executions: [lesson(), unnamed({})] }).map((each) => each.executionId)).toEqual(['lesson-1']);
  });
});

describe('what repeated lessons can earn under the rules in force (docs/current/SHADOW_REPEAT_LESSON_DESIGN.md)', () => {
  // Twice a week, ten chances a session, the last ones coded showing the fault. The third setting is first used in session 16, so
  // the tier is first reached there. After a lesson no fault shows in the trained setting. The one session between the lessons
  // shows the fault every time and takes the first label back; that lesson still counts for the second (call C).
  const [before, afterFirst, between, afterSecond] = [[8, 9, 9, 10, 10, 10, 10, 10, 9, 10, 10, 10, 9, 10, 9, 10, 10], [7, 8, 7, 7, 7], [10], [1, 2, 3, 1, 3]];
  const faults = [...before, ...afterFirst, ...between, ...afterSecond];
  const days = faults.map((_, index) => Math.floor(index / 2) * 7 + (index % 2) * 3);
  const starts = [before.length, before.length + afterFirst.length + between.length];
  const [mitts, sparring, bag] = CONTEXTS;
  const coded = (index: number): StoredBehaviourReading[] => Array.from({ length: 10 }, (_, chance) => {
    const shows = chance >= 10 - faults[index];
    const taught = starts.some((start) => index >= start && index < start + 5);
    const places = taught && shows ? [bag, sparring] : [sparring, mitts];
    const setting = !taught && index >= 15 && chance % 3 === 2 ? bag : places[chance % 2];
    return session(days[index], 0).slice(0, 2).map((row) => ({
      ...row, observation_id: `${row.session_key}/${chance}/${row.observer_account_id}`, episode_id: `${row.session_key}/${chance}`, task_context_key: setting,
      polarity: shows ? 'occurrence' as const : 'counterexample' as const, observed_at: plus(at(days[index]), chance),
    }));
  }).flat();
  const gymReadings = [...days.flatMap((day) => session(day, 3, { athlete_id: 'athlete-2' })), ...faults.flatMap((_, index) => coded(index))];
  /** The app's own reading of the pattern at the end of a day. */
  const established = (day: number): boolean => (
    evaluateStoredPatternStanding({ ...SCOPE, asOf: dayEnd(day), activePolicies: BARS, gymReadings }).evaluation?.tier === 'established'
  );
  const given = (which: 0 | 1): LessonExecution => {
    const last = days[starts[which] - 1];
    return lesson({
      executionId: `lesson-${which + 1}`, startedAt: at(last + 1, '12:00:00'), endedAt: at(last + 1, '12:30:00'), review: at(days[starts[which] + 4], '20:00:00'),
      patternEstablishedWhenBegun: established(last),
    });
  };
  const answers = (executions: LessonExecution[], reached: number) => judged({
    gymReadings, executions, reviewPoint: dayEnd(days[days.length - 1]), firstEstablishedCutoff: dayEnd(reached),
  }).map((each) => (each.state === 'no_look' || each.watch.state !== 'watched' ? each
    : [each.look.evaluation.blockers, each.watch.standing, each.watch.decision.label]));

  test('"likely_worked" can be earned, though the simulation never saw it: the same drill twice, the second time leaving the fault rarer', () => {
    const [reached, first, second] = [days.find(established)!, given(0), given(1)];
    expect(reached).toBe(days[15]);
    expect(answers([first, second], reached)).toEqual([[[], 'taken_back', 'improved_after'], [[], 'standing', 'likely_worked']]);
    // Two different drills replicate nothing.
    expect(answers([first, { ...second, protocolId: 'protocol-2' }], reached)[1]).toEqual([[], 'standing', 'improved_after']);
  });

  describe('a delayed check that one recorded time decides (8250802210)', () => {
    const reached = days.find(established)!;
    const [right, early] = ['12:35:00', '12:20:00'];
    /**
     * The record with one lesson on another day, and its first session held the day after it at 12:35, a day and five minutes after its end.
     * `faulty` are the faults of ten in that session and the ones after it. Its first chance is coded at the clock time `chance` gives for each
     * coach who coded it. At 12:20 it makes the session too early to be the delayed check, and the next one answers.
     */
    const night = (which: 0 | 1, faulty: readonly number[], chance: Partial<Record<'coach-a' | 'coach-b', string>>, {
      alone = false, ends = days.length - 1, later = 0, tierFrom = reached, more = [] as StoredBehaviourReading[],
      saved = new Map() as LessonRecord['savedTakeBacks'], edit = (rows: StoredBehaviourReading[]) => rows,
    } = {}) => {
      const [first, last] = [starts[which], days[starts[which] - 1]];
      const day = days.map((each, index) => (index < first ? each : last + ([4, 9, 13, 18, 22][index - first] ?? each - last + 7)));
      const rows = gymReadings.flatMap((row): StoredBehaviourReading[] => {
        const index = days.indexOf(Number(row.session_key.split('/')[1]));
        const again = (clock?: string): string => plus(at(day[index], clock), (Date.parse(String(row.observed_at)) - Date.parse(at(days[index]))) / 60_000);
        const shownThen = faulty[index - first];
        if (shownThen === undefined || row.athlete_id !== 'athlete-1') return [{ ...row, observed_at: again() }];
        const nth = Number(row.episode_id.split('/')[2]);
        const time = index > first ? '18:00:00' : nth === 0 ? chance[row.observer_account_id as 'coach-a' | 'coach-b'] : right;
        const shows = nth >= 10 - shownThen;
        return time === undefined ? [] : [{
          ...row, observed_at: again(time), task_context_key: (shows ? [bag, sparring] : [sparring, mitts])[nth % 2], polarity: shows ? 'occurrence' as const : 'counterexample' as const,
        }];
      });
      const lessons = [given(0), given(1)].map((each, index) => {
        const begun = index === which ? last + 3 : day[starts[index] - 1] + 1;
        return lesson({
          executionId: each.executionId, startedAt: at(begun, '12:00:00'), endedAt: at(begun, '12:30:00'), review: at(day[starts[index] + 4], '20:00:00'),
          patternEstablishedWhenBegun: each.patternEstablishedWhenBegun,
        });
      });
      return judged({
        gymReadings: edit([...more, ...rows]), savedTakeBacks: saved, executions: alone ? [lessons[which]] : lessons, reviewPoint: dayEnd(day[ends] + later), firstEstablishedCutoff: dayEnd(tierFrom),
      });
    };
    const decisionOf = (each: JudgedLesson) => {
      if (each.state === 'no_look' || each.watch.state !== 'watched') throw new Error(JSON.stringify(each).slice(0, 400));
      const { decision, standing } = each.watch;
      return [standing, decision.label, decision.standings.find(({ label }) => label === 'likely_worked')!.reasons, decision.notCounted.map(({ reasons }) => reasons)];
    };
    const few = 'TOO_FEW_DEMONSTRATIONS';
    const rests = 'DELAYED_PROBE_RESTS_ON_ONE_TIME';

    test.each([
      ['the one coach who coded it', { 'coach-a': early }],
      ['one of its two coaches', { 'coach-a': early, 'coach-b': right }],
      ['both coaches, as the store times a moment', { 'coach-a': early, 'coach-b': early }],
    ])('a first chance timed a quarter of an hour early by %s does not give the stronger label', (_, chance) => {
      // Seven faults of ten is no better than the best session before the lesson, and the next session has two.
      const coaches = Object.keys(chance);
      const asItWas = Object.fromEntries(coaches.map((coach) => [coach, right]));
      expect(decisionOf(night(1, [7], asItWas)[1])).toEqual(['standing', 'improved_after', ['DELAYED_PROBE_NOT_HELD', few], []]);
      expect(decisionOf(night(1, [7], chance)[1])).toEqual(['standing', 'improved_after', [rests, few], []]);
    });

    test('nor does it on the lesson before it, which then counts toward no stronger label', () => {
      const both = (time: string) => decisionOf(night(0, [8, 7], { 'coach-a': time, 'coach-b': time })[1]);
      expect(both(right)).toEqual(['standing', 'improved_after', [few], [['DELAYED_PROBE_NOT_HELD']]]);
      expect(both(early)).toEqual(['standing', 'improved_after', [few], [[rests]]]);
    });

    test('when the session it moves would hold as well, the stronger label stands, and so it does with every time right', () => {
      for (const time of [right, early]) expect(decisionOf(night(1, [6], { 'coach-a': time, 'coach-b': time })[1])).toEqual(['standing', 'likely_worked', [], []]);
    });

    test('a lesson alone keeps "improved after", and what took it back', () => {
      for (const time of [right, early]) {
        const until = (ends: number) => night(0, [8, 7], { 'coach-a': time, 'coach-b': time }, { alone: true, ends })[0];
        expect(said(until(starts[0] + 4))).toEqual([[], 'standing', 'improved_after']);
        // The session after it shows the fault every time.
        const taken = until(starts[0] + 5);
        expect(said(taken)).toEqual([[], 'taken_back', 'improved_after']);
        expect(taken.takeBacks).toMatchObject([{ rule: 'FAULTS_IN_A_ROW' }]);
      }
    });

    test('when the label is no lower for it, the answer stays as it was: the reason and whether it is of moved dates', () => {
      // The last chance of the session, for both coaches, is dated the day before: a quarter of an hour after the lesson's end. As dated the next session is
      // the check, and holds only because of that one time. With the session on one day it is the check, and does not hold.
      const edit = (rows: StoredBehaviourReading[]) => rows.map((row) => (
        row.episode_id === `athlete-1/${days[starts[1]]}/9` ? { ...row, observed_at: plus(String(row.observed_at), -24 * 60) } : row
      ));
      const [, second] = night(1, [7], { 'coach-a': right, 'coach-b': right }, { edit });
      expect(decisionOf(second)).toEqual(['standing', 'improved_after', ['DELAYED_PROBE_NOT_HELD', few], []]);
      expect(second.datesMoved).toBe(true);
      expect(second.alsoWithheld).toBeUndefined();
      // With the first chance timed early as well, no one time decides it as dated. With the session on one day that first one does, and the label is lower.
      const [, lower] = night(1, [7], { 'coach-a': early, 'coach-b': early }, { edit });
      expect(decisionOf(lower)).toEqual(['standing', 'improved_after', [rests, few], []]);
      expect(lower.datesMoved).toBe(true);
    });

    test('a lesson outside a tested limit is not judged again for it', () => {
      const [, second] = night(1, [7], { 'coach-a': early, 'coach-b': early }, { tierFrom: days[0] });
      expect(said(second)).toEqual([['STARTED_LONGER_AFTER_TIER_THAN_TESTED'], 'no_label', null]);
    });

    describe('when the last session before the lesson may have been on two days', () => {
      const ten = (day: number, shown: number, settings: string[]) => coded(0).map((row) => {
        const nth = Number(row.episode_id.split('/')[2]);
        return {
          ...row, session_key: `ten/${day}`, episode_id: `ten/${day}/${nth}`, observation_id: `ten/${day}/${nth}/${row.observer_account_id}`, observed_at: plus(at(day), nth),
          polarity: nth >= 10 - shown ? 'occurrence' as const : 'counterexample' as const, task_context_key: settings[nth % 2],
        };
      });
      const by = (coach: string) => (row: StoredBehaviourReading) => ({ ...row, observer_account_id: coach, observation_id: `${row.observation_id}/${coach}` });
      const others = (row: StoredBehaviourReading) => by(row.observer_account_id === 'coach-a' ? 'coach-c' : 'coach-d')(row);
      const pairOn = (on: number[]) => on.flatMap((day) => session(day, 3, { athlete_id: 'athlete-5' }, at(day, '19:30:00')).map(others));
      // It is on day 78 with one chance dated the day before. A session 85 days before it, with six faults of ten, is in the window of one of the two days
      // only. On that day six of ten is no better than before, so the delayed check rests on its first chance's time. On the other day it does not.
      const old = [...ten(-7, 6, [sparring, mitts]), ...[-7, 103, 107, 111].flatMap((day) => session(day, 3, { athlete_id: 'athlete-2' }))];
      const edit = (rows: StoredBehaviourReading[]) => rows.map((row) => (row.session_key === 'athlete-1/77' && row.episode_id !== 'athlete-1/77/0' ? { ...row, observed_at: plus(String(row.observed_at), 24 * 60) } : row));
      // The fault comes back after the look, twice.
      const back = [...ten(103, 10, [bag, sparring]), ...ten(111, 6, [bag, sparring])];
      const both = { 'coach-a': early, 'coach-b': early };

      test('it is asked on each of them, and its judging hands over no take-backs', () => {
        // The old session, the last one and one after the lesson are coded by two coaches who count by this lesson, and did not by the one before it.
        const theirs = new Set(['ten/-7', 'athlete-1/77', `athlete-1/${days[starts[1] + 2]}`]);
        const on = (more: StoredBehaviourReading[], later: number) => night(1, [6], both, {
          more: [...old, ...more, ...pairOn([75, 79, 82, 86, 90, 94, 98, 103, 110])], edit: (rows) => edit(rows).map((row) => (theirs.has(row.session_key) ? others(row) : row)), later,
        })[1];
        expect(decisionOf(on([], 0))).toEqual(['standing', 'improved_after', [rests, few], []]);
        const taken = on(back, 13);
        expect(decisionOf(taken)).toEqual(['taken_back', 'improved_after', [rests, few], []]);
        expect(taken.takeBacks).toMatchObject([{ rule: 'FAULTS_IN_A_ROW', sessionId: 'ten/103' }]);
      });

      test('so what is stored takes the label back the next night as it did', () => {
        // A session between the two, all faults, is coded by one coach who does not count yet.
        const more = [...old, ...back, ...ten(107, 10, [bag, sparring]).filter((row) => row.observer_account_id === 'coach-a').map(by('coach-c'))];
        const [, found] = night(1, [6], both, { more, edit, later: 13 });
        expect(found.takeBacks).toMatchObject([{ rule: 'FAULTS_IN_A_ROW', sessionId: 'ten/103' }]);
        expect(said(found)).toEqual([[], 'taken_back', 'improved_after']);
        // Both coaches correct what they saw in both, and the other coach counts by now: the faults of the session between are three in a row.
        const corrected = back.filter((row) => row.polarity === 'occurrence')
          .map((row) => ({ ...row, observation_id: `${row.observation_id}/rev`, supersedes_observation_id: row.observation_id, polarity: 'counterexample' as const }));
        const pair = pairOn(Array.from({ length: 17 }, (_, each) => 7 * each));
        const [, next] = night(1, [6], both, { more: [...more, ...corrected, ...pair], edit, later: 13, saved: new Map([['lesson-2', found.takeBacks]]) });
        expect(said(next)).toEqual([[], 'taken_back', 'improved_after']);
        expect(next.takeBacks.map(({ sessionId }) => sessionId)).toEqual(['ten/103', 'ten/107']);
      });
    });

    test('it does not hide that the look of the lesson before it is out of date', () => {
      // A session only the first lesson's window holds. One chance of it is dated after both looks, and the first one read the session as one before the lesson.
      const old = [...session(-14, 3, { athlete_id: 'athlete-2' }), ...session(-14, 6).map((row) => ({ ...row, task_context_key: row.task_context_key === bag ? mitts : row.task_context_key }))];
      const more = old.map((row) => (row.episode_id === 'athlete-1/-14/0' ? { ...row, observed_at: at(106) } : row));
      const chance = { 'coach-a': early, 'coach-b': early };
      expect(decisionOf(night(1, [7], chance, { more: old })[1])).toEqual(['standing', 'improved_after', [rests, few], []]);
      expect(said(night(1, [7], chance, { more, later: 8 })[1])).toEqual([['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART'], 'no_label', null, [[], 'LOOK_OUT_OF_DATE', ['lesson-1']]]);
    });
  });
});

describe('what each step is given', () => {
  test('replaced readings go to the label step only, and another athlete\'s to neither', () => {
    const first = FAULTS[0];
    const old = { ...first, observation_id: 'old', polarity: 'counterexample' as const };
    const gymReadings = [...PAIR, old, { ...first, supersedes_observation_id: 'old' }, ...FAULTS.slice(1), ...CLEAR];
    const saved = new Map([['lesson-1', []]]);
    expect(looked({ gymReadings, savedTakeBacks: saved, visitDays: [dayOf(50)] }).look.evaluation.eligible).toBe(true);
    const given = engineRuns.mock.calls.flatMap(([input]) => [...input.preObservations!, ...input.postObservations]);
    expect(given.some((each) => each.observationId === 'old')).toBe(false);
    // Nor to the calibration or the tier engine.
    const judges = [...calibrations.mock.calls.flatMap(([input]) => [...input.observations, ...input.calibrationReadings]), ...tierRuns.mock.calls.flatMap(([input]) => [...input.observations, ...input.calibrationReadings!])];
    expect(judges.length).toBeGreaterThan(0);
    expect(judges.some((each) => each.observationId === 'old')).toBe(false);
    const [watched] = watches.mock.calls[0];
    expect(watched.readings.map((each) => each.observationId)).toContain('old');
    expect(watched).toMatchObject({ asOf: dayEnd(50), savedTakeBacks: saved, visitDays: [dayOf(50)] });
    for (const readings of [given, watched.readings]) expect(new Set(readings.map((each) => each.athleteId))).toEqual(new Set(['athlete-1']));
    // Whoever replaced it: an account that went leaves both with no coach, and the engine could not tell them apart.
    engineRuns.mockClear();
    looked({ gymReadings: gymReadings.map((row) => (row.episode_id === first.episode_id ? { ...row, observer_account_id: null } : row)) });
    expect(engineRuns.mock.calls.flatMap(([input]) => input.preObservations!).some((each) => each.observationId === 'old')).toBe(false);
  });
});

describe('the engines run once for each state of the record, not once a day (R3139-04)', () => {
  test('a lesson whose coach never counts is asked about on the days something was coded, however long it waits', () => {
    const alone = [...AFTER, 52].flatMap((day) => session(day, 0).map((row) => ({ ...row, observer_account_id: 'coach-c' })));
    const gymReadings = [...PAIR, ...FAULTS, ...alone];
    expect(judged({ gymReadings, reviewPoint: dayEnd(400) })).toMatchObject([{ state: 'no_look', reasons: ['NO_LOOK_YET'] }]);
    // Days 49, 50, 52, 57, 64 and 71: nothing else was coded in the gym from the fifth session on.
    expect(engineRuns).toHaveBeenCalledTimes(6);
  });

  test('the tier is asked for once for each state too, over all the lessons of a night', () => {
    // The seventh session is on day 21, and the tier is reached on day 28. In between, something was coded on days 22 and 24.
    looked();
    expect(tierRuns).toHaveBeenCalledTimes(4);
    // Each answer is the one the coach's own read of the pattern gives for that time, from the whole record.
    const asked = tierRuns.mock.calls.map(([input], index) => ({ asOf: input.asOf, evaluation: tierRuns.mock.results[index].value }));
    for (const { asOf, evaluation } of asked) {
      expect(evaluateStoredPatternStanding({ ...SCOPE, asOf, activePolicies: BARS, gymReadings: record().gymReadings }).evaluation).toEqual(evaluation);
    }
    expect(asked.map(({ evaluation }) => evaluation.tier === 'established')).toEqual([false, false, false, true]);
    tierRuns.mockClear();
    looked({ executions: [lesson(), lesson({ executionId: 'lesson-2' })] });
    expect(tierRuns).toHaveBeenCalledTimes(4);
  });

  test('it is not asked for when the lesson began with no established pattern', () => {
    looked({ executions: [lesson({ patternEstablishedWhenBegun: false })] });
    expect(tierRuns).not.toHaveBeenCalled();
  });

  test('what is too little to make the tier is not asked, and the least that can make it is', () => {
    const unknown = (before: number[], start: number) => {
      const after = [3, 6, 10, 13, 17].map((day) => start + day);
      const executions = [lesson({ startedAt: at(start), endedAt: at(start, '18:30:00'), review: at(start + 17, '20:00:00') })];
      const gymReadings = [...PAIR, ...before.flatMap((day) => session(day, 6)), ...after.flatMap((day) => session(day, 0))];
      return blockersOf({ gymReadings, executions, reviewPoint: dayEnd(start + 18) }).includes('TIER_FIRST_REACHED_UNKNOWN');
    };
    // Seven sessions over 28 days; six of them are too few.
    expect(unknown([0, 5, 10, 15, 20, 24, 28], 30)).toBe(false);
    tierRuns.mockClear();
    expect(unknown([0, 5, 10, 15, 20, 28], 30)).toBe(true);
    expect(tierRuns).not.toHaveBeenCalled();
    // Seven only on day 84, the last day the one on day 0 is inside the window.
    expect(unknown([0, 60, 64, 68, 72, 76, 84], 86)).toBe(false);
    expect(unknown([0, 60, 64, 68, 72, 76, 85], 87)).toBe(true);
  });

  test('a tier reached because old readings left its window is still seen, with nothing new coded that day', () => {
    // Two clear sessions first keep the share under the bar. On day 84 the first is more than 84 days old, and one is few enough.
    const early = [-1, 1].flatMap((day) => session(day, 0));
    const after = [93, 96, 100, 103, 107];
    const gymReadings = [...PAIR, ...early, ...[4, ...BEFORE.slice(2)].flatMap((day) => session(day, 6)), ...after.flatMap((day) => session(day, 0))];
    const startingOn = (day: number, rows = gymReadings) => blockersOf({
      gymReadings: rows, reviewPoint: dayEnd(108), executions: [lesson({ startedAt: at(day), endedAt: at(day, '18:30:00'), review: at(107, '20:00:00') })],
    }).includes('TIER_FIRST_REACHED_UNKNOWN');
    // The day a lesson begins has not ended when it does, so one on day 84 cannot be placed and one on day 85 can.
    expect([84, 85].map((day) => startingOn(day))).toEqual([true, false]);
  });

  test('so is one reached because a teammate\'s readings left it', () => {
    // One coach codes a hundred of the other athlete's sessions alone on day -1: too few are coded by both, until they leave on
    // day 84. Nine sessions follow, so the lesson is outside. Were the reach seen only on day 86, that session would be the one
    // that reached it, and eight would follow.
    const alone = Array.from({ length: 100 }, (_unused, index) => session(-1, 3, { athlete_id: 'athlete-2', session_key: `alone-${index}` })
      .filter((row) => row.observer_account_id === 'coach-a').map((row) => ({ ...row, observation_id: `alone-${index}-${row.observation_id}`, episode_id: `alone-${index}-${row.episode_id}` }))).flat();
    const faults = [...BEFORE.slice(0, 9), 86, 89, 93, 96, 100, 103, 107, 110, 114].flatMap((day) => session(day, 6));
    const clear = [117, 121, 124, 128, 131].flatMap((day) => session(day, 0));
    const executions = [lesson({ startedAt: at(115), endedAt: at(115, '18:30:00'), review: at(131, '20:00:00') })];
    expect(blockersOf({ gymReadings: [...PAIR, ...alone, ...faults, ...clear], executions, reviewPoint: dayEnd(132) })).toEqual(['STARTED_LONGER_AFTER_TIER_THAN_TESTED']);
  });
});

describe('no wrong date or time gives a label that the right record does not (8230344996, 8234960600)', () => {
  /** Whether a label stands for each lesson, and which. */
  const labels = (over: Partial<LessonRecord>) => judged(over).map((each) => (
    each.state !== 'no_look' && each.watch.state === 'watched' && each.watch.standing === 'standing' ? each.watch.decision.label : null
  ));
  const moved = (rows: readonly StoredBehaviourReading[], episode: string, time: string, coach?: string) => (
    rows.map((row) => (row.episode_id === `athlete-1/${episode}` && (!coach || row.observer_account_id === coach) ? { ...row, observed_at: time } : row))
  );
  /** Every reading of a session a number of days later: a wrong date that nothing in the record shows. */
  const whole = (rows: readonly StoredBehaviourReading[], day: number, by: number) => rows.map((row) => (
    row.session_key === `athlete-1/${day}` ? { ...row, observed_at: plus(String(row.observed_at), by * 24 * 60) } : row
  ));
  const mates = (from: number, to: number) => Array.from({ length: Math.floor((to - from) / 6) + 1 }, (_, each) => session(from + 6 * each, 3, { athlete_id: 'athlete-2' })).flat();
  /** The pair coded together for the first lesson's look. By tonight one coach has coded too many sessions alone. */
  const lapsed = [
    ...[-10, -3, 4, 11, 18, 25].flatMap((day) => session(day, 3, { athlete_id: 'athlete-2' })), ...[17, 18, 19, 20].flatMap((day) => session(day, 3, { athlete_id: 'athlete-3' }, at(day, '12:00:00'))),
    ...Array.from({ length: 49 }, (_, each) => session(79 + (each % 22), 3, { athlete_id: 'athlete-4', session_key: `alone-${each}` }).filter((row) => row.observer_account_id === 'coach-a')
      .map((row) => ({ ...row, observation_id: `alone-${each}-${row.observation_id}`, episode_id: `alone-${each}-${row.episode_id}` }))).flat(),
  ];
  const nine = [-10, -5, 0, 4, 8, 13, 17, 22, 27].flatMap((day) => session(day, 6));
  /** After the first lesson the fault shows less, and it comes back for two sessions before the second. */
  const between = [
    ...[31, 43, 54, 66, 77].flatMap((day) => session(day, 0).map((row) => (/\/[12]$/.test(row.episode_id) ? { ...row, polarity: 'occurrence' as const } : row))),
    ...[90, 101].flatMap((day) => session(day, 6)),
  ];
  const second = [105, 110, 114, 119, 125].flatMap((day) => session(day, 0));
  const first = { startedAt: at(28), endedAt: at(28, '18:30:00'), review: at(77, '20:00:00') };
  /** Lessons on days 28 and 102. The second reads nothing from before day 17. */
  const two = (gymReadings: readonly StoredBehaviourReading[], over: Partial<LessonRecord> = {}): Partial<LessonRecord> => ({
    gymReadings, reviewPoint: dayEnd(126), firstEstablishedCutoff: dayEnd(27),
    executions: [lesson(first), lesson({ executionId: 'lesson-2', startedAt: at(102), endedAt: at(102, '18:30:00'), review: at(125, '20:00:00') })], ...over,
  });

  describe('an earlier lesson that drops out', () => {
    /** One coach alone reports a fault in the trained setting on day 125, which stops the second lesson. */
    const own = (before: readonly StoredBehaviourReading[]) => [
      ...lapsed, ...before, ...between, ...second.filter((row) => row.session_key !== 'athlete-1/125'), ...session(125, 1).filter((row) => row.observation_id !== 'athlete-1/125/0/coach-b'),
    ];
    const clearLast = [...[-7, -3, 0, 4, 8, 13, 17, 20, 24].flatMap((day) => session(day, 6)), ...session(27, 5)];

    test.each([
      ['SESSION_DATED_ACROSS_START alone', clearLast, '27/5', undefined, ['SESSION_DATED_ACROSS_START']],
      ['a fault of the last session after the lesson', clearLast, '27/0', undefined, ['SESSION_DATED_ACROSS_START', 'POST_INTERVENTION_REGRESSION']],
      ['a baseline of nine sessions that loses one', nine, '27/0', undefined, ['SESSION_DATED_ACROSS_START', 'BASELINE_SHORTER_THAN_TESTED', 'POST_INTERVENTION_REGRESSION']],
      ['one coach\'s report only', nine, '27/0', 'coach-a', ['SESSION_DATED_ACROSS_START', 'BASELINE_SHORTER_THAN_TESTED', 'POST_INTERVENTION_REGRESSION']],
    ])('%s: the lesson after it gets no label', (_name, before, episode, coach, reasons) => {
      const right = own(before);
      expect(labels(two(right))).toEqual([null, null]);
      expect(looked(two(right), 'lesson-2').look.evaluation.blockers).toEqual(['POST_INTERVENTION_REGRESSION']);
      const late = moved(right, '125/0', at(126));
      expect(labels(two(late))).toEqual([null, null]);
      const both = two(moved(late, episode, at(28, '19:00:00'), coach));
      expect(looked(both).look.evaluation.blockers).toEqual(reasons);
      expect(labels(both)).toEqual([null, null]);
      // The coach is told whose readings they are, and not that this lesson's own no longer count.
      expect(looked(both, 'lesson-2').watch).toEqual({ state: 'refused', reasons: ['LOOK_READINGS_NOT_COUNTED'], about: ['lesson-1'] });
    });

    const restedOn = nine.map((row) => ({ observationId: row.observation_id, sessionId: row.session_key, counted: false }));
    const usual = [...mates(-31, 126), ...nine, ...between, ...second];
    /** Two more coaches code days 4 and 43, and together elsewhere until the first look. By tonight they are no longer current. */
    const lapse = (row: StoredBehaviourReading) => ({ ...row, observer_account_id: row.observer_account_id === 'coach-a' ? 'coach-c' : 'coach-d' });
    const together = (...days: number[]) => [...lapsed, ...[...days, 31, 43, 54, 66, 77].flatMap((day) => session(day, 3, { athlete_id: 'athlete-3' }))]
      .map((row) => ({ ...lapse(row), observation_id: `cd-${row.observation_id}`, episode_id: `cd-${row.episode_id}`, session_key: `cd-${row.session_key}` }));
    const theirs = [...together(-31, -24, -17), ...usual.map((row) => (['athlete-1/4', 'athlete-1/43'].includes(row.session_key) ? lapse(row) : row))];
    test.each([
      ['LOOK_READINGS_NOT_COUNTED', theirs, []],
      ['SAVED_TAKE_BACK_UNREADABLE', usual, [{ rule: 'FAULTS_IN_A_ROW' } as never]],
      ['NO_BASELINE_SESSION_COUNTS', usual, [{ rule: 'FAULTS_IN_A_ROW' as const, week: null, at: at(90), sessionId: 'gone', restedOn }]],
    ])('%s stays, though no reason of dates is there to say why it dropped out', (reason, rows, saved) => {
      const savedTakeBacks = new Map([['lesson-1', saved]]);
      expect(judged(two(rows, { savedTakeBacks })).map(said)).toEqual([[[], reason, ['lesson-1']], [[], reason, ['lesson-1']]]);
      // A whole session that only the first lesson reads is dated before its window. That leaves eight.
      const wrong = two(whole(rows, 13, -100), { savedTakeBacks });
      expect(looked(wrong).look.evaluation.blockers).toEqual(['BASELINE_SHORTER_THAN_TESTED']);
      expect(said(judged(wrong)[1])).toEqual([[], reason, ['lesson-1']]);
      // By itself the second lesson earns its label.
      expect(labels({ ...wrong, executions: wrong.executions!.slice(1) })).toEqual(['improved_after']);
    });

    test('so it does when it is there on only one of the days its last session may have been of', () => {
      // The last session before the first lesson ran past midnight, so its window begins on day -57 or on day -56. Those two coaches coded day -57.
      const days = [-47, -15, 2, 7, 10, 17, 24].flatMap((day) => session(day, 6));
      const past = session(27, 6, {}, at(27, '23:59:00')).filter((row) => row.observer_account_id === 'coach-a').map((row) => ({ ...row, observer_account_id: 'coach-x' }));
      const rows = [...mates(-85, 125), ...together(-57, -50, -43, -36, -31, -24, -17), ...session(-57, 6).map(lapse), ...days, ...past, ...between, ...second];
      expect(labels(two(rows))).toEqual([null, null]);
      const wrong = two(whole(rows, -15, -150));
      expect(looked(wrong).look.evaluation.eligible).toBe(false);
      expect(said(judged(wrong)[1])).toEqual([[], 'LOOK_READINGS_NOT_COUNTED', ['lesson-1']]);
    });

    test('and when it had its look on only one of them, and is open on both because it has no recorded end', () => {
      // Half of day 27 is dated the day before, so the window begins on day -57 or on day -58.
      const rows = usual.map((row) => (/^athlete-1\/27\/[012]$/.test(row.episode_id) ? { ...row, observed_at: plus(String(row.observed_at), -24 * 60) } : row));
      const [, later] = two(rows).executions!;
      const actual = jest.requireActual<typeof calibrationStep>('./patterns/lessonCalibration').assessLessonCalibration;
      try {
        for (const day of [-57, -58]) {
          calibrations.mockImplementation((input) => (
            input.interventionStart === at(28) && input.baselineFrom === at(day, '00:00:00') ? { ...actual(input), verdicts: new Map() } : actual(input)
          ));
          const found = judged(two(rows, { executions: [lesson({ ...first, endedAt: null }), later], savedTakeBacks: new Map([['lesson-1', [{ rule: 'FAULTS_IN_A_ROW' } as never]]]) }));
          expect(found[0]).toMatchObject({ state: 'no_look', reasons: ['NO_LOOK_YET'] });
          expect(found[1]).toMatchObject({ datesMoved: false, watch: { state: 'refused', reasons: ['SAVED_TAKE_BACK_UNREADABLE'], about: ['lesson-1'] } });
        }
      } finally {
        calibrations.mockImplementation(actual);
      }
    });

    test('one that did not work holds nothing back', () => {
      const failed = between.map((row) => ({ ...row, polarity: 'occurrence' as const }));
      expect(judged(two([...mates(-31, 126), ...nine, ...failed, ...second])).map(said)).toEqual([[expect.arrayContaining(['SCD_NO_EFFECT_DETECTED']), 'no_label', null], [[], 'standing', 'improved_after']]);
    });

    test('the two reasons of dates, alone and together: neither removes a refusal the other causes, and each answer is given once', () => {
      const savedTakeBacks = new Map([['lesson-1', [{ rule: 'FAULTS_IN_A_ROW' } as never]]]);
      const rows = [...mates(-31, 126), ...clearLast, ...between, ...second];
      const [across, apart] = [moved(rows, '27/5', at(28, '19:00:00')), moved(rows, '8/0', at(10))];
      const unread = ['SAVED_TAKE_BACK_UNREADABLE', ['lesson-1']];
      for (const [gymReadings, reasons] of [
        [across, ['SESSION_DATED_ACROSS_START']], [apart, ['SESSION_DATED_DAYS_APART']],
        [moved(across, '8/0', at(10)), ['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART']],
      ] as const) {
        expect(judged(two(gymReadings, { savedTakeBacks })).map(said)).toEqual([[reasons, ...unread, [[], ...unread]], [[], ...unread]]);
        // With nothing stored, the first lesson's own take-back is found where it is judged without the reasons, and is kept, once.
        expect(said(judged(two(gymReadings))[0])).toEqual([reasons, 'no_label', null, [[], 'taken_back', 'improved_after']]);
        expect(labels(two(gymReadings))).toEqual([null, 'improved_after']);
      }
    });
  });

  describe('the count since the tier, moved by a session wholly before the window', () => {
    const over = (rows: readonly StoredBehaviourReading[], start: number, after: readonly number[], rest: Partial<LessonRecord> = {}): Partial<LessonRecord> => ({
      gymReadings: [...mates(-140, after[4]), ...rows, ...after.flatMap((day) => session(day, 0))], reviewPoint: dayEnd(after[4] + 1),
      executions: [lesson({ startedAt: at(start), endedAt: at(start, '18:30:00'), review: at(after[4], '20:00:00') })], ...rest,
    });
    const stopped = ['STARTED_LONGER_AFTER_TIER_THAN_TESTED'];

    test('a share right at 90% that hangs on one report of day 0 (8230344560)', () => {
      const rows = [0, 56, 60, 64, 68, 72, 84, 88, 92, 96, 100, 104, 108, 112, 116, 120].flatMap((day) => session(day, day === 0 ? 2 : 6))
        .filter((row) => !['athlete-1/60/5', 'athlete-1/64/5'].includes(row.episode_id) && row.observation_id !== 'athlete-1/0/0/coach-b');
      const after = [124, 127, 131, 134, 138];
      expect(blockersOf(over(rows, 121, after))).toEqual(stopped);
      expect(judged(over(moved(rows, '0/0', at(-2)), 121, after)).map(said)).toEqual([[stopped, 'no_label', null]]);
    });

    test('the one early chance in the third setting (8230344066)', () => {
      const rows = [-94, -87, -80, -73, -66, -59, -52, -45, -38, -31, -24, -17, -10, -3, 4, 11, 18, 25, 31].flatMap((day) => session(day, 6)
        .filter((row) => row.task_context_key !== 'context:bag' || day >= 11 || row.episode_id === 'athlete-1/-59/2'));
      expect(blockersOf(over(rows, 32, AFTER))).toEqual(stopped);
      for (const day of [-200, -424]) expect(judged(over(moved(rows, '-59/2', at(day)), 32, AFTER)).map(said)).toEqual([[stopped, 'no_label', null]]);
    });

    test('a year below 1000, when the first snapshot was saved late (R3208-02)', () => {
      const rows = [-129, -126, ...Array.from({ length: 22 }, (_, each) => -122 + 7 * each)].flatMap((day) => session(day, 6));
      const saved = { firstEstablishedCutoff: dayEnd(-3) };
      expect(blockersOf(over(rows, 32, AFTER, saved))).toEqual(stopped);
      const year = `0026${at(-101).slice(4)}`;
      expect(judged(over(moved(rows, '-101/0', year), 32, AFTER, saved)).map(said)).toEqual([[stopped, 'no_label', null]]);
    });
  });

  describe('a session with readings on several days is also judged with all of them on one', () => {
    const reviewed = (day: number) => ({ executions: [lesson({ review: at(day, '20:00:00') })] });
    const regressed = [['POST_INTERVENTION_REGRESSION'], 'no_label', null];
    const weekly = (...days: number[]) => days.flatMap((day) => session(day, 0));
    const clearly = (rows: StoredBehaviourReading[], episode: string) => rows.map((row) => ({ ...row, polarity: row.episode_id === `athlete-1/${episode}` ? 'counterexample' as const : 'occurrence' as const }));

    test.each<[string, StoredBehaviourReading[], string, string, Partial<LessonRecord>, unknown[]]>([
      ['a relapse on the day after the look, its one clear chance dated the look\'s day (R3155-04)',
        [...FAULTS.filter((row) => row.session_key !== 'athlete-1/10'), ...session(10, 5), ...weekly(35, 42, 49, 56, 63), ...clearly(session(64, 0), '64/0')], '64/0', at(63),
        { ...reviewed(63), reviewPoint: dayEnd(65) }, [[], 'taken_back', 'improved_after']],
      ['a clear session a chance of which brings the look forward a day, to before the fault that blocks (R3155-D3-03)',
        [...FAULTS, ...weekly(35, 42, 49, 56, 64), ...session(164, 1, {}, at(64))], '64/3', at(63), { ...reviewed(64), reviewPoint: dayEnd(65) }, regressed],
      ['the clear session on the window\'s first day, one chance of it dated the day before (R3155-D-07)',
        [...FAULTS, ...session(-53, 0), ...CLEAR], '-53/1', at(-54), {}, [['SCD_NO_EFFECT_DETECTED'], 'no_label', null]],
      ['a fault in the trained setting on the look\'s day, dated the day after', [...FAULTS, ...weekly(35, 38, 42, 45), ...session(49, 1)], '49/0', at(50), {}, regressed],
      ['one from the day after the lesson, dated while it was still being given',
        [...FAULTS.filter((row) => row.session_key !== 'athlete-1/31'), ...session(33, 1), ...weekly(38, 42, 45, 49)], '33/0', at(32, '18:10:00'), {}, regressed],
      ['a fault dated after the review point, so that nothing read it yet', [...FAULTS, ...weekly(35, 38, 42, 45), ...session(49, 1)], '49/0', at(51), {}, regressed],
      ['a relapse in the morning after the look, its clear chance of that evening dated the look\'s day',
        [...FAULTS.filter((row) => row.session_key !== 'athlete-1/10'), ...session(10, 5), ...weekly(35, 42, 49, 56, 63),
          ...clearly(session(64, 0, {}, at(64, '09:00:00')), '64/0').map((row) => (row.episode_id === 'athlete-1/64/0' ? { ...row, observed_at: at(64, '20:00:00') } : row))],
        '64/0', at(63, '20:00:00'), { ...reviewed(63), reviewPoint: dayEnd(65) }, [[], 'taken_back', 'improved_after']],
    ])('%s', (_name, rows, episode, time, over, right) => {
      expect(judged({ ...over, gymReadings: [...PAIR, ...rows] }).map(said)).toEqual([right]);
      expect(judged({ ...over, gymReadings: [...PAIR, ...moved(rows, episode, time)] }).map(said)).toEqual([right]);
    });

    test('a teammate\'s session is put together too, and a revision stays with the reading it replaces', () => {
      // One coach read the first chance of day 45 as a fault and corrected it. Both rows have the wrong date.
      const mistaken = { ...session(45, 1)[0], observation_id: 'mistaken' };
      const corrected = CLEAR.map((row) => (row.observation_id === 'athlete-1/45/0/coach-a' ? { ...row, supersedes_observation_id: 'mistaken' } : row));
      const wrong = moved([...corrected, mistaken], '45/0', at(46));
      expect(judged({ gymReadings: [...PAIR, ...FAULTS, ...wrong] }).map(said)).toEqual([[[], 'standing', 'improved_after']]);
      calibrations.mockClear();
      judged({ gymReadings: [...PAIR.map((row) => (row.episode_id === 'athlete-2/22/0' ? { ...row, observed_at: at(-343) } : row)), ...FAULTS, ...CLEAR] });
      const readAt = (time: string) => calibrations.mock.calls.filter(([input]) => input.calibrationReadings.some((each) => each.sessionId === 'athlete-2/22' && each.observedAt === time)).length;
      expect([readAt(at(-343)) > 0, readAt(at(22)) > 0]).toEqual([true, true]);
    });

    test('a fault of the look\'s day timed after midnight is seen, though it is less than half a day from the rest', () => {
      const rows = [...FAULTS, ...weekly(35, 38, 42, 45), ...session(49, 1)];
      for (const coach of [undefined, 'coach-a']) {
        expect(judged({ gymReadings: [...PAIR, ...moved(rows, '49/0', at(50, '00:30:00'), coach)] })[0]).toMatchObject({ look: { evaluation: { blockers: expect.arrayContaining(['POST_INTERVENTION_REGRESSION']) } } });
      }
    });

    test('one that only ran past midnight is judged again too, and keeps its label', () => {
      const late = session(52, 0, {}, at(52, '23:57:00'));
      expect(judged({ reviewPoint: dayEnd(54), gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...late] }).map(said)).toEqual([[[], 'standing', 'improved_after']]);
      // As it is dated, and with half of its readings on each day: once on the first and once on the second.
      expect([engineRuns, watches].map((each) => each.mock.calls.length)).toEqual([3, 3]);
    });

    test('a failed capture does not say which day a session was on', () => {
      const failed = { ...session(45, 0)[0], observation_id: 'failed', episode_id: 'failed', observed_at: at(46), source_quality: 'failed' as const };
      expect(judged({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, failed] }).map(said)).toEqual([[[], 'standing', 'improved_after']]);
      expect([engineRuns, watches].map((each) => each.mock.calls.length)).toEqual([1, 1]);
    });

    test('a session is the gym\'s: the other athletes\' readings of it show that one athlete\'s have a wrong date', () => {
      // One coach alone codes two athletes in each of 33 classes. One class fewer, and enough would be coded by both for a look.
      const classes = Array.from({ length: 33 }, (_, each) => ['athlete-5', 'athlete-6'].map((athlete) => ({
        ...session(33 + (each % 15), 3, { athlete_id: athlete, session_key: `run:${each}` })[0], observation_id: `${athlete}/${each}`, episode_id: `${athlete}/${each}`,
      })));
      const answer = (rows: readonly StoredBehaviourReading[]) => judged({ gymReadings: [...PAIR, ...rows, ...FAULTS, ...CLEAR] }).map(said);
      expect(answer(classes.slice(1).flat())).toEqual([[[], 'standing', 'improved_after']]);
      expect(answer(classes.flat())).toEqual([['NO_LOOK_YET']]);
      expect(answer(classes.flat().map((row) => (row.observation_id === 'athlete-6/0' ? { ...row, observed_at: at(-20) } : row)))).toEqual([['NO_LOOK_YET']]);
    });

    test('a year below 1000 on half of a teammate\'s session stops nothing', () => {
      const typed = PAIR.map((row) => (/^athlete-2\/22\/[01]$/.test(row.episode_id) ? { ...row, observed_at: `0026${String(row.observed_at).slice(4)}` } : row));
      expect(judged({ gymReadings: [...typed, ...FAULTS, ...CLEAR] }).map(said)).toEqual([[[], 'standing', 'improved_after']]);
    });

    test('with half of a session on another day it is tried on both, and every answer that withholds is given once, in order', () => {
      // Three chances of day 21 are dated day 25. Nothing says which half is right, and a session on day 25 makes three in a week.
      const half = FAULTS.map((row) => (/^athlete-1\/21\/[345]$/.test(row.episode_id) ? { ...row, observed_at: plus(String(row.observed_at), 4 * 24 * 60) } : row));
      const found = judged({ gymReadings: [...PAIR, ...half, ...CLEAR.filter((row) => row.session_key !== 'athlete-1/49'), ...session(49, 1)] })[0];
      const [often, relapse, apart] = ['CODED_MORE_OFTEN_THAN_TESTED', 'POST_INTERVENTION_REGRESSION', 'SESSION_DATED_DAYS_APART'];
      expect(said(found)).toEqual([
        [apart, often, relapse], 'no_label', null, [[often, relapse], 'no_label', null], [[relapse], 'no_label', null],
      ]);
      expect(watches).toHaveBeenCalledTimes(4);
    });

    test('of two answers as strict as each other, that of the record as it is dated comes first (D-02)', () => {
      // As dated, days 14, 17 and 20 are three sessions in a week, and the fault of the look's day is dated the day after.
      const rows = moved([...FAULTS, ...weekly(35, 38, 42, 45), ...session(49, 1)], '49/0', at(50));
      expect(said(judged({ gymReadings: [...PAIR, ...moved(rows, '21/0', at(20))] })[0])).toEqual([['CODED_MORE_OFTEN_THAN_TESTED'], 'no_label', null, regressed]);
    });
  });

  describe('the timing rule must also hold with any one report left out', () => {
    /** The baseline is coded at six, and after the lesson all but the last session at twenty past five. */
    const early = AFTER.flatMap((day) => session(day, 0, {}, at(day, day === 49 ? '18:00:00' : '17:20:00')));
    const differs = [['SERIES_TIMING_DIFFERS'], 'no_label', null];

    test('one wrong time of one coach does not let a lesson pass that the rule turns away', () => {
      expect(judged({ gymReadings: [...PAIR, ...FAULTS, ...early] }).map(said)).toEqual([differs]);
      expect(judged({ gymReadings: [...PAIR, ...moved(FAULTS, '10/0', at(10, '17:05:00'), 'coach-b'), ...early] }).map(said)).toEqual([differs]);
      // A coach who does not count has a report as early. It is not in the rule, so it does not hold it up.
      const other = { ...session(14, 6, {}, at(14, '17:00:00'))[0], observation_id: 'other', episode_id: 'other', observer_account_id: 'coach-x' };
      expect(judged({ gymReadings: [...PAIR, other, ...moved(FAULTS, '10/0', at(10, '17:05:00'), 'coach-b'), ...early] }).map(said)).toEqual([differs]);
      // Nor one report after the lesson.
      const all = AFTER.flatMap((day) => session(day, 0, {}, at(day, '17:20:00')));
      const mixed = FAULTS.map((row) => (['athlete-1/10', 'athlete-1/14'].includes(row.session_key) ? { ...row, observed_at: plus(String(row.observed_at), -40) } : row));
      expect(judged({ gymReadings: [...PAIR, ...mixed, ...all] }).map(said)).toEqual([differs]);
      expect(judged({ gymReadings: [...PAIR, ...mixed, ...moved(all, '45/5', at(45, '19:00:00'), 'coach-a')] }).map(said)).toEqual([differs]);
    });

    test('a class the lesson was given in is not timed, so its early chance does not hold the rule up', () => {
      const day31 = session(31, 1).map((row) => ({ ...row, observed_at: row.episode_id.endsWith('/0') ? at(31, '17:05:00') : row.observed_at }));
      const rows = [...PAIR, ...FAULTS.filter((row) => row.session_key !== 'athlete-1/31'), ...day31, ...early];
      const executions = [lesson({ startedAt: at(31, '17:30:00'), endedAt: at(31, '17:45:00') })];
      expect(judged({ gymReadings: rows, executions }).map(said)).toEqual([differs]);
      expect(judged({ gymReadings: moved(rows, '10/0', at(10, '17:05:00'), 'coach-b'), executions }).map(said)).toEqual([differs]);
    });

    test('a lesson coded at two class times on both sides keeps its label', () => {
      const mixed = FAULTS.map((row) => (['athlete-1/10', 'athlete-1/14'].includes(row.session_key) ? { ...row, observed_at: plus(String(row.observed_at), -40) } : row));
      expect(judged({ gymReadings: [...PAIR, ...mixed, ...early] }).map(said)).toEqual([[[], 'standing', 'improved_after']]);
    });

    test('it may only withhold: the lesson after it still gets no label that it would not get without the reason', () => {
      const savedTakeBacks = new Map([['lesson-1', [{ rule: 'FAULTS_IN_A_ROW' } as never]]]);
      const rows = [...mates(-31, 126), ...nine, ...between, ...second].map((row) => (/^athlete-1\/(31|43|54|66)$/.test(row.session_key) ? { ...row, observed_at: plus(String(row.observed_at), -40) } : row));
      const wrong = two(moved(rows, '8/0', at(8, '17:05:00'), 'coach-b'), { savedTakeBacks });
      const unread = ['SAVED_TAKE_BACK_UNREADABLE', ['lesson-1']];
      expect(judged(wrong).map(said)).toEqual([[[], ...unread, [['SERIES_TIMING_DIFFERS'], ...unread]], [[], ...unread]]);
    });
  });
});

describe('what both reviews of the first version found (8250802210)', () => {
  const minutes = (rows: readonly StoredBehaviourReading[], ...clock: string[]) => rows.map((row) => ({ ...row, observed_at: at(Number(row.session_key.split('/')[1]), clock[Number(row.episode_id.split('/')[2])]) }));

  describe('each lesson\'s take-backs are handed over once, from all its judgings', () => {
    test('what an answer that lets the label stand took in is not lost with that answer (R3235-01)', () => {
      // One report at two minutes past six carries the timing after the lesson, so the lesson is judged with that reason too.
      const regular = CLEAR.filter((row) => row.observation_id !== 'athlete-1/35/0/coach-b')
        .map((row) => ({ ...row, observed_at: at(Number(row.session_key.split('/')[1]), row.observation_id === 'athlete-1/35/0/coach-a' ? '18:02:00' : '18:03:00') }));
      const relapse = session(52, 6);
      const night = { reviewPoint: dayEnd(54), gymReadings: [...PAIR, ...FAULTS, ...regular, ...relapse] };
      const [found] = judged(night);
      expect(found.takeBacks).toMatchObject([{ rule: 'FAULTS_IN_A_ROW', sessionId: 'athlete-1/52' }]);
      expect(found.takeBacks[0].restedOn).toHaveLength(191);
      // Both coaches correct what they saw that day. The label would stand but for the timing, and what they corrected is named.
      const corrected = relapse.map((row) => ({ ...row, observation_id: `${row.observation_id}/rev`, supersedes_observation_id: row.observation_id, polarity: 'counterexample' as const }));
      const [next] = judged({ ...night, gymReadings: [...night.gymReadings, ...corrected], savedTakeBacks: new Map([['lesson-1', found.takeBacks]]) });
      expect(said(next)).toEqual([['SERIES_TIMING_DIFFERS'], 'no_label', null]);
      expect(next.takeBacks).toHaveLength(1);
      expect(next.takeBacks[0].restedOn).toHaveLength(203);
      expect(next.takeBacks[0].restedOn.map((each) => each.observationId)).toEqual(expect.arrayContaining(corrected.map((row) => row.observation_id)));
    });

    test('no answer has a list of its own, and a lesson with no answer keeps what was stored', () => {
      const relapse = { reviewPoint: dayEnd(57), gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...session(53, 6), ...session(56, 6)] };
      const [found] = judged(relapse);
      expect(found.takeBacks.map(({ rule, sessionId }) => [rule, sessionId])).toEqual([['FAULTS_IN_A_ROW', 'athlete-1/53'], ['FAULTS_IN_A_ROW', 'athlete-1/56']]);
      expect(JSON.stringify({ ...found, takeBacks: null })).not.toContain('"saved"');
      const stored = found.takeBacks;
      for (const over of [{ executions: [lesson({ startedAt: null })] }, { gymReadings: [...PAIR, ...FAULTS] }]) {
        expect(judged({ ...relapse, ...over, savedTakeBacks: new Map([['lesson-1', stored]]) })).toMatchObject([{ state: 'no_look', takeBacks: stored }]);
      }
      // A stored value nobody can read is handed back as it is, so that storing this in its place hides nothing.
      for (const broken of [null, 'x', [{ rule: 'FAULTS_IN_A_ROW' }]] as never[]) {
        const [unread] = judged({ ...relapse, savedTakeBacks: new Map([['lesson-1', broken]]) });
        expect(said(unread)).toEqual([[], 'SAVED_TAKE_BACK_UNREADABLE', ['lesson-1']]);
        expect(unread.takeBacks).toBe(broken);
      }
      expect(judged()[0].takeBacks).toEqual([]);
    });

    test('they come in one order, and so do the readings each rests on, however the record is given', () => {
      const rows = [...PAIR, ...FAULTS, ...CLEAR, ...session(53, 6), ...session(56, 6)];
      const over = { reviewPoint: dayEnd(57), executions: [lesson(), lesson({ executionId: 'lesson-2', protocolId: 'protocol-2', startedAt: at(100), endedAt: null })] };
      const one = judged({ ...over, gymReadings: rows })[0].takeBacks;
      expect(one[0].restedOn.map((each) => each.observationId)).toEqual(one[0].restedOn.map((each) => each.observationId).sort());
      const savedTakeBacks = new Map([['lesson-1', [...one].reverse().map((each) => ({ ...each, restedOn: [...each.restedOn].reverse() }))]]);
      expect(judged({ gymReadings: [...rows].reverse(), reviewPoint: over.reviewPoint, executions: [...over.executions].reverse(), savedTakeBacks })[1].takeBacks).toEqual(one);
    });

    test('two sessions whose faults fall at the same moments are each told, in one order, and a clear chance at one of those moments ends the run (ALGO-TIER-TIES)', () => {
      const twin = session(56, 6, { session_key: 'a-twin' }).map((row) => ({ ...row, observation_id: `twin/${row.observation_id}`, episode_id: `twin/${row.episode_id}` }));
      const night = (rows: readonly StoredBehaviourReading[]) => judged({ gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...rows], reviewPoint: dayEnd(57) })[0];
      const [one, other] = [night([...session(56, 6), ...twin]), night([...twin, ...session(56, 6)].reverse())];
      // Two faults at the first moment and two at the next make the run.
      expect(one.takeBacks.map((each) => [each.sessionId, each.at])).toEqual([['a-twin', at(56, '18:01:00')], ['athlete-1/56', at(56, '18:01:00')]]);
      expect(other.takeBacks).toEqual(one.takeBacks);
      // Every second moment has a clear chance in the other session, so no run is longer than two.
      const mixed = [...session(56, 6), ...twin.map((row) => (/\/[135]$/.test(row.episode_id) ? { ...row, polarity: 'counterexample' as const } : row))];
      expect(night(mixed)).toMatchObject({ takeBacks: [], watch: { standing: 'standing' } });
    });
  });

  describe('what is stored of one judging does not decide for another', () => {
    /** The same rows from two other coaches, or from the first of them alone. */
    const others = (rows: readonly StoredBehaviourReading[]) => rows.map((row) => ({ ...row, observer_account_id: row.observer_account_id === 'coach-a' ? 'coach-c' : 'coach-d', observation_id: `${row.observation_id}/other` }));
    const coachC = (rows: readonly StoredBehaviourReading[]) => others(rows).filter((row) => row.observer_account_id === 'coach-c');
    const together = (...days: number[]) => days.flatMap((day) => others(session(day, 3, { athlete_id: 'athlete-5' })));
    const corrected = (rows: readonly StoredBehaviourReading[]) => rows.map((row) => ({ ...row, observation_id: `${row.observation_id}/rev`, supersedes_observation_id: row.observation_id, polarity: 'counterexample' as const }));
    const relapse = session(56, 6, { session_key: 'relapse' });
    /** A third of the last class is dated a day early. The coach who codes alone counts when that class was on the earlier of its two days, and not on the later. */
    const eitherDay = [...PAIR, ...together(-90, -84, -78, -72, -66, -54, 40), ...coachC(session(5, 3, { athlete_id: 'athlete-6' })),
      ...FAULTS.filter((row) => !['athlete-1/24', 'athlete-1/28', 'athlete-1/31'].includes(row.session_key)), ...session(27, 6),
      ...session(31, 6, { session_key: 'last' }).map((row) => (/\/[01]$/.test(row.episode_id) ? { ...row, observed_at: plus(String(row.observed_at), -24 * 60) } : row)),
      ...session(-54, 0).map((row) => (row.episode_id.endsWith('/1') ? { ...row, polarity: 'occurrence' as const } : row)),
      ...CLEAR.filter((row) => row.session_key !== 'athlete-1/35'), ...session(35, 0).map((row) => (row.episode_id.endsWith('/1') ? { ...row, polarity: 'occurrence' as const } : row)),
      ...coachC(session(53, 6, { session_key: 'alone' })), ...relapse];
    /** Two nights: what the first hands over is stored, and by the second the relapse of day 56 turns out to be none. */
    const nights = (first: StoredBehaviourReading[], wrong: readonly StoredBehaviourReading[], later: readonly StoredBehaviourReading[] = []) => {
      const [one] = judged({ gymReadings: first, reviewPoint: dayEnd(58) });
      const night = { gymReadings: [...first, ...later, ...corrected(wrong)], reviewPoint: dayEnd(60) };
      return { one, two: judged({ ...night, savedTakeBacks: new Map([['lesson-1', one.takeBacks]]) })[0], anew: judged(night)[0] };
    };

    test('a verdict given with moved dates alone is marked, and never hides a relapse in the record as dated', () => {
      // The class ran to five to midnight and two teammates were coded after it. With all of it on the later day it comes after the next one.
      const late = session(56, 6, { session_key: 'relapse' }, at(56, '23:50:00'));
      const mates = [2, 3].flatMap((mate) => session(56, 3, { athlete_id: `athlete-${mate}`, session_key: 'relapse' }, at(57, `00:${mate}0:00`)));
      // The next class shows the fault too, coded by a coach who counts only from the second night on.
      const next = coachC(session(57, 6, { session_key: 'next' }));
      const { one, two } = nights([...PAIR, ...together(6, 16, 25, 40), ...FAULTS, ...CLEAR, ...late, ...mates, ...next], late, together(59, 60));
      expect(one.takeBacks.map(({ sessionId, datesMoved }) => [sessionId, datesMoved])).toEqual([['relapse', undefined]]);
      const marked = one.takeBacks[0].restedOn.filter((each) => each.datesMoved);
      expect(marked).toEqual(next.map(({ observation_id }) => ({ observationId: observation_id, sessionId: 'next', counted: false, datesMoved: true })));
      expect(said(two)).toEqual([[], 'taken_back', 'improved_after']);
      expect(two.takeBacks.map((each) => each.sessionId)).toEqual(['relapse', 'next']);
      // The record as dated has named them itself since, so its own verdict is the one kept.
      expect(two.takeBacks.flatMap((each) => each.restedOn).filter((each) => each.datesMoved)).toEqual([]);
      expect(two.takeBacks[1].restedOn.filter((each) => each.sessionId === 'next').map((each) => each.counted)).toEqual([true, true, true, true, true, true]);
    });

    test.each([
      ['nor does one given on another of the days the lesson\'s last session may have been of', false],
      ['nor does one of a night on which it had too many possible looks, though its watch went on', true],
    ])('%s', (_name, tooMany) => {
      if (tooMany) jest.mocked(range.lastDaysTogether).mockReturnValueOnce(null);
      const { one, two, anew } = nights(eitherDay, relapse);
      expect(one.state === 'no_look' ? one.reasons : one.state).toEqual(tooMany ? ['TOO_MANY_POSSIBLE_LOOKS'] : 'looked');
      expect(one.takeBacks.map((each) => each.sessionId)).toEqual(['alone', 'relapse']);
      expect(one.takeBacks[0].restedOn.filter((each) => each.sessionId === 'alone').map((each) => each.counted)).toEqual([true, true, true, true, true, true]);
      expect([anew, two].map((each) => said(each).slice(0, 3))).toEqual([[[], 'taken_back', 'improved_after'], [[], 'taken_back', 'improved_after']]);
    });

    describe('on a night when an earlier lesson refuses it, the list is that of its own strictest day (R3235-05)', () => {
      test.each([['one take-back is on both days, and the other on one', false], ['past the limit too', true]])('%s', (_name, tooMany) => {
        // Every reading of the earlier lesson's baseline is named as not counting. By the second night that lesson was of another drill.
        const early = lesson({ executionId: 'early', startedAt: at(-40), endedAt: at(-40, '18:30:00'), review: at(20, '20:00:00') });
        const prior = [{
          rule: 'FAULTS_IN_A_ROW' as const, week: null, at: at(17), sessionId: 'athlete-1/17',
          restedOn: eitherDay.filter((row) => row.athlete_id === 'athlete-1' && Date.parse(String(row.observed_at)) <= Date.parse(dayEnd(17)))
            .map((row) => ({ observationId: row.observation_id, sessionId: row.session_key, counted: row.session_key !== 'athlete-1/-54' })),
        }];
        if (tooMany) jest.mocked(range.lastDaysTogether).mockReturnValueOnce(null);
        const one = judged({ gymReadings: eitherDay, reviewPoint: dayEnd(58), executions: [early, lesson()], savedTakeBacks: new Map([['early', prior]]) })[1];
        expect(said(one).slice(0, 3)).toEqual(tooMany ? ['TOO_MANY_POSSIBLE_LOOKS', expect.anything()] : [[], 'NO_BASELINE_SESSION_COUNTS', ['early']]);
        const two = judged({
          gymReadings: [...eitherDay, ...corrected(relapse)], reviewPoint: dayEnd(60), executions: [{ ...early, protocolId: 'protocol-2' }, lesson()],
          savedTakeBacks: new Map([['early', prior], ['lesson-1', one.takeBacks]]),
        })[1];
        const alone = one.takeBacks.flatMap((each) => each.restedOn).filter((each) => each.sessionId === 'alone').map((each) => each.counted);
        expect([one.takeBacks.map((each) => each.sessionId), new Set(alone), said(two).slice(0, 3)]).toEqual([['alone', 'relapse'], new Set([true]), [[], 'taken_back', 'improved_after']]);
      });

      test('the same coaches count in both windows, and one class more before the lesson hides that the effect did not last', () => {
        const shown = ['000000', '001000', '100100', '101010', '110110', '110111'];
        const inClass = (faults: number, ...days: number[]) => days.flatMap((day) => minutes(session(day, 0), ...['00', '05', '10', '15', '20', '25'].map((minute) => `18:${minute}:00`))
          .map((row) => (shown[faults][Number(row.episode_id.split('/')[2])] === '1' ? { ...row, polarity: 'occurrence' as const } : row)));
        /** Two of the chances of a class, or a teammate's whole class, coded by two others. */
        const by = (coaches: readonly string[], rows: readonly StoredBehaviourReading[], tag: string) => rows.map((row) => ({
          ...row, observer_account_id: coaches[row.observer_account_id === 'coach-a' ? 0 : 1], observation_id: `${tag}/${row.observation_id}`, episode_id: `${tag}/${row.episode_id}`,
        }));
        const mate = (athlete: string, ...days: number[]) => days.flatMap((day) => session(day, 3, { athlete_id: athlete }));
        const [cd, gh] = [['coach-c', 'coach-d'], ['coach-g', 'coach-h']];
        // Alone, coach-c codes so much from day 34 on that the pair of the class of day -60 has lapsed by the first night. By the second it is up to date.
        const pairCD = [...by(cd, session(-60, 6), 'cd'), ...by(cd, mate('athlete-3', -70, -64, -58, -52, -40, -30, -20, -10, 0, 14, 20, 26, 32, 38, 44, 50, 56, 62), 'cd'),
          ...Array.from({ length: 45 }, (_, each) => by(cd, session(34 + (each % 30), 3, { athlete_id: 'athlete-3', session_key: `solo-${each}` }), `solo-${each}`)
            .filter((row) => row.observer_account_id === 'coach-c' && /\/[01]$/.test(row.episode_id))).flat(),
          ...Array.from({ length: 12 }, (_, each) => by(cd, session(67 + (each % 5), 3, { athlete_id: 'athlete-3', session_key: `again-${each}` }), `again-${each}`)).flat()];
        // They coded two chances of the class of day 16 and count from the second night on. Then the effect rule has no series by the same coaches to
        // compare, so what it found on the first night is not found again.
        const pairGH = [...by(gh, inClass(0, 16).filter((row) => /\/[01]$/.test(row.episode_id)), 'gh'), ...by(gh, mate('athlete-4', -20, 10, 40, 50, 67, 68, 69, 70), 'gh')];
        const rows = [...mate('athlete-2', ...Array.from({ length: 29 }, (_, each) => 6 * each - 75)), ...pairCD, ...pairGH,
          ...inClass(4, -50, 0, 4, 8, 20, 24, 28, 32, 36), ...inClass(5, 12, 16), ...inClass(0, 40, 44, 48, 56), ...inClass(1, 52), ...inClass(2, 58), ...inClass(3, 60), ...inClass(4, 57, 61, 63, 65)];
        const executions = [
          lesson({ executionId: 'early', startedAt: at(12, '12:00:00'), endedAt: at(12, '12:20:00'), review: at(30, '12:00:00'), patternEstablishedWhenBegun: false, patternSnapshotId: null }),
          lesson({ startedAt: at(36, '18:12:00'), endedAt: at(36, '18:20:00'), review: at(57, '12:00:00') }),
        ];
        const night = (day: number, stored: readonly JudgedLesson[] = []) => judged({
          gymReadings: rows.filter((row) => Date.parse(String(row.observed_at)) <= Date.parse(dayEnd(day))), executions, firstEstablishedCutoff: dayEnd(32), reviewPoint: dayEnd(day),
          savedTakeBacks: new Map(stored.map((each) => [each.executionId, each.takeBacks])),
        });
        const one = night(66);
        expect(said(one[1])).toEqual([[], 'LOOK_READINGS_NOT_COUNTED', ['early']]);
        // 256 readings: without the twelve of the class of day -50, which is before the window of day 36.
        expect([one[1].takeBacks.map(({ rule, restedOn, datesMoved }) => [rule, restedOn.length, datesMoved]), said(night(72, one)[1])])
          .toEqual([[['EFFECT_RULE_FAILS', 256, undefined]], [[], 'taken_back', 'improved_after']]);
        // With nothing stored the second night lets the label stand: only the list tells it what the first one saw.
        expect(said(night(72)[1])).toEqual([[], 'standing', 'improved_after']);
      });
    });

    test('a take-back that only moved dates show is marked, and the record as dated is not told of it', () => {
      const only = { observationId: 'athlete-1/0/0/coach-a', sessionId: 'athlete-1/0', counted: false, datesMoved: true as const };
      const stored = [{ rule: 'FAULTS_IN_A_ROW' as const, week: null, at: at(52), sessionId: 'moved', datesMoved: true as const, restedOn: [only] }];
      const late = session(52, 0, {}, at(52, '23:57:00'));
      const [found] = judged({ savedTakeBacks: new Map([['lesson-1', stored]]), gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...late], reviewPoint: dayEnd(54) });
      // As dated, and with the late class on each of its two days.
      expect(watches.mock.calls.map(([input]) => input.savedTakeBacks.get('lesson-1'))).toEqual([[], stored, stored]);
      expect(found.takeBacks).toMatchObject([{ sessionId: 'moved', datesMoved: true }]);
      expect(found.takeBacks[0].restedOn).toContainEqual(only);
    });
  });

  describe('a lesson given during a coded class', () => {
    /** Classes twice a week, from six to twenty-five past. The drill is given in seven of them, and then once more. */
    const inClass = (...days: number[]) => days.flatMap((day) => minutes(session(day, day < 32 || day > 50 ? 6 : 0), ...['00', '05', '10', '15', '20', '25'].map((minute) => `18:${minute}:00`)));
    const given = (clock: string, end: string) => [3, 7, 10, 14, 17, 21, 24].map((day) => lesson({ executionId: `lesson-${day}`, startedAt: at(day, clock), endedAt: at(day, end), review: at(49, '20:00:00') }));
    const [during, before] = [given('18:12:00', '18:20:00'), given('17:30:00', '17:40:00')];
    const last = (executions: readonly LessonExecution[], ...relapse: number[]) => (
      judged({ gymReadings: [...PAIR, ...inClass(...BEFORE, ...AFTER, ...relapse)], executions: [...executions, lesson()], reviewPoint: dayEnd(57) }).at(-1)!
    );

    test('seven that did not work do not take the next one\'s label or its take-backs (F1)', () => {
      expect([before, during].map((executions) => said(last(executions)))).toEqual([[[], 'standing', 'improved_after'], [[], 'standing', 'improved_after']]);
      // Every one of them has two looks, and each is asked about beside both.
      const asked = watches.mock.calls.filter(([input]) => input.executionId === 'lesson-1' && input.lessons[0].startedAt === at(3, '18:12:00'));
      for (const { executionId } of during) expect(new Set(asked.map(([input]) => input.lessons.find((each) => each.executionId === executionId)!.look!.baselineFrom)).size).toBe(2);
      expect(asked).toHaveLength(2);
      const relapsed = [before, during].map((executions) => last(executions, 53, 56));
      expect(relapsed.map(said)).toEqual([[[], 'taken_back', 'improved_after'], [[], 'taken_back', 'improved_after']]);
      expect(relapsed[1].takeBacks.map((each) => each.sessionId)).toEqual(['athlete-1/53', 'athlete-1/56']);
      expect(relapsed[1].takeBacks).toEqual(relapsed[0].takeBacks);
    });

    const actual = jest.requireActual<typeof calibrationStep>('./patterns/lessonCalibration').assessLessonCalibration;

    test('past the limit the next one is not answered, and still hands over what its own watch finds', () => {
      const [found] = [last(before, 53, 56).takeBacks];
      try {
        // On the earlier of its two days nothing counts for a lesson, so that it is never looked at and never closes. No date is moved.
        const earlier = [0, 3, 7, 10, 14, 17, 21].map((day) => at(day - 84, '00:00:00'));
        calibrations.mockImplementation((input) => {
          const each = during.findIndex(({ startedAt }) => startedAt === input.interventionStart);
          return each >= 0 && input.baselineFrom === earlier[each] ? { ...actual(input), verdicts: new Map() } : actual(input);
        });
        const next = last(during, 53, 56);
        expect(next).toMatchObject({ state: 'no_look', reasons: ['TOO_MANY_POSSIBLE_LOOKS'], datesMoved: false });
        expect(next.alsoWithheld).toBeUndefined();
        expect(next.takeBacks.map((each) => each.sessionId)).toEqual(['athlete-1/53', 'athlete-1/56']);
        expect(next.takeBacks).toEqual(found);
      } finally {
        calibrations.mockImplementation(actual);
      }
    });

    test('what one of them has against it on either of its days still holds the label back', () => {
      try {
        // The class of day 10 was over when that day's lesson was given, or the one of day 7 was the last before it.
        for (const day of [10, 7]) {
          calibrations.mockImplementation((input) => (
            input.interventionStart === at(10, '18:12:00') && input.baselineFrom === at(day - 84, '00:00:00') && input.asOf === dayEnd(57) ? { ...actual(input), verdicts: new Map() } : actual(input)
          ));
          expect(said(last(during))).toEqual([[], 'LOOK_READINGS_NOT_COUNTED', ['lesson-10']]);
        }
      } finally {
        calibrations.mockImplementation(actual);
      }
    });
  });

  describe('an answer from the record with moved dates says so', () => {
    /** One lesson at noon. The class of the night before ran past midnight, and by then the coaches were with a teammate. */
    const over = { executions: [lesson({ startedAt: at(32, '12:00:00'), endedAt: at(32, '12:30:00'), review: at(53, '20:00:00') })], reviewPoint: dayEnd(54) };
    const night = [...session(31, 6, { session_key: 'night' }, at(31, '23:00:00')), ...session(31, 3, { athlete_id: 'athlete-2', session_key: 'night' }, at(32, '00:20:00'))];
    const rows = [...PAIR, ...FAULTS.filter((row) => row.session_key !== 'athlete-1/31'), ...night, ...[39, 42, 46, 49, 53].flatMap((day) => session(day, 0))];

    test('its reasons are of a class that was moved, not of what happened (F2)', () => {
      const [found] = judged({ ...over, gymReadings: rows });
      expect(said(found)).toEqual([['POST_INTERVENTION_REGRESSION', 'SCD_NO_EFFECT_DETECTED'], 'no_label', null]);
      expect(found.datesMoved).toBe(true);
      const sooner = rows.map((row) => (row.session_key === 'night' && row.athlete_id === 'athlete-2' ? { ...row, observed_at: at(31, '23:10:00') } : row));
      expect(judged({ ...over, gymReadings: sooner })).toMatchObject([{ datesMoved: false, watch: { standing: 'standing' } }]);
    });

    test('and so does each of the others that withhold', () => {
      const half = FAULTS.map((row) => (/^athlete-1\/21\/[345]$/.test(row.episode_id) ? { ...row, observed_at: plus(String(row.observed_at), 4 * 24 * 60) } : row));
      const [found] = judged({ gymReadings: [...PAIR, ...half, ...CLEAR.filter((row) => row.session_key !== 'athlete-1/49'), ...session(49, 1)] });
      expect([found, ...found.alsoWithheld!].map((each) => each.datesMoved)).toEqual([false, false, true]);
      expect(judged({ executions: [lesson({ startedAt: null })] })).toMatchObject([{ state: 'no_look', datesMoved: false }]);
    });

    test('when every judging gives the same label, the answer is the one from the record as dated', () => {
      // One class ran past midnight, so there are three judgings. Reasons made up here stand beside the label in the first alone, or in the others.
      const late = session(52, 0, {}, at(52, '23:57:00'));
      const actual = jest.requireActual<typeof labelStep>('./lessonLabelStep').watchLessonLabel;
      try {
        for (const fewer of [true, false]) {
          let asked = 0;
          watches.mockImplementation((input) => {
            const answer = actual(input);
            asked += 1;
            return answer.state !== 'watched' || (asked === 1) === fewer ? answer : { ...answer, decision: { ...answer.decision, notCounted: [{ executionId: 'made-up', reasons: ['NOT_LOOKED_AT', 'ANOTHER_LESSON'] }] } };
          });
          expect(judged({ reviewPoint: dayEnd(54), gymReadings: [...PAIR, ...FAULTS, ...CLEAR, ...late] })).toMatchObject([{ datesMoved: false, watch: { standing: 'standing', decision: { label: 'improved_after' } } }]);
          expect(asked).toBe(3);
        }
      } finally {
        watches.mockImplementation(actual);
      }
    });
  });

  describe('the timing rule is asked of the very reports the engine asks it of (R3235-02)', () => {
    /** One session the two coaches saw each chance of differently. The engine times its reports, and compares none of them. */
    const inDispute = (rows: readonly StoredBehaviourReading[]) => rows.map((row) => ({ ...row, polarity: row.observer_account_id === 'coach-a' ? 'occurrence' as const : 'counterexample' as const }));

    test('two early reports of a chance in dispute hold the rule up when either is left out', () => {
      const disputed = inDispute(session(-4, 1, {}, at(-4, '17:50:00')).slice(0, 2));
      const early = CLEAR.map((row) => ({ ...row, observed_at: at(Number(row.session_key.split('/')[1]), /\/[45]$/.test(row.episode_id) ? '18:04:00' : '17:55:00') }));
      expect(judged({ gymReadings: [...PAIR, ...disputed, ...FAULTS, ...early] }).map(said)).toEqual([[[], 'standing', 'improved_after']]);
    });

    test('a session in dispute can be why one report carries it', () => {
      const [a, b, c, d] = ['18:00:00', '18:01:00', '18:02:00', '18:04:00'];
      const before = minutes(FAULTS, a, a, c, d, d, d).filter((row) => row.observation_id !== 'athlete-1/10/5/coach-b');
      const after = minutes(CLEAR, a, a, b, b, c, c).map((row) => (row.observation_id === 'athlete-1/42/5/coach-a' ? { ...row, observed_at: at(42, d) } : row));
      expect(judged({ gymReadings: [...PAIR, ...before, ...after] }).map(said)).toEqual([[[], 'standing', 'improved_after']]);
      // With it the middle of the baseline is four minutes past, and one report alone after the lesson is as late.
      expect(judged({ gymReadings: [...PAIR, ...inDispute(session(-4, 1, {}, at(-4, '18:05:00'))), ...before, ...after] }).map(said)).toEqual([[['SERIES_TIMING_DIFFERS'], 'no_label', null]]);
    });
  });

  test('every label past one lesson asks the same of each lesson, so naming only some of a record\'s reasons could withhold nothing more', () => {
    for (const { bar } of APPROVED_LESSON_POLICY_SETS) {
      const past = Object.values(bar.labels).filter(({ demonstrations }) => demonstrations > 1);
      expect(past.length).toBeGreaterThan(0);
      for (const { staggered, delayedProbe } of past) expect([staggered, delayedProbe]).toEqual([past[0].staggered, past[0].delayedProbe]);
    }
  });

  test('a reading that was replaced does not say which day a session was on, and a failed capture is not moved with it', () => {
    // Seven readings of day 45, and five dated day 46 that each replaced an earlier one.
    const wrong = CLEAR.map((row) => (/^athlete-1\/45\/[01]\/|^athlete-1\/45\/2\/coach-a/.test(row.observation_id) ? { ...row, observed_at: plus(String(row.observed_at), 24 * 60), supersedes_observation_id: `old/${row.observation_id}` } : row));
    const old = wrong.filter((row) => row.supersedes_observation_id !== null).map((row) => ({ ...row, observation_id: String(row.supersedes_observation_id), supersedes_observation_id: null }));
    expect(old).toHaveLength(5);
    const failed = { ...session(45, 0)[0], observation_id: 'failed', episode_id: 'failed', observed_at: at(47), source_quality: 'failed' as const };
    judged({ gymReadings: [...PAIR, ...FAULTS, ...wrong, ...old, failed] });
    const [asDated, together, ...others] = watches.mock.calls.map(([input]) => input.readings.filter((each) => each.sessionId === 'athlete-1/45'));
    expect(others).toEqual([]);
    const daysOf = (readings: typeof asDated) => [...new Set(readings.filter((each) => each.observationId !== 'failed').map((each) => each.observedAt.slice(0, 10)))].sort();
    expect([asDated, together].map(daysOf)).toEqual([[dayOf(45), dayOf(46)], [dayOf(45)]]);
    for (const readings of [asDated, together]) expect(readings.find((each) => each.observationId === 'failed')!.observedAt).toBe(at(47));
  });
});
