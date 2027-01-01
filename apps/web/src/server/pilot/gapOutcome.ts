// SHADOW build item 17: the gap outcome adapter (D8, reconciled 2026-12-22).
//
// Pure and staff-side. No query, no route, no screen, no storage, and nothing a
// family reads. It turns one confirmed gap, the day the rule was evaluated, the
// day its intervention was actually delivered and the readings of the rule's
// target measure into the two phases ruling C would judge, or says why there is
// nothing to judge.
//
// Without a ratified v2 gap-outcome bar the outcome is 'unassessed', never
// failed or regressed (D26): with both phases complete the reason is
// NO_RATIFIED_V2_BAR and rulingC is 'abstains', and no number is supplied here.
// With one (OD-2026-12-23-001; gapOutcomeVerdictPolicy.ts) it is converted for
// THIS gap's rule, measure, direction, scale, baseline variant and phase
// lengths; anything outside the bar's scope or not exactly approved and
// ratified is V2_BAR_REFUSED. Ruling C then runs (judgeGapOutcome converts and
// judges in one step). The outcome says what was claimed: its effect verdict is
// 'improvement_supported'; its no-effect verdict is 'no_improvement_shown',
// which is NOT evidence of failure (D26; at 5 v 5 most real improvements are
// not shown); an abstention stays 'unassessed'. No outcome means failed,
// regressed or worked.
//
// The phases (D8, D25, D26):
//   * points, not weeks: the last 5 readings before delivery and the first 5
//     after it (the counts are the approved lesson bar's, per D2);
//   * no follow-up schedule: readings after those five never change the answer,
//     and nothing here says a change lasted or what caused it;
//   * a reading on the delivery day cannot be placed before or after it, so it
//     is in neither phase (D25);
//   * the readings on the rule's firing side are not baseline (item 8b, variant
//     exclude_trigger: the rule fired because they were low). Readings between
//     the firing and delivery stay in;
//   * one reading per gym day, as the check-in table allows. Two on a day that
//     would be in a phase are never picked between.
//
// LIMITS OF ITEM 8b (research/sim/results/item8b/report_8b.md): exclude_trigger
// is supported for Rule 7 energy on the 1-5 scale only (synthetic data), and the
// v2 bar is ratified for that scope only (OD-2026-12-23-001). No other rule has
// a supported baseline.

import { gymDayIso } from '../../lib/gymTime';
import { judgeGapOutcome, type GapOutcomeThresholds, type RatifiedGapOutcomeVerdictBar } from './gapOutcomeVerdictPolicy';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import type { ImprovementDirection, RulingCAssessment } from './patterns/inference/singleCase';
import { ruleFromDetectedFrom, type SuggestionRule } from './progressionSuggestions';
import { WELLNESS_SCALE_MAX, WELLNESS_SCALE_MIN } from '../../shared/wellnessScales';
import { WELLNESS_RECENT_DAYS } from './wellnessTrend';

/**
 * What a gap outcome says was claimed. 'no_improvement_shown' is not evidence
 * of failure: it is never failed or regressed (D26), only "nothing shown".
 */
export const GAP_OUTCOMES = ['unassessed', 'improvement_supported', 'no_improvement_shown'] as const;
export type GapOutcomeWord = (typeof GAP_OUTCOMES)[number];

/** Ruling C's reasons that also stand at the top level: a split, and why it abstained. */
const RULING_C_TOP_REASONS = [
  'SCD_TESTS_DISAGREE',
  'SCD_PHASE_TOO_SHORT',
  'SCD_BASELINE_UNSTABLE',
  'CDC_TOO_FEW_POINTS',
  'CDC_BASELINE_ALREADY_IMPROVING',
] as const;

