/**
 * The case counting cannot see.
 *
 * Both scenarios below produce IDENTICAL post-intervention evidence: the same
 * sessions, the same contexts, the same clean run of counterexamples. The
 * counting rules in `lessons.ts` validate both, because from where they stand
 * the two are the same lesson.
 *
 * They differ only in what was happening BEFORE anyone intervened. In one the
 * athlete was steady; in the other they were already fixing it on their own.
 * Validating the second would put "this cue works" in the record on the
 * strength of a trend that predates the cue -- and that record is what the
 * next kid gets coached from.
 */

import { evaluateValidatedAthleteLesson, type AthleteLessonPolicy } from './lessons';
import type { DualCriterionRule, RulingCAssessment, SingleCaseDesignPolicy } from './inference/singleCase';
import { lessonBarInForce, type LearningPolicyRow } from '../learningPolicies';
import { APPROVED_ATHLETE_LESSON_V1 } from '../learningPolicyApprovedV1';
import { APPROVED_LESSON_POLICY_V2 } from '../lessonPolicyApprovedV2';
import { convertLessonBar } from '../lessonPolicyConverter';
import type {
  BehaviourObservation,
  InterventionOutcomeReview,
  PatternIntervention,
} from './types';

const ORG = 'org-1';
const ATHLETE = 'athlete-1';
const BEHAVIOUR = 'drops_lead_hand_after_jab';
const STARTED_AT = '2026-06-01T00:00:00.000Z';
const AS_OF = '2026-07-01T00:00:00.000Z';

const policy: AthleteLessonPolicy = {
  policyVersion: 'lesson-policy-v0-test-not-ratified',
  ratifiedByAccountId: 'account-owner-1',
  ratifiedAt: '2026-01-01T00:00:00.000Z',
  minimumTransferContexts: 1,
  retentionWindowDays: 14,
  minimumRetentionObservations: 1,
  requireHumanReviewedOutcome: true,
  acceptedMatchStates: ['match', 'partial'],
};

const scdPolicy: SingleCaseDesignPolicy = {
  policyVersion: 'scd-policy-v0-test-not-ratified',
  ratifiedByAccountId: 'account-owner-1',
  ratifiedAt: '2026-01-01T00:00:00.000Z',
  minimumBaselineObservations: 4,
  minimumTreatmentObservations: 4,
  minimumNonoverlap: 0.7,
  maximumBaselineTrend: 0.5,
  significanceLevel: 0.05,
};

// Test fixture, not ratified policy: the engine holds no numbers of its own (D2 A).
const cdcRule: DualCriterionRule = {
  baselinePoints: 5,
  afterPoints: 5,
  shiftSd: 0.25,
  alpha: 0.05,
  immediacyFirstPoints: 3,
  baselineTrendScreenMaxNap: 0.85,
};

const intervention: PatternIntervention = {
  interventionId: 'intervention-1',
  organizationId: ORG,
  athleteId: ATHLETE,
  behaviourKey: BEHAVIOUR,
  decisionId: 'decision-1',
  startedAt: STARTED_AT,
  trainedTaskContextKey: 'task-mitts',
  // Delivery recorded, as the approved bar requires (W6); a missing value blocks (M3).
  adherence: 'delivered_as_planned',
  description: 'Recall cue on the jab return, mitt work, three sessions per week.',
};

const outcome: InterventionOutcomeReview = {
  outcomeId: 'outcome-1',
  interventionId: 'intervention-1',
  matchState: 'match',
  reviewedByAccountId: 'coach-a',
  reviewedAt: '2026-06-25T00:00:00.000Z',
};

function observation(
  id: string,
  sessionId: string,
  observedAt: string,
  polarity: BehaviourObservation['polarity'],
  taskContextKey = 'task-mitts',
): BehaviourObservation {
  return {
    observationId: id,
    organizationId: ORG,
    athleteId: ATHLETE,
    behaviourKey: BEHAVIOUR,
    sessionId,
    taskContextKey,
    taskConstraint: 'live',
    fatigueContext: 'moderate',
    observedAt,
    source: { type: 'coach_tag', quality: 'high', referenceId: `ref-${id}` },
    observerAccountId: 'coach-a',
    interpretation: 'human_observed',
    polarity,
    attribution: { target: 'athlete', certainty: 'probable' },
  };
}

/** One pre-intervention session of four reps, `occurrences` of them faulty. */
function baselineSession(index: number, day: number, occurrences: number): BehaviourObservation[] {
  return Array.from({ length: 4 }, (_, rep) => observation(
    `pre-${index}-${rep}`,
    `session-pre-${index}`,
    `2026-05-${String(day).padStart(2, '0')}T10:00:00.000Z`,
    rep < occurrences ? 'occurrence' : 'counterexample',
  ));
}

/** Steady at 4/4 faulty across five sessions: no trend to mistake for an effect. */
const steadyBaseline = [
  ...baselineSession(1, 4, 4),
  ...baselineSession(2, 8, 4),
  ...baselineSession(3, 12, 4),
  ...baselineSession(4, 16, 4),
  ...baselineSession(5, 20, 4),
];

/** Already fixing it: 4/4 faulty down to 0/4 before the intervention began. */
const improvingBaseline = [
  ...baselineSession(1, 4, 4),
  ...baselineSession(2, 8, 3),
  ...baselineSession(3, 12, 2),
  ...baselineSession(4, 16, 1),
  ...baselineSession(5, 20, 0),
];

/** Identical in both scenarios: transfers to two untrained contexts, retains. */
const postObservations = [
  observation('post-1', 'session-post-1', '2026-06-18T10:00:00.000Z', 'counterexample', 'task-sparring'),
  observation('post-2', 'session-post-2', '2026-06-21T10:00:00.000Z', 'counterexample', 'task-sparring'),
  observation('post-3', 'session-post-3', '2026-06-24T10:00:00.000Z', 'counterexample', 'task-open-rounds'),
  observation('post-4', 'session-post-4', '2026-06-27T10:00:00.000Z', 'counterexample', 'task-open-rounds'),
  observation('post-5', 'session-post-5', '2026-06-30T10:00:00.000Z', 'counterexample', 'task-sparring'),
];

function evaluate(preObservations?: readonly BehaviourObservation[]) {
  return evaluateValidatedAthleteLesson({
    organizationId: ORG,
    athleteId: ATHLETE,
    behaviourKey: BEHAVIOUR,
    patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention,
    outcome,
    postObservations,
    policy,
    asOf: AS_OF,
    ...(preObservations
      ? { preObservations, singleCaseDesignPolicy: scdPolicy, dualCriterionRule: cdcRule, improvementDirection: 'decrease' as const }
      : {}),
  });
}

