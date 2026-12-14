import { addGymDays, formatGymDateNumeric, formatGymMonthDay, formatGymTimeOfDay, formatGymWeekday, gymDayIso, parseInstantAsGymTime } from '@/src/lib/gymTime';
import { instantMs } from '@/src/shared/sessionClassChoice';

/**
 * WHICH CLASSES THE COACH BOARD LISTS, AND WHAT IT SAYS ABOUT THEM (BOARDCLASS-1).
 *
 * No markup here: the rules that pick the classes and the words to show, so the board can be drawn
 * again in another look and take these as they are. Nothing is read here either; the coach page
 * passes in what its one schedule read returned.
 *
 * The schedule reply holds every class in the gym for a coach (app/api/pilot/scheduler/route.ts),
 * so "mine" is decided here with the server's own rule (actorRunsClass in src/server/pilot/access.ts):
 * the coach, the cover coach or the one who scheduled it. With no account id known yet nothing is
 * marked and nothing is guessed.
 */

export interface BoardClassInput {
  readonly class_id: string;
  readonly title: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly location?: string;
  readonly status: 'open' | 'full' | 'cancelled';
  readonly plan_name?: string | null;
  /** The newest version's id of that plan, for the steps (BOARDCLASS-1 PR b). */
  readonly plan_script_id?: string | null;
  readonly coach_account_id?: string | null;
  readonly covering_coach_account_id?: string | null;
  readonly scheduled_by_account_id?: string | null;
}

export interface BoardClassLine {
  readonly id: string;
  readonly title: string;
  /** "6:00 PM - 7:00 PM". */
  readonly time: string;
  /** "Workout: <plan name>" or "No workout picked". */
  readonly workout: string;
  readonly cancelled: boolean;
  /** The plan's newest version id, or null for no workout picked. */
  readonly scriptId: string | null;
  /** Not this coach's class: marked, and never linked. */
  readonly otherCoach: boolean;
  /** The class screen on this class; null on a cancelled class and on another coach's. */
  readonly href: string | null;
}

export type BoardReadState = 'loading' | 'loaded' | 'error';

export interface ClassBoardView {
  readonly state: BoardReadState;
  readonly lines: readonly BoardClassLine[];
  /** The one sentence for the state ("No more classes today."), or ''. */
  readonly message: string;
  /** Said when a later read failed and the list is the last good one, or ''. */
  readonly oldNote: string;
}

export const BOARD_WORDS = {
  loading: "Loading today's classes...",
  failed: "Today's schedule could not be loaded.",
  none: 'No class is scheduled today.',
  noneForYou: 'No class is scheduled for you today.',
  over: 'No more classes today.',
  /** Said when another coach's class is still listed below it. */
  overYours: 'You have no more classes today.',
  otherCoach: "Another coach's class",
  cancelled: 'Cancelled',
  noWorkout: 'No workout picked',
  mayBeOld: 'This may be out of date: the schedule could not be read again.',
  /** After the coach's last class: the schedule says its time has passed, not that it ran (CHALKBOARD-1 PR b2). */
  timeOver: 'Its time is over.',
} as const;

/**
 * "Next class: Open gym, 6:45 PM", or on a later day "Next class: Week 1 Wednesday, Wednesday Dec 16, 5:30 PM".
 * A title that already ends with the start time (a private session: "Private session: <athlete>, 5:30 PM")
 * says it once: "Next class: Private session: <athlete>, 5:30 PM, Wednesday Dec 16".
 */
export function nextClassWords(next: NextClassLine): string {
  if (next.title.endsWith(`, ${next.startTime}`)) return `Next class: ${next.title}${next.day ? `, ${next.day}` : ''}`;
  return `Next class: ${next.title}, ${next.day ? `${next.day}, ` : ''}${next.startTime}`;
}

const SAFETY_MS = 1000;

function runsClass(accountId: string, item: BoardClassInput): boolean {
  return item.coach_account_id === accountId
    || item.scheduled_by_account_id === accountId
    || item.covering_coach_account_id === accountId;
}

