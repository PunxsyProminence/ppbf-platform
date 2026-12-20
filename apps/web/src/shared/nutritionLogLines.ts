// The words on the athlete's "Food and supplements" card (NUTRI-1 PR 9 / lane S2; docs/current/NUTRI1_PLAN.md 4.3; App Overwatch 2026-12-19). ALL PROPOSED copy, in ONE file so
// Jason can change the words at his signed-in staging look (the recoverySeenByLines.ts pattern). The plan's own wording is marked PLAN; the rest is plain-language copy
// App Overwatch approved as PROPOSED.

/** PLAN (4.3): the card. */
export const NUTRITION_CARD_TITLE = 'Food and supplements';

/** PLAN (4.3): the day's log. */
export const FOOD_LOG_HEADING = 'Today\'s food and fluid log';

/** PROPOSED (App Overwatch 2026-12-19, fits plan 3's "Pre / during / post intake, hydration note, tolerance"): the five boxes, in the plan's order. */
export const INTAKE_BOX_LABELS = {
  intake_before: 'Before training: what you ate and drank',
  intake_during: 'During training',
  intake_after: 'After training',
  hydration_note: 'Hydration',
  tolerance_note: 'How it sat with you',
} as const;

export type IntakeBoxKey = keyof typeof INTAKE_BOX_LABELS;
export const INTAKE_BOX_KEYS = Object.keys(INTAKE_BOX_LABELS) as IntakeBoxKey[];

/** PLAN (4.3, ruling 3a): the optional box for the coach. */
export const BODY_MASS_NOTE_LABEL = 'Note for the coach about body mass';

/** PLAN (4.3): what a blank stored box reads, the save button and the fix button. */
export const NOT_REPORTED = 'Not reported';
export const SAVE_LABEL = 'Save';
export const FIX_LABEL = 'Fix';
export const CANCEL_LABEL = 'Cancel';

/** PROPOSED: the heading over the short list of earlier days ("earlier days open from a short list by date", 4.3), and the generic states the check-in card already uses. */
export const EARLIER_DAYS_HEADING = 'Earlier days';
export const SAVING_LABEL = 'Saving…';
export const SAVED_LINE = 'Saved.';
export const LOADING_LINE = 'Loading your food and fluid log…';
export const LOAD_FAILED_LINE = 'Couldn\'t load your food and fluid log.';
export const TRY_AGAIN_LABEL = 'Try again';
export const SAVE_FAILED_LINE = 'Couldn\'t save. Try again.';
export const MORE_DAYS_LINE = 'Older days are not listed here.';

/** PROPOSED (NUTRI-2 plan 2.7, athlete screen): a day a coach corrected says so, and the athlete can see their own earlier words. */
export const correctedByCoachLine = (date: string): string => `Corrected by your coach on ${date}`;
export const SEE_WHAT_YOU_WROTE_LABEL = 'See what you wrote';
export const HIDE_WHAT_YOU_WROTE_LABEL = 'Hide what you wrote';
export const WHAT_YOU_WROTE_HEADING = 'What you wrote';

// ---- The "Numbers" under a food day (NUTRI-2 N2-11a, lane S3a; NUTRI2_PLAN 4.4). PROPOSED (App Overwatch 2026-12-19). The units are the units the route stores and validates:
// athleteIntakeAmounts.ts IntakeAmountValues, energy_kcal (kcal), protein_g, carbohydrate_g, fat_g (g, one decimal) and fluid_ml (ml). ----

export const NUMBERS_HEADING = 'Numbers (optional)';
export const NUMBER_BOX_KEYS = ['energy_kcal', 'protein_g', 'carbohydrate_g', 'fat_g', 'fluid_ml'] as const;
export type NumberBoxKey = (typeof NUMBER_BOX_KEYS)[number];
export const NUMBER_BOX_LABELS: Record<NumberBoxKey, string> = {
  energy_kcal: 'Energy (kcal)',
  protein_g: 'Protein (g)',
  carbohydrate_g: 'Carbohydrate (g)',
  fat_g: 'Fat (g)',
  fluid_ml: 'Fluid (ml)',
};
export const NUMBERS_LOAD_FAILED_LINE = 'Couldn\'t load your numbers.';

/** PROPOSED (App Overwatch 2026-12-19): after a refused save because the day's numbers were saved meanwhile, the saved numbers are shown before the next Save, and Save says what it will do. */
export const NUMBERS_WINNER_LEAD = 'Saved now:';
export const NUMBERS_REPLACE_LINE = 'Save will replace these with what you typed here.';

// ---- The Supplements part of the card (NUTRI-1 PR 9, lane S2b; NUTRI1_PLAN 4.3). PLAN = the plan's own words; PROPOSED = approved by App Overwatch 2026-12-19 as PROPOSED. ----

/** PLAN (4.3, "Supplements"): the part's heading, its empty state and the buttons. */
export const SUPPLEMENTS_HEADING = 'Supplements';
export const NO_SUPPLEMENTS_LINE = 'No supplements logged';
export const ADD_LABEL = 'Add';

/** PLAN (4.3): the form's labels, in the plan's order. */
export const PICK_LABEL = 'Choose from the Long Road list (optional)';
export const PRODUCT_LABEL = 'Product';
export const DOSE_LABEL = 'Dose';
export const WHEN_LABEL = 'When';
export const BATCH_LABEL = 'Batch number';
export const STARTED_LABEL = 'Started on';
export const ENDED_LABEL = 'Ended on';
export const SUPPLEMENT_NOTE_LABEL = 'Note';

/** PLAN (4.3): the Long Road dose beside the box, with its source named, and the one-tap copy. Shown for every athlete the same way (App Overwatch 2026-12-19: OD-2026-12-16-005 Q3(b), OD-2026-12-19-001). */
export const LONG_ROAD_DOSE_LINE = 'Long Road dose (information). Source: LR-160';
export const USE_THIS_DOSE_LABEL = 'Use this dose';

