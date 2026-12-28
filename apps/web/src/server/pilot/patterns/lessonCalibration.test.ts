/**
 * Whose readings count in a lesson (lessonCalibration.ts), under the approved
 * calibration bar. The tier engine is the reference: over many mixed records
 * the two must give one answer. The rest is what the lesson path adds: phases
 * split at the start, sessions placed before admission, and why its caller must
 * not shorten the list.
 */

import { APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from '../learningPolicyApprovedV1';
import { lessonCalibrationPhases } from './inference/reliability';
import { assessLessonCalibration, type AssessLessonCalibrationInput } from './lessonCalibration';
import { evaluateValidatedAthleteLesson } from './lessons';
import { evaluatePatternTiers } from './tiers';
import type { BehaviourObservation } from './types';

const ORG = 'org-1';
const ATHLETE = 'athlete-1';
const BEHAVIOUR = 'steps_out_after_the_cross';
const BASELINE_FROM = '2026-01-01T00:00:00.000Z';
const START = '2026-03-01T12:00:00.000Z';
const AS_OF = '2026-05-01T00:00:00.000Z';
const DAY = 86_400_000;

let serial = 0;
/** One reading, `day` days from the intervention's start. */
function reading(day: number, overrides: Partial<BehaviourObservation> = {}): BehaviourObservation {
  serial += 1;
  return {
    observationId: `obs-${String(serial).padStart(5, '0')}`,
    organizationId: ORG,
    athleteId: ATHLETE,
    behaviourKey: BEHAVIOUR,
    sessionId: `session-${day}`,
    taskContextKey: 'task-mitts',
    taskConstraint: 'controlled',
    fatigueContext: 'unknown',
    observedAt: new Date(Date.parse(START) + day * DAY).toISOString(),
    opportunityKey: `attempt-${serial}`,
    source: { type: 'coach_tag', quality: 'moderate', referenceId: `ref-${serial}` },
    observerAccountId: 'coach-a',
    interpretation: 'human_observed',
    polarity: 'occurrence',
    attribution: { target: 'athlete', certainty: 'probable' },
    ...overrides,
  };
}

/** Another athlete's record, coded alike by two coaches: 30 attempts before the start, five after. */
function pairRecord(first = 'coach-a', second = 'coach-b', after = 5): BehaviourObservation[] {
  return Array.from({ length: 30 + after }, (_, index) => {
    const day = index < 30 ? index - 40 : index - 28;
    const shared: Partial<BehaviourObservation> = {
      athleteId: 'athlete-2', sessionId: `pair-${first}-${second}-${day}`, opportunityKey: `pair-${index}`,
      polarity: index % 3 === 0 ? 'counterexample' : 'occurrence',
    };
    return [reading(day, { ...shared, observerAccountId: first }), reading(day, { ...shared, observerAccountId: second })];
  }).flat();
}

const assess = (observations: BehaviourObservation[], overrides: Partial<AssessLessonCalibrationInput> = {}) => assessLessonCalibration({
  organizationId: ORG,
  athleteId: ATHLETE,
  behaviourKey: BEHAVIOUR,
  observations,
  calibrationReadings: [...observations, ...pairRecord()],
  calibration: APPROVED_OBSERVER_CALIBRATION_V1,
  baselineFrom: BASELINE_FROM,
  interventionStart: START,
  asOf: AS_OF,
  ...overrides,
});
const verdictsOf = (rows: BehaviourObservation[], result: ReturnType<typeof assess>) => rows.map((row) => result.verdicts.get(row.observationId));

describe('only a calibrated coach\'s reading counts', () => {
  test('a calibrated coach counts; a coach in no pair, a person not named, and film alone do not', () => {
    const rows = [
      reading(2), reading(2, { observerAccountId: 'coach-c' }), reading(2, { observerAccountId: null }),
      reading(2, { observerAccountId: null, interpretation: 'ai_proposed', source: { type: 'computer_vision', quality: 'high', referenceId: 'film' } }),
    ];
    const result = assess(rows);
    expect(verdictsOf(rows, result)).toEqual(['counting', 'unverified', 'unverified', 'not_a_person']);
    expect(result.held).toEqual([]);
  });

  test('with no calibration bar in force nothing counts, and the answer says so', () => {
    const rows = [reading(2)];
    const result = assess(rows, { calibration: null });
    expect(verdictsOf(rows, result)).toEqual(['unverified']);
    expect(result).toMatchObject({ calibrationBarInForce: false, pairCalibrations: [] });
    // An untyped caller's missing bar reads the same as none.
    expect(assess(rows, { calibration: undefined as unknown as null }).calibrationBarInForce).toBe(false);
  });

  test('two coaches each calibrated with a third, but not with each other, do not count on one attempt', () => {
    const together = { opportunityKey: 'shared', sessionId: 'session-shared' };
    const rows = [reading(2, together), reading(2, { ...together, observerAccountId: 'coach-c' }), reading(3)];
    const result = assess(rows, { calibrationReadings: [...rows, ...pairRecord('coach-a', 'coach-b'), ...pairRecord('coach-b', 'coach-c')] });
    expect(verdictsOf(rows, result)).toEqual(['unverified', 'unverified', 'counting']);
    expect(result.held).toEqual([]);
  });

  test('an uncalibrated coach on a calibrated coach\'s attempt holds it', () => {
    const together = { opportunityKey: 'shared', sessionId: 'session-shared' };
    const rows = [reading(2, together), reading(2, { ...together, observerAccountId: 'coach-c' })];
    const result = assess(rows);
    expect(verdictsOf(rows, result)).toEqual(['unverified', 'unverified']);
    expect(result.held.map((attempt) => attempt.observationIds)).toEqual([rows.map((row) => row.observationId).sort()]);
  });

  test('readings that are not admitted get no verdict', () => {
    const replaced = reading(2);
    const rows = [
      replaced, reading(2, { opportunityKey: replaced.opportunityKey, supersedesObservationId: replaced.observationId }),
      reading(2, { athleteId: 'athlete-9' }), reading(2, { source: { type: 'coach_tag', quality: 'failed', referenceId: 'x' } }), reading(90),
    ];
    expect(verdictsOf(rows, assess(rows))).toEqual([undefined, 'counting', undefined, undefined, undefined]);
  });
});

test('one answer with the tier engine, over mixed records', () => {
  // A small fixed generator, so a failure repeats.
  let state = 7;
  const pick = <T,>(items: readonly T[]): T => {
    state = (state * 48_271) % 2_147_483_647;
    return items[state % items.length];
  };
  const seen = { counting: 0, unverified: 0, not_a_person: 0, held: 0 };
  for (let round = 0; round < 150; round += 1) {
    const rows = Array.from({ length: 14 }, () => {
      const film = pick([false, false, false, false, true]);
      const attempt = pick([1, 2, 3, 4, 5, 6]);
      return reading(attempt - 3, {
        opportunityKey: `r${round}-${attempt}`, sessionId: `r${round}-s${attempt}`,
        observerAccountId: film ? pick([null, 'coach-a', 'coach-c']) : pick(['coach-a', 'coach-b', 'coach-c', 'coach-d', '', null]),
        interpretation: film ? 'ai_proposed' : 'human_observed',
        source: { type: film ? 'computer_vision' : 'coach_tag', quality: pick(['high', 'moderate', 'moderate', 'failed']), referenceId: 'r' },
        polarity: pick(['occurrence', 'occurrence', 'counterexample']),
      });
    });
    const gym = [...rows, ...pairRecord('coach-a', 'coach-b'), ...(round % 2 ? pairRecord('coach-b', 'coach-c') : [])];
    const lesson = assess(rows, { calibrationReadings: gym });
    const tiers = evaluatePatternTiers({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, observations: rows, calibrationReadings: gym,
      bar: { ...APPROVED_PATTERN_FORMATION_V1, currentWithinDays: 3650 }, calibration: APPROVED_OBSERVER_CALIBRATION_V1,
      calibrationPhases: lessonCalibrationPhases(BASELINE_FROM, START), asOf: AS_OF,
    });
    const having = (verdict: string) => [...lesson.verdicts].filter(([, value]) => value === verdict).map(([id]) => id).sort();
    expect(having('unverified')).toEqual(tiers.unverifiedObservationIds);
    expect({ attempts: lesson.held.length, observationIds: lesson.held.flatMap((attempt) => attempt.observationIds).sort() })
      .toEqual(tiers.heldForRulingConflict);
    expect(lesson.pairCalibrations).toEqual(tiers.pairCalibrations);
    // The rest of the admitted readings: a person's count, film's do not.
    const people = new Set(rows.filter((row) => row.interpretation === 'human_observed').map((row) => row.observationId));
    expect(having('counting').every((id) => people.has(id))).toBe(true);
    expect(having('not_a_person').some((id) => people.has(id))).toBe(false);
    for (const verdict of lesson.verdicts.values()) seen[verdict] += 1;
    seen.held += lesson.held.length;
  }
  // The comparison means something only if every case came up often.
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(50);
});

describe('the lesson\'s two phases', () => {
  test('a pair that has not coded since the start is not current, so nothing counts yet', () => {
    const rows = [reading(-3)];
    const result = assess(rows, { calibrationReadings: [...rows, ...pairRecord('coach-a', 'coach-b', 0)] });
    expect(verdictsOf(rows, result)).toEqual(['unverified']);
    expect(result.pairCalibrations[0]).toMatchObject({ calibrated: false, ongoing: { reason: 'abstained' } });
  });

  test('a start nobody can place, or one after asOf, counts nothing', () => {
    const rows = [reading(2)];
    expect(verdictsOf(rows, assess(rows, { interventionStart: 'unknown' }))).toEqual(['unverified']);
    const before = [reading(-3)];
    const asOf = (days: number) => verdictsOf(before, assess(before, { asOf: new Date(Date.parse(START) + days * DAY).toISOString() }));
    expect([asOf(-1), asOf(0), asOf(60)]).toEqual([['unverified'], ['unverified'], ['counting']]);
  });

  test('nothing before the baseline has a verdict or holds an attempt, and a pair\'s coding there is not its share', () => {
    const shared = { opportunityKey: 'old', sessionId: 'old' };
    const rows = [reading(-300), reading(-301, shared), reading(-301, { ...shared, observerAccountId: 'coach-c' }), reading(-3)];
    const result = assess(rows);
    expect(verdictsOf(rows, result)).toEqual([undefined, undefined, undefined, 'counting']);
    expect(result.held).toEqual([]);
    // The same readings with a baseline that reaches back to them: the shared attempt holds.
    expect(assess(rows, { baselineFrom: '2025-01-01T00:00:00.000Z' }).held).toHaveLength(1);
    // The pair's own 30 are all before a baseline that begins a week before the start.
    expect(verdictsOf([rows[3]], assess(rows, { baselineFrom: new Date(Date.parse(START) - 7 * DAY).toISOString() }))).toEqual(['unverified']);
  });

  test('a revision dated on the other side of the start does not take a reading out', () => {
    const fault = reading(3);
    const rows = [fault, reading(-1, { supersedesObservationId: fault.observationId, polarity: 'counterexample' })];
    expect(verdictsOf(rows, assess(rows))[0]).toBe('counting');
  });

  test('a session is placed by every reading of it as read: a replaced one before the start takes it out of both phases', () => {
    // The pair's only session after the start, with an earlier reading in it that its own coach replaced.
    const gym = pairRecord('coach-a', 'coach-b', 1);
    const [last] = gym.slice(-1);
    const early = reading(-1, { athleteId: 'athlete-2', sessionId: last.sessionId, observationId: 'early', observerAccountId: 'coach-c' });
    const replacement = { ...early, observationId: 'later', observedAt: last.observedAt, supersedesObservationId: 'early' };
    const own = [reading(3, { sessionId: last.sessionId })];
    expect(verdictsOf(own, assess(own, { calibrationReadings: [...own, ...gym, replacement] }))).toEqual(['counting']);
    expect(verdictsOf(own, assess(own, { calibrationReadings: [...own, ...gym, early, replacement] }))).toEqual(['unverified']);
    // Another gym's reading, or one of another behaviour, places nothing here.
    for (const elsewhere of [{ organizationId: 'org-2' }, { behaviourKey: 'another' }]) {
      expect(verdictsOf(own, assess(own, { calibrationReadings: [...own, ...gym, { ...early, ...elsewhere }] }))).toEqual(['counting']);
    }
  });
});

describe('what the evaluator item has to know (today\'s engine, made-up policy)', () => {
  const lesson = (rows: BehaviourObservation[]) => evaluateValidatedAthleteLesson({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention: {
      interventionId: 'int-1', organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, decisionId: 'dec-1', startedAt: START,
      endedAt: START, trainedTaskContextKey: 'task-mitts', description: 'made up', adherence: 'delivered_as_planned',
    },
    outcome: { outcomeId: 'out-1', interventionId: 'int-1', matchState: 'match', reviewedByAccountId: 'coach-a', reviewedAt: AS_OF },
    postObservations: rows, asOf: AS_OF,
    policy: {
      policyVersion: 'made-up', ratifiedByAccountId: 'made-up', ratifiedAt: START, minimumTransferContexts: 1, retentionWindowDays: 1,
      minimumRetentionObservations: 1, requireHumanReviewedOutcome: true, acceptedMatchStates: ['match'],
    },
    improvementDirection: 'increase',
  });

  test('dropping an uncalibrated coach\'s reading first would hide a fault that came back', () => {
    const rows = [reading(3, { polarity: 'counterexample', taskContextKey: 'task-bag' }), reading(4, { observerAccountId: 'coach-c' })];
    const counting = rows.filter((row) => assess(rows).verdicts.get(row.observationId) === 'counting');
    expect(counting).toEqual([rows[0]]);
    expect(lesson(rows).blockers).toContain('POST_INTERVENTION_REGRESSION');
    expect(lesson(counting).blockers).not.toContain('POST_INTERVENTION_REGRESSION');
  });

  test('a behaviour that gets better by showing MORE is read as if it were a fault: a miss is transfer, a showing is regression', () => {
    const missed = lesson([reading(3, { polarity: 'counterexample', taskContextKey: 'task-bag' })]);
    expect([missed.transfer.count, missed.retention.count]).toEqual([1, 1]);
    const shown = lesson([reading(3, { taskContextKey: 'task-bag' }), reading(4)]);
    expect([shown.transfer.count, shown.retention.count]).toEqual([0, 0]);
    expect(shown.blockers).toContain('POST_INTERVENTION_REGRESSION');
  });
});

test('SIA-22: the engine refuses the comparison without a direction, and runs it with one', () => {
  const rows = (from: number, polarity: BehaviourObservation['polarity']) => Array.from({ length: 6 }, (_, index) => reading(from + index, { polarity }));
  const evaluate = (improvementDirection?: 'decrease' | 'increase') => evaluateValidatedAthleteLesson({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention: null, outcome: null, asOf: AS_OF, preObservations: rows(-8, 'occurrence'), postObservations: rows(1, 'counterexample'),
    policy: {
      policyVersion: 'made-up', ratifiedByAccountId: 'made-up', ratifiedAt: START, minimumTransferContexts: 1, retentionWindowDays: 1,
      minimumRetentionObservations: 1, requireHumanReviewedOutcome: true, acceptedMatchStates: ['match'],
    },
    singleCaseDesignPolicy: {
      policyVersion: 'made-up', ratifiedByAccountId: 'made-up', ratifiedAt: START, minimumBaselineObservations: 5,
      minimumTreatmentObservations: 5, minimumNonoverlap: 0.9, maximumBaselineTrend: 0.5, significanceLevel: 0.05,
    },
    dualCriterionRule: { baselinePoints: 5, afterPoints: 5, shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.85 },
    improvementDirection,
  }).blockers;
  expect(evaluate()).toContain('SCD_POLICY_MISSING');
  expect(evaluate('decrease')).not.toContain('SCD_POLICY_MISSING');
});
