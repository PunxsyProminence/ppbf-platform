'use client';

import { useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { startClassSession, unconfirmedStartWords } from '@/src/client/startClassSession';
import { BOARD_WORDS, boardDayView, nextClassWords } from '@/src/lib/coachBoardClasses';
import { STEP_WORDS } from '@/src/lib/coachBoardSteps';
import { holdsUnsetMinutes } from '@/src/lib/sessionScriptWords';
import { defaultClassChoice, instantMs } from '@/src/shared/sessionClassChoice';
import { W, type Away, type ClockFace } from './class-board';
import type { CoachFloorFocusProps, FocusAthlete } from './CoachFloorFocus';
import { fetchTieableClasses } from './SessionClassPicker';
import { TAGS_NOT_READ_YET, tagWords, type TagWord } from './useSafetyTags';

/**
 * WHAT THE COACH HOME'S BOARD SAYS, for the new drawing (CoachHomeBoard.tsx).
 *
 * These are CoachFloorFocus's own rules, worked out from the same props: who a
 * tag may call Here, what a read that failed says, when the clock may speak. They
 * are written a second time because the old drawing stays exactly as it is while
 * both looks live; it goes when the old look goes. Until then
 * coachHomeBoard.test.tsx draws both from the same props, state by state, and
 * fails when they say different things. Why each rule is what it is, is told there.
 */

export const SESSIONS_HREF = '/coach/session-scripts';
export const CLASS_HREF = '/coach/class';

export const HOME = {
  floor: 'The Floor',
  openGym: 'Open gym',
  classRunning: 'Class running',
  safetyLink: 'See Athlete safety',
  readings: 'Readings',
  seats: 'Seats',
  backToPlan: 'Back to the plan',
  noRoster: 'No athletes are on the roster.',
  noClassForYou: 'No class for you today',
  paused: 'Class paused',
} as const;

/** Start a session, one tap: the same reads, the same start and the same words as CoachFloorFocus's (#1523). */
export function useStartSession(
  // A full page load, not the router, as the old board has it: the session page reads its live run on load.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  onGoToSessions = () => window.location.assign(SESSIONS_HREF),
  onGoToClass = (restored: boolean) => window.location.assign(restored ? `${CLASS_HREF}?restored=1` : CLASS_HREF),
) {
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  // One start per press: `starting` turns the button off only after a draw, and two taps can land before it.
  const inFlight = useRef(false);
  async function start() {
    if (inFlight.current) return;
    inFlight.current = true;
    setStarting(true);
    setStartError('');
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
      const outcome = await startClassSession({ scriptId: null, classId: choice });
      if (outcome.kind === 'started' || outcome.kind === 'already_live') {
        leaving = true;
        onGoToClass(outcome.kind === 'already_live' && outcome.recovered !== true);
        return;
      }
      if (outcome.kind === 'unconfirmed') {
        setStartError(`${unconfirmedStartWords(outcome.checked)}${outcome.checked ? ' Open the session page to start one.' : ''}`);
        return;
      }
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
  return { starting, startError, start };
}

export interface HomeTag {
  readonly id: string;
  readonly name: string;
  readonly here: boolean;
  readonly away: Away;
  readonly lastKnown: boolean;
  /** Not on this page's roster: a name and nothing else, so no press. */
  readonly extra: boolean;
  /** A hold, a restriction, or that either could not be read. */
  readonly safety: readonly TagWord[];
}

/** "The register, readiness and whether a session is running": one sentence's subject. */
function sayList(items: readonly string[]): string {
  const said = items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] ?? '';
  return said.charAt(0).toUpperCase() + said.slice(1);
}

export function useHomeBoard({
  athletes, athletesState, readinessState, sessionState, sessionLive, classBoard, stepsBoard = null, accountRead = 'loaded',
  register = { state: 'loading', last: null }, floor = { state: 'loading', last: null }, todayPresent = [], shownClass = null,
  liveRead = null, stepsPlan = null, day = null, safety = TAGS_NOT_READ_YET,
}: CoachFloorFocusProps) {
  // "Starts in 12 minutes" is said at this minute, so the board is drawn again each half minute before a class.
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
  const scheduleOld = !!classBoard?.oldNote;

  /* THE TAGS. Here, its order and the count come only from who is on the floor; the other side from the register. */
  const names = floor.last;
  const onFloor = new Set((names ?? []).map((athlete) => athlete.athlete_id));
  const floorOld = floor.state === 'failed';
  const marks = register.last;
  const isRegistered = (id: string) => shownClass?.registered?.has(id) === true;
  const awayOf = ({ id }: FocusAthlete): { away: Away; lastKnown: boolean } => {
    if (!marks) return { away: register.state === 'loading' ? 'registerLoading' : 'registerUnavailable', lastKnown: floorOld };
    const lastKnown = register.state === 'failed' || floorOld;
    const registered = isRegistered(id);
    const own = shownClass?.marks?.get(id);
    const today = marks.marks.get(id);
    // A day's Absent with no mark of this class's own is another class's: here they are "Not here yet".
    const elsewhere = (today === 'absent' || today === 'excused') && registered && !!shownClass?.marks;
    const mark = own ?? (elsewhere ? undefined : today);
    if (mark === 'present') {
      const ahead = todayPresent.some((entry) => entry.athleteId === id && instantMs(entry.startAt) > nowMs);
      return { away: ahead ? 'checkedInNotStarted' : 'markedPresent', lastKnown };
    }
    if (mark) return { away: mark, lastKnown };
    if (!marks.covered.has(id)) return { away: 'notYourAthlete', lastKnown };
    return { away: registered ? 'notHereYet' : 'noMarkYet', lastKnown: lastKnown || (registered && scheduleOld) };
  };
  const safetyOf = (id: string) => tagWords(safety.rowTags(id, true));
  const roster = athletes.map((athlete): HomeTag => {
    const tag = { id: athlete.id, name: athlete.name, extra: false, safety: safetyOf(athlete.id) };
    if (!names) return { ...tag, here: false, away: floor.state === 'loading' ? 'floorLoading' : 'floorUnavailable', lastKnown: false };
    return onFloor.has(athlete.id) ? { ...tag, here: true, away: 'notHereYet', lastKnown: floorOld } : { ...tag, here: false, ...awayOf(athlete) };
  });
  const rosterIds = new Set(athletes.map((athlete) => athlete.id));
  // Someone the floor read counts who is not on this page's roster (added since it opened) is Here too.
  const extras = (names ?? []).filter((athlete) => !rosterRead || !rosterIds.has(athlete.athlete_id))
    .map((athlete): HomeTag => ({ id: athlete.athlete_id, name: athlete.full_name, here: true, away: 'notHereYet', lastKnown: floorOld, extra: true, safety: safetyOf(athlete.athlete_id) }));
  const away = roster.filter((tag) => !tag.here);
  const tags = rosterRead
    ? [...roster.filter((tag) => tag.here), ...extras, ...away.filter((tag) => isRegistered(tag.id)), ...away.filter((tag) => !isRegistered(tag.id))]
    : extras;
  const hereCount = floor.state === 'loaded' && names ? names.length : null;

  /* WHAT COULD NOT BE READ, said once. A failed read is never "none". */
  const aboutPeople = [
    floorOld && 'who is on the floor',
    register.state === 'failed' && 'the register',
    rosterRead && readinessState === 'error' && 'readiness',
  ].filter((what): what is string => !!what);
  const failed = [
    ...aboutPeople,
    (sessionState === 'error' || liveRead?.mayBeOld) && 'whether a session is running',
    (classBoard?.state === 'error' || scheduleOld) && "today's classes",
    accountRead === 'failed' && 'which classes are yours',
  ].filter((what): what is string => !!what);
  const failedWords = failed.length === 0 ? ''
    : `${W.readFailed(sayList(failed))}${aboutPeople.length > 0 ? ` ${W.nobodyMarkedFine}` : ''}`;

  /* THE CLOCK. Nothing while what it would say is still being read; it never counts on its own. */
  const blocks = stepsPlan?.blocks ?? [];
  const planSeconds = blocks.length > 0 && !holdsUnsetMinutes(blocks) ? Math.max(...blocks.map((block) => block.end_offset_min)) * 60 : null;
  const classesKnown = classBoard?.state === 'loaded' && accountRead === 'loaded';
  const stepsFailed = stepsBoard?.message === STEP_WORDS.failed || stepsBoard?.message === STEP_WORDS.notFound;
  let face: ClockFace | null = null;
  if (sessionLive && liveRead) {
    const over = planSeconds === null ? 0 : liveRead.elapsedSeconds - planSeconds;
    if (liveRead.planned && !stepsPlan) face = stepsFailed ? { kind: 'notRead', what: 'time' } : null;
    else if (planSeconds === null) face = { kind: 'noSetTime' };
    else face = over > 0 ? { kind: 'over', overSeconds: over } : { kind: 'plan', leftSeconds: -over, ofSeconds: planSeconds };
  } else if (shownClass && sessionState === 'loaded') {
    face = { kind: 'before', minutes: (Date.parse(shownClass.startAt) - nowMs) / 60_000, startsAt: shownClass.startAt };
  } else if (sessionState === 'error' || classBoard?.state === 'error' || accountRead === 'failed') {
    face = { kind: 'notRead', what: 'time' };
  } else if (sessionState === 'loaded' && classesKnown && classBoard) {
    face = classBoard.message === BOARD_WORDS.none ? { kind: 'none' }
      : { kind: 'none', say: (classBoard.message || HOME.noClassForYou).replace(/\.$/, '') };
  }

  /* THE HEADING, and the two days with nothing left to run. */
  const dayView = boardDayView({ sessionLoaded: sessionState === 'loaded', sessionLive, scheduleLoaded: classBoard?.state === 'loaded', accountLoaded: accountRead === 'loaded', day });
  const ended = dayView === 'after' ? day?.ended ?? null : null;
  const title = sessionLive
    ? shownClass?.title ?? (liveRead?.openGym ? HOME.openGym : HOME.classRunning)
    : ended?.title ?? shownClass?.title ?? (classBoard?.state === 'error' ? W.classNotRead : HOME.floor);
  const sub = ended ? (ended.workout === BOARD_WORDS.noWorkout ? ended.time : `${ended.time}. ${ended.workout}`) : shownClass?.time ?? '';
  const seats = shownClass
    ? shownClass.capacity != null && shownClass.registeredCount != null ? W.dialOf(shownClass.registeredCount, shownClass.capacity) : W.dialNotRead
    : (classesKnown && !sessionLive) || liveRead?.openGym ? W.dialNone
      : classBoard?.state === 'loading' || accountRead === 'loading' ? W.dialLoading : W.dialNotRead;

  /* THE READINGS: a count that was not read says so, and is never 0. */
  const withReading = athletes.filter((one) => one.readiness !== 'UNKNOWN' || one.unvalidatedReading || one.checkedInToday).length;
  const notValidated = athletes.filter((one) => one.readiness === 'UNKNOWN' && one.unvalidatedReading).length;
  const readingsNote = !rosterRead ? (athletesState === 'loading' ? 'Loading roster' : 'Roster not read')
    : readinessState === 'error' ? 'Readiness not read'
      : readinessState === 'loading' ? 'Checking readiness'
        : notValidated === 0 ? 'fresh check-ins' : `fresh check-ins, ${notValidated} not validated`;

  const nowIndex = sessionLive && liveRead?.currentBlockId ? blocks.findIndex((block) => block.block_id === liveRead.currentBlockId) : -1;
  return {
    tags, safetyLine: safety.line, hereCount, hereLoading: floor.state === 'loading', failedWords, face, title, sub, seats, dayView,
    daySentence: dayView === 'after' ? BOARD_WORDS.timeOver : face?.kind === 'none' ? face.say ?? W.noClassToday : W.noClassToday,
    nextLine: day?.next ? `${nextClassWords(day.next)}. ${day.next.workout}.` : '',
    readings: { read: readinessRead, note: readingsNote, words: readinessRead ? `${W.dialOf(withReading, athletes.length)} ${readingsNote}` : readingsNote },
    now: nowIndex < 0 ? null : { index: nowIndex, total: blocks.length, block: blocks[nowIndex], next: blocks[nowIndex + 1] ?? null },
    minutesOf: (id: string) => {
      const block = blocks.find((one) => one.block_id === id);
      return block && block.minutes_set !== false ? block.end_offset_min - block.start_offset_min : null;
    },
  };
}
