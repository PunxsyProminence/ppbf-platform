// The words of the COACH's read-only "Food and supplements" section for the selected athlete (NUTRI-1 PR 9 and NUTRI-2 N2-11a, lane S4a; NUTRI2_PLAN 2.7 and 4.4; App Overwatch 2026-12-19). PROPOSED
// for Jason's staging look; one file of its own. The athlete's own words (labels, units, timings) are reused from nutritionLogLines.ts so the two sides cannot drift. Nothing here judges, adds up or compares.

export const coachFoodTitle = (name: string): string => `Food and supplements: ${name}`;

/** PROPOSED (App Overwatch S4 (B)): the three sub-headings. */
export const COACH_WORDS_HEADING = 'Words';
export const COACH_NUMBERS_HEADING = 'Numbers';
export const COACH_SUPPLEMENTS_HEADING = 'Supplements';

/** PROPOSED: the sibling sections' own sentence for nothing recorded, and the one for a part that has more than is listed. */
export const COACH_NOTHING_RECORDED = 'Nothing recorded for this athlete.';
export const COACH_OLDER_NOT_SHOWN = 'Older entries are not shown here.';

/** Who wrote the row the coach is reading. Plan 2.7 says "Corrected by <name> on <date>"; the coach readers return no name yet, so it says "a coach" (App Overwatch S4 C1; the name is a PENDING follow-up). */
export const WRITTEN_BY_THE_ATHLETE = 'Written by the athlete';
export const correctedByACoachLine = (date: string): string => `Corrected by a coach on ${date}`;
/** Plan 2.7: "Corrected by <name> on <date>" when the server named the writer (written_by_name), else the unnamed form above. */
export const correctedByLine = (name: string | null, date: string): string => (name ? `Corrected by ${name} on ${date}` : correctedByACoachLine(date));

/** PROPOSED: the athlete's own earlier words under a coach's correction. */
export const seeWhatAthleteWroteLabel = (name: string): string => `See what ${name} wrote`;
export const hideWhatAthleteWroteLabel = (name: string): string => `Hide what ${name} wrote`;
export const whatAthleteWroteHeading = (name: string): string => `What ${name} wrote`;
/** The body-mass note: the athlete's own words FIRST and the correction under them (plan 2.7). */
export const bodyMassNoteAthleteLabel = (label: string, name: string): string => `${label} (what ${name} wrote)`;
export const bodyMassNoteCorrectedLabel = (label: string): string => `${label} (corrected)`;

/** The two sentences CoachAthleteRecords.tsx and CoachLearningDays.tsx use for the same outcomes (kept the same words, so a coach reads one voice). */
export const COACH_NO_ACCESS = 'You don’t have access to this athlete’s records. They are shown to the coaches and organization admins of the athlete’s own gym.';
export const COACH_READ_FAILED = 'This could not be loaded. That is not a statement that nothing is recorded -- try again in a minute.';
/** PROPOSED: the dose amounts' own read failed while the entries loaded. */
export const COACH_DOSES_UNAVAILABLE = 'The dose amounts could not be loaded.';

/** The dose amount under a supplement entry (the athlete side's S3b words, kept the same; defined here because that PR is not on main yet). The units are the server's own words (athleteDoseCheck.ts UNIT_WORDS). */
export const COACH_DOSE_AMOUNT_LABEL = 'Dose amount';
export const COACH_DOSE_CHECK_LABEL = 'Dose check';
export const COACH_SPLIT_DOSE_WORD = 'split dose';
export const COACH_DOSE_UNIT_WORDS = { g: 'g', mg: 'mg', mmol: 'mmol', g_per_kg: 'g/kg', mg_per_kg: 'mg/kg' } as const;
export const COACH_DOSE_PER_WORDS = { dose: 'per dose', day: 'per day' } as const;

/** The five numbers a day holds and their labels, in the units the route stores (athleteIntakeAmounts.ts IntakeAmountValues: kcal, g, g, g, ml); the athlete side's S3a words, kept the same (that PR is not on main yet). */
export const COACH_NUMBER_KEYS = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g', 'fluid_ml'] as const;
export type CoachNumberKey = (typeof COACH_NUMBER_KEYS)[number];
export const COACH_NUMBER_LABELS: Record<CoachNumberKey, string> = {
  energy_kcal: 'Energy (kcal)',
  protein_g: 'Protein (g)',
  carbohydrate_g: 'Carbohydrate (g)',
  fat_g: 'Fat (g)',
  fluid_ml: 'Fluid (ml)',
};
