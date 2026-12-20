import { isMinor } from '@/src/lib/minorAge';

import { summarizeBodyMass, BODY_MASS_WINDOW_DAYS } from './athleteBodyMass';
import type { DoseAmountBase } from './athleteDoseAmounts';
import { type DoseRangeRow, readDoseRangesInForce } from './athleteDoseRanges';
import { query } from './db';
import {
  type DoseCheck,
  type DoseEntry,
  type DoseRange,
  LONG_ROAD_INSIDE_LINE,
  NO_DOSE_RANGE_SET_LINE,
  NO_RECENT_WEIGHIN_LINE,
  checkAgainstCoachRange,
  checkLongRoadDose,
  matchLongRoadPick,
  normaliseLongRoadPick,
} from './longRoadDoseRule';
import { type LongRoadRules, type LongRoadTableUnavailable, readLongRoadRules } from './longRoadSupplementTable';

/**
 * The dose check (lane NUTRI-2, N2-7 part c2; docs/current/NUTRI2_PLAN.md section 2.5; the owner's "B" ruling of 2026-12-19, OD-2026-12-19-001). It compares the
 * number an athlete typed for a supplement entry with a range and returns WORDS and numbers for the screen. It NEVER refuses, blocks or changes a save:
 * what an out-of-range number does to the save is the owner's Question 1, which is open, and the path built is "warn" (the answer's words, nothing refused).
 * Nothing here writes, alerts or tells a coach: the alert is N2-8a.
 *
 * WHICH RANGE. (1) A range a COACH set for this athlete and this Long Road row, if one is in force: it is compared as set, for an adult (an override) and for
 * a minor (their only range). (2) Otherwise an ADULT is compared with the Long Road range, read at run time from the gym's tracks (longRoadSupplementTable.ts,
 * which fails closed). (3) Otherwise a minor, or an athlete with no date of birth (not an adult), is NOT compared with a Long Road number, ever (LR-160 gives no
 * youth dose): the answer is "No dose range set: ask the coach". The decision itself is the rule module's (checkLongRoadDose, checkAgainstCoachRange).
 *
 * NOT CHECKED, SAID SO. A dose typed for an EARLIER version of an entry (the athlete corrected the entry since; the dose follows it) is not checked against the
 * new words: the entry may now be a different supplement. An entry with no Long Road pick, a pick that matches no numeric Long Road row, a split bicarbonate dose,
 * a per-kg dose with no weigh-in in the 7-day window (BODY_MASS_WINDOW_DAYS), units or per that do not compare, and a Long Road table that could not be read,
 * each say so in words. "Inside" is a comparison, not approval: no tick, green or "OK".
 */

export type DoseReference = 'long_road' | 'coach_range';

export type DoseNotChecked =
  | 'check_failed'
  | 'typed_for_earlier_entry'
  | 'no_pick'
  | 'no_dose_range_set'
  | 'long_road_unavailable'
  | 'no_rule_for_row'
  | 'split_not_checked'
  | 'no_recent_weighin'
  | 'per_not_comparable'
  | 'unit_not_comparable'
  | 'bad_amount';

export interface DoseCheckView {
  status: 'inside' | 'outside' | 'not_checked' | 'unavailable';
  direction: 'below' | 'above' | null;
  reference: DoseReference | null;
  /** Why nothing was compared; null when something was. */
  reason: DoseNotChecked | null;
  range: DoseRange | null;
  /** The number actually compared, in the range's own unit, and the body mass used when a per-kg conversion needed it. */
  compared: { value: number; unit: string; per: string; body_mass_kg: number | null } | null;
  line: string;
}

export interface CheckedDose extends DoseAmountBase {
  check: DoseCheckView;
}

export interface LongRoadReading {
  available: boolean;
  /** Why the Long Road table could not be read; no content. 'check_failed' when the check itself broke. Null when it was read, or when nothing needed it. */
  reason: LongRoadTableUnavailable | 'check_failed' | null;
}

const UNIT_WORDS: Record<string, string> = { g: 'g', mg: 'mg', mmol: 'mmol', g_per_kg: 'g/kg', mg_per_kg: 'mg/kg' };

function rangeWords(range: DoseRange): string {
  const unit = UNIT_WORDS[range.unit] ?? range.unit;
  return `${range.low}–${range.high} ${unit}${range.per === 'day' ? '/day' : ' per dose'}`;
}

