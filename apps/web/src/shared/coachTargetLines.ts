// The words of the COACH's "Targets and meal plan" section for the selected athlete (NUTRI-2 N2-11a, lane S4b; NUTRI2_PLAN 4.4; App Overwatch 2026-12-19). PROPOSED for Jason's staging look; one file of its
// own. The units are the units the route stores (athleteNutritionTargets.ts NUTRITION_TARGET_KINDS): per-kg for protein, carbohydrate and fat. Nothing here proposes, calculates or compares a number: a target
// is exactly what a coach typed, and a refusal is the SERVER's own words.

import { NUTRITION_SOURCES, nutritionValue, type Range } from './nutritionRecoverySources';

export const coachTargetsTitle = (name: string): string => `Targets and meal plan: ${name}`;

export const COACH_TARGET_KINDS = ['energy_kcal_day', 'protein_g_kg_day', 'carbohydrate_g_kg_day', 'fat_g_kg_day', 'fluid_ml_day'] as const;
export type CoachTargetKind = (typeof COACH_TARGET_KINDS)[number];
export const COACH_TARGET_KIND_LABELS: Record<CoachTargetKind, string> = {
  energy_kcal_day: 'Energy (kcal a day)',
  protein_g_kg_day: 'Protein (g/kg a day)',
  carbohydrate_g_kg_day: 'Carbohydrate (g/kg a day)',
  fat_g_kg_day: 'Fat (g/kg a day)',
  fluid_ml_day: 'Fluid (ml a day)',
};
/** The unit words after a stored range ("2200–2600 kcal a day"). */
export const COACH_TARGET_UNIT_WORDS: Record<CoachTargetKind, string> = {
  energy_kcal_day: 'kcal a day',
  protein_g_kg_day: 'g/kg a day',
  carbohydrate_g_kg_day: 'g/kg a day',
  fat_g_kg_day: 'g/kg a day',
  fluid_ml_day: 'ml a day',
};

export const COACH_TARGETS_HEADING = 'Targets';
export const COACH_MEAL_PLAN_HEADING = 'Meal plan';
export const COACH_SLEEP_HEADING = 'Sleep target (hours a night)';

export const COACH_MINIMUM_LABEL = 'Minimum';
export const COACH_MAXIMUM_LABEL = 'Maximum';
export const COACH_REASON_LABEL = 'Reason (required)';
export const COACH_PLAN_TEXT_LABEL = 'Meal plan';
export const COACH_STARTS_ON_LABEL = 'Starts on';
export const COACH_ENDS_ON_LABEL = 'Ends on (optional)';
export const COACH_MIN_HOURS_LABEL = 'Minimum hours';
export const COACH_MAX_HOURS_LABEL = 'Maximum hours';

export const SET_TARGET_LABEL = 'Set target';
export const CLEAR_TARGET_LABEL = 'Clear target';
export const SAVE_MEAL_PLAN_LABEL = 'Save meal plan';
export const WITHDRAW_MEAL_PLAN_LABEL = 'Withdraw meal plan';
export const SAVE_SLEEP_TARGET_LABEL = 'Save sleep target';
export const CLEAR_SLEEP_TARGET_LABEL = 'Clear sleep target';
export const COACH_CANCEL_LABEL = 'Cancel';
export const COACH_SAVING_LABEL = 'Saving…';
export const COACH_SAVED_LINE = 'Saved.';
/** PROPOSED (App Overwatch 2026-12-19): shown INSTEAD of saving when the row in force changed since the form was filled; one explicit Save after it goes through. */
export const changedByLine = (name: string | null, date: string, value: string): string => `Changed by ${name || 'a coach'} on ${date}: ${value}`;
export const COACH_SAVE_FAILED_LINE = 'Couldn\'t save. Try again.';