describe('single-case design inside the lesson gate', () => {
  test('counting alone does not validate the lesson: no comparison, no lesson (ruling C, fails closed)', () => {
    const result = evaluate();
    expect(result.blockers).toEqual(['SCD_POLICY_MISSING']);
    expect(result.eligible).toBe(false);
    expect(result.singleCase).toBeNull();
  });

  test('a steady baseline supports the effect, and the lesson is eligible', () => {
    const result = evaluate(steadyBaseline);
    const ruling = result.singleCase as RulingCAssessment;
    const scd = ruling.singleCase;

    expect(ruling.verdict).toBe('effect_supported');
    expect(ruling.dualCriterion.verdict).toBe('effect');
    expect(scd.verdict).toBe('effect_supported');
    expect(scd.nonoverlap.nap).toBe(1);
    expect(scd.exactP).toBeCloseTo(1 / 252, 12);
    expect(result.blockers).toEqual([]);
    expect(result.eligible).toBe(true);
  });

  test('an already-improving baseline blocks the same lesson', () => {
    const result = evaluate(improvingBaseline);
    const ruling = result.singleCase as RulingCAssessment;
    const scd = ruling.singleCase;

    // Nonoverlap is 0.9 -- comfortably past the 0.7 policy bar, and short of 1
    // only because the last pre-intervention session had already reached zero.
    // On nonoverlap alone this lesson validates.
    expect(scd.nonoverlap.nap).toBe(0.9);
    expect(scd.nonoverlap.nap).toBeGreaterThan(scdPolicy.minimumNonoverlap);
    // The baseline check is the only thing standing in the way, and it is
    // standing in the way for the right reason: the athlete was already on
    // their way down before the cue existed.
    expect(scd.baselineTrend).toBe(-1);
    expect(scd.verdict).toBe('baseline_unstable');
    // The dual criterion's own screen refuses the same baseline; both reasons are kept.
    expect(ruling.dualCriterion.verdict).toBe('baseline_already_improving');
    expect(ruling.verdict).toBe('baseline_unstable');
    expect(ruling.reasons).toContain('CDC_BASELINE_ALREADY_IMPROVING');
    expect(result.blockers).toContain('SCD_BASELINE_UNSTABLE');
    expect(result.eligible).toBe(false);
  });

  test('the two scenarios are distinguishable ONLY by the baseline', () => {
    // Guards the premise of the test above: if the post-evidence ever diverges,
    // the comparison stops proving what it claims to prove.
    const steady = evaluate(steadyBaseline);
    const improving = evaluate(improvingBaseline);
    expect(steady.transfer).toEqual(improving.transfer);
    expect(steady.retention).toEqual(improving.retention);
    expect(steady.outcomeMatchState).toEqual(improving.outcomeMatchState);
  });

  test('single-case design can only add blockers, never clear one', () => {
    const withoutScd = evaluateValidatedAthleteLesson({
      organizationId: ORG,
      athleteId: ATHLETE,
      behaviourKey: BEHAVIOUR,
      patternState: 'CONTINUE_OBSERVING',
      intervention,
      outcome,
      postObservations,
      policy,
      asOf: AS_OF,
    });
    const withScd = evaluateValidatedAthleteLesson({
      organizationId: ORG,
      athleteId: ATHLETE,
      behaviourKey: BEHAVIOUR,
      patternState: 'CONTINUE_OBSERVING',
      intervention,
      outcome,
      postObservations,
      policy,
      asOf: AS_OF,
      preObservations: steadyBaseline,
      singleCaseDesignPolicy: scdPolicy,
      dualCriterionRule: cdcRule,
      improvementDirection: 'decrease',
    });

    // A perfect effect does not rescue a lesson drawn from an unestablished
    // pattern. Every blocker survives.
    // (The counting-only run also carries SCD_POLICY_MISSING, which the comparison clears by being supplied.)
    for (const blocker of withoutScd.blockers.filter((item) => item !== 'SCD_POLICY_MISSING')) {
      expect(withScd.blockers).toContain(blocker);
    }
    expect(withScd.eligible).toBe(false);
  });

  test("another athlete's baseline rows and rows after asOf do not enter the comparison", () => {
    // If admitted, these would fold an improving trend into the same session
    // ids and turn a supported effect into an unstable baseline.
    const foreign = improvingBaseline.map((item) => ({
      ...item,
      observationId: `foreign-${item.observationId}`,
      athleteId: 'athlete-2',
    }));
    const late = observation('late-1', 'session-pre-5', '2026-07-10T10:00:00.000Z', 'counterexample');
    const clean = evaluate(steadyBaseline);
    const result = evaluate([...steadyBaseline, ...foreign, late]);

    expect(result.excluded).toHaveLength(foreign.length);
    expect(result.excluded.every((entry) => entry.reason === 'ATHLETE_SCOPE_MISMATCH')).toBe(true);
    expect({ ...result, excluded: [] }).toEqual(clean);
  });

  test('an SCD policy with no baseline abstains and blocks, never silently skipped', () => {
    const result = evaluateValidatedAthleteLesson({
      organizationId: ORG,
      athleteId: ATHLETE,
      behaviourKey: BEHAVIOUR,
      patternState: 'ESTABLISHED_IN_CONTEXT',
      intervention,
      outcome,
      postObservations,
      policy,
      asOf: AS_OF,
      singleCaseDesignPolicy: scdPolicy,
      dualCriterionRule: cdcRule,
      improvementDirection: 'decrease',
    });
    expect(result.blockers).toContain('SCD_POLICY_MISSING');
    expect(result.singleCase).toBeNull();
    expect(result.eligible).toBe(false);
  });

  test('human review remains required either way', () => {
    expect(evaluate().humanReviewRequired).toBe(true);
    expect(evaluate(steadyBaseline).humanReviewRequired).toBe(true);
  });
});

