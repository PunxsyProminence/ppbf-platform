/**
 * The one-tap reasons a coach may give when they end a list of options (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, slice
 * 13; the words are App Overwatch's answer 3 for slice 15, 8299224777 on #3005). Pure, so a screen takes its words from here.
 *
 * A reason is never required, and none is about an athlete's health. Only the code is stored, on the outcome's row, and the
 * final purge keeps it there (docs/DATA_RETENTION.md): a code never changes its meaning, and a new wording that means
 * something else is a new code. Nothing reads what coaches chose.
 */

/** Why this option was accepted. */
export const ACCEPT_REASONS = {
  done_it_before: 'Done it before',
  fits_what_we_work_on: 'Fits what we are working on',
  right_level_now: 'Right level now',
} as const;
export type AcceptReason = keyof typeof ACCEPT_REASONS;

/** Why the list was closed without one. */
export const CLOSE_REASONS = {
  not_right_now: 'Not right now',
  already_has_a_plan: 'Already has a plan for this',
  nothing_here_fits: 'Nothing here fits',
} as const;
export type CloseReason = keyof typeof CLOSE_REASONS;

/** What was sent, when it is a reason of this list; null when none was given; undefined when it is anything else. */
export function reasonOf<T extends string>(list: Readonly<Record<T, string>>, sent: unknown): T | null | undefined {
  if (sent === undefined || sent === null) return null;
  return typeof sent === 'string' && Object.hasOwn(list, sent) ? sent as T : undefined;
}
