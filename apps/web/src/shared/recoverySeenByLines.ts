// The "who can see this" lines on a youth's recovery screens (NUTRI-1 PR 11a; docs/current/NUTRI1_PR11_PLAN.md
// point 8; App Overwatch 2026-12-18: "The line must be true, and nothing false ships, so the truthful words win").
// PROPOSED copy, in ONE file so Jason can change the words at his live review. The pattern is the one he approved
// for the mental-skills pages (OD-2026-10-04-026); using it here is an application, not his wording.
//
// Why these words: a parent is linked only sometimes (the screen cannot tell), and the coach is not the only staff
// who read these fields (organization admins and gym staff do), so the line says "a parent linked to your account"
// and "coaches and gym staff". It sits only beside what a parent can actually read: the sleep opportunity, the
// fatigue answer and the after-training notes; never over the whole check-in (energy, mood, soreness, stress and
// the free note are never shown to a parent).

/** On the after-training card and its questions at check-out. */
export const RECOVERY_SEEN_BY_CARD_LINE =
  'Your coaches and gym staff, and a parent linked to your account, can see what you save here.';

/**
 * On the food log, the body-mass note and the supplements part. No parent screen or route reads any of these yet,
 * so the card line above (still true of the after-training answers) would promise a parent's view that is not
 * there. When a parent can read them, these go back to the card line.
 */
export const RECOVERY_SEEN_BY_FOOD_LINE =
  'Your coaches and the gym office can read what you save here. A parent cannot see it in the app yet.';

/**
 * At check-out, directly ABOVE the first of the three after-training questions and naming them. The same block holds
 * effort, minutes, the session note, the session type and enjoyment, which a parent does not read (enjoyment is
 * explicitly withheld from family reads), so the line must not sit among them or over them.
 */
export const RECOVERY_SEEN_BY_CHECKOUT_LINE =
  'Your coaches and gym staff, and a parent linked to your account, can see your answers to the next three questions.';

/** Directly beside one of the two check-in answers a parent can read (sleep opportunity, fatigue). */
export const RECOVERY_SEEN_BY_FIELD_LINE =
  'Your coaches and gym staff, and a parent linked to your account, can see this answer.';

/** The words as App Overwatch first ruled them; kept so Jason can prefer them. Not shown unless swapped in above. */
export const RECOVERY_SEEN_BY_RULED_LINE = 'Your coach and your parent can see what you save here.';

/**
 * Whether the lines show: whenever the athlete is NOT known to be an adult. `isAdult` is the workspace's one read
 * (the media-consent `is_adult`, true only on a stored date of birth that makes an adult). Missing, failed or
 * unread counts as a minor, which is also what the server does for a parent's read (an unknown date of birth is a
 * youth), so the line is shown exactly where a parent can read. Paired with that rule in a test.
 */
export function recoverySeenByLineShows(isAdult: boolean): boolean {
  return !isAdult;
}

/** The line over the parent's read-only recovery card (NUTRI-1 PR 11b). PROPOSED copy, in one file for Jason's live review. */
export const RECOVERY_PARENT_CARD_LINE = 'What your child saved, in their words. Read-only.';