describe('the intervention start divides the two phases, on both sides (M2)', () => {
  function evaluateWith(
    preObservations: readonly BehaviourObservation[],
    post: readonly BehaviourObservation[] = postObservations,
    overrides: Partial<Parameters<typeof evaluateValidatedAthleteLesson>[0]> = {},
  ) {
    return evaluateValidatedAthleteLesson({
      organizationId: ORG,
      athleteId: ATHLETE,
      behaviourKey: BEHAVIOUR,
      patternState: 'ESTABLISHED_IN_CONTEXT',
      intervention,
      outcome,
      postObservations: post,
      policy,
      asOf: AS_OF,
      preObservations,
      singleCaseDesignPolicy: scdPolicy,
      dualCriterionRule: cdcRule,
      improvementDirection: 'decrease',
      ...overrides,
    });
  }
  const outsidePhase = (result: ReturnType<typeof evaluateWith>) => result.excluded
    .filter((entry) => entry.reason === 'OBSERVATION_OUTSIDE_PHASE')
    .map((entry) => entry.id)
    .sort();

  test('a "before" reading taken after the start is excluded from the baseline and reported', () => {
    // A clean rep in the baseline list would change the comparison. (Its own
    // session, so only the wrong-side rule is at work; one that shares a
    // session with in-phase reps also splits that session, tested below.)
    const late = observation('pre-late', 'session-pre-late', '2026-06-10T10:00:00.000Z', 'counterexample');
    const clean = evaluateWith(steadyBaseline);
    const result = evaluateWith([...steadyBaseline, late]);

    expect(outsidePhase(result)).toEqual(['pre-late']);
    expect({ ...result, excluded: [] }).toEqual({ ...clean, excluded: [] });
  });

  test('an "after" reading taken before the start is excluded from the treatment series and reported', () => {
    // Folded into treatment session 1, this fault would put an occurrence in
    // the "after" series and change the comparison.
    const early = observation('post-early', 'session-post-early', '2026-05-25T10:00:00.000Z', 'occurrence', 'task-sparring');
    const clean = evaluateWith(steadyBaseline);
    const result = evaluateWith(steadyBaseline, [...postObservations, early]);

    expect(outsidePhase(result)).toEqual(['post-early']);
    expect({ ...result, excluded: [] }).toEqual({ ...clean, excluded: [] });
    expect((result.singleCase as RulingCAssessment).verdict).toBe('effect_supported');
  });

  test('a reading supplied in both lists counts in exactly one phase', () => {
    const baselineRep = steadyBaseline[0];
    const treatmentRep = postObservations[0];
    const clean = evaluateWith(steadyBaseline);
    const result = evaluateWith([...steadyBaseline, treatmentRep], [...postObservations, baselineRep]);

    // Each is kept in the phase its own timestamp puts it in, and reported
    // from the list it did not belong to.
    expect(outsidePhase(result)).toEqual([baselineRep.observationId, treatmentRep.observationId].sort());
    expect({ ...result, excluded: [] }).toEqual({ ...clean, excluded: [] });
  });

  test('a reading taken exactly at the start is treatment, not baseline', () => {
    const atStart = observation('pre-at-start', 'session-at-start', STARTED_AT, 'counterexample');
    const result = evaluateWith([...steadyBaseline, atStart]);
    expect(outsidePhase(result)).toEqual(['pre-at-start']);
  });

  test('no intervention to divide the phases: no comparison is made, and the lesson is refused', () => {
    const result = evaluateWith(steadyBaseline, postObservations, { intervention: null, outcome: null });
    expect(result.singleCase).toBeNull();
    expect(result.blockers).toContain('NO_INTERVENTION');
    expect(result.eligible).toBe(false);
  });

  test('one attempt reported on both sides of the start counts in neither phase (review F2)', () => {
    // Three sessions a side is one short of the test policy's four...
    const pre = steadyBaseline.filter((reading) => reading.sessionId !== 'session-pre-4' && reading.sessionId !== 'session-pre-5');
    const post = postObservations.slice(0, 3);
    expect(evaluateWith(pre, post).blockers).toContain('SCD_PHASE_TOO_SHORT');
    // ...and one rep, read by two coaches whose times straddle the start, must
    // not make up the shortfall on both sides at once.
    const shared = { sessionId: 'session-shared', taskContextKey: 'task-mitts', opportunityKey: 'rep-shared' };
    const coachA = { ...observation('shared-a', 'session-shared', '2026-05-31T23:59:00.000Z', 'occurrence'), ...shared };
    const coachB = {
      ...observation('shared-b', 'session-shared', '2026-06-01T00:01:00.000Z', 'counterexample'),
      ...shared,
      observerAccountId: 'coach-b',
    };
    const result = evaluateWith([...pre, coachA], [...post, coachB]);

    expect(outsidePhase(result)).toEqual(['shared-a', 'shared-b']);
    expect(result.blockers).toContain('SCD_PHASE_TOO_SHORT');
    expect(result.eligible).toBe(false);
  });

  test('a revision on the wrong side of the start cannot erase a fault after it (review F3)', () => {
    const fault = { ...observation('post-fault', 'session-post-x', '2026-06-20T10:00:00.000Z', 'occurrence'), opportunityKey: 'rep-x' };
    expect(evaluateWith(steadyBaseline, [...postObservations, fault]).blockers).toContain('POST_INTERVENTION_REGRESSION');

    // Same coach, naming the fault as the call it revises, but dated before the
    // intervention began: out of phase, so it never gets to supersede anything.
    const misplaced = {
      ...observation('revision-early', 'session-post-x', '2026-05-30T10:00:00.000Z', 'counterexample'),
      opportunityKey: 'rep-x',
      supersedesObservationId: 'post-fault',
    };
    const result = evaluateWith(steadyBaseline, [...postObservations, fault, misplaced]);

    // The revision is out of phase; it names the fault's own rep, so that rep
    // now has a reading either side and is left out of the comparison (F10)
    // -- but it is never superseded, and it still shows regression.
    expect(outsidePhase(result)).toEqual(['post-fault', 'revision-early']);
    expect(result.excluded).not.toContainEqual(expect.objectContaining({ id: 'post-fault', reason: 'SUPERSEDED_OBSERVATION' }));
    expect(result.blockers).toContain('POST_INTERVENTION_REGRESSION');
    expect(result.eligible).toBe(false);
  });

  test('a revision of the same moment still corrects the call (legitimate supersession is kept)', () => {
    // The store gives every report of a moment that moment's time
    // (behaviourObservations.ts), so a real revision sits on the same side.
    const fault = { ...observation('post-fault', 'session-post-x', '2026-06-20T10:00:00.000Z', 'occurrence'), opportunityKey: 'rep-x' };
    const revision = {
      ...observation('revision-same-moment', 'session-post-x', '2026-06-20T10:00:00.000Z', 'counterexample'),
      opportunityKey: 'rep-x',
      supersedesObservationId: 'post-fault',
    };
    const result = evaluateWith(steadyBaseline, [...postObservations, fault, revision]);

    expect(outsidePhase(result)).toEqual([]);
    expect(result.excluded).toContainEqual(expect.objectContaining({ id: 'post-fault', reason: 'SUPERSEDED_OBSERVATION' }));
    expect(result.blockers).not.toContain('POST_INTERVENTION_REGRESSION');
  });

  test('two versions of one reading either side of the start are both refused as duplicates (review F6)', () => {
    // Before the phase check existed, admission refused the second copy. The
    // phase check must not quietly remove one copy and let the other through.
    const early = observation('post-dup', 'session-post-9', '2026-05-25T10:00:00.000Z', 'occurrence');
    const late = observation('post-dup', 'session-post-9', '2026-06-15T10:00:00.000Z', 'counterexample', 'task-sparring');
    const clean = evaluateWith(steadyBaseline);
    const result = evaluateWith(steadyBaseline, [...postObservations, early, late]);

    expect(result.excluded.filter((entry) => entry.id === 'post-dup')).toEqual([
      { kind: 'observation', id: 'post-dup', reason: 'DUPLICATE_OBSERVATION_ID' },
      { kind: 'observation', id: 'post-dup', reason: 'DUPLICATE_OBSERVATION_ID' },
    ]);
    expect({ ...result, excluded: [] }).toEqual({ ...clean, excluded: [] });
  });

  test('an attempt left out of both phases cannot count as transfer either (review F7)', () => {
    // Every rep after the lesson is in the trained context: no transfer.
    const trainedOnly = postObservations.map((reading) => ({ ...reading, taskContextKey: 'task-mitts' }));
    const without = evaluateWith(steadyBaseline, trainedOnly);
    expect(without.transfer.distinctTaskContexts).toBe(0);
    expect(without.blockers).toContain('NO_TRANSFER_EVIDENCE');

    // One rep in an untrained context, read either side of the start.
    const shared = { sessionId: 'session-shared', taskContextKey: 'task-sparring', opportunityKey: 'rep-shared' };
    const coachA = { ...observation('shared-a', 'session-shared', '2026-05-31T23:59:00.000Z', 'counterexample'), ...shared };
    const coachB = {
      ...observation('shared-b', 'session-shared', '2026-06-01T00:01:00.000Z', 'counterexample'),
      ...shared,
      observerAccountId: 'coach-b',
    };
    const result = evaluateWith([...steadyBaseline, coachA], [...trainedOnly, coachB]);

    expect(outsidePhase(result)).toEqual(['shared-a', 'shared-b']);
    expect(result.transfer.distinctTaskContexts).toBe(0);
    expect(result.blockers).toContain('NO_TRANSFER_EVIDENCE');
    expect(result.eligible).toBe(false);
  });

  test('an attempt left out of both phases can still show regression', () => {
    // Uncertain evidence cannot open a gate; counterevidence can still close one.
    const shared = { sessionId: 'session-shared', taskContextKey: 'task-mitts', opportunityKey: 'rep-shared' };
    const coachA = { ...observation('shared-a', 'session-shared', '2026-05-31T23:59:00.000Z', 'occurrence'), ...shared };
    const coachB = {
      ...observation('shared-b', 'session-shared', '2026-06-01T00:01:00.000Z', 'occurrence'),
      ...shared,
      observerAccountId: 'coach-b',
    };
    const result = evaluateWith([...steadyBaseline, coachA], [...postObservations, coachB]);

    expect(outsidePhase(result)).toEqual(['shared-a', 'shared-b']);
    expect(result.blockers).toContain('POST_INTERVENTION_REGRESSION');
  });

  test('a session under way when the intervention began counts in neither phase (D25, decided by AI, awaiting Jason)', () => {
    const pre = steadyBaseline.filter((reading) => reading.sessionId !== 'session-pre-4' && reading.sessionId !== 'session-pre-5');
    const post = postObservations.slice(0, 3);
    // Two different reps of one session, one before the start and one after:
    // the session is the unit the series counts, so it may not be a point on
    // both sides.
    const repBefore = { ...observation('shared-1', 'session-shared', '2026-05-31T23:00:00.000Z', 'occurrence'), opportunityKey: 'rep-1' };
    const repAfter = { ...observation('shared-2', 'session-shared', '2026-06-01T01:00:00.000Z', 'counterexample'), opportunityKey: 'rep-2' };
    const result = evaluateWith([...pre, repBefore], [...post, repAfter]);

    expect(outsidePhase(result)).toEqual(['shared-1', 'shared-2']);
    expect(result.blockers).toContain('SCD_PHASE_TOO_SHORT');
    expect(result.eligible).toBe(false);
  });

  test('refusing a split id never erases the fault it carried (review F9)', () => {
    const fault = { ...observation('post-fault', 'session-post-x', '2026-06-20T10:00:00.000Z', 'occurrence'), opportunityKey: 'rep-x' };
    // A conflicting earlier copy of the same id: both copies are refused as
    // duplicates, but the fault after the start still shows regression.
    const earlierCopy = { ...fault, observedAt: '2026-05-25T10:00:00.000Z', polarity: 'counterexample' as const };
    const conflicted = evaluateWith(steadyBaseline, [...postObservations, fault, earlierCopy]);
    expect(conflicted.excluded.filter((entry) => entry.id === 'post-fault').map((entry) => entry.reason))
      .toEqual(['DUPLICATE_OBSERVATION_ID', 'DUPLICATE_OBSERVATION_ID']);
    expect(conflicted.blockers).toContain('POST_INTERVENTION_REGRESSION');
    expect(conflicted.eligible).toBe(false);

    // Another athlete's record with the same id has no standing to split it:
    // the fault is admitted as usual and still blocks.
    const otherAthlete = { ...earlierCopy, athleteId: 'athlete-2' };
    const scoped = evaluateWith(steadyBaseline, [...postObservations, fault, otherAthlete]);
    expect(scoped.excluded).not.toContainEqual(expect.objectContaining({ id: 'post-fault', reason: 'DUPLICATE_OBSERVATION_ID' }));
    expect(scoped.blockers).toContain('POST_INTERVENTION_REGRESSION');
  });

  test('a reading filed in the wrong list still reveals a split session or attempt (review F10)', () => {
    const pre = steadyBaseline.filter((reading) => reading.sessionId !== 'session-pre-4' && reading.sessionId !== 'session-pre-5');
    const post = postObservations.slice(0, 3);
    // The session's before-start rep is misfiled in the "after" list.
    const repBefore = { ...observation('shared-1', 'session-shared', '2026-05-31T23:00:00.000Z', 'occurrence'), opportunityKey: 'rep-1' };
    const repAfter = { ...observation('shared-2', 'session-shared', '2026-06-01T01:00:00.000Z', 'counterexample'), opportunityKey: 'rep-2' };
    const misfiledSession = evaluateWith(pre, [...post, repBefore, repAfter]);
    expect(misfiledSession.blockers).toContain('SCD_PHASE_TOO_SHORT');
    expect(misfiledSession.eligible).toBe(false);

    // One untrained-context rep read either side of the start, both readings
    // filed in the "after" list: still no transfer.
    const trainedOnly = postObservations.map((reading) => ({ ...reading, taskContextKey: 'task-mitts' }));
    const shared = { sessionId: 'session-shared', taskContextKey: 'task-sparring', opportunityKey: 'rep-shared' };
    const coachA = { ...observation('shared-a', 'session-shared', '2026-05-31T23:59:00.000Z', 'counterexample'), ...shared };
    const coachB = { ...observation('shared-b', 'session-shared', '2026-06-01T00:01:00.000Z', 'counterexample'), ...shared, observerAccountId: 'coach-b' };
    const misfiledAttempt = evaluateWith(steadyBaseline, [...trainedOnly, coachA, coachB]);
    expect(misfiledAttempt.transfer.distinctTaskContexts).toBe(0);
    expect(misfiledAttempt.blockers).toContain('NO_TRANSFER_EVIDENCE');
  });

  test('a fault after the start shows regression whichever list it came in (review F11)', () => {
    // Misfiled in the baseline list, in a session of its own...
    const ownSession = observation('late-fault', 'session-late', '2026-06-20T10:00:00.000Z', 'occurrence');
    const alone = evaluateWith([...steadyBaseline, ownSession]);
    expect(alone.blockers).toContain('POST_INTERVENTION_REGRESSION');
    expect(alone.eligible).toBe(false);
    // ...or in a baseline session it now splits: never moved into the
    // treatment series, but never hidden from regression either.
    const inBaselineSession = observation('late-fault', 'session-pre-5', '2026-06-20T10:00:00.000Z', 'occurrence');
    const split = evaluateWith([...steadyBaseline, inBaselineSession]);
    expect(split.blockers).toContain('POST_INTERVENTION_REGRESSION');
    expect(split.eligible).toBe(false);
  });

  test('no other record can push a fault after the start out of the regression check (review F12)', () => {
    const fault = { ...observation('post-fault', 'session-post-x', '2026-06-20T10:00:00.000Z', 'occurrence'), opportunityKey: 'rep-x' };
    const sameIdEarlier = { ...fault, observedAt: '2026-06-10T10:00:00.000Z', polarity: 'counterexample' as const };
    const intruders: [string, BehaviourObservation][] = [
      ['another athlete', { ...sameIdEarlier, athleteId: 'athlete-2' }],
      ['another organization', { ...sameIdEarlier, organizationId: 'org-2' }],
      ['another behaviour', { ...sameIdEarlier, behaviourKey: 'other_behaviour' }],
      ['a failed capture', { ...sameIdEarlier, source: { ...sameIdEarlier.source, quality: 'failed' } }],
      ['a conflicting copy of the same id', sameIdEarlier],
      // Same polarity, so no conflict to resolve: only the scope rule stops
      // these from taking the id first.
      ['another athlete, agreeing', { ...sameIdEarlier, polarity: 'occurrence', athleteId: 'athlete-2' }],
      ['a failed capture, agreeing', { ...sameIdEarlier, polarity: 'occurrence', source: { ...sameIdEarlier.source, quality: 'failed' } }],
      ['a revision of a different moment', {
        ...observation('revision-elsewhere', 'session-post-y', '2026-06-10T10:00:00.000Z', 'counterexample'),
        opportunityKey: 'rep-y',
        supersedesObservationId: 'post-fault',
      }],
    ];
    for (const [label, intruder] of intruders) {
      const result = evaluateWith([...steadyBaseline, intruder], [...postObservations, fault]);
      expect([label, result.blockers.includes('POST_INTERVENTION_REGRESSION')]).toEqual([label, true]);
      expect([label, result.eligible]).toEqual([label, false]);
    }
  });

  test('each fault is judged as its own reading, not by whichever copy of its id came first (review F13)', () => {
    const fault = { ...observation('post-fault', 'session-post-x', '2026-06-20T10:00:00.000Z', 'occurrence'), opportunityKey: 'rep-x' };
    // A same-id, same-polarity copy in an untrained context, earlier.
    const untrainedCopy = { ...fault, taskContextKey: 'task-sparring', observedAt: '2026-06-10T10:00:00.000Z' };
    const shadowed = evaluateWith([...steadyBaseline, untrainedCopy], [...postObservations, fault]);
    expect(shadowed.blockers).toContain('POST_INTERVENTION_REGRESSION');

    // A revision that matches a conflicting copy's moment, not the fault's.
    const conflictingCopy = { ...fault, sessionId: 'session-post-y', opportunityKey: 'rep-y', observedAt: '2026-06-10T10:00:00.000Z', polarity: 'counterexample' as const };
    const revisionOfCopy = {
      ...observation('revision-of-copy', 'session-post-y', '2026-06-10T10:00:00.000Z', 'counterexample'),
      opportunityKey: 'rep-y',
      supersedesObservationId: 'post-fault',
    };
    const misaimed = evaluateWith([...steadyBaseline, conflictingCopy], [...postObservations, fault, revisionOfCopy]);
    expect(misaimed.blockers).toContain('POST_INTERVENTION_REGRESSION');

    // A second coach's contrary call is a second reading, not a correction.
    const otherCoach = {
      ...observation('revision-other-coach', 'session-post-x', '2026-06-20T10:00:00.000Z', 'counterexample'),
      opportunityKey: 'rep-x',
      supersedesObservationId: 'post-fault',
      observerAccountId: 'coach-b',
    };
    expect(evaluateWith(steadyBaseline, [...postObservations, fault, otherCoach]).blockers).toContain('POST_INTERVENTION_REGRESSION');

    // Same coach, same time and task, but another session's rep: not this moment.
    const sameTimeOtherRep = {
      ...observation('revision-other-rep', 'session-post-z', '2026-06-20T10:00:00.000Z', 'counterexample'),
      opportunityKey: 'rep-z',
      supersedesObservationId: 'post-fault',
    };
    expect(evaluateWith(steadyBaseline, [...postObservations, fault, sameTimeOtherRep]).blockers).toContain('POST_INTERVENTION_REGRESSION');

    // A perfect same-moment revision, but not this athlete's record, or a
    // failed capture: no standing to clear the fault.
    const sameMoment = {
      ...observation('revision-same-moment', 'session-post-x', '2026-06-20T10:00:00.000Z', 'counterexample'),
      opportunityKey: 'rep-x',
      supersedesObservationId: 'post-fault',
    };
    for (const [label, revision] of [
      ['another athlete', { ...sameMoment, athleteId: 'athlete-2' }],
      ['a failed capture', { ...sameMoment, source: { ...sameMoment.source, quality: 'failed' as const } }],
    ] as const) {
      const result = evaluateWith(steadyBaseline, [...postObservations, fault, revision]);
      expect([label, result.blockers.includes('POST_INTERVENTION_REGRESSION')]).toEqual([label, true]);
    }
  });

  test('a start nobody can place: no comparison is made, and the lesson is refused', () => {
    const result = evaluateWith(steadyBaseline, postObservations, {
      intervention: { ...intervention, startedAt: 'not a date' },
    });
    expect(result.singleCase).toBeNull();
    expect(result.excluded).toContainEqual(expect.objectContaining({ kind: 'intervention', reason: 'INVALID_TIMESTAMP' }));
    expect(result.eligible).toBe(false);
  });
});

