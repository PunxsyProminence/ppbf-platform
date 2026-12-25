'use client';

import { useCallback, useRef, useState } from 'react';

import { useBoardSession } from './BoardRoleGate';
import { useRereadOnReturn } from './useRereadOnReturn';
import { apiBase } from '@/lib/apiBase';
import { formatGymTimeOfDay } from '@/src/lib/gymTime';

/**
 * WHAT IS RUNNING ON THE FLOOR NOW, AND HOW MANY ARE HERE (lane W4-3, FN-4b; GO on #2192, 7206014991).
 * It reads GET /api/pilot/on-the-floor/classes (FN-4a) when the page opens and on each return to it; nothing
 * polls (FN0-Q2 A, QF A; OVERWATCH on #2634, 7633144117). The server cuts the answer by role, and this renders only what it is given:
 *   - the board: the classes, the rounds, and one total floored at 5 ("Suppressed" for 0 to 4, flag 3);
 *   - staff-role and volunteer accounts: the classes with each one's count, and the rounds;
 *   - coaches and gym admins, inside OnTheFloorStaffLine: the classes and the rounds above the names.
 * THE WORDS are QH's, as proposed in section 9.6 and approved in the GO. A round is shown as read, with
 * the time it was read (QF A). A failed, unfinished or malformed read never reads as a number or a zero
 * (FN-0 F15): the whole line says it could not be checked. No name, id or initials reach this line, and
 * nothing is kept in device storage (F10). A neutral line at the floor size, with no warning colour.
 */

export const CLASSES_LINE_WORDS = {
  checking: 'Checking who is on the floor...',
  failed: 'Who is on the floor could not be checked.',
  none: 'No class is running now.',
  running: 'Running now: ',
  total: 'On the floor now: ',
  suppressed: 'Suppressed',
} as const;

const BOARD_FLOOR = 5;

interface ClassShown {
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly room: string;
  readonly count: number | null;
}

interface RoundShown {
  readonly tvName: string;
  readonly phase: string;
  readonly round: number;
  readonly roundsTotal: number;
}

/** Who the answer is for; each mount names its reader, and the answer must have that reader's shape. */
export type ClassesReader = 'board' | 'staff' | 'coach';

/** The round clock's phases (gym-tv-timer roundTimers.d.ts). Only a round being worked or rested is read out. */
const PHASES = new Set(['ready', 'work', 'rest', 'done', 'ended']);
const READ_OUT_PHASES = new Set(['work', 'rest']);

export interface ClassesRead {
  readonly at: string;
  readonly classes: readonly ClassShown[];
  readonly rounds: readonly RoundShown[];
  readonly total: string | null;
}

export type ClassesState = LineRead<ClassesRead>;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const whole = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const named = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const time = (value: unknown): string | null =>
  // An instant with its zone (the route sends toISOString()); a time with no zone would read in the device's.
  (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)
    ? formatGymTimeOfDay(value)
    : null);

function parseClass(value: unknown): ClassShown | null {
  const row = record(value);
  if (!row || !named(row.title) || typeof row.room !== 'string') return null;
  const start = time(row.start_at);
  const end = time(row.end_at);
  if (!start || !end || ('count' in row && !whole(row.count))) return null;
  return { title: row.title, start, end, room: row.room.trim(), count: 'count' in row ? (row.count as number) : null };
}

function parseRound(value: unknown): RoundShown | null {
  const row = record(value);
  if (!row || !named(row.tv_name) || typeof row.phase !== 'string' || !PHASES.has(row.phase)) return null;
  if (!whole(row.round) || !whole(row.rounds_total) || row.rounds_total < 1 || row.round > row.rounds_total) return null;
  return { tvName: row.tv_name, phase: row.phase, round: row.round, roundsTotal: row.rounds_total };
}

/** The board's total: a number only from 5 up, "Suppressed" only for the suppressed shape; else malformed. */
function parseTotal(value: unknown): string | null {
  const total = record(value);
  if (total?.status === 'insufficient_data' && total.count === null) return CLASSES_LINE_WORDS.suppressed;
  if (total?.status === 'available' && whole(total.count) && total.count >= BOARD_FLOOR) return String(total.count);
  return null;
}

/**
 * The reader's shape is checked here too, not only on the server (route.ts): the board's answer has a
 * total and no per-class count (flags 3 and 4); staff and volunteers have a count on every class and no
 * total; coaches and gym admins have neither (QG A). Any other shape is a malformed answer.
 */
export function parseClassesRead(payload: unknown, reader: ClassesReader): ClassesRead | null {
  const body = record(payload);
  const at = body ? time(body.read_at) : null;
  if (!body || body.ok !== true || !at || !Array.isArray(body.classes) || !Array.isArray(body.rounds)) return null;
  const classes = body.classes.map(parseClass);
  const rounds = body.rounds.map(parseRound);
  const total = 'total' in body ? parseTotal(body.total) : null;
  if (classes.some((item) => !item) || rounds.some((item) => !item) || ('total' in body && !total)) return null;
  const counted = reader === 'staff';
  if ((reader === 'board') !== (total !== null) || classes.some((item) => (item?.count !== null) !== counted)) return null;
  return { at, classes: classes as ClassShown[], rounds: rounds as RoundShown[], total };
}

