/**
 * The last two rungs: does a reviewed intervention outcome justify calling
 * something a lesson about THIS athlete, and does that lesson justify
 * anything about PPBF methodology?
 *
 * The answer to the second question is always no, automatically. See
 * `assertLessonIsNotMethodology` at the bottom of this file.
 *
 * TRANSFER AND RETENTION ARE THE POINT. An intervention that improves the
 * drill it was trained in has demonstrated that the athlete can do the thing
 * when cued, in the place they were cued, on the day they were cued. That is
 * not a lesson; it is a rep. A lesson requires the improvement to show up
 * somewhere nobody trained it (transfer) and later than the session that
 * produced it (retention). Both are cheap to state and expensive to fake,
 * which is exactly what makes them worth requiring.
 */

import { formatGymClock24 } from '../../../lib/gymTime';
import { deterministicKey } from '../formulas/identity';
import { collapseToEpisodes, episodeKeyOf } from './episodes';
import { admitObservations, scopeFailure } from './evidence';
import type {
  BehaviourObservation,
  InterventionAdherence,
  InterventionMatchState,
  InterventionOutcomeReview,
  LessonExclusion,
  PatternEpistemicState,
  PatternIntervention,
  PatternReasonCode,
  RetentionEvidenceSummary,
  TransferEvidenceSummary,
  ValidatedAthleteLessonEvaluation,
} from './types';
import { buildSessionRateSeries } from './inference/drift';
import type { LessonCalibration } from './lessonCalibration';
import {
  assessRulingC,
  type DualCriterionRule,
  type ImprovementDirection,
  type RulingCAssessment,
  type SingleCaseDesignPolicy,
} from './inference/singleCase';


const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * Why a lesson is blocked: the ladder's shared codes, and those only a lesson
 * raises: four by its two series (the approved bar's
 * `requireSameObserversAndTiming`, W6; docs/current/SHADOW_LESSON_BAR_V2.md
 * section 6), and three once calibration is applied. They are named here, not in
 * types.ts, because the ladder writer hashes all of types.ts into the pattern
 * engine's saved version (knowledgeLadderWriter.ts PATTERN_ENGINE_FINGERPRINTS),
 * and a lesson's blocker does not change how a pattern is judged.
 */
export type LessonReasonCode =
  | PatternReasonCode
  /** The coaches who recorded before the lesson are not exactly those who recorded after it. */
  | 'SERIES_OBSERVERS_DIFFER'
  /** A reading in either series names no coach, so nobody can say it was the same one. */
  | 'SERIES_OBSERVER_UNRECORDED'
  /** The readings before and after the lesson were not made at the same time of day (seriesTimingBlockers). */
  | 'SERIES_TIMING_DIFFERS'
  /** A side has no reading, or a reading has no readable time, so the time of day cannot be compared. */
  | 'SERIES_TIMING_UNDEFINED'
  /** Calibrated coaches' readings of one attempt would count, and one that counts for nothing would change that (lessonCalibration.ts `held`). */
  | 'LESSON_ATTEMPT_HELD'
  /** Verdicts were given, but not for every reading they had to cover: they were worked out from other readings than these. */
  | 'LESSON_READING_WITHOUT_VERDICT'
  /** The behaviour did not get better after the lesson in the setting it was trained in, or nobody can say (improvedWhereTrained). */
  | 'NO_IMPROVEMENT_IN_TRAINED_SETTING';

/** The lesson result, with the lesson-only blockers its shared shape (types.ts) does not name. */
export interface AthleteLessonEvaluation extends Omit<ValidatedAthleteLessonEvaluation, 'blockers'> {
  readonly blockers: readonly LessonReasonCode[];
  /**
   * What the comparison counted, before and after the start; null when nothing was compared. For lessonLabelStep.ts, so
   * it does not repeat the rules above for what counts. Not for the ladder row's `evaluation`, which holds ids and
   * reason codes only (infra/azure/pilot_slice_postgres_knowledge_ladder_migration.sql).
   */
  readonly compared: { readonly before: readonly ComparedReading[]; readonly after: readonly ComparedReading[] } | null;
}

/** One counted attempt (episodes.ts), under the id of the reading that stands for it. No coach, no note, no name. */
export type ComparedReading = Pick<BehaviourObservation, 'observationId' | 'sessionId' | 'observedAt' | 'polarity'>;

/**
 * Whether the athlete got better where the lesson was given, asked before any
 * transfer counts (OD-2026-12-27-006; #3005 comment 8149460254, Q5): of the
 * attempts the two series count, the share that shows the behaviour in the
 * trained setting is better after the lesson than before it. No amount is asked
 * for, because no source gives one. With no such attempt on a side there is
 * nothing to compare, which is no improvement.
 */
function improvedWhereTrained(
  before: readonly BehaviourObservation[],
  after: readonly BehaviourObservation[],
  trainedTaskContextKey: string,
  direction: ImprovementDirection,
): boolean {
  const shareOf = (readings: readonly BehaviourObservation[]): number => {
    const attempts = collapseToEpisodes(readings).episodes.filter((reading) => reading.taskContextKey === trainedTaskContextKey);
    // NaN with none, and NaN is neither less nor more than anything.
    return attempts.filter((reading) => reading.polarity === 'occurrence').length / attempts.length;
  };
  return direction === 'decrease' ? shareOf(after) < shareOf(before) : shareOf(after) > shareOf(before);
}

/** The attempts the comparison counts: the disputed ones are gone. Each is copied field by field, so nothing else goes along. */
function comparedReadings(readings: readonly BehaviourObservation[]): readonly ComparedReading[] {
  return Object.freeze(collapseToEpisodes(readings).episodes.map(({ observationId, sessionId, observedAt, polarity }) => (
    Object.freeze({ observationId, sessionId, observedAt, polarity })
  )));
}

