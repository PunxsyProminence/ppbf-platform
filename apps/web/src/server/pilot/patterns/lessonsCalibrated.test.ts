/**
 * What the lesson engine does with calibration verdicts, with the trained
 * setting, and with a review written after the look. The verdicts here are
 * written by hand so that each rule stands alone; the last block uses the real
 * ones (lessonCalibration.ts) under the approved bar. Made-up records only.
 */

import { APPROVED_OBSERVER_CALIBRATION_V1 } from '../learningPolicyApprovedV1';
import { APPROVED_LESSON_POLICY_V2 } from '../lessonPolicyApprovedV2';
import { convertLessonBar } from '../lessonPolicyConverter';
import { episodeKeyOf } from './episodes';
import { assessLessonCalibration, type LessonCalibration, type LessonReadingVerdict } from './lessonCalibration';
import { evaluateValidatedAthleteLesson, type EvaluateAthleteLessonInput, type LessonOutcomeReview } from './lessons';
import type { BehaviourObservation, PatternIntervention } from './types';

const SCOPE = { organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'drops_lead_hand' };
const DAY = 86_400_000;
/** Days from the lesson's start, in May and June, so no clock change falls between them. */
const at = (day: number, minutes = 0): string => new Date(Date.UTC(2026, 4, 20, 22) + day * DAY + minutes * 60_000).toISOString();
const LOOK = at(11, 60);

const converted = convertLessonBar({ policyVersion: 'v2-test', ratifiedByAccountId: 'account-owner', ratifiedAt: at(-60), ...APPROVED_LESSON_POLICY_V2 });
if (converted.state !== 'converted') throw new Error(JSON.stringify(converted));
const { verdictPolicy, dualCriterionRule, lessonPolicy } = converted.policies.behaviourLesson;

function reading(id: string, day: number, fault: boolean, over: Partial<BehaviourObservation> = {}, minutes = 0): BehaviourObservation {
  return {
    ...SCOPE, observationId: id, sessionId: `session-${day}`, taskContextKey: 'context:mitts', taskConstraint: 'live', fatigueContext: 'unknown',
    observedAt: at(day, minutes), opportunityKey: `attempt-${id}`, source: { type: 'coach_tag', quality: 'moderate', referenceId: `ref-${id}` },
    observerAccountId: 'coach-a', interpretation: 'human_observed', polarity: fault ? 'occurrence' : 'counterexample',
    attribution: { target: 'athlete', certainty: 'probable' }, ...over,
  };
}
/** One session: chances on the mitts (the trained setting) and in sparring by turns, a minute apart, so either setting alone keeps the time of day. */
const session = (day: number, faults: readonly [boolean, boolean, boolean, boolean]): BehaviourObservation[] => faults.map((fault, index) => (
  reading(`d${day}-${index}`, day, fault, { taskContextKey: index % 2 === 0 ? 'context:mitts' : 'context:sparring' }, index)
));
const F = true;
const C = false;
const BEFORE = [-20, -17, -13, -10, -6, -3].flatMap((day) => session(day, [F, F, F, F]));
const AFTER = [1, 3, 6, 8, 11].flatMap((day) => session(day, [C, C, C, C]));

const intervention: PatternIntervention = {
  ...SCOPE, interventionId: 'lesson-1', decisionId: 'decision-1', startedAt: at(0), endedAt: at(0, 30), trainedTaskContextKey: 'context:mitts',
  adherence: 'delivered_as_planned', description: 'made up',
};
const review = (over: Partial<LessonOutcomeReview> = {}): LessonOutcomeReview => ({
  outcomeId: 'review-1', interventionId: 'lesson-1', matchState: 'match', reviewedByAccountId: 'coach-a', reviewedAt: LOOK, ...over,
});

