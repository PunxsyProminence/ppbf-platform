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

// -- Open supplement entries -----------------------------------------------------------------------------------------------------------------------------------

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether a supplement entry counts for the dose rule (App Overwatch, 2026-12-19): 'open' when it started on or before the gym's TODAY and has no end date or ended on or after
 * the window's FIRST day; 'excluded' when it ended before the window or starts in the future; 'unknown' when the entry or a date cannot be read (never excluded: an
 * unreadable entry is not a finished one). Dates are YYYY-MM-DD gym days, compared as text.
 */
export function entryWindowState(
  entry: { readonly started_on: string | null; readonly ended_on: string | null } | undefined,
  window: { readonly first: string; readonly today: string },
): 'open' | 'excluded' | 'unknown' {
  if (!entry || entry.started_on === null || !ISO_DAY.test(entry.started_on)) return 'unknown';
  if (entry.ended_on !== null && !ISO_DAY.test(entry.ended_on)) return 'unknown';
  if (entry.started_on > window.today) return 'excluded';
  if (entry.ended_on !== null && entry.ended_on < window.first) return 'excluded';
  return 'open';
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
 * The weekly loss as a POSITIVE percent when weight is falling, computed from the UNROUNDED weigh-ins of the change the body-mass summary gives (latest against the one
 * closest to 7 days earlier): (prior - later) / prior * 100. The summary's own `percent` is rounded to 0.1, which would read a real 1.04% as 1.0 and let a loss up to 0.05
 * points over a limit read inside; the 5% flag uses the unrounded ratio for the same reason (athleteBodyMass.ts). null when there is no change (fewer than two weigh-ins in
 * range) or a weigh-in is not a usable number. A gain is a negative loss, which no rule fires on.
 */
export function weeklyLossPercentFrom(change: { readonly prior_kilograms: number; readonly later_kilograms: number } | null): number | null {
  if (change === null) return null;
  const { prior_kilograms: prior, later_kilograms: later } = change;
  if (!Number.isFinite(prior) || !Number.isFinite(later) || prior <= 0) return null;
  return ((prior - later) / prior) * 100;
}

// -- Weight-cut plan --------------------------------------------------------------------------------------------------------------------------------------

export interface PlanFacts {
  readonly planActive: boolean | null;
  readonly planCeilingPercent: number | null;
  readonly planTargetKg: number | null;
  readonly planMinimumKg: number | null;
}

/**
 * The plan facts while there is no plan module: ALL UNKNOWN. Nothing reads the weight-cut plans table until N2-9a's module, which owns the chain-head logic (one reader
 * per table, no second copy to drift; App Overwatch, 2026-12-19). Until then every plan rule reads "not enough data", never clear. CARRY-FORWARD for N2-9a: switch the
 * loader to that module's reader, which returns the facts (planActive false for a known absence, from a query that succeeded).
 */
export const PLAN_FACTS_UNKNOWN: PlanFacts = { planActive: null, planCeilingPercent: null, planTargetKg: null, planMinimumKg: null };