describe('ruling C decides the lesson single-case check (OD-2026-12-20-001)', () => {
  const run = (overrides: Partial<Parameters<typeof evaluateValidatedAthleteLesson>[0]> = {}) => evaluateValidatedAthleteLesson({
    organizationId: ORG,
    athleteId: ATHLETE,
    behaviourKey: BEHAVIOUR,
    patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention,
    outcome,
    postObservations,
    policy,
    asOf: AS_OF,
    preObservations: steadyBaseline,
    singleCaseDesignPolicy: scdPolicy,
    dualCriterionRule: cdcRule,
    improvementDirection: 'decrease',
    ...overrides,
  });
  const ruling = (result: ReturnType<typeof run>) => result.singleCase as RulingCAssessment;

  test('both tests agree on an effect: both results kept, and the lesson is eligible', () => {
    const result = run();
    expect(ruling(result).verdict).toBe('effect_supported');
    expect(ruling(result).singleCase.verdict).toBe('effect_supported');
    expect(ruling(result).dualCriterion.verdict).toBe('effect');
    expect(result.blockers).toEqual([]);
    expect(result.eligible).toBe(true);
  });

  test('only Mann-Whitney + NAP passes: no effect is claimed, both results and the split are kept', () => {
    // 1/32 (the dual criterion's p) is above 0.02; 1/252 (the exact test's) is below 0.05.
    const result = run({ dualCriterionRule: { ...cdcRule, alpha: 0.02 } });
    expect(ruling(result).singleCase.verdict).toBe('effect_supported');
    expect(ruling(result).dualCriterion.verdict).toBe('no_effect');
    expect(ruling(result).verdict).toBe('no_effect_detected');
    expect(ruling(result).reasons).toEqual(expect.arrayContaining(['CDC_NO_EFFECT', 'SCD_TESTS_DISAGREE']));
    expect(result.blockers).toContain('SCD_NO_EFFECT_DETECTED');
    expect(result.eligible).toBe(false);
  });

  test('only the dual criterion passes: no effect is claimed, both results and the split are kept', () => {
    const result = run({ singleCaseDesignPolicy: { ...scdPolicy, significanceLevel: 0.001 } });
    expect(ruling(result).singleCase.verdict).toBe('no_effect_detected');
    expect(ruling(result).dualCriterion.verdict).toBe('effect');
    expect(ruling(result).verdict).toBe('no_effect_detected');
    expect(ruling(result).reasons).toContain('SCD_TESTS_DISAGREE');
    expect(result.blockers).toContain('SCD_NO_EFFECT_DETECTED');
    expect(result.eligible).toBe(false);
  });

  test('the dual criterion abstaining (too few points) carries through, with the other result kept', () => {
    const result = run({ dualCriterionRule: { ...cdcRule, baselinePoints: 6 } });
    expect(ruling(result).dualCriterion.verdict).toBe('too_few_points');
    expect(ruling(result).singleCase.verdict).toBe('effect_supported');
    expect(ruling(result).verdict).toBe('insufficient_evidence');
    expect(ruling(result).reasons).toContain('CDC_TOO_FEW_POINTS');
    expect(result.blockers).toContain('SCD_PHASE_TOO_SHORT');
  });

  test('Mann-Whitney + NAP abstaining carries through, with the other result kept', () => {
    const result = run({ singleCaseDesignPolicy: { ...scdPolicy, minimumBaselineObservations: 6 } });
    expect(ruling(result).singleCase.verdict).toBe('insufficient_evidence');
    expect(ruling(result).dualCriterion.verdict).toBe('effect');
    expect(ruling(result).verdict).toBe('insufficient_evidence');
    expect(result.blockers).toContain('SCD_PHASE_TOO_SHORT');
  });

  test('an inconclusive or split result is never reported as a regression (D26)', () => {
    for (const result of [
      run({ dualCriterionRule: { ...cdcRule, baselinePoints: 6 } }),
      run({ dualCriterionRule: { ...cdcRule, alpha: 0.02 } }),
      run({ singleCaseDesignPolicy: { ...scdPolicy, significanceLevel: 0.001 } }),
    ]) {
      expect(result.eligible).toBe(false);
      expect(result.blockers).not.toContain('POST_INTERVENTION_REGRESSION');
    }
  });

  test('a missing dual-criterion rule abstains: the lesson is blocked, not decided by one test', () => {
    const result = run({ dualCriterionRule: undefined });
    expect(result.singleCase).toBeNull();
    expect(result.blockers).toContain('SCD_POLICY_MISSING');
    expect(result.eligible).toBe(false);
  });

  test('a rule that cannot mean anything is refused, not half-applied', () => {
    expect(() => run({ dualCriterionRule: { ...cdcRule, alpha: 0 } })).toThrow(/CDC_RULE_INVALID/);
  });
});