/**
 * A reviewed outcome as the lesson reads it. The match state is null when the
 * coach's review supports none yet (SHADOW_LESSON_BAR_V2.md section 7). Widened
 * here, not in types.ts, for the same reason as LessonReasonCode.
 */
export interface LessonOutcomeReview extends Omit<InterventionOutcomeReview, 'matchState'> {
  readonly matchState: InterventionMatchState | null;
}

/**
 * The intervention ledger's words for a delivery that happened
 * (pilot.intervention_executions.adherence; types.ts InterventionAdherence).
 * Anything else -- "not_delivered", "unknown", absent, or not a ledger word at
 * all -- is not a record that the lesson was given.
 */
const RECORDED_DELIVERY: ReadonlySet<string> = new Set<InterventionAdherence>([
  'delivered_as_planned',
  'delivered_with_deviations',
  'under_delivered',
]);

export interface AthleteLessonPolicy {
  readonly policyVersion: string;
  readonly ratifiedByAccountId: string;
  readonly ratifiedAt: string;

  /** Distinct untrained task contexts that must show improvement. */
  readonly minimumTransferContexts: number;
  /** How long after the intervention retention evidence must fall. */
  readonly retentionWindowDays: number;
  /** Post-window improvement observations required. */
  readonly minimumRetentionObservations: number;

  /**
   * A literal `true`, not a boolean.
   *
   * This is the type system carrying a policy boundary: no ratified policy,
   * however configured, can switch off the human review of an intervention
   * outcome. A caller cannot pass `false` here because `false` is not
   * assignable to `true`, so the guardrail cannot be disabled by
   * configuration -- only by editing this line, which shows up in review.
   */
  readonly requireHumanReviewedOutcome: true;

  /** Outcome states that may support a lesson. `confounded` is rejected. */
  readonly acceptedMatchStates: readonly InterventionOutcomeReview['matchState'][];
}

export function assertAthleteLessonPolicy(policy: AthleteLessonPolicy): void {
  if (!policy || typeof policy !== 'object') {
    throw new TypeError('An athlete lesson policy is required.');
  }
  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    throw new TypeError('Athlete lesson policy requires a policyVersion.');
  }
  if (typeof policy.ratifiedByAccountId !== 'string' || !policy.ratifiedByAccountId.trim()) {
    throw new TypeError(
      'Athlete lesson policy requires ratifiedByAccountId: a validation bar must be attributable to a person.',
    );
  }
  if (typeof policy.ratifiedAt !== 'string' || !Number.isFinite(Date.parse(policy.ratifiedAt))) {
    throw new TypeError('Athlete lesson policy requires a valid ratifiedAt timestamp.');
  }
  if (!Number.isInteger(policy.minimumTransferContexts) || policy.minimumTransferContexts < 1) {
    throw new TypeError(
      'minimumTransferContexts must be at least 1: improvement only where it was trained is not transfer.',
    );
  }
  if (!Number.isFinite(policy.retentionWindowDays) || policy.retentionWindowDays <= 0) {
    throw new TypeError(
      'retentionWindowDays must be positive: improvement measured the same day is not retention.',
    );
  }
  if (!Number.isInteger(policy.minimumRetentionObservations) || policy.minimumRetentionObservations < 1) {
    throw new TypeError('minimumRetentionObservations must be at least 1.');
  }
  if (policy.requireHumanReviewedOutcome !== true) {
    throw new TypeError('requireHumanReviewedOutcome cannot be disabled.');
  }
  if (!Array.isArray(policy.acceptedMatchStates) || policy.acceptedMatchStates.length === 0) {
    throw new TypeError('acceptedMatchStates must list at least one accepted outcome state.');
  }
  if (policy.acceptedMatchStates.includes('confounded')) {
    throw new TypeError(
      "acceptedMatchStates cannot include 'confounded': a confounded outcome states that something "
      + 'else changed at the same time, which is the definition of evidence that cannot validate a lesson.',
    );
  }
  if (policy.acceptedMatchStates.includes('miss')) {
    throw new TypeError("acceptedMatchStates cannot include 'miss': a missed outcome validates nothing.");
  }
}

function observationExclusion(
  entry: { readonly observationId: string; readonly reason: PatternReasonCode },
): LessonExclusion {
  return Object.freeze({ kind: 'observation' as const, id: entry.observationId, reason: entry.reason });
}

/**
 * Whether a fault reading was corrected (ChatGPT review F12, F13): only by a
 * revision naming this reading's id, from the same observer, of the same
 * moment and attempt -- same session, task, opportunity key and time. Nothing
 * else -- another copy of the id, a revision matching some other copy, a
 * second coach's contrary call -- can clear a fault.
 *
 * This is stricter than the store: a revision keeps its moment's time, but
 * takes its session and task context from its own report
 * (behaviourObservations.ts), and the table's guard checks only episode and
 * observer. So a revision filed under a different session or drill clears the
 * fault in admission but not here. That errs on the safe side: the fault still
 * counts as regression.
 */
function correctedBy(fault: BehaviourObservation, readings: readonly BehaviourObservation[]): boolean {
  return readings.some((revision) => (
    revision !== fault
    && revision.observationId !== fault.observationId
    && revision.supersedesObservationId === fault.observationId
    && typeof fault.observerAccountId === 'string'
    && fault.observerAccountId.length > 0
    && revision.observerAccountId === fault.observerAccountId
    && revision.sessionId === fault.sessionId
    && revision.taskContextKey === fault.taskContextKey
    && (revision.opportunityKey ?? null) === (fault.opportunityKey ?? null)
    && Date.parse(revision.observedAt) === Date.parse(fault.observedAt)
  ));
}

/** A reading kept out of the single-case phases (M2): see OBSERVATION_OUTSIDE_PHASE. */
function outsidePhase(reading: BehaviourObservation): LessonExclusion {
  return Object.freeze({ kind: 'observation' as const, id: reading.observationId, reason: 'OBSERVATION_OUTSIDE_PHASE' as const });
}