type Verdicts = Pick<LessonCalibration, 'verdicts' | 'held'>;
/** Every reading counts but those named, which are `verdict`, or have none at all. */
function verdictsOf(readings: readonly BehaviourObservation[], others: readonly string[] = [], verdict: LessonReadingVerdict | null = 'unverified'): Verdicts {
  return {
    verdicts: new Map(readings.flatMap(({ observationId }) => {
      if (!others.includes(observationId)) return [[observationId, 'counting' as const] as const];
      return verdict === null ? [] : [[observationId, verdict] as const];
    })),
    held: [],
  };
}

function evaluate(over: Partial<EvaluateAthleteLessonInput> = {}) {
  const { preObservations = BEFORE, postObservations = AFTER } = over;
  return evaluateValidatedAthleteLesson({
    ...SCOPE, patternState: 'ESTABLISHED_IN_CONTEXT', intervention, outcome: review(), policy: lessonPolicy, singleCaseDesignPolicy: verdictPolicy,
    dualCriterionRule, improvementDirection: 'decrease', asOf: LOOK, calibration: verdictsOf([...preObservations, ...postObservations]),
    preObservations, postObservations, ...over,
  });
}
const NEW_CODES = ['LESSON_ATTEMPT_HELD', 'LESSON_READING_WITHOUT_VERDICT', 'NO_IMPROVEMENT_IN_TRAINED_SETTING'];

test('the control: a lesson that meets everything is eligible, with verdicts and without', () => {
  expect(evaluate().blockers).toEqual([]);
  expect(evaluate({ calibration: undefined }).blockers).toEqual([]);
  // Verdicts that all count change nothing else in the answer.
  expect(evaluate()).toEqual(evaluate({ calibration: undefined }));
});

describe('only a counting reading adds', () => {
  const idsOf = (compared: ReturnType<typeof evaluate>['compared']) => [...compared!.before, ...compared!.after].map((each) => each.observationId);

  test.each([['unverified', 'unverified'], ['not a person', 'not_a_person'], ['with no verdict at all', null]] as const)('a reading %s is in neither series', (_name, verdict) => {
    const out = ['d-20-0', 'd8-3'];
    const result = evaluate({ calibration: verdictsOf([...BEFORE, ...AFTER], out, verdict) });
    expect(idsOf(result.compared)).toHaveLength(BEFORE.length + AFTER.length - 2);
    expect(idsOf(result.compared)).not.toEqual(expect.arrayContaining([out[0]]));
    expect(idsOf(result.compared)).not.toEqual(expect.arrayContaining([out[1]]));
  });

  test('a session none of whose readings count is no point: too few, and the lesson says so', () => {
    const day11 = AFTER.filter((each) => each.sessionId === 'session-11').map((each) => each.observationId);
    expect(evaluate({ calibration: verdictsOf([...BEFORE, ...AFTER], day11) }).blockers).toEqual(['SCD_PHASE_TOO_SHORT']);
    expect(evaluate({ calibration: { verdicts: new Map(), held: [] } }).blockers).toEqual(expect.arrayContaining(['SCD_PHASE_TOO_SHORT', 'NO_RETENTION_EVIDENCE', 'NO_TRANSFER_EVIDENCE']));
  });

  test('nor does it count for transfer or retention', () => {
    // Clear in sparring only by readings that do not count: no transfer.
    const sparring = AFTER.filter((each) => each.taskContextKey === 'context:sparring').map((each) => each.observationId);
    const result = evaluate({ calibration: verdictsOf([...BEFORE, ...AFTER], sparring) });
    expect(result.transfer.count).toBe(0);
    expect(result.blockers).toEqual(['NO_TRANSFER_EVIDENCE']);
    // Two clear chances fewer, two fewer for retention.
    const retained = evaluate().retention.count;
    expect(retained).toBe(16);
    expect(evaluate({ calibration: verdictsOf([...BEFORE, ...AFTER], ['d6-0', 'd8-1']) }).retention.count).toBe(retained - 2);
  });

  test('the same coaches are asked of the readings that count, so one whose do not is no other coach', () => {
    const extra = reading('other', 6, C, { observerAccountId: 'coach-b' }, 9);
    const postObservations = [...AFTER, extra];
    expect(evaluate({ postObservations }).blockers).toEqual(['SERIES_OBSERVERS_DIFFER']);
    expect(evaluate({ postObservations, calibration: verdictsOf([...BEFORE, ...postObservations], ['other']) }).blockers).toEqual([]);
  });
});

