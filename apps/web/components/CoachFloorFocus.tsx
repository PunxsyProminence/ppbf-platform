'use client';

import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { startClassSession, unconfirmedStartWords } from '@/src/client/startClassSession';
import { defaultClassChoice, instantMs } from '@/src/shared/sessionClassChoice';
import { STEP_WORDS, type BoardPlan, type StepsBoardView } from '@/src/lib/coachBoardSteps';
import { BOARD_WORDS, boardDayView, nextClassWords, type BoardDay, type ClassBoardView } from '@/src/lib/coachBoardClasses';
import { holdsUnsetMinutes } from '@/src/lib/sessionScriptWords';
import {
  BoardMessage,
  BrassButton,
  ClassBoard,
  ConnectionStrip,
  Dial,
  NameTag,
  Rack,
  StepLine,
  StepNow,
  Stopwatch,
  W,
  type Away,
  type ClockFace,
  type DialReading,
} from './class-board';
import { ON_THE_FLOOR_WORDS, type FloorRead } from './OnTheFloorStaffLine';
import { fetchTieableClasses } from './SessionClassPicker';
import { TAGS_NOT_READ_YET, tagWords, type SafetyTags } from './useSafetyTags';

/**
 * THE FLOOR, AS A COMMAND BOARD.
 *
 * The coach dashboard used to open on three stacked report panels, a summary
 * strip, a mode toggle, nine tabs and nine quick actions -- about two and a half
 * screens before the roster. This board sits at the top of the dashboard and
 * answers, on one screen of a gym tablet: who is on today, what needs me right
 * now, and how do I start the session. Layout is Jason's call of 2026-10-03:
 * the Canva Command Center panel board ("B": gauges along the top, three
 * columns below), after he had first asked to get away from columns.
 *
 * IT READS AND WRITES ONLY ONE THING OF ITS OWN: Start a session (#1523). On a
 * tap with no live session it reads the gym's plan list and, when there are
 * none, starts a plain session through the runs route -- the same route and role
 * gate the session page uses. Every other value arrives as a prop from
 * CoachWorkspace, which loads it through its own calls and role gates.
 * coachFloorFocus.test.tsx pins all of it.
 *
 * THE "NEEDS YOU NOW" CARD LEFT THE BOARD (lane 6C7, AS-7 step 7b): it is the
 * home's strip now, at the top of the page (CoachNeedsYouStrip.tsx; stage 2
 * section 3.4 row 11, "Kept, widened"; Q6 = A), with its counts. The board's
 * "Needs you" gauge went with it: the strip's counts say the same, per list.
 *
 * NOTHING HERE REPEATS A SENTENCE OR A HEADING THE PANELS BELOW ALREADY SAY:
 * the session line lives in the panel and the Session gauge says none /
 * running / paused; a waiting or failed feed is named in a label over a
 * generic heading, so no heading here carries a panel's name. A coach seeing
 * the same line twice is noise, and coach-journey.spec.ts finds each once.
 *
 * A READ THAT FAILED IS NEVER 0. A gauge whose count was not read shows "?" and
 * says why, never 0 (the strip keeps the same rule for its counts).
 *
 * NO GAUGE INVENTS A VALUE. Each one is a count the workspace already holds.
 * The only dial with a needle is readings-out-of-roster, the one gauge that
 * has a real scale; the others are counters.
 *
 * READINESS, NOT CLEARANCE. The roster marks are the readiness the dashboard
 * already reads (a fresh, validated check-in). UNKNOWN is shown as "no reading",
 * never as fine. Medical clearance is not on this screen: the dashboard does not
 * read it, and showing it would need a read this view is not allowed to add.
 */

export type FocusTone = 'cleared' | 'monitor' | 'restricted' | 'neutral';

const TONE_GLYPH: Record<FocusTone, string> = {
  cleared: '✓',
  monitor: '◉',
  restricted: '▲',
  neutral: '◌',
};

export interface FocusBadge {
  readonly tone: FocusTone;
  readonly label: string;
}

export interface FocusDetail {
  readonly label: string;
  readonly value: string;
  /** Rendered quieter: a value that is absent or unknown rather than recorded. */
  readonly muted?: boolean;
}

export interface FocusItem {
  readonly id: string;
  /** What kind of thing this is, as the coach reads it: "Pain report". */
  readonly kind: string;
  /** Pain and safety items are marked urgent (the rust edge); their badge tone is set per item. */
  readonly urgent: boolean;
  readonly title: string;
  readonly meta: string;
  readonly badge?: FocusBadge;
  readonly details: readonly FocusDetail[];
  readonly body?: string;
  readonly note?: string;
  /** The real acknowledge, where the backend has one. Absent otherwise. */
  readonly acknowledge?: {
    readonly busy: boolean;
    readonly disabled: boolean;
    readonly onAcknowledge: () => void;
    readonly error?: string;
  };
  /** athleteId: the athlete the page behind the link should open on, handed
      over in page memory and never put in the address (decisionLoopArrival.ts). */
  readonly link?: { readonly href: string; readonly label: string; readonly athleteId?: string };
}

export interface FocusFeed {
  /** "Pain reports", "Safety escalations", "Family barrier reports". */
  readonly name: string;
  readonly state: 'loading' | 'error' | 'loaded';
  readonly error?: string;
  /** What a failed read must not be taken to mean. */
  readonly failureMeaning?: string;
  readonly onRetry?: () => void;
  readonly truncatedNote?: string;
}