/**
 * The intervention as it stood at asOf, or null.
 *
 * One that belongs to another organization, athlete or behaviour, or whose
 * start nobody can place, is absent and reported. One that had not started
 * by asOf is absent silently: it did not exist yet, so a later start cannot
 * change an earlier lesson.
 */
function admitIntervention(
  intervention: PatternIntervention | null,
  scope: { readonly organizationId: string; readonly athleteId: string; readonly behaviourKey: string },
  asOfMs: number,
  excluded: LessonExclusion[],
): PatternIntervention | null {
  if (!intervention) return null;
  const startedMs = Date.parse(intervention.startedAt);
  // Checked first, as for observations: a record that did not exist yet is
  // not reported, whatever else is wrong with it.
  if (startedMs > asOfMs) return null;
  let reason: PatternReasonCode | null = null;
  if (intervention.organizationId !== scope.organizationId) reason = 'ORGANIZATION_SCOPE_MISMATCH';
  else if (intervention.athleteId !== scope.athleteId) reason = 'ATHLETE_SCOPE_MISMATCH';
  else if (intervention.behaviourKey !== scope.behaviourKey) reason = 'BEHAVIOUR_KEY_MISMATCH';
  else if (!Number.isFinite(startedMs)) reason = 'INVALID_TIMESTAMP';
  if (reason !== null) {
    excluded.push(Object.freeze({ kind: 'intervention' as const, id: intervention.interventionId, reason }));
    return null;
  }
  return intervention;
}

/**
 * The outcome review as it stood at `reviewedByMs`, or null. Same rule as the
 * intervention: not yet reviewed by then is absent silently; a review time
 * nobody can place, or an outcome of some other intervention than the one
 * being evaluated, is absent and reported. An outcome of the supplied
 * intervention that had not started by asOf goes with it, silently. An
 * outcome with no review time at all is kept -- it is an unreviewed outcome,
 * and says so below.
 *
 * That cutoff is the review's own: a coach may write it after the look (asOf),
 * and no reading made since comes in with it.
 */
function admitOutcome(
  outcome: LessonOutcomeReview | null,
  supplied: PatternIntervention | null,
  intervention: PatternIntervention | null,
  asOfMs: number,
  reviewedByMs: number,
  excluded: LessonExclusion[],
): LessonOutcomeReview | null {
  if (!outcome) return null;
  // First, as for the intervention itself: an outcome of an intervention that
  // had not started by asOf did not exist yet, so nothing else about it --
  // not even an unreadable review time -- is reported.
  if (
    supplied
    && Date.parse(supplied.startedAt) > asOfMs
    && outcome.interventionId === supplied.interventionId
  ) {
    return null;
  }
  if (outcome.reviewedAt) {
    const reviewedMs = Date.parse(outcome.reviewedAt);
    if (!Number.isFinite(reviewedMs)) {
      excluded.push(Object.freeze({ kind: 'outcome' as const, id: outcome.outcomeId, reason: 'INVALID_TIMESTAMP' as const }));
      return null;
    }
    if (reviewedMs > reviewedByMs) return null;
  }
  if (!intervention || outcome.interventionId !== intervention.interventionId) {
    excluded.push(Object.freeze({
      kind: 'outcome' as const,
      id: outcome.outcomeId,
      reason: 'OUTCOME_INTERVENTION_MISMATCH' as const,
    }));
    return null;
  }
  return outcome;
}

/**
 * The same coaches before and after, or the lesson abstains. Read from the
 * readings that make up the two series, BEFORE one attempt's readings are
 * merged, so both coaches of a double-coded attempt count, even where they
 * disagreed. A film or model reading names no coach, whatever id it carries,
 * as in lessonCalibration.ts. A side with no readings has no coaches, so it
 * differs from one that has some.
 *
 * When lessonCalibration.ts's verdicts are applied, the readings are those left
 * in the two series after them, so a coach whose readings do not count is not in
 * the set.
 */
export function seriesObserverBlockers(
  before: readonly BehaviourObservation[],
  after: readonly BehaviourObservation[],
): LessonReasonCode[] {
  const blockers: LessonReasonCode[] = [];
  const named = (reading: BehaviourObservation): boolean => (
    reading.interpretation === 'human_observed'
    && typeof reading.observerAccountId === 'string' && reading.observerAccountId.trim().length > 0
  );
  if (![...before, ...after].every(named)) blockers.push('SERIES_OBSERVER_UNRECORDED');
  const coachesOf = (readings: readonly BehaviourObservation[]) => (
    new Set(readings.filter(named).map((reading) => reading.observerAccountId))
  );
  const coachesBefore = coachesOf(before);
  const coachesAfter = coachesOf(after);
  if (
    [...coachesBefore].some((coach) => !coachesAfter.has(coach))
    || [...coachesAfter].some((coach) => !coachesBefore.has(coach))
  ) {
    blockers.push('SERIES_OBSERVERS_DIFFER');
  }
  return blockers;
}

/** A gym clock time ("HH:MM:SS") as seconds since midnight. */
const clockSeconds = (clock: string): number => clock.split(':').reduce((total, part) => total * 60 + Number(part), 0);

/** Noon at the gym. */
const GYM_NOON = clockSeconds('12:00:00');

/** TIMING-4 rule (b2): each side's median clock time is within the other side's, from the earliest to the latest, both included. */
function mediansWithinEachOther(before: readonly number[], after: readonly number[]): boolean {
  const medianWithin = (of: readonly number[], other: readonly number[]): boolean => {
    const inOrder = [...of].sort((left, right) => left - right);
    // For an even count, the mean of the two middle values, not rounded.
    const median = (inOrder[Math.floor((inOrder.length - 1) / 2)] + inOrder[Math.floor(inOrder.length / 2)]) / 2;
    return median >= Math.min(...other) && median <= Math.max(...other);
  };
  return medianWithin(after, before) && medianWithin(before, after);
}

