/**
 * The plain PPBF line for a save that failed or may have failed.
 * PROPOSED wording (OD-2026-12-02-009 item 5; OD-2026-10-10-007 ruling 3: teach, do not block or warn).
 *
 * "Did not save" is said only when the app KNOWS nothing was stored: the server
 * answered with an error status. A network drop, a timeout or no answer leaves
 * it unknown, so the line says "may not have saved". Neither line ever shows
 * `error.message`, which is the browser's own text ("Failed to fetch").
 */

export const PAIN_REPORT_DID_NOT_SAVE_LINE =
  'Pain report did not save and no coach was told. Report it again, and tell a coach in person.';

export const PAIN_REPORT_MAY_NOT_HAVE_SAVED_LINE =
  'Pain report may not have saved, so a coach may not have been told. Report it again, and tell a coach in person.';