export const GAP_OUTCOME_REASONS = [
  'NOT_A_RULE_GAP',
  'EVENT_TRIGGERED',
  'NO_REPEATED_MEASURE',
  'NO_FIXED_DIRECTION',
  'TARGET_MEASURE_NOT_IN_TRIGGER',
  'NO_SUPPORTED_BASELINE_VARIANT',
  'EVALUATION_DAY_UNKNOWN',
  'NOT_DELIVERED',
  'DELIVERY_BEFORE_EVALUATION',
  'UNREADABLE_DATA',
  'DUPLICATE_DAY',
  'STRADDLING_POINT_EXCLUDED',
  'TOO_FEW_BASELINE_POINTS',
  'TOO_FEW_AFTER_POINTS',
  'NO_RATIFIED_V2_BAR',
  'V2_BAR_REFUSED',
  'RULING_C_ABSTAINED',
  ...RULING_C_TOP_REASONS,
] as const;
export type GapOutcomeReason = (typeof GAP_OUTCOME_REASONS)[number];

export interface GapTargetMeasure {
  readonly measure: 'readiness_score' | 'energy';
  readonly better: ImprovementDirection;
  /** How the baseline is chosen, or null when no variant is supported. */
  readonly baseline: {
    /** Item 8b's name for this choice; a verdict bar's scope must name the same. */
    readonly variant: 'exclude_trigger';
    /** Gym days on the rule's firing side, ending on the evaluation day. */
    readonly firingSideDays: number;
    /** The evidence key that shows this measure was among what fired the gap. */
    readonly evidenceKey: string;
  } | null;
}

/**
 * Every rule's target measure and better direction, fixed before any data (D8).
 * A reason instead of a measure means the rule has none.
 * Exhaustive on purpose: a new rule does not compile until it is placed here.
 */
export const GAP_OUTCOME_TARGETS: Readonly<Record<SuggestionRule, GapTargetMeasure | GapOutcomeReason>> = Object.freeze({
  // Declared, but never assessed: item 8b's Rule 1 cells are a counterfactual.
  readiness_falling: Object.freeze({ measure: 'readiness_score', better: 'increase', baseline: null }),
  // A count of days across half a window: no per-reading series is defined.
  training_days_dropping: 'NO_REPEATED_MEASURE',
  assignments_stalled: 'EVENT_TRIGGERED',
  transfer_check_failed: 'EVENT_TRIGGERED',
  competition_loss_unresolved: 'EVENT_TRIGGERED',
  // Weekly load: the rule is a prompt to look, and neither direction is "better".
  load_jumped: 'NO_FIXED_DIRECTION',
  // Rule 7 can fire on energy, soreness or readiness. Energy alone is the target
  // (the one item 8b simulated); a gap that fired without it is not re-aimed.
  load_up_wellness_down: Object.freeze({
    measure: 'energy',
    better: 'increase',
    baseline: Object.freeze({ variant: 'exclude_trigger', firingSideDays: WELLNESS_RECENT_DAYS, evidenceKey: 'energy_recent_avg' }),
  }),
});

export interface GapOutcomeReading {
  /** A gym day (YYYY-MM-DD), or an ISO instant with Z or an offset. */
  readonly observedAt: string;
  /** Check-in energy, 1-5 whole (wellnessScales.ts); null is not answered. */
  readonly value: number | null;
}

export interface GapOutcomeInput {
  readonly gapId: string;
  /** The gap's stored detected_from and detection_data. */
  readonly detectedFrom: string | null;
  readonly detectionData: Readonly<Record<string, unknown>> | null;
  /**
   * E: the gym day (YYYY-MM-DD) the rule was evaluated with the confirmed
   * evidence. The caller passes a stored E (detection_data). Where the evidence
   * is re-derived at confirm time under the lock (#2975), the confirm gym day is
   * that card's exact E. Gaps confirmed before #2975 merges have no exact E:
   * the caller passes null for them. Never the newest reading's day; unknown is
   * null, and nothing is put in its place.
   */
  readonly evaluationDay: string | null;
  /** Gym day the intervention was actually delivered; null if it was not. */
  readonly deliveredDay: string | null;
  /**
   * This athlete's readings of the target measure as the rule reads them (Rule 7:
   * check-in energy), at most one per gym day, any order. An answered reading
   * whose day cannot be read makes the whole gap unreadable.
   */
  readonly readings: readonly GapOutcomeReading[];
}