export interface FocusAthlete {
  readonly id: string;
  readonly name: string;
  readonly readiness: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  /** A fresh check-in exists but its method is not validated, so it carries
   *  no band. Said as "Not validated", never as no reading and never as fine. */
  readonly unvalidatedReading?: boolean;
  /** The athlete's own check-in for the gym's today exists. A self-report is a
   *  reading for the count, said as "Checked in", and carries no band. */
  readonly checkedInToday?: boolean;
  /** false when the roster names this athlete but this coach is not theirs. */
  readonly isMine?: boolean;
  /** An admin marked this athlete inactive. They stay on the roster and in the
   *  count; the row says so rather than looking like everyone else. */
  readonly isInactive?: boolean;
}

export interface CoachFloorFocusProps {
  readonly athletes: readonly FocusAthlete[];
  readonly athletesState: 'loading' | 'error' | 'loaded';
  readonly athletesError?: string | null;
  readonly onSelectAthlete: (athleteId: string) => void;
  /** Whether the readiness feed answered. A failed read is not "0 readings". */
  readonly readinessState: 'loading' | 'error' | 'loaded';
  /** Whether the live-run read answered. A failed read is not "no session". */
  readonly sessionState: 'loading' | 'error' | 'loaded';
  readonly sessionLive: boolean;
  readonly sessionPaused?: boolean;
  /** Where the rest of the dashboard starts, for the "everything else" link. */
  readonly everythingElseHref: string;
  /** Where Start a session goes to pick a plan. Defaults to the session page; tests pass a spy. */
  readonly onGoToSessions?: () => void;
  /**
   * Where Start a session goes once a session is live (lane U2-6a): the class screen, told when the
   * session was already running so it says it was restored, not restarted. Tests pass a spy.
   */
  readonly onGoToClass?: (restored: boolean) => void;
  /** Today's classes for "Run the room", already decided (src/lib/coachBoardClasses.ts). Absent: not drawn. */
  readonly classBoard?: ClassBoardView;
  /** The workout's steps under the classes, already decided (src/lib/coachBoardSteps.ts). Absent: not drawn. */
  readonly stepsBoard?: StepsBoardView | null;
  readonly onRetrySteps?: () => void;
  readonly stepsReading?: boolean;
  /** Today's register (GET /api/pilot/coach/attendance-today): the last good read, kept when a later one fails. */
  readonly register?: RegisterRead;
  /** Who is on the floor (GET /api/pilot/on-the-floor, the workspace's one read): Here, its order and the count. */
  readonly floor?: FloorRead;
  /** Who is on a training hold or a medical restriction (useSafetyTags.ts, read by the workspace), and the line that says so. */
  readonly safety?: SafetyTags;
  /** Present marks on today's classes the schedule reply holds (a coach's own classes), not cancelled, with each class's start. */
  readonly todayPresent?: readonly { readonly athleteId: string; readonly startAt: string }[];
  /** The class the board shows: the live session's, or the coach's next one today. */
  readonly shownClass?: ShownClass | null;
  /** The live session as last read; null with none. */
  readonly liveRead?: LiveRead | null;
  /** The coach's own account read: until it answers, which of today's classes are this coach's is not known. */
  readonly accountRead?: 'loading' | 'loaded' | 'failed';
  /** The plan whose steps the board shows, as last read (the same read as `stepsBoard`). */
  readonly stepsPlan?: BoardPlan | null;
  /** The strip's Try again: reads again whatever failed (the session, the register and readiness, the schedule, the account, the floor). */
  readonly onRetryReads?: () => void;
  /** Those reads are still out: the strip's button says "Trying again..." and is off. */
  readonly readsRetrying?: boolean;
  /** The day for this coach, from the schedule read (src/lib/coachBoardClasses.ts `buildBoardDay`); null until known. */
  readonly day?: BoardDay | null;
  /** The saying for a day with no class (ruling 8), picked once the quotes read has settled; null until then. */
  readonly saying?: { line: string; by?: string } | null;
}

export type RegisterMark = 'present' | 'absent' | 'excused';
export interface RegisterRead {
  readonly state: 'loading' | 'loaded' | 'failed';
  /** null until one read has answered. */
  readonly last: {
    readonly marks: ReadonlyMap<string, RegisterMark>;
    readonly covered: ReadonlySet<string>;
  } | null;
}
export interface ShownClass {
  readonly id: string;
  readonly title: string;
  /** "6:00 PM - 7:00 PM", as the class list says it. */
  readonly time: string;
  readonly startAt: string;
  readonly href: string | null;
  readonly capacity: number | null;
  readonly registeredCount: number | null;
  /** Who is registered for it; null when the schedule did not say. */
  readonly registered: ReadonlySet<string> | null;
  /** Its own register marks from the schedule reply; null or absent when the schedule did not say. */
  readonly marks?: ReadonlyMap<string, RegisterMark> | null;
}
export interface LiveRead {
  readonly currentBlockId: string | null;
  readonly elapsedSeconds: number;
  /** When the run was last read; the board is an old reading of it, never a live count. */
  readonly readAt: string;
  /** The last re-read failed: what shows is the last good answer. */
  readonly mayBeOld: boolean;
  /** No class (open gym), or a class the schedule did not list. */
  readonly openGym: boolean;
  /** The session runs a plan (its steps are read for the clock); false for a plain session. */
  readonly planned: boolean;
}