const REFERENCE_WORDS: Record<DoseReference, string> = { long_road: 'Long Road range', coach_range: 'range your coach set' };

const NOT_CHECKED_LINES: Record<DoseNotChecked, string> = {
  check_failed: 'The check could not run just now. Your dose is saved. Ask the coach.',
  typed_for_earlier_entry: 'Typed for an earlier version of this entry: enter the dose again to check it.',
  no_pick: 'Not checked: this entry is not matched to a Long Road supplement.',
  no_dose_range_set: NO_DOSE_RANGE_SET_LINE,
  long_road_unavailable: 'Not checked: the Long Road dose table could not be read. Ask the coach.',
  no_rule_for_row: 'Not checked: the Long Road gives no number for this supplement.',
  split_not_checked: 'Not checked: a split dose has no numbers to compare.',
  no_recent_weighin: NO_RECENT_WEIGHIN_LINE,
  per_not_comparable: 'Not checked: the dose and the range are not both per dose or both per day.',
  unit_not_comparable: 'Not checked: the dose and the range are in units that cannot be compared.',
  bad_amount: 'Not checked: the amount is not a usable number.',
};

/** Every reason a dose can be not checked, from the record above (so a reason added to the type and the lines is listed here with no further edit). */
export const DOSE_NOT_CHECKED_REASONS = Object.keys(NOT_CHECKED_LINES) as DoseNotChecked[];

function notChecked(reason: DoseNotChecked): DoseCheckView {
  return { status: 'not_checked', direction: null, reference: null, reason, range: null, compared: null, line: NOT_CHECKED_LINES[reason] };
}

/** A comparison made against `reference`, as words. A check that compared nothing names no reference. */
function viewOf(check: DoseCheck, reference: DoseReference): DoseCheckView {
  if (check.status === 'not_checked') {
    const reason: DoseNotChecked = check.reason === 'minor_no_long_road' ? 'no_dose_range_set' : check.reason;
    return notChecked(reason);
  }
  const compared = { value: check.compared.value, unit: check.compared.unit, per: check.compared.per, body_mass_kg: check.compared.bodyMassKg };
  if (check.status === 'inside') {
    const line = reference === 'long_road' ? LONG_ROAD_INSIDE_LINE : 'Inside the range your coach set. This compares numbers; it is not advice to take it.';
    return { status: 'inside', direction: null, reference, reason: null, range: check.range, compared, line };
  }
  return {
    status: 'outside',
    direction: check.direction,
    reference,
    reason: null,
    range: check.range,
    compared,
    line: `${check.direction === 'below' ? 'Below' : 'Above'} the ${REFERENCE_WORDS[reference]} (${rangeWords(check.range)}). This compares numbers; ask your coach.`,
  };
}

export interface DoseCheckInput {
  readonly dose: Pick<DoseAmountBase, 'amount' | 'unit' | 'per' | 'split' | 'typed_for_use_id'>;
  readonly use: { readonly long_road_pick: string | null; readonly started_on: string | null; readonly ended_on: string | null } | null;
  readonly isAdult: boolean;
  /** The latest weigh-in INSIDE the 7-day window, in kg, or null. */
  readonly bodyMassKg: number | null;
  readonly longRoad: LongRoadRules;
  /** The coach's range in force for this entry's pick, or null. */
  readonly coachRange: DoseRangeRow | null;
}

/** The check for one dose. Pure. The decision is the rule module's; this chooses WHICH range and turns the result into words. */
export function decideDoseCheck(input: DoseCheckInput): DoseCheckView {
  const { dose, use } = input;
  if (dose.typed_for_use_id !== null) return notChecked('typed_for_earlier_entry');
  const pick = use?.long_road_pick?.trim() ?? '';
  if (pick === '') return notChecked('no_pick');
  const entry: DoseEntry = { amount: dose.amount, unit: dose.unit, per: dose.per, split: dose.split, startedOn: use?.started_on ?? null, endedOn: use?.ended_on ?? null };

  const range = input.coachRange;
  if (range && range.range_low !== null && range.range_high !== null && range.unit !== null && range.per !== null) {
    const coach: DoseRange = { low: range.range_low, high: range.range_high, unit: range.unit, per: range.per };
    return viewOf(checkAgainstCoachRange(entry, coach, input.bodyMassKg), 'coach_range');
  }
  if (!input.isAdult) return viewOf(checkLongRoadDose(undefined, entry, null, { isAdult: false }), 'long_road');
  if (!input.longRoad.available) return notChecked('long_road_unavailable');
  const name = matchLongRoadPick(pick, input.longRoad.rules.map((rule) => rule.supplement));
  const rule = name === null ? undefined : input.longRoad.rules.find((candidate) => candidate.supplement === name);
  return viewOf(checkLongRoadDose(rule, entry, input.bodyMassKg, { isAdult: true }), 'long_road');
}

