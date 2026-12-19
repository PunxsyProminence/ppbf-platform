/**
 * Bands, the sleep warning and the recovery label as pure rules (NUTRI-2 N2-8a, the part that needs no database; docs/current/NUTRI2_PLAN.md
 * sections 2.2, 2.4 and 2.6). PURE: no database, no clock of its own (every function takes `now` or the values), no import but the pinned
 * values and the one age rule. Nothing calls it yet; the rules module's database wrapper (the rest of N2-8a) will.
 *
 * What it keeps from the plan:
 * - A band comes from a coach (an override for one athlete) or from a pinned source value; with neither, the answer is "No sleep target set:
 *   ask the coach" and NO comparison is made. An unknown date of birth never gets a band picked for it (the minor bands differ by age).
 * - The warning compares the 7-day average with the LOWER end of the band only, and only when the coach has set a minimum number of
 *   check-ins (off until set, so a single night never warns).
 * - Unknown is never shown as clear: the label "Ready" needs at least one input on, data for every input that is on, and all inside.
 * - Nothing here names a condition. It says which input is outside which band.
 */

import { ageInYears } from '@/src/lib/minorAge';

import { nutritionValue, type Range } from './nutritionRecoverySources';

export interface SleepBand {
  /** Hours per 24 h. */
  readonly low: number;
  readonly high: number;
  readonly origin: 'coach' | 'default';
  /** A source key ("S4"), or "coach" for a coach-set band. */
  readonly sourceKey: string;
  /** Source keys shown BESIDE the band, never the ones it rests on. */
  readonly shownBeside: readonly string[];
  /** The words an alert uses for where the number came from. */
  readonly basisWords: string;
}

export type AskCoachReason = 'no_date_of_birth' | 'under_8' | 'age_8_to_12_waits_on_question_2';

export type DefaultSleepBand =
  | { readonly status: 'band'; readonly band: SleepBand; readonly gaps: readonly string[] }
  | { readonly status: 'ask_coach'; readonly reason: AskCoachReason; readonly shownBeside: readonly string[] };

export const NO_SLEEP_TARGET_LINE = 'No sleep target set: ask the coach';
/** The adult alert's wording (plan 2.4, D-PK74-4): the number is the Long Road's, for heavy training. */
export const ADULT_SLEEP_BASIS_WORDS = 'Long Road, during heavy training';
/** AASM/SRS covers 18 to 60 only (S3); over 60 the gap is stated, never hidden. */
export const ADULT_SOURCE_COVERS_UP_TO_AGE = 60;

function hoursOf(key: string): Range {
  const hours = nutritionValue(key)?.value?.hoursPer24h;
  if (typeof hours !== 'object' || hours === null) throw new Error(`pinned value ${key} has no hours range`);
  return hours;
}

/**
 * The default sleep band for an athlete by age on the gym's day (plan 2.4). The age comes from the one age rule (gym day, whole years).
 * No band is invented: under 8, 8 to 12 (until the owner answers Question 2) and no date of birth all ask the coach.
 */
export function defaultSleepBand(dob: string | null | undefined, now: Date): DefaultSleepBand {
  const age = ageInYears(dob, now);
  // A date of birth in the future is not a date of birth anyone can use: ask the coach, and say it is the date that is unusable.
  if (age === null || age < 0) return { status: 'ask_coach', reason: 'no_date_of_birth', shownBeside: [] };
  if (age < 8) return { status: 'ask_coach', reason: 'under_8', shownBeside: ['S1', 'S2'] };
  if (age <= 12) return { status: 'ask_coach', reason: 'age_8_to_12_waits_on_question_2', shownBeside: ['S1', 'S4'] };
  if (age <= 17) {
    const value = nutritionValue('SLEEP_13_17');
    const hours = hoursOf('SLEEP_13_17');
    return {
      status: 'band', gaps: [],
      band: { low: hours.low, high: hours.high, origin: 'default', sourceKey: value?.sources.join(', ') ?? '', shownBeside: [], basisWords: 'AASM, endorsed by the AAP, and the Long Road' },
    };
  }
  const value = nutritionValue('SLEEP_ADULT');
  const hours = hoursOf('SLEEP_ADULT');
  return {
    status: 'band',
    gaps: age > ADULT_SOURCE_COVERS_UP_TO_AGE ? ['adult_consensus_covers_18_to_60_only'] : [],
    band: { low: hours.low, high: hours.high, origin: 'default', sourceKey: value?.sources.join(', ') ?? '', shownBeside: [...(value?.shownBeside ?? [])], basisWords: ADULT_SLEEP_BASIS_WORDS },
  };
}

export interface CoachSleepBand {
  readonly min: number;
  readonly max: number;
}

export type ResolvedSleepBand =
  | { readonly status: 'band'; readonly band: SleepBand; readonly gaps: readonly string[] }
  | { readonly status: 'ask_coach'; readonly reason: AskCoachReason; readonly shownBeside: readonly string[]; readonly line: typeof NO_SLEEP_TARGET_LINE };

/**
 * A coach's per-athlete band wins; with none, the age default; with neither, ask the coach. A coach band must be a real range (0 <= min <= max <= 24), so
 * the CALLER maps a cleared sleep target (both hours null in the table) to `null` here; passing null hours inside a band throws, by design.
 */