/* The board's own words on the coach home (CHALKBOARD-1 PR b). */
const HOME = {
  floor: 'The Floor',
  openGym: 'Open gym',
  classRunning: 'Class running',
  safetyLink: 'See Athlete safety',
  readings: 'Readings',
  seats: 'Seats',
  readingsList: "Today's readings",
  backToPlan: 'Back to the plan',
  noRoster: 'No athletes are on the roster.',
  failed: {
    register: 'the register', readiness: 'readiness', session: 'whether a session is running', floor: 'who is on the floor',
    classes: "today's classes", account: 'which classes are yours',
  },
  /** With only another coach's class still to come (the class list has no sentence for it). */
  noClassForYou: 'No class for you today',
  /** Said in words when the clock cannot show it (its reads still out). */
  paused: 'Class paused',
} as const;
const SAFETY_HREF = '/coach/athlete-safety';

/** "The register, readiness and whether a session is running": one sentence's subject. */
function sayList(items: readonly string[]): string {
  const said = items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] ?? '';
  return said.charAt(0).toUpperCase() + said.slice(1);
}

const SESSIONS_HREF = '/coach/session-scripts';
/** The class screen, where a live session runs (lane U2-6a, Overwatch Q5 = A). */
const CLASS_HREF = '/coach/class';

/* The band, in the workspace's own words (the roster says "Readiness:
   GREEN"). Not "Ready": a readiness band is not clearance, and a word that
   sounds like clearance on a child's row is a false statement. */
const READINESS_MARK: Record<FocusAthlete['readiness'], FocusBadge> = {
  GREEN: { tone: 'cleared', label: 'Green' },
  YELLOW: { tone: 'monitor', label: 'Yellow' },
  RED: { tone: 'restricted', label: 'Red' },
  UNKNOWN: { tone: 'neutral', label: 'No reading' },
};
const UNVALIDATED_MARK: FocusBadge = { tone: 'neutral', label: 'Not validated' };
const CHECKED_IN_MARK: FocusBadge = { tone: 'neutral', label: 'Checked in' };

function readinessMark(athlete: FocusAthlete): FocusBadge {
  if (athlete.readiness !== 'UNKNOWN') return READINESS_MARK[athlete.readiness];
  if (athlete.unvalidatedReading) return UNVALIDATED_MARK;
  if (athlete.checkedInToday) return CHECKED_IN_MARK;
  return READINESS_MARK.UNKNOWN;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] ?? '' : '';
  return `${first}${last}`.toUpperCase();
}

/** A focus badge: its glyph and its word, never colour alone. The strip draws its items' badges with it. */
export function FocusBadgeMark({ badge }: { readonly badge: FocusBadge }) {
  const cls = `${badge.tone === 'neutral' ? 'badge badge--filed' : `badge badge--${badge.tone}`} coach-floor-focus__badge`;
  return (
    <span className={cls}>
      <i aria-hidden="true">{TONE_GLYPH[badge.tone]}</i>
      {badge.label}
    </span>
  );
}