const DAY_MS = 86_400_000;

/**
 * Adds the check to each dose in force for one athlete, and says whether the Long Road table could be read. The caller has already run its route's gate; this
 * reads only content (the Long Road table), the athlete's date of birth, the athlete's own supplement entries' pick and dates, the latest weigh-in and the
 * coach's ranges in force. Nothing is written.
 */
export async function withDoseChecks(
  organizationId: string,
  athleteId: string,
  doses: readonly DoseAmountBase[],
  now: Date = new Date(),
): Promise<{ doses: CheckedDose[]; long_road: LongRoadReading | null }> {
  if (doses.length === 0) return { doses: [], long_road: null };
  const useIds = [...new Set(doses.map((dose) => dose.use_id))];
  const uses = await query<{ use_id: string; long_road_pick: string | null; started_on: string; ended_on: string | null }>(
    `select use_id, long_road_pick, started_on::text as started_on, ended_on::text as ended_on
       from pilot.athlete_supplement_uses
      where organization_id = $1 and athlete_id = $2 and use_id = any($3::text[])`,
    [organizationId, athleteId, useIds],
  );
  const useById = new Map(uses.map((use) => [use.use_id, use]));
  const athlete = await query<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  // An unknown date of birth, or no live athlete row, is NOT an adult (isMinor is true for both).
  const isAdult = athlete[0] ? !isMinor(athlete[0].dob, now) : false;

  const [longRoad, ranges, mass] = await Promise.all([
    readLongRoadRules(organizationId),
    readDoseRangesInForce(organizationId, athleteId),
    summarizeBodyMass(organizationId, athleteId, now),
  ]);
  const rangeByPick = new Map(ranges.map((range) => [normaliseLongRoadPick(range.long_road_pick), range]));
  const latest = mass.latest;
  // Only a weigh-in that is not in the future and not older than the window counts.
  const ageMs = latest ? now.getTime() - Date.parse(latest.observed_at) : null;
  const bodyMassKg = latest && ageMs !== null && ageMs >= 0 && ageMs <= BODY_MASS_WINDOW_DAYS * DAY_MS ? latest.kilograms : null;

  const checked = doses.map((dose): CheckedDose => {
    const use = useById.get(dose.use_id) ?? null;
    const pick = use?.long_road_pick?.trim() ?? '';
    return {
      ...dose,
      check: decideDoseCheck({
        dose,
        use: use && { long_road_pick: use.long_road_pick, started_on: use.started_on, ended_on: use.ended_on },
        isAdult,
        bodyMassKg,
        longRoad,
        coachRange: pick === '' ? null : rangeByPick.get(normaliseLongRoadPick(pick)) ?? null,
      }),
    };
  });
  return { doses: checked, long_road: longRoad.available ? { available: true, reason: null } : { available: false, reason: longRoad.reason } };
}

/**
 * `withDoseChecks` that cannot fail the request. A dose is already SAVED when its check runs, so a failure in the check must never come back as an error: the
 * client would think the save failed and send it again, making a second row. On any failure the saved doses are returned with a check of
 * { status: 'unavailable', reason: 'check_failed' } and the reading says { available: false, reason: 'check_failed' }. The failure is logged server-side with ids
 * only (the error's name, never its message or any number, which may carry content).
 */
export async function withDoseChecksSoft(
  organizationId: string,
  athleteId: string,
  doses: readonly DoseAmountBase[],
  now: Date = new Date(),
): Promise<{ doses: CheckedDose[]; long_road: LongRoadReading | null }> {
  try {
    return await withDoseChecks(organizationId, athleteId, doses, now);
  } catch (error) {
    console.error('dose check failed', { organization_id: organizationId, athlete_id: athleteId, dose_ids: doses.map((dose) => dose.dose_id), error: error instanceof Error ? error.name : 'unknown' });
    return {
      doses: doses.map((dose): CheckedDose => ({ ...dose, check: { ...notChecked('check_failed'), status: 'unavailable' } })),
      long_road: { available: false, reason: 'check_failed' },
    };
  }
}
