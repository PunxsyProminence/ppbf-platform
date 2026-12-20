// The words of the COACH's "Correct" forms on the Food and supplements section (NUTRI-2 N2-11a, lane S4d; NUTRI2_PLAN 2.7 and 4.4; App Overwatch 2026-12-19: scope and words OK as PROPOSED). The field labels are the
// athlete card's own (nutritionLogLines.ts), so the two sides cannot drift. A correction posts the WHOLE day or entry, so a box left empty is cleared; the server is the gate and its refusal words show verbatim.

export const COACH_CORRECT_LABEL = 'Correct';
export const COACH_CORRECT_SAVE_LABEL = 'Save correction';
export const COACH_CORRECT_CANCEL_LABEL = 'Cancel';
export const COACH_CORRECT_SAVING_LABEL = 'Saving…';
export const COACH_CORRECT_EMPTY_CLEARED_LINE = 'Boxes left empty are cleared.';
export const COACH_CORRECT_SAVED_LINE = 'Saved.';
export const COACH_CORRECT_FAILED_LINE = 'Couldn\'t save. Try again.';
/** Shown INSTEAD of saving when the day or entry was changed since the form was filled (App Overwatch 2026-12-19). The words now in force follow it; one explicit Save after it goes through. The coach readers return no writer name yet, so "a coach". */
export const coachChangedByLine = (by: 'athlete' | 'staff', date: string): string => `Changed by ${by === 'athlete' ? 'the athlete' : 'a coach'} on ${date}:`;
