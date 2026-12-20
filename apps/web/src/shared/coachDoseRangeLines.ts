// The words of the COACH's "Dose ranges" section for the selected athlete (NUTRI-2 N2-11a, lane S4c; docs/current/NUTRI2_PLAN.md 2.5, App Overwatch 2026-12-19: one 'Long Road dose (adult reference)' label for every
// athlete on the coach setter). PROPOSED for Jason's staging look; one file of its own. Nothing here proposes, caps or compares a number: a range is exactly what a coach typed, and a refusal is the SERVER's own words.

import { nutritionValue } from './nutritionRecoverySources';

export const coachDoseRangesTitle = (name: string): string => `Dose ranges: ${name}`;

export const DOSE_RANGE_HEADING = 'Dose ranges the athlete is checked against';
export const NO_DOSE_RANGES = 'No dose range set';
export const SET_DOSE_RANGE_LABEL = 'Set a dose range';
export const CHANGE_DOSE_RANGE_LABEL = 'Change';
export const CLEAR_DOSE_RANGE_LABEL = 'Clear range';
export const SAVE_DOSE_RANGE_LABEL = 'Save range';
export const CONFIRM_CLEAR_DOSE_RANGE_LABEL = 'Clear this range';
export const DOSE_RANGE_CANCEL_LABEL = 'Cancel';
export const DOSE_RANGE_SAVING_LABEL = 'Saving…';
export const DOSE_RANGE_SAVED_LINE = 'Saved.';
export const DOSE_RANGE_SAVE_FAILED_LINE = 'Couldn\'t save. Try again.';
export const DOSE_RANGE_HISTORY_LABEL = 'History';
export const DOSE_RANGE_HIDE_HISTORY_LABEL = 'Hide history';
export const DOSE_RANGE_CLEARED_WORD = 'Cleared';

export const DOSE_RANGE_PICK_LABEL = 'Supplement (Long Road list)';
export const DOSE_RANGE_PICK_PLACEHOLDER = 'Choose a supplement';
export const DOSE_RANGE_LOW_LABEL = 'Lowest dose';
export const DOSE_RANGE_HIGH_LABEL = 'Highest dose';
export const DOSE_RANGE_UNIT_LABEL = 'Unit';
export const DOSE_RANGE_PER_LABEL = 'Per';
export const DOSE_RANGE_REASON_LABEL = 'Reason (required)';

/** The Long Road row's own dosing, shown beside the setter for every athlete the same way (NUTRI2_PLAN 2.5: "The setter shows the Long Road number ("adult reference")"). */
export const DOSE_RANGE_ADULT_REFERENCE_LINE = 'Long Road dose (adult reference). Source: LR-160';

/** Caffeine only (NUTRI2_PLAN 2.5, S27: Australian Institute of Sport, paraphrased). */
// The numbers come from the PINNED values (CAFFEINE_ADULT_REF, CAFFEINE_YOUTH_REF in nutritionRecoverySources.ts), the same ones the athlete side builds its lines from, so the two screens can never say different numbers;
// null when a pinned value is missing (nothing is made up).
export function doseRangeAisAdultLine(): string | null {
  const value = nutritionValue('CAFFEINE_ADULT_REF')?.value as { mgAtOneTimeAtMost?: number; mgPerDayAllSourcesAtMost?: number } | undefined;
  if (typeof value?.mgPerDayAllSourcesAtMost !== 'number' || typeof value.mgAtOneTimeAtMost !== 'number') return null;
  return `Australian Institute of Sport, adults: no more than ${value.mgPerDayAllSourcesAtMost} mg a day from all sources and no more than ${value.mgAtOneTimeAtMost} mg at any one time.`;
}
export function doseRangeAisYouthLine(): string | null {
  const value = nutritionValue('CAFFEINE_YOUTH_REF')?.value as { mgPerKgDayBelow?: number } | undefined;
  return typeof value?.mgPerKgDayBelow === 'number' ? `Australian Institute of Sport, under 18s: advised to keep caffeine below ${value.mgPerKgDayBelow} mg/kg a day.` : null;
}

export const DOSE_RANGE_NAMES_UNAVAILABLE = 'The Long Road list could not be read, so a dose range cannot be set right now. Try again in a minute.';
export const DOSE_RANGE_READ_FAILED = 'This could not be loaded. That is not a statement that nothing is recorded -- try again in a minute.';
export const DOSE_RANGE_NO_ACCESS = 'You don’t have access to this athlete’s records. They are shown to the coaches and organization admins of the athlete’s own gym.';

export const DOSE_RANGE_UNIT_WORDS: Record<string, string> = { g: 'g', mg: 'mg', mmol: 'mmol', g_per_kg: 'g/kg', mg_per_kg: 'mg/kg' };
export const DOSE_RANGE_PER_WORDS: Record<string, string> = { dose: 'per dose', day: 'a day' };

/** A stored range as stored (numbers as the route returns them, nothing rounded or converted). */
export const doseRangeWords = (low: number, high: number, unit: string, per: string): string => `${low}–${high} ${DOSE_RANGE_UNIT_WORDS[unit] ?? unit} ${DOSE_RANGE_PER_WORDS[per] ?? per}`;
/** Picking a supplement that already has a range in force: the form opens blank, so say what is there and that Save replaces it (lane A/B nit on #2899; PROPOSED). */
export const doseRangeExistingLine = (current: string): string => `A range is already set for this supplement: ${current}. Save replaces it.`;
export const doseRangeSetByLine = (name: string | null, date: string): string => `Set by ${name || 'a coach'} on ${date}`;
export const doseRangeReasonLine = (reason: string): string => `Reason: ${reason}`;
/** Shown INSTEAD of saving when the range in force for this supplement is not the one the form was filled from (App Overwatch 2026-12-19). */
export const doseRangeChangedByLine = (name: string | null, date: string, value: string): string => `Changed by ${name || 'a coach'} on ${date}: ${value}`;
