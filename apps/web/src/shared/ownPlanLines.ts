// The words of the athlete's read of their OWN coach-set plan on the Food and supplements card (NUTRI-2 N2-11a step 5; NUTRI2_PLAN 2.5 and 4.4; App Overwatch 2026-12-19): the coach's target
// beside each Numbers box (today only) and, for an athlete not known to be an adult, the coach's supervision words. PLAN = the plan's own words; PROPOSED = approved by App Overwatch as PROPOSED
// for Jason's staging look. One file of its own, beside nutritionLogLines.ts. Nothing here compares, converts or judges: a target is shown exactly as stored, in the units its kind names.

/** PROPOSED: the target line's lead: every target is coach-set, and it names no one. */
export const COACH_TARGET_LEAD = 'Your coach\'s target:';

/** The units each stored target kind is in, exactly as the route stores them (athleteNutritionTargets.ts NUTRITION_TARGET_KINDS): per-kg for protein, carbohydrate and fat. */
export const TARGET_UNIT_WORDS = {
  energy_kcal_day: 'kcal a day',
  protein_g_kg_day: 'g/kg a day',
  carbohydrate_g_kg_day: 'g/kg a day',
  fat_g_kg_day: 'g/kg a day',
  fluid_ml_day: 'ml a day',
} as const;
export type TargetKind = keyof typeof TARGET_UNIT_WORDS;

/** The stored numbers shown as stored (JavaScript's own text for the number: 1.6 is "1.6", 2200 is "2200"; no rounding), joined by an en dash; one end only reads "at least" or "up to". */
export function targetRangeWords(valueMin: number | null, valueMax: number | null): string | null {
  if (valueMin !== null && valueMax !== null) return valueMin === valueMax ? String(valueMin) : `${valueMin}–${valueMax}`;
  if (valueMin !== null) return `at least ${valueMin}`;
  if (valueMax !== null) return `up to ${valueMax}`;
  return null;
}

/** "Your coach's target: 1.6–2.2 g/kg a day". Null when no target is set (nothing is shown then). */
export function coachTargetLine(kind: TargetKind, valueMin: number | null, valueMax: number | null): string | null {
  const range = targetRangeWords(valueMin, valueMax);
  return range === null ? null : `${COACH_TARGET_LEAD} ${range} ${TARGET_UNIT_WORDS[kind]}`;
}

/** Which stored target kind sits beside which Numbers box (nutritionLogLines.ts NUMBER_BOX_KEYS). */
export const NUMBER_BOX_TARGET_KIND = {
  energy_kcal: 'energy_kcal_day',
  protein_g: 'protein_g_kg_day',
  carbohydrate_g: 'carbohydrate_g_kg_day',
  fat_g: 'fat_g_kg_day',
  fluid_ml: 'fluid_ml_day',
} as const satisfies Record<string, TargetKind>;

/** PROPOSED: said under the Numbers heading when the plan read fails (silence would look like "no target"). */
export const TARGETS_UNAVAILABLE_LINE = 'Targets aren\'t available right now.';

/** PLAN (NUTRI2 2.5, the minor's coach-alert area): none set. PROPOSED: the lead for the coach's words, and the read-failed line. */
export const NO_SUPERVISION_SET_LINE = 'No supervision set: ask the coach';
export const SUPERVISION_LEAD = 'Supervision your coach set:';
export const SUPERVISION_UNAVAILABLE_LINE = 'Supervision isn\'t available right now.';