test('nor is the time of day asked of one that does not count', () => {
  const morning = [1, 3, 6, 8].map((day) => reading(`morning-${day}`, day, C, { observerAccountId: 'coach-b' }, -600));
  const postObservations = [...AFTER, ...morning];
  expect(evaluate({ postObservations }).blockers).toEqual(expect.arrayContaining(['SERIES_TIMING_DIFFERS']));
  expect(evaluate({ postObservations, calibration: verdictsOf([...BEFORE, ...postObservations], morning.map((each) => each.observationId)) }).blockers).toEqual([]);
});

describe('the verdicts cover the readings they are handed in with', () => {
  const missing = ['LESSON_READING_WITHOUT_VERDICT'];

  test('one after the start that the verdicts never saw blocks, alone or in an attempt that has some', () => {
    const same = reading('unseen', 6, F, { taskContextKey: 'context:sparring', opportunityKey: 'attempt-d6-1', observerAccountId: 'coach-c' }, 1);
    for (const unseen of [same, { ...same, opportunityKey: 'its-own' }]) {
      expect(evaluate({ postObservations: [...AFTER, unseen], calibration: verdictsOf([...BEFORE, ...AFTER]) }).blockers).toEqual(missing);
    }
  });

  test('before the start: an attempt with some blocks, and one with none is older than the window', () => {
    const other = reading('unseen', -10, C, { taskContextKey: 'context:sparring', opportunityKey: 'attempt-d-10-1', observerAccountId: 'coach-c' }, 1);
    const calibration = verdictsOf([...BEFORE, ...AFTER]);
    expect(evaluate({ preObservations: [...BEFORE, other], calibration }).blockers).toEqual(missing);
    expect(evaluate({ preObservations: [...BEFORE, ...session(-90, [C, C, C, C])], calibration }).blockers).toEqual([]);
    // An attempt across the start, seen only after it.
    const [left, right] = [reading('left', 0, F, { opportunityKey: 'across' }, -1), reading('right', 0, F, { opportunityKey: 'across' }, 1)];
    const across = { preObservations: [...BEFORE, left], postObservations: [...AFTER, right] };
    expect(evaluate({ ...across, calibration: verdictsOf([...BEFORE, ...across.postObservations]) }).blockers).toEqual(missing);
  });

  test('two records with one id on the same side block, in either order and on either side', () => {
    const copy = (of: BehaviourObservation) => ({ ...of, observerAccountId: 'coach-c' });
    const [first, last] = [BEFORE[0], AFTER[0]];
    for (const over of [
      { postObservations: [...AFTER, copy(last)] }, { postObservations: [copy(last), ...AFTER] },
      { preObservations: [...BEFORE, copy(first)] }, { preObservations: [copy(first), ...BEFORE] },
    ]) expect(evaluate(over).blockers).toEqual(expect.arrayContaining(['DUPLICATE_OBSERVATION_ID']));
    expect(evaluate({ postObservations: [...AFTER, copy(last)], calibration: undefined }).blockers).toEqual([]);
  });
});

