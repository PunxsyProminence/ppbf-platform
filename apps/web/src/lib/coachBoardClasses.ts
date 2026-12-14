import { addGymDays, formatGymDateNumeric, formatGymTimeOfDay, gymDayIso, parseInstantAsGymTime } from '@/src/lib/gymTime';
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
} as const;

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
  const line = (item: BoardClassInput, otherCoach: boolean): BoardClassLine => {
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
  };
  const lines = [
    ...mine.filter((item) => !hasEnded(item, nowMs)).map((item) => line(item, false)),
    ...others.filter((item) => !hasEnded(item, nowMs)).map((item) => line(item, true)),
  ];
  let message = '';
  if (all.length === 0) message = BOARD_WORDS.none;
  else if (mine.length === 0) message = known && lines.length === 0 ? BOARD_WORDS.noneForYou : '';
  else if (mine.every((item) => hasEnded(item, nowMs))) message = lines.length > 0 ? BOARD_WORDS.overYours : BOARD_WORDS.over;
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
