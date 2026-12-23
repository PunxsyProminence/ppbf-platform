// SHADOW build item 17: the gap outcome adapter (D8, reconciled 2026-12-22).
//
// Pure and staff-side. No query, no route, no screen, no storage, and nothing a
// family reads. It turns one confirmed gap, the day its intervention was
// actually delivered and the readings of the rule's target measure into the two
// phases ruling C would judge, or says why there is nothing to judge.
//
// It never reports failed or regressed (D26). Today it has two answers:
//   * 'unassessed' -- with the reason;
//   * 'abstains'   -- both phases are complete, but no v2 bar exists (D2:
//     minimumNonoverlap and maximumBaselineTrend have no ratified value), so
//     ruling C is not run. No number is supplied here in its place.
//
// The phases (D8, D25, D26):
//   * points, not weeks: the last 5 readings before delivery and the first 5
//     after it (the counts are the approved lesson bar's, per D2);
//   * no follow-up schedule: readings after those five are never read, and
//     nothing here says a change lasted or what caused it;
//   * a reading on the delivery day cannot be placed before or after it, so it
//     is in neither phase (D25);
//   * the readings on the rule's firing side are not baseline (item 8b,
//     research/sim/results/item8b/report_8b.md, variant exclude_trigger: the
//     rule fired because they were low). Readings between the firing and
//     delivery stay in.

import { gymDayIso } from '../../lib/gymTime';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import { PERFORMANCE_WINDOW_DAYS_DEFAULT } from './performanceAnalytics';
import { ruleFromDetectedFrom, type SuggestionRule } from './progressionSuggestions';
import { WELLNESS_RECENT_DAYS } from './wellnessTrend';

export type GapOutcomeReason =
  | 'NOT_A_RULE_GAP'
  | 'EVENT_TRIGGERED'
  | 'NO_REPEATED_MEASURE'
  | 'NO_FIXED_DIRECTION'
  | 'TARGET_MEASURE_NOT_IN_TRIGGER'
  | 'NOT_DELIVERED'
  | 'DELIVERY_BEFORE_SUGGESTION'
  | 'UNREADABLE_DATA'
  | 'STRADDLING_POINT_EXCLUDED'
  | 'TOO_FEW_BASELINE_POINTS'
  | 'TOO_FEW_AFTER_POINTS'
  | 'NO_RATIFIED_V2_BAR';

export interface GapTargetMeasure {
  readonly measure: 'readiness_score' | 'energy';
  readonly better: ImprovementDirection;
  /** Gym days on the rule's firing side, ending on the day it fired. */
  readonly firingSideDays: number;
  /** The evidence key that shows this measure was among what fired the gap. */
  readonly evidenceKey: string;
}

/**
 * Every rule's target measure and better direction, fixed before any data (D8).
 * A reason instead of a measure means gaps from that rule are never assessed.
 * Exhaustive on purpose: a new rule does not compile until it is placed here.
 */
export const GAP_OUTCOME_TARGETS: Readonly<Record<SuggestionRule, GapTargetMeasure | GapOutcomeReason>> = Object.freeze({
  // Rule 1 compares the two halves of its window; the newer half fired it.
  readiness_falling: Object.freeze({
    measure: 'readiness_score',
    better: 'increase',
    firingSideDays: PERFORMANCE_WINDOW_DAYS_DEFAULT - Math.floor(PERFORMANCE_WINDOW_DAYS_DEFAULT / 2),
    evidenceKey: 'readiness_late_avg',
  }),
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
    firingSideDays: WELLNESS_RECENT_DAYS,
    evidenceKey: 'energy_recent_avg',
  }),
});

export interface GapOutcomeReading {
  /** ISO instant (or date) the reading was taken. */
  readonly observedAt: string;
  readonly value: number;
}

export interface GapOutcomeInput {
  readonly gapId: string;
  /** The gap's stored detected_from and detection_data. */
  readonly detectedFrom: string | null;
  readonly detectionData: Readonly<Record<string, unknown>> | null;
  /** Gym day (YYYY-MM-DD) the rule fired: the day the suggestion was confirmed. */
  readonly suggestedDay: string;
  /** Gym day the intervention was actually delivered; null if it was not. */
  readonly deliveredDay: string | null;
  /** Readings of this athlete's target measure (GAP_OUTCOME_TARGETS), any order. */
  readonly readings: readonly GapOutcomeReading[];
}