describe('any reading can still block', () => {
  test('a fault back in the trained setting, seen by a coach who does not count', () => {
    const postObservations = [...AFTER, reading('seen', 6, F, { observerAccountId: 'coach-b' }, 9)];
    expect(evaluate({ postObservations, calibration: verdictsOf([...BEFORE, ...postObservations], ['seen']) }).blockers).toEqual(['POST_INTERVENTION_REGRESSION']);
  });

  test('a session it shows on both sides of the start is in neither series', () => {
    // Uncounted, a minute before the start, in the session of day 1's readings.
    const early = reading('early', 0, C, { sessionId: 'session-1', observerAccountId: 'coach-b' }, -1);
    const preObservations = [...BEFORE, early];
    const result = evaluate({ preObservations, calibration: verdictsOf([...preObservations, ...AFTER], ['early']) });
    expect(result.compared!.after.some((each) => each.sessionId === 'session-1')).toBe(false);
    expect(result.blockers).toEqual(['SCD_PHASE_TOO_SHORT']);
    // Left out by time, counting or not, so each is still reported.
    const uncounted = evaluate({ preObservations, calibration: verdictsOf([...preObservations, ...AFTER], ['early', 'd1-0']) });
    for (const id of ['early', 'd1-0']) expect(uncounted.excluded).toContainEqual({ kind: 'observation', id, reason: 'OBSERVATION_OUTSIDE_PHASE' });
  });

  test('a held attempt blocks, on either side; one that straddles the start is already out', () => {
    const hold = (attempt: BehaviourObservation) => ({ ...verdictsOf([...BEFORE, ...AFTER]), held: [{ attemptKey: episodeKeyOf(attempt), observationIds: [attempt.observationId] }] });
    expect(evaluate({ calibration: hold(BEFORE[0]) }).blockers).toEqual(['LESSON_ATTEMPT_HELD']);
    expect(evaluate({ calibration: hold(AFTER[0]) }).blockers).toEqual(['LESSON_ATTEMPT_HELD']);
    const both = [reading('left', 0, F, { opportunityKey: 'across' }, -1), reading('right', 0, F, { opportunityKey: 'across' }, 1)];
    const [preObservations, postObservations] = [[...BEFORE, both[0]], [...AFTER, both[1]]];
    const calibration = { ...verdictsOf([...preObservations, ...postObservations]), held: hold(both[0]).held };
    expect(evaluate({ preObservations, postObservations, calibration }).blockers).toEqual([]);
    const two = { ...calibration, held: [...calibration.held, ...hold(AFTER[0]).held] };
    expect(evaluate({ preObservations, postObservations, calibration: two }).blockers).toEqual(['LESSON_ATTEMPT_HELD']);
  });
});

describe('a reading the engine drops at the start blocks, because the verdicts were worked out with it', () => {
  const sparring = { taskContextKey: 'context:sparring' };
  const faults = [reading('f1', 6, F, sparring, 9), reading('f2', 8, F, sparring, 9)];
  const postObservations = [...AFTER, ...faults];

  test('a coach\'s revisions of two faults: the faults get no verdict, and the revisions are not there', () => {
    const revisions = faults.map((each) => ({ ...each, observationId: `${each.observationId}-again`, supersedesObservationId: each.observationId }));
    const preObservations = [...BEFORE, ...revisions];
    const calibration = verdictsOf([...preObservations, ...postObservations], ['f1', 'f2'], null);
    const result = evaluate({ preObservations, postObservations, calibration });
    expect(result.blockers).toEqual(['OBSERVATION_OUTSIDE_PHASE', 'LESSON_READING_WITHOUT_VERDICT']);
    expect(result.excluded).toContainEqual({ kind: 'observation', id: 'f1-again', reason: 'OBSERVATION_OUTSIDE_PHASE' });
    // In their own list they are what counts, and without verdicts nothing here changed.
    expect(evaluate({ postObservations: [...postObservations, ...revisions], calibration }).blockers).toEqual([]);
    expect(evaluate({ preObservations, postObservations, calibration: undefined }).blockers).toEqual([]);
  });

  test('the same revisions in their own list, but with ids a baseline reading has too', () => {
    const revisions = faults.map((each, index) => ({ ...each, observationId: BEFORE[index].observationId, supersedesObservationId: each.observationId }));
    const over = { postObservations: [...postObservations, ...revisions] };
    const calibration = verdictsOf([...BEFORE, ...over.postObservations], ['f1', 'f2'], null);
    expect(evaluate({ ...over, calibration }).blockers).toEqual(['DUPLICATE_OBSERVATION_ID', 'LESSON_READING_WITHOUT_VERDICT']);
    expect(evaluate({ ...over, calibration: undefined }).blockers).toEqual([]);
  });

  test('a copy of a revision with a time nobody can read, which would push the real one out as its duplicate', () => {
    const revisions = faults.map((each) => ({ ...each, observationId: `${each.observationId}-again`, supersedesObservationId: each.observationId }));
    const over = { postObservations: [...postObservations, { ...revisions[0], observedAt: '' }, ...revisions] };
    const calibration = verdictsOf([...BEFORE, ...over.postObservations], ['f1', 'f2'], null);
    expect(evaluate({ ...over, calibration }).blockers).toEqual(['INVALID_TIMESTAMP', 'DUPLICATE_OBSERVATION_ID', 'LESSON_READING_WITHOUT_VERDICT']);
    expect(evaluate({ ...over, calibration: undefined }).blockers).toEqual([]);
  });

  // Another athlete's too: a copy of an id can stand in for this athlete's own when the verdicts are worked out.
  test('either list, and whoever\'s record it is', () => {
    const stray = reading('stray', 6, C, { ...sparring, athleteId: 'athlete-2' }, 9);
    expect(evaluate({ preObservations: [...BEFORE, stray] }).blockers).toEqual(['OBSERVATION_OUTSIDE_PHASE']);
    expect(evaluate({ postObservations: [...AFTER, reading('stray', -8, F)] }).blockers).toEqual(['OBSERVATION_OUTSIDE_PHASE']);
    for (const over of [{ preObservations: [...BEFORE, { ...stray, observedAt: '' }] }, { postObservations: [...AFTER, { ...stray, observedAt: '' }] }]) {
      expect(evaluate(over).blockers).toEqual(['INVALID_TIMESTAMP']);
    }
  });
});