export interface GapOutcome {
  readonly gapId: string;
  /**
   * 'improvement_supported' only when ruling C ran under a ratified bar and both
   * tests found an improvement; 'no_improvement_shown' when it ran and claimed
   * none (never a failure); otherwise 'unassessed'.
   */
  readonly outcome: GapOutcomeWord;
  readonly reasons: readonly GapOutcomeReason[];
  /**
   * Ruling C's full result when it ran; 'abstains' when both phases are
   * complete but no bar applies; null when there is nothing to judge.
   */
  readonly rulingC: RulingCAssessment | 'abstains' | null;
  /**
   * The thresholds ruling C used, exactly the frozen object judgeGapOutcome
   * returned with the verdict (U5, #2984); null whenever rulingC is not a result.
   */
  readonly thresholds: GapOutcomeThresholds | null;
  readonly measure: GapTargetMeasure['measure'] | null;
  readonly better: ImprovementDirection | null;
  /** The values ruling C would judge, oldest first. Short when incomplete. */
  readonly baseline: readonly number[];
  readonly after: readonly number[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** A real calendar day: 2026-02-30 is not one. */
export function isDay(day: unknown): day is string {
  if (typeof day !== 'string' || !DAY.test(day)) return false;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
}

export function daysBefore(day: string, count: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - count);
  return at.toISOString().slice(0, 10);
}

/** The reading's gym day, or null when it cannot be placed. */
export function gymDayOf(observedAt: string): string | null {
  // A bare date is already a gym day; reading it as UTC midnight would move it back one.
  if (isDay(observedAt)) return observedAt;
  const written = INSTANT.exec(observedAt)?.[1];
  return isDay(written) && Number.isFinite(Date.parse(observedAt)) ? gymDayIso(observedAt) ?? null : null;
}

export function isEnergy(value: number): boolean {
  return Number.isInteger(value) && value >= WELLNESS_SCALE_MIN && value <= WELLNESS_SCALE_MAX;
}

/**
 * `ratifiedBar`: the organization's stored ratification of a gap-outcome
 * verdict bar, or null. It is never trusted as given: it is converted here,
 * against this gap's own scope and the frozen approved sets.
 */
export function assessGapOutcome(
  input: GapOutcomeInput,
  ratifiedBar: RatifiedGapOutcomeVerdictBar | null = null,
): GapOutcome {
  // detected_from comes from the client: an inherited name (toString) is not a rule.
  const rule = ruleFromDetectedFrom(input.detectedFrom);
  const target = rule !== null && Object.hasOwn(GAP_OUTCOME_TARGETS, rule)
    ? GAP_OUTCOME_TARGETS[rule]
    : 'NOT_A_RULE_GAP';
  const declared = typeof target === 'string' ? null : target;
  const result = (
    reasons: GapOutcomeReason[],
    phases: { baseline: number[]; after: number[] } = { baseline: [], after: [] },
    rulingC: GapOutcome['rulingC'] = null,
    outcome: GapOutcome['outcome'] = 'unassessed',
    thresholds: GapOutcome['thresholds'] = null,
  ): GapOutcome => ({
    gapId: input.gapId,
    outcome,
    reasons,
    rulingC,
    thresholds,
    measure: declared?.measure ?? null,
    better: declared?.better ?? null,
    ...phases,
  });

  if (typeof target === 'string') return result([target]);
  if (!target.baseline) return result(['NO_SUPPORTED_BASELINE_VARIANT']);
  const { variant, firingSideDays, evidenceKey } = target.baseline;
  if (typeof input.detectionData?.[evidenceKey] !== 'number') return result(['TARGET_MEASURE_NOT_IN_TRIGGER']);
  const { evaluationDay, deliveredDay } = input;
  if (!isDay(evaluationDay)) return result(['EVALUATION_DAY_UNKNOWN']);
  if (deliveredDay === null) return result(['NOT_DELIVERED']);
  if (!isDay(deliveredDay)) return result(['UNREADABLE_DATA']);
  if (deliveredDay < evaluationDay) return result(['DELIVERY_BEFORE_EVALUATION']);

  // An unanswered reading is not a point. An answered one with no readable day
  // cannot be shown to be outside the phases. Values are checked only once the
  // phases are chosen, so none outside them changes the answer.
  const answered = input.readings.filter((reading) => reading.value != null);
  const dated = answered.flatMap((reading) => {
    const day = gymDayOf(reading.observedAt);
    return day ? [{ day, value: reading.value as number }] : [];
  });
  if (dated.length < answered.length) return result(['UNREADABLE_DATA']);
  dated.sort((a, b) => a.day.localeCompare(b.day));

  const firstFiringDay = daysBefore(evaluationDay, firingSideDays - 1);
  const before = dated
    .filter((r) => r.day < deliveredDay && !(r.day >= firstFiringDay && r.day <= evaluationDay))
    .slice(-APPROVED_ATHLETE_LESSON_V1.baselinePoints);
  const following = dated
    .filter((r) => r.day > deliveredDay)
    .slice(0, APPROVED_ATHLETE_LESSON_V1.afterPoints);
  // A day in a phase with two readings, even one cut off by the five.
  if ([...before, ...following].some((point) => dated.filter((r) => r.day === point.day).length > 1)) {
    return result(['DUPLICATE_DAY']);
  }
  const baseline = before.map((r) => r.value);
  const after = following.map((r) => r.value);
  if (![...baseline, ...after].every(isEnergy)) return result(['UNREADABLE_DATA']);

  const short: GapOutcomeReason[] = [];
  if (baseline.length < APPROVED_ATHLETE_LESSON_V1.baselinePoints) short.push('TOO_FEW_BASELINE_POINTS');
  if (after.length < APPROVED_ATHLETE_LESSON_V1.afterPoints) short.push('TOO_FEW_AFTER_POINTS');
  const straddled: GapOutcomeReason[] = dated.some((r) => r.day === deliveredDay)
    ? ['STRADDLING_POINT_EXCLUDED']
    : [];

  const phases = { baseline, after };
  if (short.length > 0) return result([...short, ...straddled], phases);
  if (!ratifiedBar) return result(['NO_RATIFIED_V2_BAR', ...straddled], phases, 'abstains');

  // Applicability: this gap, described as the bar's scope describes one.
  const judged = judgeGapOutcome(ratifiedBar, {
    use: 'gap_outcome',
    rule: rule as string,
    measure: target.measure,
    better: target.better,
    scale: { minimum: WELLNESS_SCALE_MIN, maximum: WELLNESS_SCALE_MAX, wholeNumbers: true },
    baselineVariant: variant,
    baselinePoints: APPROVED_ATHLETE_LESSON_V1.baselinePoints,
    afterPoints: APPROVED_ATHLETE_LESSON_V1.afterPoints,
  }, baseline, after);
  if (judged.state === 'refused') return result(['V2_BAR_REFUSED', ...straddled], phases, 'abstains');
  const { assessment, thresholds } = judged;
  const surfaced = RULING_C_TOP_REASONS.filter((reason) => assessment.reasons.includes(reason));
  if (assessment.verdict === 'effect_supported') {
    return result(straddled, phases, assessment, 'improvement_supported', thresholds);
  }
  if (assessment.verdict === 'no_effect_detected') {
    return result([...surfaced, ...straddled], phases, assessment, 'no_improvement_shown', thresholds);
  }
  return result(['RULING_C_ABSTAINED', ...surfaced, ...straddled], phases, assessment, 'unassessed', thresholds);
}