export interface GapOutcome {
  readonly gapId: string;
  readonly outcome: 'unassessed' | 'abstains';
  readonly reasons: readonly GapOutcomeReason[];
  readonly measure: GapTargetMeasure['measure'] | null;
  readonly better: ImprovementDirection | null;
  /** The values ruling C would judge, oldest first. Short when unassessed. */
  readonly baseline: readonly number[];
  readonly after: readonly number[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function isDay(day: string): boolean {
  const at = new Date(`${day}T00:00:00Z`);
  return DAY.test(day) && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
}

function daysBefore(day: string, count: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - count);
  return at.toISOString().slice(0, 10);
}

export function assessGapOutcome(input: GapOutcomeInput): GapOutcome {
  const rule = ruleFromDetectedFrom(input.detectedFrom);
  const target = rule === null ? 'NOT_A_RULE_GAP' : GAP_OUTCOME_TARGETS[rule];
  const unassessed = (reason: GapOutcomeReason): GapOutcome => ({
    gapId: input.gapId,
    outcome: 'unassessed',
    reasons: [reason],
    measure: typeof target === 'string' ? null : target.measure,
    better: typeof target === 'string' ? null : target.better,
    baseline: [],
    after: [],
  });

  if (typeof target === 'string') return unassessed(target);
  if (typeof input.detectionData?.[target.evidenceKey] !== 'number') return unassessed('TARGET_MEASURE_NOT_IN_TRIGGER');
  const { suggestedDay, deliveredDay } = input;
  if (deliveredDay === null) return unassessed('NOT_DELIVERED');
  if (!isDay(suggestedDay) || !isDay(deliveredDay)) return unassessed('UNREADABLE_DATA');
  if (deliveredDay < suggestedDay) return unassessed('DELIVERY_BEFORE_SUGGESTION');

  const dated = input.readings.map((reading) => ({
    at: Date.parse(reading.observedAt),
    // A bare date is already a gym day; reading it as UTC midnight would move it back one.
    day: DAY.test(reading.observedAt) ? reading.observedAt : gymDayIso(reading.observedAt),
    value: reading.value,
  }));
  if (dated.some((r) => !Number.isFinite(r.at) || !r.day || !Number.isFinite(r.value))) {
    return unassessed('UNREADABLE_DATA');
  }
  // Stable: readings at one instant keep the caller's order, never their values'.
  dated.sort((a, b) => a.at - b.at);

  const firstFiringDay = daysBefore(suggestedDay, target.firingSideDays - 1);
  const baseline = dated
    .filter((r) => r.day! < deliveredDay && !(r.day! >= firstFiringDay && r.day! <= suggestedDay))
    .slice(-APPROVED_ATHLETE_LESSON_V1.baselinePoints)
    .map((r) => r.value);
  const after = dated
    .filter((r) => r.day! > deliveredDay)
    .slice(0, APPROVED_ATHLETE_LESSON_V1.afterPoints)
    .map((r) => r.value);

  const short: GapOutcomeReason[] = [];
  if (baseline.length < APPROVED_ATHLETE_LESSON_V1.baselinePoints) short.push('TOO_FEW_BASELINE_POINTS');
  if (after.length < APPROVED_ATHLETE_LESSON_V1.afterPoints) short.push('TOO_FEW_AFTER_POINTS');
  const straddled: GapOutcomeReason[] = dated.some((r) => r.day === deliveredDay)
    ? ['STRADDLING_POINT_EXCLUDED']
    : [];

  return {
    gapId: input.gapId,
    outcome: short.length > 0 ? 'unassessed' : 'abstains',
    reasons: [...(short.length > 0 ? short : (['NO_RATIFIED_V2_BAR'] as const)), ...straddled],
    measure: target.measure,
    better: target.better,
    baseline,
    after,
  };
}