/** PROPOSED (App Overwatch 2026-12-19, S1): said for every reason the chart cannot be read; the reason code is never shown to the athlete. */
export const CHART_UNAVAILABLE_LINE = 'The Long Road supplement chart isn\'t available right now. Ask your coach.';

/** PLAN (4.3 item 4: "before, during, after training, or other"): the four choices. A blank choice reads "Not reported". */
export const TIMING_LABELS = {
  before: 'Before training',
  during: 'During training',
  after: 'After training',
  other: 'Other',
} as const;

/** PROPOSED (the food log's own states, reused). */
export const SUPPLEMENTS_LOADING_LINE = 'Loading your supplements…';
export const SUPPLEMENTS_LOAD_FAILED_LINE = 'Couldn\'t load your supplements.';

/** PROPOSED (lane B finding): said when the entry being fixed was changed again and can no longer be found to correct: the typed words stay on screen, Save is off, and the athlete closes the form and presses Fix on the entry as it shows now. */
export const ENTRY_CHANGED_AGAIN_LINE = 'This entry changed again. Close this and press Fix on it as it shows now. What you typed stays here until you close it.';

// ---- The dose amount under a saved supplement entry (NUTRI-2 N2-11a, lane S3b; NUTRI2_PLAN 2.5 and 4.4). PROPOSED (App Overwatch 2026-12-19). The check's words are the SERVER's
// (athleteDoseCheck.ts) and are shown verbatim, never written here. ----

export const DOSE_AMOUNT_LABEL = 'Dose amount';
export const DOSE_AMOUNT_FIELD_LABELS = { amount: 'Amount', unit: 'Unit', per: 'Per' } as const;
export const SPLIT_DOSE_LABEL = 'Split dose';
export const ADD_DOSE_AMOUNT_LABEL = 'Add dose amount';
export const FIX_DOSE_AMOUNT_LABEL = 'Fix dose amount';
export const CHOOSE_LABEL = 'Choose';
export const DOSE_CHECK_LABEL = 'Dose check';
export const DOSES_LOAD_FAILED_LINE = 'Couldn\'t load your dose amounts.';

/** PROPOSED (App Overwatch 2026-12-19): after a refused save because the dose was saved meanwhile, the saved dose is shown before the next Save, and Save says what it will do. */
export const DOSE_WINNER_LEAD = 'Saved now:';
export const DOSE_REPLACE_LINE = 'Save will replace this with what you typed here.';

/** The units the dose route stores and validates (athleteDoseAmounts.ts UNITS), in the words the server's own check lines use (athleteDoseCheck.ts UNIT_WORDS). */
export const DOSE_UNIT_WORDS = { g: 'g', mg: 'mg', mmol: 'mmol', g_per_kg: 'g/kg', mg_per_kg: 'mg/kg' } as const;
export type DoseUnitKey = keyof typeof DOSE_UNIT_WORDS;
export const DOSE_PER_WORDS = { dose: 'Per dose', day: 'Per day' } as const;
export type DosePerKey = keyof typeof DOSE_PER_WORDS;

/** PROPOSED (App Overwatch 2026-12-19): the two AIS caffeine lines, from the pinned values (nutritionRecoverySources.ts CAFFEINE_ADULT_REF and CAFFEINE_YOUTH_REF), each with its source. Information only. */
export const AIS_CAFFEINE_SOURCE_LINE = 'Source: AIS caffeine page';
export const aisCaffeineAdultLine = (atOneTime: number, perDay: number): string => `AIS: no more than ${atOneTime} mg at any one time and ${perDay} mg a day from all sources.`;
export const aisCaffeineYouthLine = (perKgPerDay: number): string => `AIS: under 18s are advised to keep caffeine below ${perKgPerDay} mg/kg a day.`;

// ---- The "Learn more" part of the card (NUTRI-1 PR 9, lane S2c screen; NUTRI1_PLAN 4.3). Library text only. PLAN = the plan's own name; PROPOSED = approved by App Overwatch 2026-12-19 for Jason's staging look. ----

/** PLAN (4.3): the part's name, as the fold button; PROPOSED: "Hide" when open. Collapsed by default, aria-expanded (the app's other fold buttons do the same). */
export const LEARN_MORE_LABEL = 'Learn more';
export const LEARN_MORE_HIDE_LABEL = 'Hide';

/** PROPOSED: headings the data does not carry. The readings' headings and sources come as stored. */
export const CHART_HEADING = 'Long Road supplement chart';
export const ANTI_DOPING_HEADING = 'Contamination and anti-doping';

/** PROPOSED (App Overwatch S1 approval): any part of the library text that cannot be read, said for every reason; the reason code is never shown. */
export const SECTION_UNAVAILABLE_LINE = 'This section isn\'t available right now.';

/** PROPOSED (App Overwatch 2026-12-19): the loading line of the part, in words. */
export const LEARN_MORE_LOADING_LINE = 'Loading…';

/**
 * The five headings the Long Road supplement chart has, in order: the screen accepts the chart ONLY when the route's \`columns\` equal these exactly, so a later reorder on the server can
 * never put a heading over another column's cells. Pinned equal to the server's LONG_ROAD_TABLE_COLUMNS (longRoadSupplementTable.ts) by longRoadChartColumns.test.ts.
 */
export const LONG_ROAD_CHART_COLUMNS = ['Supplement', 'Evidence', 'Boxing relevance', 'Dosing', 'Practical notes'] as const;

/** PLAN/PROPOSED: a source named as "Source: <as stored>". */
export const sourceLine = (source: string): string => `Source: ${source}`;
