/**
 * Every word the class board says, in one place, so a change to the copy is
 * one edit (CHALKBOARD-1 brief: "keep every word ... easy to change: one
 * place each"). Sizes, colours and pictures live at the top of
 * design-system/current/ppbf-class-board.css.
 *
 * Words that carry a meaning the board must keep (PACKAGE.md rules 5 and 6;
 * CHALKBOARD-1 rulings 9 and 11):
 *   - a sparring step, and any step with no set minutes, never counts down:
 *     "You set the time";
 *   - a read that failed keeps the last good value with its time ("Last
 *     read 5:42 PM"), never 0, empty or clear;
 *   - a step the class got to is "reached", never "done";
 *   - a plain step's clock is "Plan time left" or "Over plan" until a step's
 *     start is saved (PR e).
 * The safety words (restriction, hold, kept taps) arrive with the safety tags.
 */
export const GLYPH = { stop: '▲', hold: '‖', here: '✓', unknown: '?' } as const;

export const W = {
  board: 'The board',
  fullDrill: 'Full drill',
  stepOf: (n: number, of: number) => `Step ${n} of ${of}`,
  stepsInClass: 'Steps in this class',
  minutes: (m: number) => `${m} min`,
  next: 'Next:',
  lastStep: 'Last step. Then the class is done.',
  lookFor: 'Look for',
  safetyGroup: 'Who must not spar or have contact',

  startsIn: 'Starts in',
  minutesWord: 'minutes',
  minuteWord: 'minute',
  startsAt: 'Starts at',
  classTime: 'Class time',
  notStartedYet: 'Not started yet',
  noClass: 'No class',
  today: 'today',
  classRan: 'Class ran',
  planned: (mmss: string) => `planned ${mmss}`,
  plannedUnknown: 'plan length not set',
  planLeft: 'Plan time left',
  overPlan: 'Over plan',
  nextWhenReady: 'Next when ready',
  ofPlan: (mmss: string) => `of ${mmss}`,
  lastTen: 'Last 10',
  getReady: 'Get ready',
  round: (n: number, of: number | null) => (of ? `Round ${n} of ${of}` : `Round ${n}`),
  rest: 'REST',
  /* The round timer's own phase words (components/RoundTimerControls.tsx PHASE_WORD). */
  ready: 'Ready',
  allRoundsDone: 'All rounds done',
  sparring: 'Sparring',
  youSetTime: 'You set the time',
  youSetTimeLower: 'you set the time',
  tapToSet: 'Tap to set rounds',
  paused: 'CLASS PAUSED',
  clockNotRead: 'Not read',
  /* The class screen's own words for the round timer (components/RoundTimerControls.tsx). */
  timerNotLoaded: 'The round timer could not be loaded.',
  timerStale: 'Last reading -- the server could not be reached just now.',
  timeNotRead: 'The time could not be read.',
  lastReading: 'Last reading',
  readAt: (at: string) => `Read ${at}`,
  lastRead: (at: string) => `Last read ${at}`,
  lastReadUnknownTime: 'Last read earlier',
  tryAgain: 'Try again',
  clockLabel: 'The clock. Tap to change it.',
  clockName: 'The clock.',

  reached: 'reached',
  now: 'now',
  noStepsToday: 'No steps today',
  stepsNotRead: 'The steps could not be read.',
} as const;

/* Contact levels as pilot.drill_library stores them
   (src/server/pilot/athleteDrillExposure.ts CONTACT_ORDER). A level this list
   does not know is shown as it is, never as "No contact". */
const CONTACT: Record<string, { label: string; tone: 'none' | 'light' | 'live' }> = {
  none: { label: 'No contact', tone: 'none' },
  light_technical: { label: 'Light contact', tone: 'light' },
  conditioned: { label: 'Conditioned contact', tone: 'light' },
  controlled_sparring: { label: 'Controlled sparring', tone: 'live' },
  open_sparring: { label: 'Open sparring', tone: 'live' },
};
export function contactLabel(level: string): { label: string; tone: 'none' | 'light' | 'live' } {
  return CONTACT[level] ?? { label: `Contact: ${level}`, tone: 'light' };
}
