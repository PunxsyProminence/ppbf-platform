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
 * that got no usable answer. Same form as Mark here and Send to TV: what is
 * not known, whether the screen checked again, what to do now. Never
 * error.message.
 *
 * A server's own refusal is thrown as a SaveRefusal and keeps the server's
 * words. Any other failure (fetch rejected, an HTML gateway page that will not
 * parse, anything unexpected) is an unanswered write: not known either way.
 */
export class SaveRefusal extends Error {}

export function isConnectionDrop(error: unknown): boolean {
  return !(error instanceof SaveRefusal);
}

export function connectionDroppedLine(notKnown: string, next: string, checkedAgain = false): string {
  return `The connection dropped. It is not known whether ${notKnown}.${checkedAgain ? ' The screen checked again.' : ''} ${next}`;
}

/**
 * SAVEFAIL-2 P2. After a write got no answer the screen reads again before it
 * invites a retry. The re-read decides which of three lines is said.
 */
export type RecheckOutcome = 'saved' | 'not_saved' | 'unknown';

export function recheckLine(subject: string, outcome: RecheckOutcome): string {
  if (outcome === 'saved') {
    return `The connection dropped, and the screen checked again: ${subject} saved.`;
  }
  if (outcome === 'not_saved') {
    return `The connection dropped, and the screen checked again: ${subject} did not save. Try again.`;
  }
  return `The connection dropped. It is not known whether ${subject} saved, and the screen could not check. Look at the list before you enter it again.`;
}