test('how a recorded lesson was delivered changes no verdict: all three words give one result', () => {
  const delivered = (adherence: PatternIntervention['adherence']) => evaluateValidatedAthleteLesson({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention: { ...intervention, adherence }, outcome, preObservations: steadyBaseline, postObservations, policy, asOf: AS_OF,
    singleCaseDesignPolicy: scdPolicy, dualCriterionRule: cdcRule, improvementDirection: 'decrease',
  });
  const planned = delivered('delivered_as_planned');
  expect((planned.singleCase as RulingCAssessment).verdict).toBe('effect_supported');
  expect(delivered('delivered_with_deviations')).toEqual(planned);
  expect(delivered('under_delivered')).toEqual(planned);
});

describe('the same coaches before and after (SHADOW_LESSON_BAR_V2.md section 6, decision d1)', () => {
  const compare = (pre: readonly BehaviourObservation[], post: readonly BehaviourObservation[]) => evaluateValidatedAthleteLesson({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention, outcome, preObservations: pre, postObservations: post, policy, asOf: AS_OF,
    singleCaseDesignPolicy: scdPolicy, dualCriterionRule: cdcRule, improvementDirection: 'decrease',
  });
  type Edit = Partial<BehaviourObservation>;
  const by = (observerAccountId: string | null): Edit => ({ observerAccountId });
  /** The readings with the edit applied to the one at `index`. */
  const edited = (readings: readonly BehaviourObservation[], index: number, edit: Edit) => (
    readings.map((reading, at) => (at === index ? { ...reading, ...edit } : reading))
  );
  /** The same attempt read twice: the second reading, by someone else. */
  const secondReading = (reading: BehaviourObservation, edit: Edit): BehaviourObservation => ({
    ...reading, observationId: `${reading.observationId}-second`, ...edit,
  });
  const seriesBlockers = (pre: readonly BehaviourObservation[], post: readonly BehaviourObservation[]) => (
    compare(pre, post).blockers.filter((code) => code.startsWith('SERIES_OBSERVER'))
  );
  const pair = (readings: readonly BehaviourObservation[]) => edited(readings, 1, by('coach-b'));

  test('one coach throughout, or the same two on both sides, raises nothing', () => {
    expect(seriesBlockers(steadyBaseline, postObservations)).toEqual([]);
    expect(seriesBlockers(pair(steadyBaseline), pair(postObservations))).toEqual([]);
  });

  test('a coach on one side only blocks, whichever side it is', () => {
    expect(seriesBlockers(pair(steadyBaseline), postObservations)).toEqual(['SERIES_OBSERVERS_DIFFER']);
    expect(seriesBlockers(steadyBaseline, pair(postObservations))).toEqual(['SERIES_OBSERVERS_DIFFER']);
    // The same number of coaches is not the same coaches.
    expect(seriesBlockers(pair(steadyBaseline), edited(postObservations, 1, by('coach-c')))).toEqual(['SERIES_OBSERVERS_DIFFER']);
  });

  test('both coaches of one attempt count, whether they agree or not', () => {
    // Coach B only ever codes an attempt coach A coded too. Merged first, a
    // shared attempt keeps coach A's name alone, or drops out when they disagree.
    const doubled = (readings: readonly BehaviourObservation[], polarity: BehaviourObservation['polarity']) => {
      const first = { ...readings[0], opportunityKey: 'rep-1' };
      return [first, ...readings.slice(1), secondReading(first, { observerAccountId: 'coach-b', polarity })];
    };
    for (const polarity of ['occurrence', 'counterexample'] as const) {
      expect(seriesBlockers(doubled(steadyBaseline, polarity), postObservations)).toEqual(['SERIES_OBSERVERS_DIFFER']);
      expect(seriesBlockers(doubled(steadyBaseline, polarity), pair(postObservations))).toEqual([]);
    }
  });

  test('a reading that names no coach blocks, on either side, even beside a coach on the same attempt', () => {
    for (const nobody of [null, '', '  ']) {
      expect(seriesBlockers(edited(steadyBaseline, 1, by(nobody)), postObservations)).toEqual(['SERIES_OBSERVER_UNRECORDED']);
      expect(seriesBlockers(steadyBaseline, edited(postObservations, 1, by(nobody)))).toEqual(['SERIES_OBSERVER_UNRECORDED']);
    }
    const seen = { ...steadyBaseline[0], opportunityKey: 'rep-1' };
    const film = secondReading(seen, { observerAccountId: null, interpretation: 'ai_proposed', source: { type: 'computer_vision', quality: 'high', referenceId: 'film' } });
    expect(seriesBlockers([seen, ...steadyBaseline.slice(1), film], postObservations)).toEqual(['SERIES_OBSERVER_UNRECORDED']);
  });

  test('a film or model reading is no coach, even when it carries an account id', () => {
    const machine: Edit = { interpretation: 'ai_proposed', source: { type: 'computer_vision', quality: 'high', referenceId: 'film' } };
    const read = (readings: readonly BehaviourObservation[]) => readings.map((reading) => ({ ...reading, ...machine }));
    expect(seriesBlockers(read(steadyBaseline), read(postObservations))).toEqual(['SERIES_OBSERVER_UNRECORDED']);
  });

  test('both blockers are raised when both hold, and a side nobody recorded is not the same coaches', () => {
    const nobody = postObservations.map((reading) => ({ ...reading, observerAccountId: null }));
    expect(seriesBlockers(steadyBaseline, nobody)).toEqual(['SERIES_OBSERVER_UNRECORDED', 'SERIES_OBSERVERS_DIFFER']);
    expect(seriesBlockers(steadyBaseline, [])).toEqual(['SERIES_OBSERVERS_DIFFER']);
  });

  test('a coach whose only readings are in neither series is not compared', () => {
    // One session with readings on both sides of the start: D25 leaves it out of both.
    const early = { ...observation('early', 'session-split', '2026-05-31T23:00:00.000Z', 'occurrence'), ...by('coach-b') };
    const late = observation('late', 'session-split', '2026-06-01T01:00:00.000Z', 'counterexample');
    const result = compare([...steadyBaseline, early], [...postObservations, late]);
    expect(result.excluded.map(({ id }) => id).sort()).toEqual(['early', 'late']);
    expect(result.blockers.filter((code) => code.startsWith('SERIES_OBSERVER'))).toEqual([]);
  });

  test('the same coach at the same time of day, with nothing else wrong: the lesson is eligible', () => {
    const result = compare(steadyBaseline, postObservations);
    expect(result.blockers).toEqual([]);
    expect(result.eligible).toBe(true);
  });

  test('the check adds a blocker and changes nothing else', () => {
    const same = compare(steadyBaseline, postObservations);
    const changed = compare(steadyBaseline, pair(postObservations));
    expect(changed).toEqual({ ...same, eligible: false, blockers: ['SERIES_OBSERVERS_DIFFER'] });
  });
});

