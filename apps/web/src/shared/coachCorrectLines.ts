// The words of the COACH's "Correct" forms on the Food and supplements section (NUTRI-2 N2-11a, lane S4d; NUTRI2_PLAN 2.7 and 4.4; App Overwatch 2026-12-19: scope and words OK as PROPOSED). The field labels are the
// athlete card's own (nutritionLogLines.ts), so the two sides cannot drift. A correction posts the WHOLE day or entry, so a box left empty is cleared; the server is the gate and its refusal words show verbatim.

export const COACH_CORRECT_LABEL = 'Correct';
export const COACH_CORRECT_SAVE_LABEL = 'Save correction';
export const COACH_CORRECT_CANCEL_LABEL = 'Cancel';
export const COACH_CORRECT_SAVING_LABEL = 'Saving…';
export const COACH_CORRECT_EMPTY_CLEARED_LINE = 'Boxes left empty are cleared.';
/** The entry's Long Road match, shown in the "Changed by" words because a correction posts it too. */
export const COACH_CORRECT_LONG_ROAD_LABEL = 'Long Road match';
export const COACH_CORRECT_SAVED_LINE = 'Saved.';
export const COACH_CORRECT_FAILED_LINE = 'Couldn\'t save. Try again.';
/** The entry was changed more than once while the form was open, so it cannot be followed (nothing was sent). */
export const COACH_CORRECT_CHANGED_AGAIN_LINE = 'This entry was changed again while you were editing. Nothing was saved. Close this form and press Correct on the entry as it shows now.';
/** The athlete's form keeps "a Long Road pick means the product is that Long Road name": changing the product clears the match (and with it the dose check and any coach range for the pick). */
export const COACH_CORRECT_PICK_CLEARED_LINE = 'Changing the product clears its Long Road match.';
/** Shown INSTEAD of saving when the day or entry was changed since the form was filled (App Overwatch 2026-12-19). The words now in force follow it; one explicit Save after it goes through. The coach readers return no writer name yet, so "a coach". */
export const coachChangedByLine = (by: 'athlete' | 'staff', date: string, name: string | null = null): string => `Changed by ${by === 'athlete' ? 'the athlete' : name ?? 'a coach'} on ${date}:`;