export function resolveSleepBand(coach: CoachSleepBand | null, dob: string | null | undefined, now: Date): ResolvedSleepBand {
  if (coach !== null) {
    const ok = Number.isFinite(coach.min) && Number.isFinite(coach.max) && coach.min >= 0 && coach.max <= 24 && coach.min <= coach.max;
    if (!ok) throw new RangeError('a coach sleep band must satisfy 0 <= min <= max <= 24');
    return { status: 'band', gaps: [], band: { low: coach.min, high: coach.max, origin: 'coach', sourceKey: 'coach', shownBeside: [], basisWords: 'set by your coach' } };
  }
  const fallback = defaultSleepBand(dob, now);
  if (fallback.status === 'band') return fallback;
  return { ...fallback, line: NO_SLEEP_TARGET_LINE };
}

/** The mean of the finite, non-negative numbers; null when there are none. Values the caller could not read are left out, never counted as zero. */
export function average(values: readonly number[]): number | null {
  const usable = values.filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  if (usable.length === 0) return null;
  return usable.reduce((sum, value) => sum + value, 0) / usable.length;
}

export function countUsable(values: readonly number[]): number {
  return values.filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0).length;
}

export type BandPosition = 'below' | 'inside' | 'above';

/** Inclusive at both ends: a value on the edge is inside. NaN has no position. */
export function positionInBand(value: number, band: { readonly low: number; readonly high: number }): BandPosition | null {
  if (!Number.isFinite(value)) return null;
  if (value < band.low) return 'below';
  if (value > band.high) return 'above';
  return 'inside';
}

export type SleepWarning =
  | { readonly status: 'off' }
  | { readonly status: 'no_band' }
  | { readonly status: 'no_data' }
  | { readonly status: 'not_enough_check_ins'; readonly have: number; readonly need: number }
  | { readonly status: 'inside'; readonly average: number }
  | { readonly status: 'below'; readonly average: number; readonly low: number };

/**
 * The sleep warning (plan 2.4): the average of the window's `sleep_hours` answers below the LOWER end of the band, on at least the coach's minimum
 * number of check-ins. `minCheckIns` null (or not a positive whole number) means the coach has not turned it on: off, so a single night never warns.
 * Above the band is never a warning. Not enough check-ins is never "inside".
 */
export function sleepWarning(input: { hours: readonly number[]; band: { readonly low: number; readonly high: number } | null; minCheckIns: number | null }): SleepWarning {
  const need = input.minCheckIns;
  if (need === null || !Number.isInteger(need) || need < 1) return { status: 'off' };
  if (input.band === null) return { status: 'no_band' };
  const have = countUsable(input.hours);
  const mean = average(input.hours);
  if (mean === null) return { status: 'no_data' };
  if (have < need) return { status: 'not_enough_check_ins', have, need };
  return mean < input.band.low ? { status: 'below', average: mean, low: input.band.low } : { status: 'inside', average: mean };
}

export interface RecoveryInput {
  /** What a coach screen calls it ("Sleep", "Fatigue", ...). */
  readonly name: string;
  /** Turned on for this athlete (an alert rule is enabled and its band is set). */
  readonly on: boolean;
  /** Has the data its rule needs. */
  readonly hasData: boolean;
  /** Outside its band; only meaningful when `on` and `hasData`. */
  readonly outside: boolean;
}

export type RecoveryLabelKind = 'not_set_up' | 'not_enough_data' | 'check_first' | 'ready';

export interface RecoveryLabel {
  readonly kind: RecoveryLabelKind;
  readonly text: string;
  /** The input names the text names: the ones outside for "Check first", the ones with no data for "Not enough data". */
  readonly inputs: readonly string[];
  /** Inputs that are on and have no data, ALWAYS listed, so a known problem never hides an unknown ("Fatigue: no data" beside "Check first: Sleep"). */
  readonly missing: readonly string[];
}

/**
 * The coach-floor label for one athlete on one day (plan 2.2):
 * - "Not set up": no input is turned on.
 * - "Check first: <inputs>": an input that is on and has data is outside its band. A KNOWN outside input is shown even when another input has no data yet,
 *   because it is the one a coach can act on (PROPOSED reading of the plan's list; the plan does not rank the two).
 * - "Not enough data": no input is outside, and an input that is on has no data.
 * - "Ready": at least one input is on, every input that is on has data, and all are inside their bands.
 * Unknown is never shown as clear.
 */
export function recoveryLabel(inputs: readonly RecoveryInput[]): RecoveryLabel {
  const on = inputs.filter((input) => input.on);
  if (on.length === 0) return { kind: 'not_set_up', text: 'Not set up', inputs: [], missing: [] };
  const outside = on.filter((input) => input.hasData && input.outside).map((input) => input.name);
  const missing = on.filter((input) => !input.hasData).map((input) => input.name);
  if (outside.length > 0) return { kind: 'check_first', text: `Check first: ${outside.join(', ')}`, inputs: outside, missing };
  if (missing.length > 0) return { kind: 'not_enough_data', text: 'Not enough data', inputs: missing, missing };
  return { kind: 'ready', text: 'Ready', inputs: [], missing: [] };
}