export const NO_TARGET_SET = 'No target set';
export const NO_MEAL_PLAN = 'No meal plan';
export const NO_SLEEP_TARGET_COACH_LINE = 'No sleep target set';
export const COACH_HISTORY_LABEL = 'History';
export const COACH_HIDE_HISTORY_LABEL = 'Hide history';
export const COACH_CLEARED_WORD = 'Cleared';
export const COACH_WITHDRAWN_WORD = 'Withdrawn';
/** A setter the server could not name (null, App Overwatch 2026-12-20) reads "a coach", the one rule; no string is matched. */
export const setByLine = (name: string | null, date: string): string => `Set by ${name || 'a coach'} on ${date}`;
export const reasonLine = (reason: string): string => `Reason: ${reason}`;
export const startsOnLine = (date: string): string => `Starts on ${date}`;
export const endedOnLine = (date: string): string => `Ended on ${date}`;
export const planDatesLine = (startsOn: string, endsOn: string | null): string => (endsOn ? `${startsOn} to ${endsOn}` : `From ${startsOn}`);

/** The stored numbers as stored (JavaScript's own text for the number; no rounding), joined by an en dash; one end only reads "at least" / "up to"; equal ends read as one number. */
export function coachRangeWords(valueMin: number | null, valueMax: number | null): string | null {
  if (valueMin !== null && valueMax !== null) return valueMin === valueMax ? String(valueMin) : `${valueMin}–${valueMax}`;
  if (valueMin !== null) return `at least ${valueMin}`;
  if (valueMax !== null) return `up to ${valueMax}`;
  return null;
}

/** The same hint the athlete sees beside the target ("Your coach's target: ..."), for the sleep band: "8–10 hours a night". */
export const sleepBandWords = (min: number, max: number): string => (min === max ? `${min} hours a night` : `${min}–${max} hours a night`);

/** The two sentences CoachAthleteRecords.tsx and CoachLearningDays.tsx use for the same outcomes (the same words, so a coach reads one voice; defined here so this file set stands alone on main). */
export const COACH_NO_ACCESS = 'You don’t have access to this athlete’s records. They are shown to the coaches and organization admins of the athlete’s own gym.';
export const COACH_READ_FAILED = 'This could not be loaded. That is not a statement that nothing is recorded -- try again in a minute.';

/** D16 (build item 25): energy has no published number to show beside the coach's range (the pinned ENERGY value is none). */
export const NO_PUBLISHED_CEILING_LINE = 'No published ceiling';

/**
 * The cited range shown beside a target as INFORMATION (D16, build item 25): never compared with anything and never an alert. The numbers and the source's name are the
 * pinned ones (nutritionRecoverySources.ts); null when the app holds none for this kind and age. A minor is never shown an adult number (NUTRI2_PLAN 2.6), and with
 * the age group unknown no number is shown.
 */
export function citedRangeLine(kind: CoachTargetKind, isMinor: boolean | null): string | null {
  if (kind === 'energy_kcal_day') return nutritionValue('ENERGY')?.value === null ? NO_PUBLISHED_CEILING_LINE : null;
  if (isMinor === null || kind === 'fluid_ml_day') return null;
  const entry = nutritionValue(isMinor ? 'MACRO_REF_YOUTH' : 'PROTEIN_GENERAL');
  const field = isMinor
    ? { protein_g_kg_day: 'proteinGPerKgDay', carbohydrate_g_kg_day: 'carbohydrateGPerKgDay', fat_g_kg_day: 'fatGPerKgDay' }[kind]
    : kind === 'protein_g_kg_day' ? 'gPerKgDay' : null;
  const value = field ? entry?.value?.[field] as Range | number | undefined : undefined;
  const source = NUTRITION_SOURCES.find((candidate) => candidate.key === entry?.sources[0]);
  if (value === undefined || !source) return null;
  const words = typeof value === 'number' ? String(value) : coachRangeWords(value.low, value.high);
  return `For information, ${isMinor ? 'under 18' : 'adults'}: ${words} ${COACH_TARGET_UNIT_WORDS[kind]} (${source.label})`;
}