/**
 * The same time of day before and after, or the lesson abstains (TIMING-4, App
 * Overwatch, #3013 comment 8122053666; docs/current/SHADOW_LESSON_BAR_V2.md
 * section 6). By the gym's clock, to the second, on every reading in the two
 * series: all of them are before noon, or none is; and mediansWithinEachOther.
 */
export function seriesTimingBlockers(
  before: readonly BehaviourObservation[],
  after: readonly BehaviourObservation[],
): LessonReasonCode[] {
  /** Null when there is no reading, or when any one's time cannot be read. */
  const clocksOf = (readings: readonly BehaviourObservation[]): number[] | null => {
    const clocks = readings.flatMap((reading) => formatGymClock24(reading.observedAt, { seconds: true }) ?? []);
    return clocks.length > 0 && clocks.length === readings.length ? clocks.map(clockSeconds) : null;
  };
  const clocksBefore = clocksOf(before);
  const clocksAfter = clocksOf(after);
  if (!clocksBefore || !clocksAfter) return ['SERIES_TIMING_UNDEFINED'];

  const sameHalfOfDay = new Set([...clocksBefore, ...clocksAfter].map((clock) => clock < GYM_NOON)).size === 1;
  return sameHalfOfDay && mediansWithinEachOther(clocksBefore, clocksAfter) ? [] : ['SERIES_TIMING_DIFFERS'];
}

function isImprovement(observation: BehaviourObservation): boolean {
  // Improvement is an actively-recorded counterexample: a coach noting the
  // athlete did the right thing where the pattern predicted they would not.
  // The ABSENCE of occurrences is not improvement -- nobody may have been
  // looking, the athlete may not have been present, and the drill may never
  // have created the opportunity. Silence is not evidence of change.
  return observation.polarity === 'counterexample';
}

export function summarizeTransferEvidence(
  intervention: PatternIntervention,
  postObservations: readonly BehaviourObservation[],
): TransferEvidenceSummary {
  // Only after the intervention began: an improvement elsewhere BEFORE the
  // lesson is the baseline, not its transfer.
  const startedMs = Date.parse(intervention.startedAt);
  const transferred = postObservations.filter(
    (observation) => isImprovement(observation)
      && observation.taskContextKey !== intervention.trainedTaskContextKey
      && Date.parse(observation.observedAt) >= startedMs,
  );
  const constraints = new Set(transferred.map((observation) => observation.taskConstraint));
  const taskContextKeys = [...new Set(transferred.map((observation) => observation.taskContextKey))].sort();

  return Object.freeze({
    count: transferred.length,
    distinctTaskContexts: taskContextKeys.length,
    taskContextKeys: Object.freeze(taskContextKeys),
    spansConstraintTypes:
      constraints.has('controlled') && (constraints.has('live') || constraints.has('constrained_live')),
  });
}

/**
 * Retention is measured from the lesson's END: the approved bar's delayed
 * probe comes "at least 24 hours after the lesson" (report row C1;
 * OD-2026-10-17-027), and a rep while the drill still runs is the drill, not
 * the lesson holding. From its start only when it has no end -- none recorded,
 * or one nobody can place or that comes before the start (the evaluator warns
 * INVALID_TIMESTAMP for those). An end after asOf means it is still running,
 * so retention is not yet testable.
 */
function retentionFromMs(intervention: PatternIntervention): number {
  const startedMs = Date.parse(intervention.startedAt);
  const endedMs = intervention.endedAt ? Date.parse(intervention.endedAt) : Number.NaN;
  return Number.isFinite(endedMs) && endedMs >= startedMs ? endedMs : startedMs;
}

export function summarizeRetentionEvidence(
  intervention: PatternIntervention,
  postObservations: readonly BehaviourObservation[],
  policy: AthleteLessonPolicy,
  asOf: string,
): RetentionEvidenceSummary {
  const fromMs = retentionFromMs(intervention);
  const asOfMs = Date.parse(asOf);
  const windowMs = policy.retentionWindowDays * MILLISECONDS_PER_DAY;

  const retained = postObservations.filter((observation) => {
    if (!isImprovement(observation)) return false;
    const observedMs = Date.parse(observation.observedAt);
    return Number.isFinite(observedMs) && observedMs - fromMs >= windowMs && observedMs <= asOfMs;
  });

  const latestMs = retained
    .map((observation) => Date.parse(observation.observedAt))
    .filter(Number.isFinite)
    .sort((left, right) => left - right)
    .at(-1) ?? null;

  return Object.freeze({
    count: retained.length,
    distinctSessions: new Set(retained.map((observation) => observation.sessionId)).size,
    // Whether enough time has passed to have LOOKED for retention at all --
    // distinct from whether retention was found. Without this a lesson
    // evaluated the afternoon of the intervention would report "no retention
    // evidence" as though retention had been tested and failed.
    windowElapsed:
      Number.isFinite(fromMs) && Number.isFinite(asOfMs) && asOfMs - fromMs >= windowMs,
    latestAt: latestMs == null ? null : new Date(latestMs).toISOString(),
  });
}

export interface EvaluateAthleteLessonInput {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  /** The standing of the pattern this intervention was aimed at. */
  readonly patternState: PatternEpistemicState;
  readonly intervention: PatternIntervention | null;
  readonly outcome: LessonOutcomeReview | null;
  /** Every observation of this behaviour recorded at or after the intervention. */
  readonly postObservations: readonly BehaviourObservation[];
  readonly policy: AthleteLessonPolicy;
  /** Required for the same reason as `EvaluatePatternCandidateInput.asOf`. */
  readonly asOf: string;