function hasEnded(item: BoardClassInput, nowMs: number): boolean {
  const end = instantMs(item.end_at);
  return Number.isFinite(end) && end <= nowMs;
}

/** The classes that start on the gym's day of `nowMs`, in start order: the board and the list below it both draw from this. */
export function classesToday<T extends BoardClassInput>(classes: readonly T[], nowMs: number): T[] {
  const day = formatGymDateNumeric(new Date(nowMs));
  return classes
    .filter((item) => item && typeof item.start_at === 'string' && formatGymDateNumeric(item.start_at) === day)
    .sort((left, right) => instantMs(left.start_at) - instantMs(right.start_at));
}

function boardLine(item: BoardClassInput, otherCoach: boolean, titleOf: (item: BoardClassInput) => string): BoardClassLine {
  const cancelled = item.status === 'cancelled';
  const start = formatGymTimeOfDay(item.start_at) ?? item.start_at;
  const end = formatGymTimeOfDay(item.end_at) ?? item.end_at;
  return {
    id: item.class_id,
    title: titleOf(item),
    time: `${start} - ${end}`,
    workout: item.plan_name ? `Workout: ${item.plan_name}` : BOARD_WORDS.noWorkout,
    cancelled,
    scriptId: item.plan_script_id ?? null,
    otherCoach,
    href: cancelled || otherCoach ? null : `/coach/class?class=${encodeURIComponent(item.class_id)}`,
  };
}

export function buildClassBoard(args: {
  readonly state: BoardReadState;
  readonly classes: readonly BoardClassInput[];
  /** The signed-in coach's account id; '' until known. */
  readonly accountId: string;
  readonly nowMs: number;
  /** The title as the workspace words it (a private session names its athlete). */
  readonly titleOf: (item: BoardClassInput) => string;
  readonly mayBeOld?: boolean;
}): ClassBoardView {
  const { state, classes, accountId, nowMs, titleOf } = args;
  if (state === 'loading') return { state, lines: [], message: BOARD_WORDS.loading, oldNote: '' };
  if (state === 'error') return { state, lines: [], message: BOARD_WORDS.failed, oldNote: '' };

  const known = accountId.trim() !== '';
  const all = classesToday(classes, nowMs);
  const mine = known ? all.filter((item) => runsClass(accountId, item)) : all;
  const others = known ? all.filter((item) => !runsClass(accountId, item)) : [];
  const line = (item: BoardClassInput, otherCoach: boolean) => boardLine(item, otherCoach, titleOf);
  const lines = [
    ...mine.filter((item) => !hasEnded(item, nowMs)).map((item) => line(item, false)),
    ...others.filter((item) => !hasEnded(item, nowMs)).map((item) => line(item, true)),
  ];
  let message = '';
  // A cancelled class is not one left to run: with a 5 PM class over and a cancelled 7 PM still
  // listed, the day's sentence is still "No more classes today" (CHALKBOARD-1 PR b2, change 2).
  const held = mine.filter((item) => item.status !== 'cancelled');
  const othersLeft = others.some((item) => !hasEnded(item, nowMs));
  if (all.length === 0) message = BOARD_WORDS.none;
  else if (mine.length === 0) message = known && lines.length === 0 ? BOARD_WORDS.noneForYou : '';
  else if (mine.every((item) => hasEnded(item, nowMs)) || (held.length > 0 && held.every((item) => hasEnded(item, nowMs)))) {
    message = othersLeft ? BOARD_WORDS.overYours : BOARD_WORDS.over;
  }
  return { state, lines, message, oldNote: args.mayBeOld ? BOARD_WORDS.mayBeOld : '' };
}

/**
 * The next moment the board's answer can change without a new read: the earliest end of a class
 * today that has not ended, or midnight at the gym. `midnight` says it was the day change, which is
 * also when the schedule is read again.
 */