test('a held attempt in a session under way at the start blocks, as it still counts for transfer and retention', () => {
  const [early, late] = [reading('early', 0, F, { sessionId: 'session-0', taskContextKey: 'context:bag' }, -1), reading('late', 0, C, { sessionId: 'session-0' }, 5)];
  const [preObservations, postObservations] = [[...BEFORE, early], [...AFTER, late]];
  const calibration = { ...verdictsOf([...preObservations, ...postObservations]), held: [{ attemptKey: episodeKeyOf(late), observationIds: ['late'] }] };
  expect(evaluate({ preObservations, postObservations, calibration }).blockers).toEqual(['LESSON_ATTEMPT_HELD']);
});

describe('improvement in the trained setting, before transfer', () => {
  const mitts = (each: BehaviourObservation) => each.taskContextKey === 'context:mitts';
  const withMitts = (rows: readonly BehaviourObservation[], polarity: (index: number) => BehaviourObservation['polarity'] | null) => {
    let index = -1;
    return rows.flatMap((each) => {
      if (!mitts(each)) return [each];
      index += 1;
      const given = polarity(index);
      return given === null ? [] : [{ ...each, polarity: given }];
    });
  };
  const blocked = ['NO_IMPROVEMENT_IN_TRAINED_SETTING', 'NO_TRANSFER_EVIDENCE'];

  test('no fault there before the lesson: a clear chance after it is no improvement, and transfer does not count', () => {
    const preObservations = withMitts(BEFORE, () => 'counterexample');
    const result = evaluate({ preObservations });
    expect(result.blockers).toEqual(expect.arrayContaining(blocked));
    expect(result.transfer).toMatchObject({ count: 0, distinctTaskContexts: 0, taskContextKeys: [] });
    // Without verdicts the rule is not asked, as before.
    expect(evaluate({ preObservations, calibration: undefined }).blockers).not.toEqual(expect.arrayContaining([blocked[0]]));
  });

  test('no counted chance there on a side: nothing to compare, so no improvement', () => {
    expect(evaluate({ preObservations: withMitts(BEFORE, () => null) }).blockers).toEqual(blocked);
    expect(evaluate({ postObservations: withMitts(AFTER, () => null) }).blockers).toEqual(blocked);
    // One there that does not count is none.
    const only = AFTER.filter((each) => !mitts(each) || each.observationId === 'd6-0');
    expect(evaluate({ postObservations: only }).blockers).toEqual([]);
    expect(evaluate({ postObservations: only, calibration: verdictsOf([...BEFORE, ...only], ['d6-0']) }).blockers).toEqual(blocked);
    // Nor are the baseline's faults there, when nobody who counts saw them.
    const seen = BEFORE.filter(mitts).map((each) => each.observationId);
    expect(evaluate({ calibration: verdictsOf([...BEFORE, ...AFTER], seen) }).blockers).toEqual(blocked);
  });

  test('a smaller share is enough, an equal one is not', () => {
    // During the lesson the drill still runs, so a fault there blocks nothing (the engine's own rule), and it is after the start.
    const during = (faults: number) => Array.from({ length: 4 }, (_unused, index) => reading(`during-${index}`, 0, index < faults, { sessionId: 'session-during' }, 5 + index));
    const half = withMitts(BEFORE, (index) => (index % 2 ? 'counterexample' : 'occurrence'));
    const trainedOnly = (faults: number) => [...AFTER.filter((each) => !mitts(each)), ...during(faults)];
    expect(evaluate({ preObservations: half, postObservations: trainedOnly(2) }).blockers).toEqual(expect.arrayContaining(blocked));
    expect(evaluate({ preObservations: half, postObservations: trainedOnly(1) }).blockers).not.toEqual(expect.arrayContaining([blocked[0]]));
    expect(evaluate({ preObservations: half, postObservations: trainedOnly(3) }).blockers).toEqual(expect.arrayContaining(blocked));
  });

  test('an attempt two coaches dispute there is no evidence of it', () => {
    const only = AFTER.filter((each) => !mitts(each));
    const pair = [reading('says-clear', 6, C, { opportunityKey: 'one' }, 5), reading('says-fault', 6, F, { opportunityKey: 'one', observerAccountId: 'coach-b' }, 5)];
    expect(evaluate({ postObservations: [...only, ...pair] }).blockers).toEqual(expect.arrayContaining(blocked));
  });

  test('a session under way at the start is no evidence of it, as it is in neither series', () => {
    const only = AFTER.filter((each) => !mitts(each));
    const [early, late] = [reading('early', 0, F, { sessionId: 'session-0', taskContextKey: 'context:bag' }, -1), reading('late', 0, C, { sessionId: 'session-0' }, 5)];
    expect(evaluate({ preObservations: [...BEFORE, early], postObservations: [...only, late] }).blockers).toEqual(blocked);
    // On the baseline side too: the only fault there before the lesson is in such a session.
    const clear = withMitts(BEFORE, () => 'counterexample');
    const [fault, after] = [reading('fault', 0, F, { sessionId: 'session-0' }, -1), reading('after', 0, C, { sessionId: 'session-0', taskContextKey: 'context:bag' }, 5)];
    expect(evaluate({ preObservations: [...clear, fault], postObservations: [...AFTER, after] }).blockers).toEqual(expect.arrayContaining(blocked));
  });

  test('for a behaviour that is better when it shows more, more is the improvement', () => {
    const flip = (rows: readonly BehaviourObservation[]) => rows.map((each) => ({ ...each, polarity: each.polarity === 'occurrence' ? 'counterexample' as const : 'occurrence' as const }));
    const over = { preObservations: flip(BEFORE), postObservations: flip(AFTER), improvementDirection: 'increase' as const };
    expect(evaluate(over).blockers).not.toEqual(expect.arrayContaining([blocked[0]]));
    expect(evaluate({ ...over, improvementDirection: 'decrease' }).blockers).toEqual(expect.arrayContaining(blocked));
    // An equal share is none this way either.
    expect(evaluate({ ...over, postObservations: flip(AFTER.map((each) => ({ ...each, polarity: 'occurrence' as const }))), preObservations: flip(BEFORE) }).blockers).toEqual(expect.arrayContaining(blocked));
  });

  test('with no comparison asked for, nobody can say', () => {
    expect(evaluate({ singleCaseDesignPolicy: undefined }).blockers).toEqual([...blocked, 'SCD_POLICY_MISSING']);
    expect(evaluate({ improvementDirection: undefined }).blockers).toEqual([...blocked, 'SCD_POLICY_MISSING']);
    // With no lesson at all, that is what is said.
    const none = evaluate({ intervention: null, outcome: null }).blockers;
    expect(none).toEqual(expect.arrayContaining(['NO_INTERVENTION']));
    for (const code of NEW_CODES) expect(none).not.toEqual(expect.arrayContaining([code]));
  });
});

