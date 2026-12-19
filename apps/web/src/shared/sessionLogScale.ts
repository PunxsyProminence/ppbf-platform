// The after-training questions an athlete answers beside the check-out (NUTRI-1 PR 5b; docs/current/NUTRI1_PLAN.md
// section 4.3 and docs/current/NUTRI1_PR5B_PLAN.md). SHARED so the server validates against the same limit the
// athlete types against: one home for the 300.
//
// All three answers are optional; blank is "not answered" and nothing fills it in. Nothing here has a band, a target,
// a flag or a colour, and nothing reads the answers into a score (the log records, it never judges).
// Labels are PROPOSED copy: Jason may change them after his live review.

/** The longest the two text answers may be, in characters. The route and the boxes both use this. */
export const SESSION_LOG_TEXT_MAX = 300;

export const SESSION_QUALITY_QUESTION = 'How did your technique hold up?';

export const SESSION_QUALITY_LEVELS = [
  { value: 1, label: 'Not today' },
  { value: 2, label: 'Wobbly' },
  { value: 3, label: 'Okay' },
  { value: 4, label: 'Solid' },
  { value: 5, label: 'Sharp' },
] as const;

export type SessionQualityLevel = (typeof SESSION_QUALITY_LEVELS)[number]['value'];

/** Which way is worse on the session-quality scale (1 to 5): a higher number is better. The one place this is recorded, as the wellness scales record theirs (wellnessScales.ts). */
export const SESSION_QUALITY_DIRECTION = 'higher_is_better' as const;
export const SESSION_QUALITY_MIN = SESSION_QUALITY_LEVELS[0].value;
export const SESSION_QUALITY_MAX = SESSION_QUALITY_LEVELS[SESSION_QUALITY_LEVELS.length - 1].value;

export const FIRST_SLIP_QUESTION = 'Was there a part of your technique that slipped first? (optional)';
export const NEXT_TIME_QUESTION = 'Anything you would like to do differently next time? (optional)';
