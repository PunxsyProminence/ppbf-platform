import { ageInYears } from '@/src/lib/minorAge';
import { nutritionValue } from '@/src/shared/nutritionRecoverySources';

import type { DoseNotChecked } from './athleteDoseCheck';
import type { SleepTargetRow } from './athleteNutritionTargets';

/**
 * The pure translations from what the loader reads to the facts the rules engine takes (lane NUTRI-2, N2-8a part 2a; docs/current/NUTRI2_PLAN.md 2.1, 2.4 and
 * 4.3; App Overwatch's rulings of 2026-12-19). No database, no clock: the loader (N2-8a part 2b) runs the queries and hands the rows here. Each function turns
 * "the query did not succeed" into null (unknown), never into 0 or "none": unknown is never clear.
 */

// -- Doses ----------------------------------------------------------------------------------------------------------------------------------------------------

export type DoseRuleReading = 'unknown' | 'not_applicable';

/**
 * How each reason a dose was NOT checked counts for the dose rule (App Overwatch, 2026-12-19):
 *   not_applicable  the Long Road gives no number to be outside of, so the rule cannot judge it and it does not block "Ready" (shown in words on the dose screen, no alert):
 *                   no_rule_for_row (vitamin D, iron, protein powder), no_pick.
 *   unknown         a dose that SHOULD have been checkable and was not, so it must not read as clear: everything else, including split_not_checked (bicarbonate has a
 *                   Long Road row; the app just does not compare a split dose).
 * An EXHAUSTIVE switch over DoseNotChecked: adding a reason without mapping it here fails the build (the `never` check), and a reason that reaches run time unmapped
 * is read as unknown.
 */
export function doseReasonReading(reason: DoseNotChecked): DoseRuleReading {
  switch (reason) {
    case 'no_rule_for_row':
    case 'no_pick':
      return 'not_applicable';
    case 'check_failed':
    case 'typed_for_earlier_entry':
    case 'no_dose_range_set':
    case 'long_road_unavailable':
    case 'split_not_checked':
    case 'no_recent_weighin':
    case 'per_not_comparable':
    case 'unit_not_comparable':
    case 'bad_amount':
      return 'unknown';
    default: {
      const unmapped: never = reason;
      void unmapped;
      return 'unknown';
    }
  }
}

/** Every reason the dose check can give; kept in step with DoseNotChecked by the exhaustive record below (a missing key does not compile). */
export const DOSE_REASON_READINGS: Readonly<Record<DoseNotChecked, DoseRuleReading>> = {
  check_failed: doseReasonReading('check_failed'),
  typed_for_earlier_entry: doseReasonReading('typed_for_earlier_entry'),
  no_pick: doseReasonReading('no_pick'),
  no_dose_range_set: doseReasonReading('no_dose_range_set'),
  long_road_unavailable: doseReasonReading('long_road_unavailable'),
  no_rule_for_row: doseReasonReading('no_rule_for_row'),
  split_not_checked: doseReasonReading('split_not_checked'),
  no_recent_weighin: doseReasonReading('no_recent_weighin'),
  per_not_comparable: doseReasonReading('per_not_comparable'),
  unit_not_comparable: doseReasonReading('unit_not_comparable'),
  bad_amount: doseReasonReading('bad_amount'),
};

export interface DoseCheckForRule {
  readonly status: 'inside' | 'outside' | 'not_checked' | 'unavailable';
  readonly reason: DoseNotChecked | null;
}

/**
 * The engine's dosesOutsideRange from the checks of the entries in force. null input = the read did not succeed: unknown (null). No entries (a successful read) = 0.
 * Otherwise the number outside; if none is outside and any entry is unknown (unavailable, or not checked for an unknown reason) the answer is unknown (null), never 0.
 * A dose outside its range counts even when another entry is unknown: a real exceedance is never hidden.
 */
export function dosesOutsideRangeFrom(checks: readonly DoseCheckForRule[] | null): number | null {
  if (checks === null) return null;
  let outside = 0;
  let unknown = false;
  for (const check of checks) {
    if (check.status === 'outside') outside += 1;
    else if (check.status === 'unavailable') unknown = true;
    else if (check.status === 'not_checked') {
      if (check.reason === null || doseReasonReading(check.reason) === 'unknown') unknown = true;
    } else if (check.status !== 'inside') unknown = true; // an unexpected status is unknown, not clear
  }
  if (outside > 0) return outside;
  return unknown ? null : 0;
}

// -- Sleep target -----------------------------------------------------------------------------------------------------------------------------------------

/**
 * The lower end of the athlete's sleep target band in hours per 24 h, or null (none set: ask the coach). A coach's band for this athlete wins when it is set (both
 * ends); otherwise the age default of plan 2.4: 13 to 17 and 18 and over use the sourced bands; no date of birth, under 8 and 8 to 12 have none (8 to 12 waits for
 * the owner's Question 2). `override` is the newest sleep-target row, or null; a cleared row (both ends null) is not an override.
 */
export function sleepTargetLowFrom(input: { dob: string | null; override: SleepTargetRow | null; now: Date }): number | null {
  const { override } = input;
  if (override && override.min_hours !== null && override.max_hours !== null) return override.min_hours;
  const age = ageInYears(input.dob, input.now);
  if (age === null || age < 13) return null;
  const key = age >= 18 ? 'SLEEP_ADULT' : 'SLEEP_13_17';
  const value = nutritionValue(key)?.value as { hoursPer24h?: { low: number } } | null | undefined;
  return value?.hoursPer24h?.low ?? null;
}

// -- Body mass ------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * The weekly loss as a POSITIVE percent when weight is falling, from the change the body-mass summary gives (latest weigh-in against the one closest to 7 days
 * earlier; its percent is negative for a loss). null when there is no change (fewer than two weigh-ins in range). A gain is a negative loss, which no rule fires on.
 */
export function weeklyLossPercentFrom(change: { readonly percent: number } | null): number | null {
  if (change === null || !Number.isFinite(change.percent)) return null;
  return -change.percent;
}

// -- Weight-cut plan --------------------------------------------------------------------------------------------------------------------------------------

export interface PlanHeadRow {
  readonly plan_id: string;
  readonly status: string;
  readonly target_weight_kg: number;
  readonly descent_ceiling_pct_week: number;
  readonly minimum_weight_kg: number | null;
  readonly plan_seq: number;
}

export interface PlanFacts {
  readonly planActive: boolean | null;
  readonly planCeilingPercent: number | null;
  readonly planTargetKg: number | null;
  readonly planMinimumKg: number | null;
}

/**
 * The plan facts from the chain HEADS of an athlete's weight-cut plans (the newest row of each chain; the loader selects them). null input = the read did not succeed:
 * everything unknown. No heads, or none with status 'active', is a KNOWN absence of a plan (planActive false, from a query that succeeded). With an active head, the newest by
 * plan_seq supplies the ceiling, target and minimum (the minimum is null when none was entered: unknown for the rule, never a made-up number).
 */
export function planFactsFrom(heads: readonly PlanHeadRow[] | null): PlanFacts {
  if (heads === null) return { planActive: null, planCeilingPercent: null, planTargetKg: null, planMinimumKg: null };
  const active = heads.filter((head) => head.status === 'active').sort((a, b) => b.plan_seq - a.plan_seq)[0];
  if (!active) return { planActive: false, planCeilingPercent: null, planTargetKg: null, planMinimumKg: null };
  return {
    planActive: true,
    planCeilingPercent: active.descent_ceiling_pct_week,
    planTargetKg: active.target_weight_kg,
    planMinimumKg: active.minimum_weight_kg,
  };
}