describe('the look and the review have their own cutoffs', () => {
  const late = review({ reviewedAt: at(20) });

  test('a review written after the look counts when it was written by the night it is read', () => {
    expect(evaluate({ outcome: late }).blockers).toEqual(['OUTCOME_NOT_HUMAN_REVIEWED']);
    expect(evaluate({ outcome: late, reviewedBy: at(20) }).blockers).toEqual([]);
    expect(evaluate({ outcome: late, reviewedBy: at(19) }).blockers).toEqual(['OUTCOME_NOT_HUMAN_REVIEWED']);
    // One written before the look needs no second time, and the answer is still the look's.
    expect(evaluate({ outcome: late, reviewedBy: at(25) }).evaluatedAt).toBe(LOOK);
  });

  test('no reading made after the look comes in with it', () => {
    const relapse = session(15, [F, F, F, F]);
    const postObservations = [...AFTER, ...relapse];
    const result = evaluate({ postObservations, outcome: late, reviewedBy: at(20) });
    expect(result.blockers).toEqual([]);
    expect(result).toEqual(evaluate());
    // At a later look the same readings do block.
    expect(evaluate({ postObservations, outcome: late, asOf: at(20) }).blockers).toEqual(expect.arrayContaining(['POST_INTERVENTION_REGRESSION']));
  });

  test('nor into the baseline, and nothing else about the look moves with it', () => {
    const preObservations = [...BEFORE, reading('misfiled', 15, F)];
    expect(evaluate({ preObservations, outcome: late, reviewedBy: at(20) })).toEqual(evaluate());
    // Asked ten hours after the start: too soon for retention, however late the review.
    expect(evaluate({ asOf: at(0, 600), outcome: late, reviewedBy: at(20) })).toEqual(evaluate({ asOf: at(0, 600), outcome: review({ reviewedAt: at(0, 60) }) }));
    expect(evaluate({ asOf: at(0, 600), outcome: late, reviewedBy: at(20) }).blockers).toEqual(expect.arrayContaining(['RETENTION_WINDOW_NOT_ELAPSED']));
    // A lesson given after the look was not there to look at.
    const next = { ...intervention, startedAt: at(12), endedAt: at(12, 30) };
    expect(evaluate({ intervention: next, outcome: late, reviewedBy: at(20) })).toEqual(evaluate({ intervention: next, outcome: review() }));
    expect(evaluate({ intervention: next, outcome: late, reviewedBy: at(20) }).blockers).toEqual(expect.arrayContaining(['NO_INTERVENTION']));
  });

  test('a corrected review is read on the same look, both ways', () => {
    const contradicted = review({ outcomeId: 'review-2', matchState: 'miss', hypothesisResult: 'contradicted', reviewedAt: at(21) });
    const withdrawn = evaluate({ outcome: contradicted, reviewedBy: at(22) });
    expect(withdrawn.blockers).toEqual(['OUTCOME_MISS']);
    expect(withdrawn.compared).toEqual(evaluate().compared);
    expect(evaluate({ outcome: review({ outcomeId: 'review-3', reviewedAt: at(23) }), reviewedBy: at(24) }).blockers).toEqual([]);
  });

  test('a review time nobody can read is reported and never counts', () => {
    const result = evaluate({ outcome: review({ reviewedAt: 'not a time' }), reviewedBy: at(20) });
    expect(result.blockers).toEqual(['OUTCOME_NOT_HUMAN_REVIEWED']);
    expect(result.excluded).toEqual([{ kind: 'outcome', id: 'review-1', reason: 'INVALID_TIMESTAMP' }]);
  });

  test('a review cutoff before the look, or one nobody can read, is the caller\'s fault', () => {
    for (const reviewedBy of [at(10), 'not a time', '']) expect(() => evaluate({ reviewedBy })).toThrow('reviewedBy');
    expect(evaluate({ reviewedBy: LOOK }).blockers).toEqual([]);
  });
});