/** How long a floor read may go unanswered before the line says it could not be checked. */
export const FLOOR_READ_WAIT_MS = 15_000;

export type LineRead<T> = { readonly state: 'loading' } | { readonly state: 'failed' } | { readonly state: 'read'; readonly read: T };

/**
 * One "on the floor" line's read (12C-F2): when it opens and on each return to it, never on a timer
 * (OVERWATCH on #2634, 7633144117). `read` answers, or throws when it could not. A re-read that fails, or has
 * no answer after FLOOR_READ_WAIT_MS, takes the old line down for "could not be checked"; an answer after that
 * is still shown. The wait runs from the first unanswered read, so returning again and again cannot keep an old
 * line up. `read` must be a stable callback; an aborted read never lands.
 */
export function useFloorLineRead<T>(read: (signal: AbortSignal) => Promise<T>): LineRead<T> {
  const [state, setState] = useState<LineRead<T>>({ state: 'loading' });
  // On both clocks: the wall clock can be set back, and the other may stop while a tablet sleeps.
  const waitingSince = useRef<{ readonly wall: number; readonly steady: number } | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    const now = { wall: Date.now(), steady: performance.now() };
    waitingSince.current ??= now;
    const gone = Math.max(0, now.wall - waitingSince.current.wall, now.steady - waitingSince.current.steady);
    const overdue = setTimeout(() => {
      if (!signal.aborted) setState({ state: 'failed' });
    }, Math.max(0, FLOOR_READ_WAIT_MS - gone));
    signal.addEventListener('abort', () => clearTimeout(overdue), { once: true });
    let next: LineRead<T>;
    try {
      next = { state: 'read', read: await read(signal) };
    } catch {
      next = { state: 'failed' };
    }
    if (signal.aborted) return;
    clearTimeout(overdue);
    waitingSince.current = null;
    setState(next);
  }, [read]);
  useRereadOnReturn(load);
  return state;
}

/** One GET of the classes line; throws when it fails or its answer does not have the reader's shape. */
export async function readFloorClasses(reader: ClassesReader, signal: AbortSignal): Promise<ClassesRead> {
  const response = await fetch(`${apiBase()}/api/pilot/on-the-floor/classes`, { credentials: 'include', cache: 'no-store', signal });
  const read = response.ok ? parseClassesRead(await response.json(), reader) : null;
  if (!read) throw new Error('The classes could not be read.');
  return read;
}

/**
 * The line's sentences for one read. Only a round being worked or rested is read out, paused or not, as
 * "round n of N" as read. A clock not started, finished or ended has no words in QH and is left out.
 */
export function classesLineSentences(read: ClassesRead): string[] {
  const classes = read.classes.length === 0
    ? [CLASSES_LINE_WORDS.none]
    : read.classes.map((item) =>
      [`${CLASSES_LINE_WORDS.running}${item.title}`, `${item.start} to ${item.end}`, item.room, item.count === null ? '' : `${item.count} here`]
        .filter(Boolean)
        .join(', '));
  const rounds = read.rounds
    .filter((item) => READ_OUT_PHASES.has(item.phase) && item.round >= 1)
    .map((item) => `${item.tvName}: round ${item.round} of ${item.roundsTotal} (at ${read.at})`);
  return [...classes, ...rounds, ...(read.total ? [`${CLASSES_LINE_WORDS.total}${read.total}`] : [])];
}

export function FloorLines({ lines, busy }: { readonly lines: readonly string[]; readonly busy: boolean }) {
  return (
    <div aria-live="polite" aria-busy={busy}>
      {lines.map((line, index) => (
        <p key={index} className="t-body" style={{ fontSize: 'var(--t-md)' }}>{line}</p>
      ))}
    </div>
  );
}

/** The line on the staff-role and volunteer home, and inside the board's wrapper below. */
export default function OnTheFloorClassesLine({ reader, className = '' }: { readonly reader: 'board' | 'staff'; readonly className?: string }) {
  const classes = useFloorLineRead(useCallback((signal: AbortSignal) => readFloorClasses(reader, signal), [reader]));
  const lines = classes.state === 'loading'
    ? [CLASSES_LINE_WORDS.checking]
    : classes.state === 'failed' ? [CLASSES_LINE_WORDS.failed] : classesLineSentences(classes.read);
  return (
    <section aria-label="What is running on the floor" className={`mat-leather rounded-[var(--r-lg)] p-[var(--s4)] ${className}`.trim()}>
      <FloorLines lines={lines} busy={classes.state === 'loading'} />
    </section>
  );
}

/** The board's mount: a board reader only. A platform owner on /board does not get it (GO 7206014991). */
export function BoardOnTheFloorLine({ className }: { readonly className?: string }) {
  const session = useBoardSession();
  return session?.role === 'board' ? <OnTheFloorClassesLine reader="board" className={className} /> : null;
}
