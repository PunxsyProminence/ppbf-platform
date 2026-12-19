/**
 * The limits of the food and supplements log, one place for the server module and (PR 9) the
 * screen. They are the database's own check constraints (the supplement and intake log tables of
 * NUTRI-1 PRs 6a and 6b); a screen shows them as counters, the module
 * refuses more than them as a 400 before the database would. Words only: there is no number to
 * limit because nothing numeric is stored (the owner's Stop_Rules).
 */

export const SUPPLEMENT_PRODUCT_MAX = 120;
export const SUPPLEMENT_BATCH_MAX = 80;
export const SUPPLEMENT_DOSE_TEXT_MAX = 120;
export const SUPPLEMENT_NOTE_MAX = 300;
export const SUPPLEMENT_LONG_ROAD_PICK_MAX = 120;
export const SUPPLEMENT_TIMINGS = ['before', 'during', 'after', 'other'] as const;
export type SupplementTiming = (typeof SUPPLEMENT_TIMINGS)[number];

export const INTAKE_NOTE_MAX = 200;
export const INTAKE_COACH_NOTE_MAX = 300;
