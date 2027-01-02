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
 * Safety words (PACKAGE.md rules 1-3; OD-2026-11-29-001, OD-2026-10-06-024,
 * OD-2026-11-10-002):
 *   - a USA Boxing restriction is "No sparring" (a stop);
 *   - a training hold is "Training hold, your call" (a warning; the coach decides;
 *     "Training hold" is the one name on every screen, OD-2026-10-17-001 ruling 1);
 *   - a kept tap is "kept, not saved yet" until the server answers.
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
  noSessionOfYours: 'You have no session running',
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
  timerStale: 'Last reading. It could not be read again.',
  timeNotRead: 'The time could not be read.',
  lastReading: 'Last reading',
  readAt: (at: string) => `Read ${at}`,
  lastRead: (at: string) => `Last read ${at}`,
  lastReadUnknownTime: 'Last read earlier',
  tryAgain: 'Try again',
  tryingAgain: 'Trying again...',
  clockLabel: 'The clock. Tap to change it.',
  clockName: 'The clock.',

  reached: 'reached',
  now: 'now',
  noStepsToday: 'No steps today',
  stepsNotRead: 'The steps could not be read.',

  /* ---- the room (a2). Words from the design (docs/lane-briefs/chalkboard/
     chalkboard-live.html) unless PACKAGE.md's failed-read table gives its own. ---- */
  classNotRead: "Could not read today's class",
  noClassToday: 'No class today',

  checkFirst: 'Check before contact',
  /* Holds and USA Boxing restrictions are two reads; each failure names what it could not read. */
  checkFailed: { holds: 'Could not check holds', restrictions: 'Could not check restrictions', both: 'Could not check holds and restrictions' },
  neverRead: { holds: 'Holds not read. Check before contact.', restrictions: 'Restrictions not read. Check before contact.', both: 'Holds and restrictions not read. Check before contact.' },
  noSparring: 'No sparring',
  holdYourCall: 'Training hold, your call',
  holdShort: 'Training hold',
  holdsNotRead: 'Holds not read',
  notReadWhat: { holds: 'Holds not read', restrictions: 'Restrictions not read', both: 'Holds and restrictions not read' },
  lastKnownShort: 'Last known',
  lastKnown: (at: string) => `Last known ${at}`,
  notHereYetShort: '(not here yet)',
  openList: 'Open the list.',
  more: (n: number) => `+${n} more`,

  here: 'Here',
  notHereYet: 'Not here yet',
  saving: 'Saving',
  kept: 'Kept, not saved yet',
  refused: 'Refused: look again',
  hereHoldUnknown: 'Here, ? hold',
  notHereHoldUnknown: 'Not here yet, ? hold',
  nobodyFlagged: { holds: 'no holds', restrictions: 'no restrictions', both: 'nobody flagged' },
  whosHere: "Who's here",
  hereCount: (n: number, of: number) => `${n} of ${of}`,
  /* With no due number yet (PR d brings one): the tags on Here, never "of" the roster. */
  hereNow: (n: number) => `${n} here`,
  /* The other side of a tag, from the register (the coach home's roster rows, CoachWorkspace.tsx). */
  away: {
    notHereYet: 'Not here yet',
    noMarkYet: 'No mark yet',
    absent: 'Absent',
    excused: 'Excused',
    notYourAthlete: 'Not your athlete',
    registerUnavailable: 'Register unavailable',
    registerLoading: 'Loading the register',
    /* Marked present today, not counted on the floor (CHALKBOARD-1 PR b3, OD-2026-11-25-002): the first only
       when the schedule shows the present mark on a class not yet started; the day's record says no more. */
    checkedInNotStarted: 'Checked in, class not started',
    markedPresent: 'Marked present today',
    /* Who is on the floor not read yet, or never answered: the tag claims neither side. */
    floorLoading: 'Still reading',
    floorUnavailable: 'Not read',
  },
  nobodyDue: 'Nobody is due today. Anyone who walks in shows up here.',

  dialNotRead: 'Not read',
  dialLoading: '…',
  dialSrLoading: (label: string) => `${label}: still reading.`,
  dialNone: 'No class',
  dialOf: (value: number, of: number) => `${value} of ${of}`,
  dialSr: (label: string, text: string) => `${label}: ${text}.`,
  dialSrNotRead: (label: string) => `${label}: could not be read.`,

  needsYou: 'Needs you',
  notChecked: 'Not checked',
  needsYouSr: (n: number) => `Needs you: ${n}.`,
  needsYouUrgent: 'A safety report is among them.',
  needsYouNotChecked: 'Needs you: not checked.',

  newAlert: (count: number) => (count > 1 ? `${count} NEW` : 'NEW'),
  andMore: (n: number) => `, and ${n} more`,
  open: 'Open',
  alertKind: { pain: 'Pain report', escalation: 'Escalation', family: 'Family report' },
  alertsNotChecked: 'Could not check for new alerts',

  noWifi: (since: string) => `No wifi since ${since}.`,
  noWifiNoTime: 'No wifi.',
  keptTaps: (n: number) => `${n} tap${n === 1 ? '' : 's'} kept, not saved yet.`,
  readFailed: (what: string) => `${what} could not be read.`,
  nobodyMarkedFine: 'Nobody is marked fine.',
  backOnline: 'Back online.',
  tapsSaved: (n: number) => `${n} tap${n === 1 ? '' : 's'} saved.`,
  tapsRefused: (n: number) => `${n} tap${n === 1 ? '' : 's'} refused: look again.`,

  noticesNotRead: 'Notices could not be read',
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