export default function CoachFloorFocus({
  athletes,
  athletesState,
  athletesError,
  onSelectAthlete,
  readinessState,
  sessionState,
  sessionLive,
  sessionPaused = false,
  everythingElseHref,
  // A full page load, not the router: this component renders outside the app router in many
  // workspace tests, and the session page reads its live run on load either way.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  onGoToSessions = () => window.location.assign(SESSIONS_HREF),
  onGoToClass = (restored) => window.location.assign(restored ? `${CLASS_HREF}?restored=1` : CLASS_HREF),
  classBoard,
  stepsBoard,
  accountRead = 'loaded',
  onRetrySteps,
  stepsReading = false,
  register = { state: 'loading', last: null },
  floor = { state: 'loading', last: null },
  safety = TAGS_NOT_READ_YET,
  todayPresent = [],
  shownClass = null,
  liveRead = null,
  stepsPlan = null,
  onRetryReads,
  readsRetrying = false,
  day = null,
  saying = null,
}: CoachFloorFocusProps) {
  /* START A SESSION, ONE TAP (Jason 2026-10-12, "allow a plain session"; issue #1523, Q2 A).
     With no live session, the tap asks which plans the gym has: none, and it starts a plain
     session (no plan: the clock, pause, TV and finish) and goes to it; some, and it goes to the
     session page to pick one or start plain there. A failed read or start says so and leaves the
     page link beside it, so the coach is never stuck.
     THE CLASS (D4, OD-2026-10-21-002): the plain start is tied to today's class only when exactly
     one class of the coach's is under way (sessionClassChoice.ts); with no free class today (none,
     or each run by another live session) it starts as open gym; otherwise the session page asks. */
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  // The step whose note is open, by id; a step that is no longer listed closes with it.
  const [openStep, setOpenStep] = useState<string | null>(null);
  // One start per press. `starting` disables the button only after a render; two taps landing
  // before it would both start, so the in-flight mark is a ref (review 1 of #1523 PR 2).
  const inFlight = useRef(false);
  async function startSession() {
    if (inFlight.current) return;
    inFlight.current = true;
    setStarting(true);
    setStartError('');
    // Busy until the page changes: a navigation in flight is not a reason to offer the tap again.
    let leaving = false;
    let refusal = '';
    try {
      const list = await fetch(`${apiBase()}/api/pilot/session-scripts`, { credentials: 'include' });
      if (!list.ok) throw new Error('list');
      const payload = (await list.json()) as { scripts?: unknown[] };
      // Plans to pick from, or today's classes unreadable: the session page asks.
      const classes = (payload.scripts ?? []).length > 0 ? null : await fetchTieableClasses().catch(() => null);
      const choice = classes ? defaultClassChoice(classes, Date.now()) : undefined;
      if (choice === undefined) {
        leaving = true;
        onGoToSessions();
        return;
      }
      // The shared start (src/client/startClassSession.ts, lane U2-6a). Started, or already live
      // (a double tap, another tab): the class screen shows the live session (Overwatch Q5 = A).
      const outcome = await startClassSession({ scriptId: null, classId: choice });
      if (outcome.kind === 'started' || outcome.kind === 'already_live') {
        leaving = true;
        // Found after a lost answer (FLOOR-1): this press may have started it, so not "restored".
        onGoToClass(outcome.kind === 'already_live' && outcome.recovered !== true);
        return;
      }
      // No clear answer (lane FLOOR-1, 27D-F4): the start may have gone through, and the live session
      // was read again before this is said. Never "No session was started".
      if (outcome.kind === 'unconfirmed') {
        setStartError(`${unconfirmedStartWords(outcome.checked)}${outcome.checked ? ' Open the session page to start one.' : ''}`);
        return;
      }
      // A class refusal is worded by the route (another live session runs the class, and so on).
      refusal = outcome.kind === 'refused' && outcome.message ? ` ${outcome.message}` : '';
      throw new Error('start');
    } catch {
      setStartError(`No session was started.${refusal} Open the session page to start one.`);
    } finally {
      if (!leaving) {
        inFlight.current = false;
        setStarting(false);
      }
    }
  }

  // The list of readings, open on the board in place of the plan; focus goes back to what opened it.
  const [readingsOpen, setReadingsOpen] = useState(false);
  // By reference, not the focused element: a tablet's browser does not focus a tapped button.
  const openedBy = useRef<'dial' | 'more'>('dial');
  const dials = useRef<HTMLDivElement | null>(null);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const listHeading = useRef<HTMLHeadingElement | null>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (readingsOpen) listHeading.current?.focus();
    else if (wasOpen.current) {
      /* Back to what opened it, or else to the other one: a session that started while the list was open
         hides the dials on the phone, and a tablet hides the button (the dial opens the same list), also
         when the list was opened on a phone and the tablet was then turned. */
      const dial = dials.current?.querySelector('button') ?? null;
      // A browser without checkVisibility (Safari before 17.4): a hidden control has no boxes.
      const shown = (el: HTMLElement | null) => !!el && (el.checkVisibility ? el.checkVisibility() : el.getClientRects().length > 0);
      const order = openedBy.current === 'dial' ? [dial, moreButton.current] : [moreButton.current, dial];
      (order.find(shown) ?? order[0])?.focus();
    }
    wasOpen.current = readingsOpen;
  }, [readingsOpen]);
  // The same press closes it again; focus then stays on the control that was pressed.
  const openReadings = (by: 'dial' | 'more') => {
    openedBy.current = by;
    setReadingsOpen((open) => !open);
  };

  /* "Starts in 12 minutes" is said at this minute: the board draws it again each half minute, before a class,
     and while a tag says "Checked in, class not started" (it stops saying it once the class has started). */
  const [nowMs, setNowMs] = useState(() => Date.now());
  const counting = (!sessionLive && shownClass !== null) || todayPresent.some((mark) => instantMs(mark.startAt) > nowMs);
  useEffect(() => {
    if (!counting) return undefined;
    const tick = () => setNowMs(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [counting]);

  const rosterRead = athletesState === 'loaded';
  const readinessRead = rosterRead && readinessState === 'loaded';
  const withReading = athletes.filter(
    (athlete) => athlete.readiness !== 'UNKNOWN' || athlete.unvalidatedReading || athlete.checkedInToday,
  ).length;
  // Staff readings that carry no band; an athlete's own check-in is not one.
  const notValidatedReadings = athletes.filter(
    (athlete) => athlete.readiness === 'UNKNOWN' && athlete.unvalidatedReading,
  ).length;
  const readingsNote = !rosterRead
    ? athletesState === 'loading' ? 'Loading roster' : 'Roster not read'
    : readinessState === 'error'
      ? 'Readiness not read'
      : readinessState === 'loading'
        ? 'Checking readiness'
        : notValidatedReadings === 0 ? 'fresh check-ins' : `fresh check-ins, ${notValidatedReadings} not validated`;
  // The dial's note is short (Overwatch, PR b3): "1 not validated"; the list keeps the whole sentence.
  const dialNote = readinessRead && notValidatedReadings > 0 ? `${notValidatedReadings} not validated` : readingsNote;
  const readingsDial: DialReading = readinessRead
    ? { state: 'read', value: withReading, of: athletes.length }
    : athletesState === 'loading' || (rosterRead && readinessState === 'loading') ? { state: 'loading' } : { state: 'notRead' };
  // "No class" needs both the schedule and whose classes are whose.
  const classesKnown = classBoard?.state === 'loaded' && accountRead === 'loaded';
  const seatsDial: DialReading = shownClass
    ? shownClass.capacity != null && shownClass.registeredCount != null
      ? { state: 'read', value: shownClass.registeredCount, of: shownClass.capacity }
      : { state: 'notRead' }
    : (classesKnown && !sessionLive) || liveRead?.openGym ? { state: 'none' }
    : classBoard?.state === 'loading' || accountRead === 'loading' ? { state: 'loading' } : { state: 'notRead' };

  /* THE RACK (CHALKBOARD-1 PR b3). Here, its order and the count come only from who is on the floor
     (GET /api/pilot/on-the-floor), the gym's one answer under OD-2026-11-25-002: a family's own check-in
     counts from its class's start, a staff mark from when it is written, and on a session tied to a
     class a later Absent or Excused takes the child off. The other side of a tag says what the register
     and the schedule reply say. */
  const floorNames = floor.last;
  const onFloor = new Set((floorNames ?? []).map((athlete) => athlete.athlete_id));
  // After a good read, a failed one keeps each tag's last good side, "Last known".
  const floorOld = floor.state === 'failed';
  const registerMarks = register.last;
  const scheduleOld = !!classBoard?.oldNote;
  const awayOf = (athlete: FocusAthlete): { away: Away; lastKnown: boolean } => {
    if (!registerMarks) return { away: register.state === 'loading' ? 'registerLoading' : 'registerUnavailable', lastKnown: floorOld };
    const lastKnown = register.state === 'failed' || floorOld;
    const registered = shownClass?.registered?.has(athlete.id) === true;
    /* The class shown keeps its own mark from the schedule reply. A day's Absent or Excused, with no mark of
       the class's own, is another class's: for someone registered for this one it is "Not here yet". */
    const own = shownClass?.marks?.get(athlete.id);
    const day = registerMarks.marks.get(athlete.id);
    const elsewhere = (day === 'absent' || day === 'excused') && registered && !!shownClass?.marks;
    const mark = own ?? (elsewhere ? undefined : day);
    if (mark === 'present') {
      // Marked present, not counted on the floor: "class not started" only where the schedule shows it.
      const ahead = todayPresent.some((entry) => entry.athleteId === athlete.id && instantMs(entry.startAt) > nowMs);
      return { away: ahead ? 'checkedInNotStarted' : 'markedPresent', lastKnown };
    }
    if (mark) return { away: mark, lastKnown };
    if (!registerMarks.covered.has(athlete.id)) return { away: 'notYourAthlete', lastKnown };
    // "Not here yet" rests on who is registered, from the schedule: an old schedule makes it last known.
    return { away: registered ? 'notHereYet' : 'noMarkYet', lastKnown: lastKnown || (registered && scheduleOld) };
  };
  const tagOf = (athlete: FocusAthlete): { here: boolean; away: Away; lastKnown: boolean } => {
    // Never answered: no tag claims Here or away.
    if (!floorNames) return { here: false, away: floor.state === 'loading' ? 'floorLoading' : 'floorUnavailable', lastKnown: false };
    if (onFloor.has(athlete.id)) return { here: true, away: 'notHereYet', lastKnown: floorOld };
    return { here: false, ...awayOf(athlete) };
  };
  const tags = athletes.map((athlete) => ({ athlete, ...tagOf(athlete) }));
  // Someone the read counts who is not on this page's roster (added since it opened) is Here too, with no press.
  const rosterIds = new Set(athletes.map((athlete) => athlete.id));
  // Until the roster is read, every name the read counts is drawn this way, so the rack never shows a count with no names.
  const extraHere = (floorNames ?? []).filter((athlete) => !rosterRead || !rosterIds.has(athlete.athlete_id));
  const rank = (tag: (typeof tags)[number]) => (tag.here ? 0 : shownClass?.registered?.has(tag.athlete.id) ? 1 : 2);
  const racked = tags.map((tag, i) => ({ tag, i })).sort((a, b) => rank(a.tag) - rank(b.tag) || a.i - b.i).map(({ tag }) => tag);
  const hereShown = racked.filter((tag) => tag.here).length;
  const rosterTag = ({ athlete, here, away, lastKnown }: (typeof tags)[number]) => (
    <NameTag key={athlete.id} name={athlete.name} saved={here} away={away} lastKnown={lastKnown} notes={tagWords(safety.rowTags(athlete.id, true))} toggles={false} onPress={() => onSelectAthlete(athlete.id)} />
  );
  // Here first (the roster's, then the read's own names), then the rest. The read's names carry nothing else: no press.
  const extraTags = extraHere.map((athlete) => (
    <NameTag key={`floor-${athlete.athlete_id}`} name={athlete.full_name} saved away="notHereYet" lastKnown={floorOld} notes={tagWords(safety.rowTags(athlete.athlete_id, true))} toggles={false} />
  ));
  const rackTags = rosterRead
    ? [...racked.slice(0, hereShown).map(rosterTag), ...extraTags, ...racked.slice(hereShown).map(rosterTag)]
    : extraTags;
  // The count is the floor read's; a failed read is "Not read", while each tag keeps its last good side.
  const hereCount = floor.state === 'loaded' && floorNames ? floorNames.length : null;
  // Still being read, nothing failed: the loading word, not "Not read".
  const hereLoading = floor.state === 'loading';

  /* WHAT COULD NOT BE READ, said once in the strip. A failed read is never "none". */
  const failed = ([
    floor.state === 'failed' ? HOME.failed.floor : null,
    register.state === 'failed' ? HOME.failed.register : null,
    rosterRead && readinessState === 'error' ? HOME.failed.readiness : null,
    sessionState === 'error' || liveRead?.mayBeOld ? HOME.failed.session : null,
    // The title, the time, the clock, the seats and "Not here yet" come from the schedule.
    classBoard?.state === 'error' || scheduleOld ? HOME.failed.classes : null,
    accountRead === 'failed' ? HOME.failed.account : null,
  ] as (string | null)[]).filter((what): what is string => what !== null);
  const aboutPeople = failed.some((what) => what === HOME.failed.register || what === HOME.failed.readiness || what === HOME.failed.floor);
  // One failure, one Try again: the strip owns it.
  const strip = failed.length > 0 ? (
    <ConnectionStrip state={{ kind: 'readFailed', what: sayList(failed), aboutPeople }} onRetry={onRetryReads} retrying={readsRetrying} />
  ) : null;

  /* THE CLOCK. Before a class: when it starts. While a session runs: the plan time left as of the
     last read, with its time ("Read 5:42 PM"); it never counts on its own. */
  const blocks = stepsPlan?.blocks ?? [];
  const planSeconds = blocks.length > 0 && !holdsUnsetMinutes(blocks) ? Math.max(...blocks.map((block) => block.end_offset_min)) * 60 : null;
  // No clock while what it would say is still being read; a failed read says so, never "no class".
  let face: ClockFace | null = null;
  const stepsFailed = stepsBoard?.message === STEP_WORDS.failed || stepsBoard?.message === STEP_WORDS.notFound;
  if (sessionLive && liveRead) {
    face = liveRead.planned && !stepsPlan
      ? stepsFailed ? { kind: 'notRead', what: 'time' } : null
      : planSeconds === null
      ? { kind: 'noSetTime' }
      : liveRead.elapsedSeconds <= planSeconds
        ? { kind: 'plan', leftSeconds: planSeconds - liveRead.elapsedSeconds, ofSeconds: planSeconds }
        : { kind: 'over', overSeconds: liveRead.elapsedSeconds - planSeconds };
  } else if (shownClass && sessionState === 'loaded') {
    // "Starts in" only once it is known no session is running.
    face = { kind: 'before', minutes: (Date.parse(shownClass.startAt) - nowMs) / 60_000, startsAt: shownClass.startAt };
  } else if (sessionState === 'error' || classBoard?.state === 'error' || accountRead === 'failed') {
    face = { kind: 'notRead', what: 'time' };
  } else if (sessionState === 'loaded' && classesKnown && classBoard) {
    // "No class today" only when the gym has none; otherwise the class list's own sentence for the day.
    face = classBoard.message === BOARD_WORDS.none ? { kind: 'none' }
      : { kind: 'none', say: (classBoard.message || HOME.noClassForYou).replace(/\.$/, '') };
  }
  const stale = sessionLive && liveRead ? { at: liveRead.readAt, failed: liveRead.mayBeOld } : undefined;

  /* AFTER THE COACH'S LAST CLASS, AND A DAY WITH NO CLASS (CHALKBOARD-1 PR b2). Only once the session
     read has answered with none running, the schedule and the account are read, and no class of the
     coach's is left today: a read still out or failed is never taken for "no class". */
  const dayView = boardDayView({
    sessionLoaded: sessionState === 'loaded',
    sessionLive,
    scheduleLoaded: classBoard?.state === 'loaded',
    accountLoaded: accountRead === 'loaded',
    day,
  });
  const endedClass = dayView === 'after' ? day?.ended ?? null : null;
  // One sentence for the day, the clock's own.
  const daySentence = face?.kind === 'none' ? face.say ?? W.noClassToday : W.noClassToday;
  const nextLine = day?.next ? `${nextClassWords(day.next)}. ${day.next.workout}.` : undefined;

  const title = sessionLive
    ? shownClass?.title ?? (liveRead?.openGym ? HOME.openGym : HOME.classRunning)
    : endedClass?.title ?? shownClass?.title ?? (classBoard?.state === 'error' ? W.classNotRead : HOME.floor);
  // The workout is named once, by the steps' own heading (#2760's words), not again here. After
  // class it is named with the time, and only when there was one (Overwatch, change 4).
  const sub = endedClass
    ? endedClass.workout === BOARD_WORDS.noWorkout ? endedClass.time : `${endedClass.time}. ${endedClass.workout}`
    : shownClass?.time || undefined;

  const blockById = new Map(blocks.map((block) => [block.block_id, block]));
  const stepLines = stepsBoard && stepsBoard.steps.length > 0 ? (
    <ol className="cb-steps">
      {stepsBoard.steps.map((step) => {
        const block = blockById.get(step.id);
        const length = block && block.minutes_set !== false ? block.end_offset_min - block.start_offset_min : null;
        const sub = [step.minutes === `${length} min` ? null : step.minutes, step.contact].filter(Boolean).join(', ');
        return (
          <StepLine
            key={step.id}
            minutes={length}
            name={step.name}
            sub={sub}
            flag={step.drillWithdrawn ? STEP_WORDS.drillWithdrawn : undefined}
            open={openStep === step.id}
            onToggle={() => setOpenStep(openStep === step.id ? null : step.id)}
            detail={
              <div className="cb-home__note">
                {step.note.length > 0 ? (
                  <dl>
                    {step.note.map((line) => (
                      <div key={line.label}>
                        <dt>{line.label}</dt>
                        <dd>{line.value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : <p>{step.noNote}</p>}
              </div>
            }
          />
        );
      })}
    </ol>
  ) : null;

  /* Whether a session runs is said once, by the strip, with its one Try again; the steps keep
     their own sentence and button for the steps' own read. */
  const stepsMessage = stepsBoard && stepsBoard.message !== STEP_WORDS.sessionUnknown ? stepsBoard.message : '';
  const stepsOldNote = stepsBoard ? stepsBoard.oldNote.replace(STEP_WORDS.sessionMayBeOld, '').trim() : '';
  const stepsRetry = stepsBoard?.retrySteps && onRetrySteps ? (
    <button type="button" className="cb-chalk-btn" onClick={onRetrySteps} disabled={stepsReading}>
      {stepsReading ? W.tryingAgain : W.tryAgain}
    </button>
  ) : null;
  // A running step is drawn (StepNow below): the steps' notice then stands above it, not in the group.
  const runningShown = sessionLive && !!liveRead?.currentBlockId && blocks.some((block) => block.block_id === liveRead.currentBlockId);
  // The class's own line in today's list: Cancelled or another coach's, and its workout when the steps cannot name it.
  const shownLine = shownClass ? classBoard?.lines.find((line) => line.id === shownClass.id) ?? null : null;
  /* The plan picked for the class, said only before it and only while its steps are loading or could not
     be read: a running session may run another plan or none, and "No workout picked" says itself. */
  const stepsUnread = !!stepsBoard && ([STEP_WORDS.loading, STEP_WORDS.failed, STEP_WORDS.notFound] as string[]).includes(stepsBoard.message);
  const sayLineWorkout = !sessionLive && stepsUnread && !!shownLine;
  const stepsState = stepsBoard ? (
    <div role="group" aria-label="The workout's steps" className="cb-home__steps">
      {stepsBoard.heading
        ? <p className="cb-home__line">{stepsBoard.heading}</p>
        : sayLineWorkout && <p className="cb-home__line">{shownLine?.workout}</p>}
      {/* While a session runs the notice stands above the running step instead. */}
      {stepsBoard.notice && !runningShown && <p className="cb-home__line">{stepsBoard.notice}</p>}
      {stepsMessage && <p className="cb-home__line">{stepsMessage}</p>}
      {stepsOldNote && <p role="status" className="cb-home__warn">{stepsOldNote}</p>}
      {stepsBoard.link && (
        <Link href={stepsBoard.link.href} className="cb-chalk-btn">{stepsBoard.link.label}</Link>
      )}
      {stepsRetry}
      {stepLines}
    </div>
  ) : null;

  /* WHILE A SESSION RUNS: the step it is on, as last read, and one way back to it. */
  const nowIndex = liveRead?.currentBlockId ? blocks.findIndex((block) => block.block_id === liveRead.currentBlockId) : -1;
  const nowBlock = nowIndex >= 0 ? blocks[nowIndex] : null;
  const nextBlock = nowIndex >= 0 ? blocks[nowIndex + 1] ?? null : null;
  const running = sessionLive && nowBlock && liveRead ? (
    <StepNow
      index={nowIndex}
      total={blocks.length}
      name={nowBlock.block_label}
      level={3}
      contact={nowBlock.contact_level}
      lastRead={{ at: liveRead.readAt }}
      cue={nowBlock.what_to_say ?? undefined}
      lookFor={nowBlock.what_to_watch ?? undefined}
      next={nextBlock ? { name: nextBlock.block_label, minutes: nextBlock.minutes_set === false ? null : nextBlock.end_offset_min - nextBlock.start_offset_min } : null}
    />
  ) : null;

  const readingsList = (
    <section aria-labelledby="coach-floor-athletes" className="cb-home__list">
      <h3 id="coach-floor-athletes" ref={listHeading} tabIndex={-1} className="cb-home__h">{HOME.readings}</h3>
      <p className={readinessRead ? 'cb-home__line' : 'cb-home__warn'}>{readingsNote}</p>
      {athletesState === 'loaded' && athletes.length === 0 && <p className="cb-home__line">{HOME.noRoster}</p>}
      {athletesState === 'loaded' && athletes.length > 0 && (
        <ul className="coach-floor-focus__athletes">
          {athletes.map((athlete) => {
            // No word is today's unless today's readings were read.
            const mark = readinessRead ? readinessMark(athlete) : null;
            return (
              <li key={athlete.id}>
                <button
                  type="button"
                  onClick={() => onSelectAthlete(athlete.id)}
                  aria-label={`${athlete.name}${athlete.isInactive ? ' (inactive)' : ''}${mark ? `: readiness ${mark.label}` : ''}`}
                  className="coach-floor-focus__athlete"
                >
                  <span className="coach-floor-focus__medal" data-readiness={mark ? athlete.readiness : 'UNKNOWN'} aria-hidden="true">
                    {initials(athlete.name)}
                  </span>
                  <span className="coach-floor-focus__athlete-name">{athlete.name}</span>
                  {mark && <FocusBadgeMark badge={mark} />}
                  {athlete.isInactive && <span className="coach-floor-focus__quiet">Inactive</span>}
                  {athlete.isMine === false && <span className="coach-floor-focus__quiet">Not your athlete</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" className="cb-chalk-btn" onClick={() => setReadingsOpen(false)}>{HOME.backToPlan}</button>
    </section>
  );

  /* The press under the plate: what it does today, said as it is (GO point 4). */
  const go = sessionState === 'loaded' && !sessionLive ? (
    <BrassButton label={starting ? 'Starting...' : 'Start or pick a session'} long onPress={() => void startSession()} disabled={starting} />
  ) : (
    /* A live session runs on the class screen (lane U2-6a); an unread state still opens Session Plans. */
    <Link href={sessionState !== 'loaded' ? SESSIONS_HREF : CLASS_HREF} className="cb-plate cb-plate--long">
      {sessionState !== 'loaded' ? 'Open Session Plans' : 'Return to live delivery'}
    </Link>
  );

  const others = classBoard ? classBoard.lines.filter((line) => line.id !== shownClass?.id) : [];

  return (
    <section aria-label="The floor" className="coach-floor-focus coach-floor-focus--board">
      <div className={`cb cb-room cb-room--home${sessionLive ? ' cb-room--live' : ''}`}>
        <div className="cb-room__main">
          <ClassBoard
            title={title}
            level={2}
            sub={sub}
            safety={
              <p className="cb-stag cb-home__safety">
                <span role={safety.line.failed ? 'alert' : undefined}>
                  {safety.line.text} <Link href={SAFETY_HREF} className="inline-flex min-h-[var(--tap)] items-center">{HOME.safetyLink}</Link>.
                </span>
              </p>
            }
            strip={strip}
          >
            {readingsOpen ? readingsList : dayView ? (
              /* After class the clock says the day's sentence; on a day with no class it stands under the saying (ruling 8). */
              <BoardMessage
                heading={dayView === 'after' ? BOARD_WORDS.timeOver : daySentence}
                level={3}
                saying={dayView === 'none' ? saying : null}
                line={nextLine}
              />
            ) : (
              <div className="cb-home__plan">
                {shownLine?.cancelled && <p className="cb-home__warn">{BOARD_WORDS.cancelled}</p>}
                {shownLine?.otherCoach && <p className="cb-home__line">{BOARD_WORDS.otherCoach}</p>}
                {runningShown && stepsBoard?.notice && <p className="cb-home__line">{stepsBoard.notice}</p>}
                {/* Above the step, so it is in view on a tablet before the step's own notes. */}
                {running && nowBlock?.drill_withdrawn && <p className="cb-home__warn">{STEP_WORDS.drillWithdrawn}</p>}
                {sessionLive && sessionPaused && !face && <p role="status" className="cb-home__warn">{HOME.paused}</p>}
                {running}
                {/* The whole workout stays under the running step, as the floor panel had it. */}
                {stepsState}
                {!sessionLive && shownClass?.href && (
                  <Link href={shownClass.href} className="cb-chalk-btn">
                    Open class screen
                    <span className="sr-only">: {shownClass.title}</span>
                  </Link>
                )}
              </div>
            )}
          </ClassBoard>
          <div className="cb-side">
            {face && <Stopwatch face={face} paused={sessionLive && sessionPaused} stale={stale} />}
            <Rack here={hereCount} loading={hereLoading} empty={rosterRead ? HOME.noRoster : ON_THE_FLOOR_WORDS.nobody}>
              {rackTags}
            </Rack>
            {athletesState === 'loading' && <p className="cb-home__line">Loading the roster...</p>}
            {athletesState === 'error' && (
              <p role="alert" className="cb-home__warn">
                {athletesError || 'Your roster could not be loaded.'} The athletes below this panel may be incomplete.
              </p>
            )}
          </div>
        </div>
        <footer className="cb-shelf">
          {face && <Stopwatch face={face} paused={sessionLive && sessionPaused} stale={stale} variant="bar" />}
          <div className="cb-dials" ref={dials}>
            <Dial label={HOME.readings} reading={readingsDial} note={dialNote} onPress={() => openReadings('dial')} />
            {/* No seats to count after the last class or on a day with none; the clock says why. */}
            {!dayView && <Dial label={HOME.seats} reading={seatsDial} />}
          </div>
          {/* The list without the dial: the phone hides the dials while a class runs. */}
          <button type="button" ref={moreButton} className="cb-chalk-btn cb-home__more" onClick={() => openReadings('more')} aria-expanded={readingsOpen}>{HOME.readingsList}</button>
          <div className="cb-shelf__go cb-shelf__go--one">
            {go}
            {startError ? (
              <p role="alert" className="cb-home__warn">
                {startError} <Link href={SESSIONS_HREF}>Open the session page</Link>
              </p>
            ) : null}
          </div>
        </footer>
      </div>

      <div className="coach-floor-focus__columns">
        {classBoard && (
          <div role="group" aria-label="Today's classes" className="coach-floor-focus__panel">
            {classBoard.message && (
              <p className={classBoard.state === 'error' ? 'coach-floor-focus__alert' : 't-muted'} role={classBoard.state === 'error' ? 'alert' : undefined}>
                {classBoard.message}
              </p>
            )}
            {classBoard.oldNote && <p role="status" className="coach-floor-focus__alert">{classBoard.oldNote}</p>}
            {others.length > 0 && (
              <ul className="space-y-[var(--s2)]">
                {others.map((item) => (
                  <li key={item.id}>
                    <p className="t-body font-semibold">{item.title}</p>
                    <p className="t-muted">{item.time}</p>
                    <p className="t-muted">{item.workout}</p>
                    {item.otherCoach && <p className="t-muted">{BOARD_WORDS.otherCoach}</p>}
                    {item.cancelled && <p className="t-muted font-semibold">{BOARD_WORDS.cancelled}</p>}
                    {item.href && (
                      <Link href={item.href} className="btn btn--ghost">
                        Open class screen
                        <span className="sr-only">: {item.title}</span>
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <nav aria-label="More for the floor" className="coach-floor-focus__panel">
          <Link href="/coach/decision-loop" className="btn coach-floor-focus__btn btn--ghost">
            Open Decision Loop
          </Link>
          <a href={everythingElseHref} className="btn coach-floor-focus__btn btn--ghost">
            Everything else on the dashboard ↓
          </a>
        </nav>
      </div>
    </section>
  );
}