export function nextBoardMoment(classes: readonly BoardClassInput[], nowMs: number): { readonly at: number; readonly midnight: boolean } {
  const tomorrow = gymDayIso(addGymDays(new Date(nowMs), 1));
  const midnightAt = (tomorrow ? parseInstantAsGymTime(`${tomorrow}T00:00:00`)?.getTime() : undefined) ?? nowMs + 60 * 60 * 1000;
  let at = midnightAt;
  for (const item of classesToday(classes, nowMs)) {
    const end = instantMs(item.end_at);
    if (Number.isFinite(end) && end > nowMs && end < at) at = end;
  }
  return { at: at + SAFETY_MS, midnight: at === midnightAt };
}

/* THE DAY AFTER THE COACH'S LAST CLASS, AND A DAY WITH NONE (CHALKBOARD-1 PR b2). Worked out from the
   classes themselves, from the same schedule read: nothing new is read. */

export interface NextClassLine extends BoardClassLine {
  /** "6:45 PM". */
  readonly startTime: string;
  /** '' for today, else "Wednesday Dec 16". */
  readonly day: string;
}

export interface BoardDay {
  /** The coach's class today, not cancelled, that ended last; null when none has ended. */
  readonly ended: BoardClassLine | null;
  /** The coach's next class, not cancelled, today or a later day; null when the schedule holds none. */
  readonly next: NextClassLine | null;
  /** A class of the coach's today, not cancelled, has not ended. */
  readonly left: boolean;
}

/**
 * The day as it stands for this coach; null until the account id is known. `today` is today's list as
 * the page already worked it out (`classesToday`, once per read or clock change); `classes` is every
 * class the schedule read returned, looked through only for the next class, by instants, formatting
 * nothing but the one found. The page calls this on every draw.
 */
export function buildBoardDay(args: {
  readonly today: readonly BoardClassInput[];
  readonly classes: readonly BoardClassInput[];
  readonly accountId: string;
  readonly nowMs: number;
  readonly titleOf: (item: BoardClassInput) => string;
}): BoardDay | null {
  const { classes, accountId, nowMs, titleOf } = args;
  if (accountId.trim() === '') return null;
  const held = (item: BoardClassInput) => item && runsClass(accountId, item) && item.status !== 'cancelled';
  const today = args.today.filter(held);
  const ended = today
    .filter((item) => hasEnded(item, nowMs))
    .sort((left, right) => instantMs(right.end_at) - instantMs(left.end_at))[0];
  let upcoming: BoardClassInput | undefined;
  let upcomingMs = Infinity;
  for (const item of classes) {
    if (!held(item) || typeof item.start_at !== 'string') continue;
    const start = instantMs(item.start_at);
    if (start > nowMs && start < upcomingMs) {
      upcoming = item;
      upcomingMs = start;
    }
  }
  let next: NextClassLine | null = null;
  if (upcoming) {
    const sameDay = gymDayIso(upcoming.start_at) === gymDayIso(new Date(nowMs));
    next = {
      ...boardLine(upcoming, false, titleOf),
      startTime: formatGymTimeOfDay(upcoming.start_at) ?? upcoming.start_at,
      day: sameDay ? '' : [formatGymWeekday(upcoming.start_at), formatGymMonthDay(upcoming.start_at)].filter(Boolean).join(' '),
    };
  }
  return {
    ended: ended ? boardLine(ended, false, titleOf) : null,
    next,
    left: today.some((item) => !hasEnded(item, nowMs)),
  };
}

export type BoardDayView = 'after' | 'none';

/**
 * Which of the two views the board draws, or null for neither. Both need the session read answered
 * with none running, the schedule and the coach's account read, and no class of the coach's left
 * today. A read still out or failed is never taken for "no class".
 */
export function boardDayView(args: {
  readonly sessionLoaded: boolean;
  readonly sessionLive: boolean;
  readonly scheduleLoaded: boolean;
  readonly accountLoaded: boolean;
  readonly day: BoardDay | null;
}): BoardDayView | null {
  const { day } = args;
  if (!args.sessionLoaded || args.sessionLive || !args.scheduleLoaded || !args.accountLoaded || !day || day.left) return null;
  return day.ended ? 'after' : 'none';
}