  /**
   * Single-case design comparison (ruling C). Required for a lesson to be
   * eligible: supply all four inputs, or the lesson is blocked with
   * SCD_POLICY_MISSING.
   *
   * Counting post-intervention occurrences cannot distinguish an intervention
   * that worked from a kid who was already improving before anyone intervened.
   * These three inputs let the baseline speak for itself.
   */
  readonly preObservations?: readonly BehaviourObservation[];
  readonly singleCaseDesignPolicy?: SingleCaseDesignPolicy;
  /**
   * The conservative dual-criterion rule, injected from the ratified policy
   * (ruling C needs both tests; D2 A: this engine holds no numbers of its
   * own). Supplied with `singleCaseDesignPolicy`; when it is missing the
   * comparison abstains and the lesson is blocked (SCD_POLICY_MISSING).
   */
  readonly dualCriterionRule?: DualCriterionRule;
  /**
   * Which way is better. Required alongside the policy rather than assumed:
   * every behaviour on this ladder happens to be a fault, but encoding that
   * assumption silently is how it survives the first exception.
   */
  readonly improvementDirection?: ImprovementDirection;

  /**
   * Whose readings count (assessLessonCalibration, for this lesson at this
   * asOf). Supply it for any lesson a label may rest on. A VERDICT PER READING,
   * applied here and never by shortening the lists: only a `counting` reading
   * adds to transfer, retention or either series, and every reading can still
   * block. A held attempt blocks the lesson, and so does a reading in the list
   * for the other side of the start, an id used twice, a time nobody can read,
   * or a reading the verdicts should cover and do not. Transfer also counts only once the athlete improved where the lesson
   * was given. Without it every admitted reading counts and none of these rules
   * is asked. The result does not list the readings that did not count, nor say
   * whether this was given: the caller holds the verdicts.
   */
  readonly calibration?: Pick<LessonCalibration, 'verdicts' | 'held'>;
  /**
   * The latest a review may have been written: the night's review point, at or
   * after asOf. The look stays at asOf, and this lets no reading in. Left out,
   * it is asOf.
   */
  readonly reviewedBy?: string;
}

