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
  'Pain report did not save. Report it again, and tell a coach in person.';

export const PAIN_REPORT_MAY_NOT_HAVE_SAVED_LINE =
  'Pain report may not have saved, and a coach may not have been told. Report it again, and tell a coach in person.';

/**
 * SAVEFAIL-2 P1. One plain "connection dropped" sentence for a floor write
 * whose request got no answer (fetch rejected). Same form as Mark here and
 * Send to TV: what is not known, whether the screen checked again, what to
 * do now. Never error.message.
 */
export function isConnectionDrop(error: unknown): boolean {
  // fetch() rejects with a TypeError on a network drop; an answered refusal
  // is thrown by the callers as a plain Error carrying the server's words.
  return error instanceof TypeError;
}

export function connectionDroppedLine(notKnown: string, next: string, checkedAgain = false): string {
  return `The connection dropped. It is not known whether ${notKnown}.${checkedAgain ? ' The screen checked again.' : ''} ${next}`;
}