describe('the same time of day before and after (TIMING-4; SHADOW_LESSON_BAR_V2.md section 6)', () => {
  const compare = (pre: readonly BehaviourObservation[], post: readonly BehaviourObservation[], startedAt = STARTED_AT, asOf = AS_OF) => evaluateValidatedAthleteLesson({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention: { ...intervention, startedAt }, outcome, preObservations: pre, postObservations: post, policy, asOf,
    singleCaseDesignPolicy: scdPolicy, dualCriterionRule: cdcRule, improvementDirection: 'decrease',
  });
  /** The readings at these gym clock times, in turn, each on the day it had. The gym is four hours behind UTC in May and June. */
  const at = (readings: readonly BehaviourObservation[], ...clocks: string[]) => readings.map((reading, index) => {
    const asUtc = Date.parse(`${reading.observedAt.slice(0, 10)}T${clocks[index % clocks.length]}Z`);
    return { ...reading, observedAt: new Date(asUtc + 4 * 3_600_000).toISOString() };
  });
  const before = (...clocks: string[]) => at(steadyBaseline, ...clocks);
  const after = (...clocks: string[]) => at(postObservations, ...clocks);
  const DIFFERS = ['SERIES_TIMING_DIFFERS'];

  test('a 21:00 class is 01:00 UTC the next day, and compares like any other', () => {
    const late = before('21:00:00');
    late.forEach((reading, index) => {
      const nextDay = new Date(Date.parse(`${steadyBaseline[index].observedAt.slice(0, 10)}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      expect(reading.observedAt).toBe(`${nextDay}T01:00:00.000Z`);
    });
    // The last reading, 21:00 on June 30, is after AS_OF (midnight UTC), so this is judged a day later.
    const asOf = '2026-07-02T00:00:00.000Z';
    expect(compare(late, after('21:00:00'), STARTED_AT, asOf)).toMatchObject({ eligible: true, blockers: [] });
    expect(compare(late, after('19:00:00'), STARTED_AT, asOf).blockers).toEqual(DIFFERS);
  });

  test('the same class time on both sides: the lesson is eligible, though one reading is outside the baseline\'s times', () => {
    const result = compare(before('18:00:00', '18:55:00'), after('18:00:00', '18:30:00', '18:59:00'));
    expect(result.blockers).toEqual([]);
    expect(result.eligible).toBe(true);
  });

  // Before: 18:00 to 18:55. The middle one of the five later times is their median.
  test.each([
    ['at the baseline\'s earliest', ['17:50:00', '17:50:00', '18:00:00', '18:40:00', '18:40:00'], []],
    ['a second before it', ['17:50:00', '17:50:00', '17:59:59', '18:40:00', '18:40:00'], DIFFERS],
    ['at the baseline\'s latest', ['18:20:00', '18:20:00', '18:55:00', '18:59:00', '18:59:00'], []],
    ['a second after it', ['18:20:00', '18:20:00', '18:55:01', '18:59:00', '18:59:00'], DIFFERS],
  ])('the later readings\' median, %s', (_label, clocks, blockers) => {
    expect(compare(before('18:00:00', '18:55:00'), after(...clocks)).blockers).toEqual(blockers);
  });

  // Before: 18:00 to 18:55 with a median of 18:30.
  test.each([
    ['at the later readings\' earliest', ['18:30:00', '18:40:00', '18:45:00', '18:50:00', '18:55:00'], []],
    ['a second before it', ['18:30:01', '18:40:00', '18:45:00', '18:50:00', '18:55:00'], DIFFERS],
    ['at the later readings\' latest', ['18:05:00', '18:10:00', '18:15:00', '18:20:00', '18:30:00'], []],
    ['a second after it', ['18:05:00', '18:10:00', '18:15:00', '18:20:00', '18:29:59'], DIFFERS],
  ])('the baseline\'s median, %s', (_label, clocks, blockers) => {
    expect(compare(before('18:00:00', '18:30:00', '18:30:00', '18:55:00'), after(...clocks)).blockers).toEqual(blockers);
  });

  test('an even count\'s median is the mean of the two middle times, not rounded', () => {
    // Ten readings at each of two times a second apart: the median is half a second past the first.
    const pair = before('18:00:00', '18:00:01');
    expect(compare(pair, after('18:00:00')).blockers).toEqual(DIFFERS);
    expect(compare(pair, after('18:00:01')).blockers).toEqual(DIFFERS);
    expect(compare(pair, after('18:00:00', '18:00:01')).blockers).toEqual([]);
  });

  test('the same half of the day is not enough: 12:15 before and 20:00 after differ', () => {
    expect(compare(before('12:15:00'), after('20:00:00')).blockers).toEqual(DIFFERS);
  });

  test('the start of class before and the end of it after differ', () => {
    expect(compare(before('18:00:00', '18:10:00'), after('18:50:00', '18:59:00')).blockers).toEqual(DIFFERS);
  });

  test('a morning and evening mix blocks, even when each median is within the other side\'s times', () => {
    expect(compare(before('09:00:00', '19:00:00'), after('09:30:00', '18:00:00')).blockers).toEqual(DIFFERS);
    // The mix can be after the lesson alone: one reading there is before noon.
    const oneEarly = after('11:55:00', '12:15:00', '12:20:00', '12:30:00', '12:40:00');
    expect(compare(before('12:00:00', '13:00:00'), oneEarly).blockers).toEqual(DIFFERS);
  });

  test('noon belongs to the afternoon', () => {
    const later = after('12:15:00', '12:45:00');
    expect(compare(before('12:00:00', '13:00:00'), later).blockers).toEqual([]);
    expect(compare(before('11:59:59', '13:00:00'), later).blockers).toEqual(DIFFERS);
    expect(compare(before('11:00:00', '11:59:59'), after('11:15:00', '11:45:00')).blockers).toEqual([]);
  });

  test('every reading counts: all of a session\'s, and both of an attempt read twice', () => {
    // Four readings in each session before the lesson. The median of all of them is 18:15; of each session's first, 18:00.
    const spread = before('18:00:00', '18:10:00', '18:20:00', '18:50:00');
    expect(compare(spread, after('18:15:00')).blockers).toEqual([]);
    // After it, each attempt is read again twice, late. Merged to one reading each, they would still match.
    const once = after('18:15:00').map((reading) => ({ ...reading, opportunityKey: `rep-${reading.observationId}` }));
    const again = ['b', 'c'].flatMap((copy) => once.map((reading) => ({
      ...reading, observationId: `${reading.observationId}-${copy}`, observedAt: reading.observedAt.replace('T22:15', 'T22:55'),
    })));
    expect(compare(spread, once).blockers).toEqual([]);
    expect(compare(spread, [...once, ...again]).blockers).toEqual(DIFFERS);
    // The same before it: 20 attempts at 18:15, each read again twice at 18:55.
    const first = before('18:15:00').map((reading) => ({ ...reading, opportunityKey: `rep-${reading.observationId}` }));
    const reread = ['b', 'c'].flatMap((copy) => first.map((reading) => ({
      ...reading, observationId: `${reading.observationId}-${copy}`, observedAt: reading.observedAt.replace('T22:15', 'T22:55'),
    })));
    expect(compare(first, once).blockers).toEqual([]);
    expect(compare([...first, ...reread], once).blockers).toEqual(DIFFERS);
  });

  test('the clock is the gym\'s, not UTC: 18:00 in winter time and 18:00 in summer time are the same time of day', () => {
    // 87 days earlier: the baseline is in February, the lesson on 6 March, and the clocks change on 8 March 2026.
    const DAYS_EARLIER = 87 * 86_400_000;
    const moved = (readings: readonly BehaviourObservation[], utcHour: number) => readings.map((reading) => {
      const day = new Date(Date.parse(reading.observedAt) - DAYS_EARLIER).toISOString().slice(0, 10);
      return { ...reading, observedAt: `${day}T${utcHour}:00:00.000Z` };
    });
    const startedAt = new Date(Date.parse(STARTED_AT) - DAYS_EARLIER).toISOString();
    expect(compare(moved(steadyBaseline, 23), moved(postObservations, 22), startedAt).blockers).toEqual([]);
    // The same hour in UTC is an hour apart at the gym.
    expect(compare(moved(steadyBaseline, 22), moved(postObservations, 22), startedAt).blockers).toEqual(DIFFERS);
  });

  test('a side with no reading cannot be compared, and says so instead of differing', () => {
    for (const result of [compare(steadyBaseline, []), compare([], postObservations)]) {
      expect(result.blockers.filter((code) => code.startsWith('SERIES_TIMING'))).toEqual(['SERIES_TIMING_UNDEFINED']);
    }
  });

  test('a reading left out of both series is not compared', () => {
    // One session with readings on both sides of the start (D25), at another time of day.
    const early = observation('early', 'session-split', '2026-05-31T23:00:00.000Z', 'occurrence');
    const late = observation('late', 'session-split', '2026-06-01T01:00:00.000Z', 'counterexample');
    const result = compare([...steadyBaseline, early], [...postObservations, late]);
    expect(result.excluded.map(({ id }) => id).sort()).toEqual(['early', 'late']);
    expect(result.blockers.filter((code) => code.startsWith('SERIES_TIMING'))).toEqual([]);
  });

  test('the check adds a blocker and leaves the comparison itself alone', () => {
    const same = compare(steadyBaseline, postObservations);
    expect(compare(steadyBaseline, after('07:00:00'))).toMatchObject({ singleCase: same.singleCase, transfer: same.transfer, blockers: DIFFERS });
  });
});

// The whole of Bar v2 in one chain: a stored row, the converter, the engine (#3013, item 8119765726). Made-up readings.
describe('a lesson under the approved v2 bar, read from its stored row', () => {
  const stored = (parameters: unknown): LearningPolicyRow => ({
    policy_id: 'policy-1', policy_kind: 'athlete_lesson', version: 1, parameters: JSON.parse(JSON.stringify(parameters)), citations: [],
    ratified_by_account_id: 'account-owner-1', ratified_by_role: 'organization_admin', ratified_at: '2026-01-01T00:00:00.000Z',
    status: 'active', supersedes_policy_id: null,
  });
  type Input = Parameters<typeof evaluateValidatedAthleteLesson>[0];
  const judge = (change: Partial<Input> = {}) => {
    const conversion = convertLessonBar(lessonBarInForce([stored(APPROVED_LESSON_POLICY_V2)]));
    if (conversion.state !== 'converted') throw new Error(conversion.reasons.join(', '));
    const { lessonPolicy, verdictPolicy, dualCriterionRule } = conversion.policies.behaviourLesson;
    return evaluateValidatedAthleteLesson({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, patternState: 'ESTABLISHED_IN_CONTEXT',
      intervention, outcome, preObservations: steadyBaseline, postObservations, asOf: AS_OF, improvementDirection: 'decrease',
      policy: lessonPolicy, singleCaseDesignPolicy: verdictPolicy, dualCriterionRule,
      ...change,
    });
  };
  const evening = (readings: readonly BehaviourObservation[]) => readings.map((reading) => ({
    ...reading, observedAt: reading.observedAt.replace('T10:', 'T22:'),
  }));

  test('a lesson that meets all of it, timing included, passes', () => {
    expect(judge()).toMatchObject({ eligible: true, blockers: [] });
  });

  test.each<[string, Partial<Input>, string[]]>([
    ['recorded at another time of day after the lesson', { postObservations: evening(postObservations) }, ['SERIES_TIMING_DIFFERS']],
    ['recorded by another coach after it', { postObservations: postObservations.map((reading) => ({ ...reading, observerAccountId: 'coach-b' })) }, ['SERIES_OBSERVERS_DIFFER']],
    ['already improving before it', { preObservations: improvingBaseline }, ['SCD_BASELINE_UNSTABLE']],
    ['four sessions after it', { postObservations: postObservations.slice(1) }, ['SCD_PHASE_TOO_SHORT']],
    ['a partial match', { outcome: { ...outcome, matchState: 'partial' } }, ['OUTCOME_MISS']],
    ['no review', { outcome: null }, ['OUTCOME_NOT_HUMAN_REVIEWED']],
    ['no recorded delivery', { intervention: { ...intervention, adherence: null } as unknown as PatternIntervention }, ['INTERVENTION_DELIVERY_UNRECORDED']],
    ['a pattern that is not established', { patternState: 'CONTINUE_OBSERVING' }, ['PATTERN_NOT_ESTABLISHED']],
    ['shown in the trained setting only', { postObservations: postObservations.map((reading) => ({ ...reading, taskContextKey: 'task-mitts' })) }, ['NO_TRANSFER_EVIDENCE']],
  ])('%s: abstains, and says why', (_label, change, blockers) => {
    const result = judge(change);
    expect(result.eligible).toBe(false);
    expect(result.blockers).toEqual(blockers);
  });

  // The engine takes no missing policy, so here the converter's refusal is the reason.
  test.each<[string, LearningPolicyRow[], string]>([
    ['no bar in force', [], 'NO_RATIFIED_BAR'],
    ['a superseded bar', [{ ...stored(APPROVED_LESSON_POLICY_V2), status: 'superseded' }], 'NO_RATIFIED_BAR'],
    ['a v1 bar on its own', [stored(APPROVED_ATHLETE_LESSON_V1)], 'ENGINE_FIELDS_MISSING'],
  ])('%s: there is nothing to judge a lesson by, and the converter says why', (_label, rows, reason) => {
    const conversion = convertLessonBar(lessonBarInForce(rows));
    expect(conversion.state).toBe('refused');
    expect(conversion.state === 'refused' && conversion.reasons[0]).toContain(reason);
  });
});