export function evaluateValidatedAthleteLesson(
  input: EvaluateAthleteLessonInput,
): AthleteLessonEvaluation {
  assertAthleteLessonPolicy(input.policy);

  const { policy } = input;
  const { asOf } = input;
  if (typeof asOf !== 'string' || !Number.isFinite(Date.parse(asOf))) {
    throw new TypeError('evaluateValidatedAthleteLesson requires a valid asOf timestamp.');
  }
  const reviewedByMs = Date.parse(input.reviewedBy ?? asOf);
  // Written so that a time nobody can read is refused as well.
  if (!(reviewedByMs >= Date.parse(asOf))) {
    throw new TypeError('evaluateValidatedAthleteLesson requires reviewedBy, when given, to be a valid timestamp no earlier than asOf.');
  }
  const { calibration } = input;
  const counts = (reading: BehaviourObservation): boolean => (
    !calibration || calibration.verdicts.get(reading.observationId) === 'counting'
  );
  const blockers: LessonReasonCode[] = [];
  const warnings: PatternReasonCode[] = [];

  const emptyTransfer: TransferEvidenceSummary = Object.freeze({
    count: 0,
    distinctTaskContexts: 0,
    taskContextKeys: Object.freeze([]),
    spansConstraintTypes: false,
  });
  const emptyRetention: RetentionEvidenceSummary = Object.freeze({
    count: 0,
    distinctSessions: 0,
    windowElapsed: false,
    latestAt: null,
  });

  // A lesson cannot be more certain than the pattern it was drawn from. If
  // the pattern never left abstention, an intervention against it was aimed
  // at something nobody established, and its apparent success is a story
  // about a behaviour we could not confirm the athlete had.
  if (input.patternState !== 'ESTABLISHED_IN_CONTEXT') {
    blockers.push('PATTERN_NOT_ESTABLISHED');
  }

  // Same admission as the candidate ladder: another athlete's records, a
  // dropped duplicate, a failed capture, or anything observed after asOf is
  // not evidence about this athlete's lesson at asOf.
  const scope = {
    organizationId: input.organizationId,
    athleteId: input.athleteId,
    behaviourKey: input.behaviourKey,
  };
  const asOfMs = Date.parse(asOf);
  const interventionExcluded: LessonExclusion[] = [];
  const intervention = admitIntervention(input.intervention, scope, asOfMs, interventionExcluded);

  // The intervention start divides before from after, on BOTH sides (M2,
  // SHADOW algorithm-lane reconciliation 2026-12-20; ChatGPT review A13, F3).
  // Each reading is checked against the start BEFORE admission: before it is
  // baseline, at or after it is treatment, the same boundary transfer uses. A
  // reading on the wrong side for the list it came in is excluded and
  // reported, never moved -- and because it is gone before admission, it can
  // never supersede a reading that is in phase. (A real revision carries the
  // moment's own time, behaviourObservations.ts, so it is always on the same
  // side as the call it revises.) No admitted intervention, or a start nobody
  // can place: no boundary, nothing is filtered, and the lesson is refused
  // elsewhere (NO_INTERVENTION, or the intervention's own exclusion).
  const boundaryMs = intervention ? Date.parse(intervention.startedAt) : Number.NaN;

  // What can speak to the boundary at all (ChatGPT review F9, F10): this
  // athlete's own readings of this behaviour, with a readable time no later
  // than asOf, not a failed capture -- taken from BOTH lists, by timestamp,
  // before any phase rule removes anything. Another athlete's record, or one
  // not made yet, has no standing to change how this one is counted.
  const visible = Number.isFinite(boundaryMs)
    ? [...input.postObservations, ...(input.preObservations ?? [])].filter((reading) => (
      scopeFailure(scope, reading) === null
      && Date.parse(reading.observedAt) <= asOfMs
      && reading.source.quality !== 'failed'
    ))
    : [];
  const afterStart = (reading: BehaviourObservation): boolean => Date.parse(reading.observedAt) >= boundaryMs;
  const bothSides = (keyOf: (reading: BehaviourObservation) => string): Set<string> => {
    const sides = new Map<string, Set<boolean>>();
    for (const reading of visible) {
      const seen = sides.get(keyOf(reading)) ?? new Set<boolean>();
      seen.add(afterStart(reading));
      sides.set(keyOf(reading), seen);
    }
    return new Set([...sides].filter(([, seen]) => seen.size > 1).map(([key]) => key));
  };

  // Two versions of one reading, either side of the start (review F6).
  // Admission refuses a second record with the same id; checked first, the
  // phase rule would quietly drop one version and let the other through. So
  // such an id is refused whole, as a duplicate. Identical copies share one
  // time, never split, and are left to admission as before.
  const splitIds = bothSides((reading) => reading.observationId);
  // One attempt, one phase (review F2, F7, F10): an attempt read either side
  // of the start -- in whichever list each reading came -- opens no gate. It
  // is in neither single-case series and counts for neither transfer nor
  // retention. It can still close one: regression reads it.
  const straddling = bothSides(episodeKeyOf);
  // One session, one phase (D25; review F10): see the single-case block.
  const splitSessions = bothSides((reading) => reading.sessionId);

  const phaseExcluded: LessonExclusion[] = [];
  const droppedFor = new Set<'DUPLICATE_OBSERVATION_ID' | 'INVALID_TIMESTAMP' | 'OBSERVATION_OUTSIDE_PHASE'>();
  const inPhase = (
    readings: readonly BehaviourObservation[],
    belongs: (observedMs: number) => boolean,
  ): readonly BehaviourObservation[] => {
    if (!Number.isFinite(boundaryMs)) return readings;
    return readings.filter((reading) => {
      const observedMs = Date.parse(reading.observedAt);
      // Left to admission: an unreadable time (INVALID_TIMESTAMP) and a
      // reading made after asOf (not reported at all).
      if (!Number.isFinite(observedMs)) droppedFor.add('INVALID_TIMESTAMP');
      if (!Number.isFinite(observedMs) || observedMs > asOfMs) return true;
      if (splitIds.has(reading.observationId)) {
        phaseExcluded.push(Object.freeze({ kind: 'observation' as const, id: reading.observationId, reason: 'DUPLICATE_OBSERVATION_ID' as const }));
        droppedFor.add('DUPLICATE_OBSERVATION_ID');
        return false;
      }
      if (belongs(observedMs)) return true;
      phaseExcluded.push(outsidePhase(reading));
      droppedFor.add('OBSERVATION_OUTSIDE_PHASE');
      return false;
    });
  };

  const postAdmission = admitObservations(scope, inPhase(input.postObservations, (ms) => ms >= boundaryMs), asOf);
  const excluded: LessonExclusion[] = [
    ...postAdmission.excluded.map(observationExclusion),
    ...phaseExcluded.splice(0),
    ...interventionExcluded,
  ];

  // The baseline list, read only when a single-case comparison is asked for
  // (its exclusions are reported with the comparison, below).
  const preAdmission = input.singleCaseDesignPolicy && input.preObservations
    ? admitObservations(scope, inPhase(input.preObservations, (ms) => ms < boundaryMs), asOf)
    : null;

  // Counted per attempt (episodes.ts): two coaches reporting the same rep
  // after the lesson are one piece of transfer or retention, not two.
  const postObservations = collapseToEpisodes(
    postAdmission.admitted.filter((reading) => !straddling.has(episodeKeyOf(reading)) && counts(reading)),
  ).episodes;
  const outcome = admitOutcome(input.outcome, input.intervention, intervention, asOfMs, reviewedByMs, excluded);

  if (!intervention) {
    blockers.push('NO_INTERVENTION');
  } else if (!intervention.decisionId) {
    blockers.push('INTERVENTION_NOT_HUMAN_AUTHORIZED');
  }
  if (intervention?.adherence === 'not_delivered') {
    blockers.push('INTERVENTION_NOT_DELIVERED');
  }
  // Delivery never recorded is not proof the lesson was given (approved bar
  // W6, `requireDeliveryRecorded: true` in learningPolicyApprovedV1.ts). Only
  // the ledger's own words for a delivery count as a record: the ledger's
  // "unknown", a caller that passes no adherence at all, and any value outside
  // the ledger's vocabulary (the type is not enforced at run time) are all
  // unrecorded, never delivered (M3, SHADOW algorithm-lane reconciliation
  // 2026-12-20; ChatGPT review F1). There was a "legacy path" here that let a
  // missing value through; nothing outside tests ever called this evaluator,
  // so closing it changes no live result. "under_delivered" and
  // "delivered_with_deviations" record that something was delivered, not that
  // it went as planned; that distinction is the policy converter's to keep.
  if (
    intervention
    && intervention.adherence !== 'not_delivered'
    && !RECORDED_DELIVERY.has(intervention.adherence as string)
  ) {
    blockers.push('INTERVENTION_DELIVERY_UNRECORDED');
  }

  if (!outcome) {
    blockers.push('OUTCOME_NOT_HUMAN_REVIEWED');
  } else {
    if (!outcome.reviewedByAccountId || !outcome.reviewedAt) {
      blockers.push('OUTCOME_NOT_HUMAN_REVIEWED');
    }
    if (outcome.matchState == null) {
      // No state is not a pass. It blocks by itself, because the coach's own
      // answers, read below, are optional and may not be there to block it.
      blockers.push('OUTCOME_UNRESOLVED');
    } else if (outcome.matchState === 'confounded') {
      blockers.push('OUTCOME_CONFOUNDED');
    } else if (outcome.matchState === 'miss') {
      blockers.push('OUTCOME_MISS');
    } else if (!policy.acceptedMatchStates.includes(outcome.matchState)) {
      blockers.push('OUTCOME_MISS');
    }
    if (outcome.matchState === 'partial') {
      warnings.push('COUNTEREVIDENCE_PRESENT');
    }
    // The coach's own answers (the intervention ledger's), read, not judged.
    // A belief they left open, or a performance they could not call, supports
    // no lesson yet; a belief they found confounded or contradicted, or a
    // performance that stayed put or fell, supports none at all -- the same
    // lines the ledger's own checks draw.
    if (
      outcome.hypothesisResult === 'unresolved'
      || outcome.hypothesisResult === 'insufficient_evidence'
      || outcome.performanceResult === 'unknown'
    ) {
      blockers.push('OUTCOME_UNRESOLVED');
    }
    if (outcome.hypothesisResult === 'confounded') blockers.push('OUTCOME_CONFOUNDED');
    if (
      outcome.hypothesisResult === 'contradicted'
      || outcome.performanceResult === 'declined'
      || outcome.performanceResult === 'unchanged'
    ) {
      blockers.push('OUTCOME_MISS');
    }
  }

  // In neither series: a straddling attempt, or a session under way when the
  // intervention began (D25; see the single-case block).
  const inOneSeries = (reading: BehaviourObservation): boolean => (
    !straddling.has(episodeKeyOf(reading)) && !splitSessions.has(reading.sessionId)
  );
  const improved = !calibration || !intervention || (
    preAdmission !== null && input.improvementDirection !== undefined && improvedWhereTrained(
      preAdmission.admitted.filter((reading) => inOneSeries(reading) && counts(reading)),
      postAdmission.admitted.filter((reading) => inOneSeries(reading) && counts(reading)),
      intervention.trainedTaskContextKey,
      input.improvementDirection,
    )
  );
  if (!improved) blockers.push('NO_IMPROVEMENT_IN_TRAINED_SETTING');
  if (calibration?.held.some((attempt) => !straddling.has(attempt.attemptKey))) blockers.push('LESSON_ATTEMPT_HELD');
  if (calibration) {
    // The verdicts were worked out from both lists, split by time. A reading in
    // the wrong list, an id used twice, or a time nobody can read was seen there
    // and is dropped here, so a verdict may be about another copy, or a reading
    // it revised may have none: nobody can say what counts.
    const before = preAdmission?.admitted ?? [];
    if ([...postAdmission.excluded, ...(preAdmission?.excluded ?? [])].some(({ reason }) => reason === 'DUPLICATE_OBSERVATION_ID')) {
      droppedFor.add('DUPLICATE_OBSERVATION_ID');
    }
    blockers.push(...droppedFor);
    // Every admitted reading from the window's start on has a verdict, so one
    // after the lesson's start without it was not seen when they were worked out,
    // and neither was what it does to its attempt. Before the start only an older
    // attempt has none, and it has none for any of its readings.
    const judged = (reading: BehaviourObservation): boolean => calibration.verdicts.has(reading.observationId);
    const judgedAttempts = new Set([...before, ...postAdmission.admitted].filter(judged).map(episodeKeyOf));
    if (
      postAdmission.admitted.some((reading) => !judged(reading))
      || before.some((reading) => !judged(reading) && judgedAttempts.has(episodeKeyOf(reading)))
    ) {
      blockers.push('LESSON_READING_WITHOUT_VERDICT');
    }
  }

  const transfer = intervention && improved
    ? summarizeTransferEvidence(intervention, postObservations)
    : emptyTransfer;
  const retention = intervention
    ? summarizeRetentionEvidence(intervention, postObservations, policy, asOf)
    : emptyRetention;

  if (intervention) {
    if (transfer.distinctTaskContexts === 0) {
      blockers.push('NO_TRANSFER_EVIDENCE');
    } else if (transfer.distinctTaskContexts < policy.minimumTransferContexts) {
      blockers.push('TRANSFER_CONTEXT_NOT_DISTINCT');
    }

    if (!retention.windowElapsed) {
      // Not yet testable, not yet failed. Distinguishing these is the whole
      // reason windowElapsed exists.
      blockers.push('RETENTION_WINDOW_NOT_ELAPSED');
    } else if (retention.count < policy.minimumRetentionObservations) {
      blockers.push('NO_RETENTION_EVIDENCE');
    }

    // The athlete still doing the thing, after the intervention, in the very
    // context it was trained in. AFTER means after it ended, when it has
    // ended by asOf: a fault on day one, while the fix is still being
    // drilled, is why the drill exists, not a sign it failed. While it runs,
    // from its start.
    const startedAtMs = Date.parse(intervention.startedAt);
    const endedMs = intervention.endedAt ? Date.parse(intervention.endedAt) : Number.NaN;
    // An end nobody can place, or one before the start, is no end: the window
    // stays at the start, and the reviewer is told.
    if (intervention.endedAt && (!Number.isFinite(endedMs) || endedMs < startedAtMs)) {
      warnings.push('INVALID_TIMESTAMP');
    }
    const regressionFromMs = Number.isFinite(endedMs) && endedMs >= startedAtMs && endedMs <= asOfMs
      ? endedMs
      : startedAtMs;
    // Read from every reading, not the counted episodes: a rep one coach saw
    // the fault come back in is regression to be looked at, even when another
    // coach read the same rep the other way (episodes.ts drops that rep from
    // the counts, and nothing in a lesson would otherwise say so).
    // Each of this athlete's own readings after the start, from either list,
    // judged one by one (review F9, F11, F12, F13): no record-keeping -- a
    // split id, a fault filed in the baseline list, another copy of its id --
    // can hide that a fault came back. Only a same-observer revision of that
    // very moment clears it (correctedBy). A revision dated before the start
    // is not in this set, so it clears nothing. Nothing here is moved into
    // the single-case series, and admission itself is unchanged.
    const afterStartReadings = visible.filter(afterStart);
    const regressionReadings = Number.isFinite(boundaryMs)
      ? afterStartReadings.filter((reading) => !correctedBy(reading, afterStartReadings))
      : postAdmission.admitted;
    const regressed = regressionReadings.some(
      (observation) => observation.polarity === 'occurrence'
        && observation.taskContextKey === intervention.trainedTaskContextKey
        && Date.parse(observation.observedAt) >= regressionFromMs,
    );
    if (regressed) {
      blockers.push('POST_INTERVENTION_REGRESSION');
    }
  }

  const lessonKey = deterministicKey('athlete_lesson', {
    organizationId: input.organizationId,
    athleteId: input.athleteId,
    behaviourKey: input.behaviourKey,
    interventionId: intervention?.interventionId ?? null,
    outcomeId: outcome?.outcomeId ?? null,
    policyVersion: policy.policyVersion,
  });

  // ── single-case design (ruling C; required, fails closed) ────────────────
  //
  // Ruling C (OD-2026-12-20-001) and D2 A: a lesson worked only when BOTH
  // tests say effect, so counting alone never makes one eligible. A missing
  // single-case policy, dual-criterion rule or comparison input (baseline
  // readings, improvement direction) abstains and blocks. This can only ever
  // add a blocker, and no p-value clears a human-review or authorization gate.
  let singleCase: RulingCAssessment | null = null;
  let compared: AthleteLessonEvaluation['compared'] = null;
  if (
    !input.singleCaseDesignPolicy
    || !input.dualCriterionRule
    || !input.preObservations
    || !input.improvementDirection
  ) {
    blockers.push('SCD_POLICY_MISSING');
  } else {
    if (preAdmission) {
      excluded.push(...preAdmission.excluded.map(observationExclusion), ...phaseExcluded.splice(0));

      // No boundary, no comparison: singleCase stays null (see inPhase above).
      if (Number.isFinite(boundaryMs)) {
        // Straddling attempts (above) are in neither series, and neither is a
        // session under way when the intervention began (D25: decided by AI
        // on 2026-12-20 under Jason's overnight delegation, awaiting his
        // confirmation; agreed by ChatGPT's review). The series counts one
        // point per session (drift.ts buildSessionRateSeries), so a session
        // with readings on both sides would be a point in each phase. Which
        // sessions are left out is decided by time alone, never by what
        // leaving them out does to the result -- which can go either way.
        // Retention and regression are unchanged by this rule. Transfer is too,
        // except that with `calibration` the check for improvement in the
        // trained setting reads the same two series.
        const oneSide = (readings: readonly BehaviourObservation[]): BehaviourObservation[] => readings.filter((reading) => {
          if (inOneSeries(reading)) return true;
          excluded.push(outsidePhase(reading));
          return false;
        });
        const before = oneSide(preAdmission.admitted).filter(counts);
        const after = oneSide(postAdmission.admitted).filter(counts);
        // Checked on every comparison (without one the lesson is already
        // blocked); the converter refuses a bar that waives it.
        blockers.push(...seriesObserverBlockers(before, after), ...seriesTimingBlockers(before, after));
        compared = Object.freeze({ before: comparedReadings(before), after: comparedReadings(after) });
        const baseline = buildSessionRateSeries(compared.before).map((point) => point.rate);
        const treatment = buildSessionRateSeries(compared.after).map((point) => point.rate);
        // Ruling C (OD-2026-12-20-001): the lesson's single-case result is
        // both tests together, each one's result and reasons kept inside it.
        // An abstention by either carries through to the verdict, and a
        // split is no effect, never a regression: regression above comes
        // only from readings actually observed (D26).
        singleCase = assessRulingC(
          { baseline, treatment, direction: input.improvementDirection },
          input.singleCaseDesignPolicy,
          input.dualCriterionRule,
        );

        if (singleCase.verdict === 'insufficient_evidence') blockers.push('SCD_PHASE_TOO_SHORT');
        if (singleCase.verdict === 'baseline_unstable') blockers.push('SCD_BASELINE_UNSTABLE');
        if (singleCase.verdict === 'no_effect_detected') blockers.push('SCD_NO_EFFECT_DETECTED');
      }
    }
  }

  return Object.freeze({
    lessonKey,
    organizationId: input.organizationId,
    athleteId: input.athleteId,
    behaviourKey: input.behaviourKey,

    eligible: blockers.length === 0,
    blockers: Object.freeze([...new Set(blockers)]),
    warnings: Object.freeze([...new Set(warnings)]),
    excluded: Object.freeze(excluded),

    transfer,
    retention,
    outcomeMatchState: outcome?.matchState ?? null,

    scope: 'athlete_specific' as const,
    // Literal false, always. See assertLessonIsNotMethodology.
    generalizableToMethodology: false as const,
    humanReviewRequired: true as const,

    policyVersion: policy.policyVersion,
    policyRatifiedByAccountId: policy.ratifiedByAccountId,
    evaluatedAt: asOf,
    singleCase,
    compared,
  });
}

/**
 * The last guardrail on the ladder, and the only function here that exists
 * purely to refuse.
 *
 * A validated athlete lesson is one athlete, one behaviour, one reviewed
 * intervention. PPBF methodology is a claim about how to coach ANY athlete.
 * The distance between those is an evidence-weighing judgement across
 * athletes, coaches and time -- the thing `shadow_library`'s human review
 * queue exists to do, with a person holding the pen.
 *
 * This module will never close that gap automatically, so the only honest
 * implementation of "promote a lesson to methodology" is one that throws and
 * names the human path instead. Called by any future caller tempted to wire
 * the two stages together.
 */
export function assertLessonIsNotMethodology(
  lesson: AthleteLessonEvaluation,
): never {
  throw new Error(
    `Validated athlete lesson ${lesson.lessonKey} is scoped to athlete ${lesson.athleteId} and cannot be `
    + 'promoted to PPBF methodology by this module. Generalizing a single-athlete lesson requires a human '
    + 'evidence review across athletes; route it through the SHADOW Library review queue instead.',
  );
}