test('with the real verdicts, under the approved calibration bar', () => {
  // Another athlete's record, coded alike by the two coaches on both sides of the start.
  const pair = Array.from({ length: 45 }, (_unused, index) => {
    const day = index < 30 ? index - 40 : index - 29;
    return ['coach-a', 'coach-b'].map((coach) => reading(`pair-${index}-${coach}`, day, index % 3 > 0, {
      athleteId: 'athlete-2', sessionId: `pair-${day}`, opportunityKey: `pair-${index}`, observerAccountId: coach,
    }));
  }).flat();
  const stranger = reading('stranger', 6, F, { taskContextKey: 'context:sparring', observerAccountId: 'coach-c' }, 9);
  const postObservations = [...AFTER, stranger];
  const both = [...BEFORE, ...postObservations].filter((each) => each !== stranger).map((each) => ({ ...each, observationId: `${each.observationId}-b`, observerAccountId: 'coach-b' }));
  const readings = (rows: readonly BehaviourObservation[]) => [...rows, ...both.filter((each) => rows.some((own) => own.opportunityKey === each.opportunityKey))];
  const [preObservations, post] = [readings(BEFORE), readings(postObservations)];
  const real = assessLessonCalibration({
    ...SCOPE, observations: [...preObservations, ...post], calibrationReadings: [...preObservations, ...post, ...pair], calibration: APPROVED_OBSERVER_CALIBRATION_V1,
    baselineFrom: at(-84), interventionStart: at(0), asOf: LOOK,
  });
  expect(real.verdicts.get('stranger')).toBe('unverified');
  expect(real.verdicts.get('d6-0')).toBe('counting');
  // The stranger's fault is in another setting: it neither counts nor blocks.
  expect(evaluate({ preObservations, postObservations: post, calibration: real }).blockers).toEqual([]);
  // The stranger reads one of the attempts the two coaches agree on the other way: it is held. Left out of the verdicts, it still blocks.
  const against = reading('against', 6, F, { taskContextKey: 'context:sparring', opportunityKey: 'attempt-d6-1', observerAccountId: 'coach-c' }, 1);
  const judge = (observations: readonly BehaviourObservation[]) => assessLessonCalibration({
    ...SCOPE, observations, calibrationReadings: [...observations, ...pair], calibration: APPROVED_OBSERVER_CALIBRATION_V1,
    baselineFrom: at(-84), interventionStart: at(0), asOf: LOOK,
  });
  const withIt = { preObservations, postObservations: [...post, against] };
  expect(evaluate({ ...withIt, calibration: judge([...preObservations, ...post, against]) }).blockers).toEqual(['LESSON_ATTEMPT_HELD']);
  expect(evaluate({ ...withIt, calibration: judge([...preObservations, ...post]) }).blockers).toEqual(['LESSON_READING_WITHOUT_VERDICT']);
  // With no pair calibrated, nothing counts.
  const none = assessLessonCalibration({
    ...SCOPE, observations: [...BEFORE, ...AFTER], calibrationReadings: [...BEFORE, ...AFTER], calibration: APPROVED_OBSERVER_CALIBRATION_V1,
    baselineFrom: at(-84), interventionStart: at(0), asOf: LOOK,
  });
  expect(evaluate({ calibration: none }).blockers).toEqual(expect.arrayContaining(['SCD_PHASE_TOO_SHORT', 'NO_IMPROVEMENT_IN_TRAINED_SETTING']));
});
