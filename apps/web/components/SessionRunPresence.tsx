'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { apiBase } from '@/lib/apiBase';
import BehaviourSampleWindow from '@/components/BehaviourSampleWindow';
import SessionStaffNotesPanel from '@/components/SessionStaffNotesPanel';
import { unknownOffPage, unknownOutcomeWords } from '@/components/SessionRunClass';
import { keepSave, saveQueueAccountConfirmed, saveQueueGeneration, subscribeSaveQueue, type KeptSave } from '@/src/lib/saveQueue';
import { SafetyTag } from '@/components/class-board/SafetyTag';
import { playGymSound } from '@/components/useGymSound';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { useSafetyTags } from '@/components/useSafetyTags';
import { formatGymTimeOfDay } from '@/src/lib/gymTime';
import { attendanceMethodWords } from '@/src/shared/attendanceMethodWords';
import { checkInRestrictionFrom, checkInRestrictionWords, type CheckInRestriction } from '@/src/lib/checkInRestriction';

// "Who is here" on the live session screen (audit finding F-067).
//
// The coach delivering the session taps each athlete who is in the room. A mark is SESSION
// DETAIL, not attendance: it feeds no attendance report (CT-13), and it never touches the
// athlete's own check-in. Taking a mark back keeps the record of it on the server.
// ON A SESSION TIED TO A CLASS (D4, OD-2026-10-21-002) the same tap also writes that class's
// register, and the screen says what it did: Present, what it was before (OD-2026-10-21-004
// ruling 1), not added and why, or, on an untap, whether the register mark went too (ruling 2).
// Wording PROPOSED.
//
// THE LIST IS THE SERVER'S. GET /api/pilot/session-scripts/runs/[runId]/athletes answers with who
// is marked and with `gym`, the athletes this coach may mark: the gym's live athletes (a coach's
// reach is the whole gym, OD-2026-10-11-007). Nothing here decides who may be marked; the server
// refuses anything else, and its answer is what the screen shows.
//
// A marked athlete gets a staff note box for this session (staff only, OD-2026-10-10-003 items 3
// and 4), and a sampled window on one behaviour (PATTERN-1f, Q5 A: opened from the class that is
// running, on an athlete marked present). Neither reads anything until the coach opens it.
//
// HONEST ABOUT WHAT IS KNOWN. A read that failed is "could not be read", never "nobody here". A
// tap the server refused (400, 401, 403, 404, 409, 422) says nothing was saved; a tap whose answer
// never arrived, or came back as any other error, says it is not known and reads the list again.
// What is shown always belongs to THIS run: a read for another run, or one sent before a tap
// landed, is dropped rather than painted over the newer answer.
//
// A GYM OF HUNDREDS. Everyone marked is always listed. The rest of the gym is listed while it is
// small; past COLLAPSE_AT athletes it is behind "Show all" or the name filter, so the controls
// below this section (log an intervention, End session) stay within reach on a tablet.
//
// THE CLASS REGISTER, ON A TIED SESSION (lane 6C7, U2-6c; staging dry run 2026-11-19: this list was
// empty for a class whose athletes had already pressed "I'm here"). With a class, the section also
// reads GET /api/pilot/scheduler -- the read /schedule draws the same register from, so it shows
// nothing this coach cannot already read there -- and lists, after those marked here, the athletes
// that class's register has Present who are not marked here yet, each with how the mark was made.
// Nothing is copied from the register: a tap marks them here, as it does anyone else. The register
// is read when the section opens, after each tap, and when the coach asks; the line says when.
// A failed read is "could not be read", never "nobody". A register mark for an athlete who is not
// on this gym's list is counted, not named. Wording PROPOSED.
//
// HOLDS AND RESTRICTIONS, BEFORE A TAP (OPEN-1). Everyone signed up, checked in (by themselves or a
// parent too) or marked here who is on a training hold or a medical restriction carries the class
// board's own tag on their row (useSafetyTags.ts). The tag says that, never why. It blocks nothing.

interface Athlete {
  athlete_id: string;
  full_name: string;
}

type Reading =
  | { runId: string; state: 'unavailable' }
  | { runId: string; state: 'loaded'; gym: Athlete[]; present: Set<string> };

/** The tied class's register as last read: who it has Present, and how each mark was made (null: not a known way). */
type RegisterReading =
  | { classId: string; state: 'unavailable' }
  | { classId: string; state: 'loaded'; present: Map<string, string | null>; readAt: number };

/**
 * Who GET /api/pilot/scheduler has Present on one class, or null when the answer cannot be read
 * as a register (so the screen says "could not be read", never "nobody"). A row that is not this
 * class's, not Present, or names no athlete is not this list's.
 */
export function registerPresent(payload: unknown, classId: string): Map<string, string | null> | null {
  if (!payload || typeof payload !== 'object') return null;
  const { attendance: rows, classes } = payload as { attendance?: unknown; classes?: unknown };
  if (!Array.isArray(rows)) return null;
  // A class the answer does not carry (gone, or not this organization's) has no register to read here.
  if (!Array.isArray(classes) || !classes.some((item) => (item as { class_id?: unknown } | null)?.class_id === classId)) {
    return null;
  }
  const present = new Map<string, string | null>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const { class_id, athlete_id, status, method } = row as Record<string, unknown>;
    if (class_id !== classId || status !== 'present' || typeof athlete_id !== 'string') continue;
    present.set(athlete_id, attendanceMethodWords(method));
  }
  return present;
}

/** What the class register has that this session does not, in one line. */
export function registerLine(onRegister: number, named: number, unnamed: number): string {
  // The scheduler sends a coach the register of a class they run, cover or scheduled, and nothing
  // for any other: a coach whose cover was taken over gets no rows, which reads the same as an empty
  // register. So no rows is never said to be "nobody" (review of #2055).
  if (onRegister === 0) {
    return 'The class register sent no Present mark for this class. If another coach now covers it, its register is not sent to you, so this does not mean nobody is here.';
  }
  if (named === 0 && unnamed === 0) return 'Everyone marked Present on the class register is marked here.';
  const parts: string[] = [];
  if (named > 0) {
    parts.push(`${named} marked Present on the class register ${named === 1 ? 'is' : 'are'} not marked here yet.`);
  }
  if (unnamed > 0) {
    parts.push(
      `${unnamed} ${named > 0 ? 'more ' : ''}marked Present on the class register ${unnamed === 1 ? 'is' : 'are'} not on this gym’s list of athletes, so no name is shown.`,
    );
  }
  return parts.join(' ');
}

// The route's own refusals: when one of these comes back, the server said no and wrote nothing.
const REFUSAL_STATUSES = new Set([400, 401, 403, 404, 409, 422]);

/** How often the open class screen reads the class register again while in view (REREAD-2). */
const REGISTER_REREAD_MS = 30_000;

// Up to this many athletes, the whole gym is listed; past it, only those marked here until asked.
const COLLAPSE_AT = 30;

function isAthlete(value: unknown): value is Athlete {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.athlete_id === 'string' && typeof row.full_name === 'string';
}

/** What a tap on a tied session did to the class register (session-scripts/runs/[runId]/athletes). */
export interface RegisterAnswer {
  effect: string;
  previous_status?: string;
  /** register_newer: what the register holds, set there after the tap. */
  status?: string;
  reason?: string;
}

/** A hold as the route sends it: details (one stands), 'unreadable' (not known), or nothing. */
export type HoldAnswer = 'held' | 'unknown' | null;

export function holdAnswer(value: unknown): HoldAnswer {
  if (value === 'unreadable') return 'unknown';
  return value && typeof value === 'object' ? 'held' : null;
}

const WAS: Record<string, string> = { absent: 'marked Absent', excused: 'marked Excused' };
const STAYS: Record<string, string> = { absent: 'Absent', excused: 'Excused' };
const NOT_ADDED: Record<string, string> = { class_cancelled: 'the class was cancelled', not_your_class: 'you no longer run this class' };

/**
 * A USA Boxing medical restriction in force, in the Schedule check-in's own words (lane LIVESESS-1 PR b,
 * 18B-F1, what remains; OVERWATCH GO on #2709, the words accepted). Informs; blocks nothing. Empty when
 * none is in force.
 */
export function restrictionNote(name: string, restriction: CheckInRestriction | null): string {
  if (!restriction) return '';
  if (restriction.kind === 'unreadable') return `Whether ${name} has a USA Boxing medical restriction in force could not be read.`;
  return `${name} has a USA Boxing medical restriction on file. ${restriction.kind === 'in_force'
    ? checkInRestrictionWords(restriction)
    : 'The end date and release are not shown to you here. The check-in was NOT blocked.'}`;
}

/** The line a tap leaves for the coach: what the class register now shows, a hold if one stands, and a restriction. */
export function registerNote(
  name: string,
  register: RegisterAnswer | undefined,
  hold: HoldAnswer,
  restriction: CheckInRestriction | null = null,
): string {
  const holdWords = (hold === 'held'
    ? ` ${name} has an active Training Hold; the mark was NOT blocked.`
    : hold === 'unknown' ? ` Whether ${name} is on a Training Hold could not be read.` : '')
    + (restriction ? ` ${restrictionNote(name, restriction)}` : '');
  if (!register) return holdWords.trim();
  const words: Record<string, string> = {
    created: `${name} is Present on the class register.`,
    already_present: `${name} was already Present on the class register.`,
    flipped: `${name} was ${WAS[register.previous_status ?? ''] ?? 'not marked Present'} on the class register; now Present.`,
    // The server skips the register before reading it, so whether the athlete is on it already (their own
    // check-in, another coach's mark) is not said (#2182 round 14, reviewer B).
    skipped: `${name} was marked here; this tap did not put ${name} on the class register: ${NOT_ADDED[register.reason ?? ''] ?? 'it could not be added'}.`,
    removed: `${name} is off the class register too.`,
    // The register mark the earlier tap wrote was changed since (any change, any time): the take-back
    // left it (#2182 round 14, reviewer B).
    kept: `The class register was changed after your tap marked ${name} here, so this take-back did not change it there.`,
    unchanged: 'Only the mark here was taken back; the class register was not changed.',
    // A tap sent late, after the register was changed (OD-2026-10-21-004 ruling 1: the later change wins).
    // Said as what happened when the tap landed: the register may be changed again since (round 12, A).
    register_newer: `${name} was marked here, but the class register had been changed after your tap, so ${name} stayed ${STAYS[register.status ?? ''] ?? 'as marked'} there. Change it on the register if ${name} is here.`,
  };
  return `${words[register.effect] ?? ''}${holdWords}`.trim();
}

function refusalText(code: unknown): string {
  if (code === 'SESSION_RUN_NOT_LIVE') return 'This session has already ended, so nothing was saved.';
  if (code === 'SESSION_RUN_NOT_FOUND') return 'This session could not be found for this account, so nothing was saved.';
  if (code === 'SESSION_RUN_ATHLETE_NOT_PERMITTED') return 'This account cannot mark that athlete here. Nothing was saved.';
  return 'The server refused, so nothing was saved.';
}

const NO_REFUSALS: ReadonlyMap<string, string> = new Map();
const NO_ATHLETES: ReadonlySet<string> = new Set();

/** The key of an athlete's register line in the list's alert, beside their refusal (keyed by id). */
// The kind and the id are joined by NUL, which no athlete id holds (the routes refuse it and
// PostgreSQL text cannot store it), so no athlete's id can be another athlete's key (round 13, A).
const KEY_JOIN = String.fromCharCode(0);
function registerAlertKey(athleteId: string): string {
  return `register${KEY_JOIN}${athleteId}`;
}
/** The key of an athlete's Training Hold line from a kept tap, in the same alert. */
function holdAlertKey(athleteId: string): string {
  return `hold${KEY_JOIN}${athleteId}`;
}

/** Said under a waiting tap that marks an athlete here (CLASSLINE-1, 33A-F1). */
export const HOLDS_CHECKED_ON_SAVE = 'Holds and restrictions are checked when it saves.';

/** One kept here tap not yet answered: whom it marks, and how. */
type AskedTap = { save: object; athleteId: string; present: boolean };

// Brass and bone: an ordinary message, not the medical stop colour.
const ALERT = 'mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]';

export default function SessionRunPresence({
  runId,
  tied = false,
  classId = null,
  onPresentCount,
  onCountForFinish,
  onMarkedForFinish,
  onRunNotLive,
  isFinishWaiting,
  rereadKey = 0,
}: {
  runId: string;
  /** The session is tied to a class (D4): marks here also go on its register. */
  tied?: boolean;
  /** The tied class: with it, the section also shows who that class's register already has Present. */
  classId?: string | null;
  /** The number of athletes marked here, each time the server says so; null while it is not known. */
  onPresentCount?: (count: number | null) => void;
  /**
   * The count a finish tapped now should record: the marks as read, with the taps still waiting on this
   * page applied (Codex P1 on #2182). Kept apart from onPresentCount, which changes only when the
   * server's marks do, so a reader that reads again on that change still does when a tap lands
   * (round 21, reviewer A: the no-shows offer).
   */
  onCountForFinish?: (count: number | null) => void;
  /**
   * Who a finish tapped now has marked here, as this list shows them: the same marks onCountForFinish
   * counts, each with the name this gym's list gives (End session's contact levels, lane SP14).
   * 'reading' until the marks are read, 'unreadable' when they could not be.
   */
  onMarkedForFinish?: (marked: readonly Athlete[] | 'reading' | 'unreadable') => void;
  /** The server said this run is over or not this coach's: the live screen should ask what is live now. */
  onRunNotLive?: () => void;
  /** Whether a finish is kept and waiting now: once it lands this list goes, so a refusal is said in the page's list. */
  isFinishWaiting?: () => boolean;
  /**
   * Read the marks again each time this changes from its first value (lane FLOOR-1): End session was
   * refused because someone is marked here whom this list has not read yet.
   */
  rereadKey?: number;
}) {
  const [readingState, setReading] = useState<Reading | null>(null);
  const [filter, setFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  // What the last tap did to the class register (a tied session), or a hold on the athlete.
  // kept: from a kept tap, so shown only while this page's account is confirmed (a shared tablet).
  const [note, setNote] = useState<{ athleteId: string; text: string; kept?: boolean } | null>(null);
  const latestRead = useRef(0);
  // The ticket of the newest list read still on its way, if any (#2182 round 14, reviewers A and B).
  // A mark painted while it is out reads again, so that older answer cannot paint over the mark; and a
  // newest read whose answer a tap made stale is asked again, so what it would have shown (a replay's
  // correction) is not lost.
  const pendingRead = useRef<number | null>(null);
  const headingId = useId();
  // The tied class's register, read beside the run's own marks; untied, nothing is read.
  const registerClassId = tied && classId ? classId : null;
  const [registerState, setRegister] = useState<RegisterReading | null>(null);
  // A register read is on its way: its button says so, so a press is never met with silence.
  const [registerBusy, setRegisterBusy] = useState(false);
  const latestRegisterRead = useRef(0);

  // An answer for another run is not this run's: until this run's read lands, it is loading.
  const reading: Reading | { state: 'loading' } = useMemo(
    () => (readingState && readingState.runId === runId ? readingState : { state: 'loading' }),
    [readingState, runId],
  );

  const read = useCallback(async () => {
    const attempt = async (): Promise<void> => {
      const ticket = latestRead.current + 1;
      latestRead.current = ticket;
      pendingRead.current = ticket;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(runId)}/athletes`, {
          method: 'GET',
          credentials: 'include',
        });
        const payload = (await response.json().catch(() => null)) as { present?: unknown; gym?: unknown } | null;
        if (
          !response.ok
          || !payload
          || !Array.isArray(payload.present)
          || !Array.isArray(payload.gym)
          || !payload.present.every(isAthlete)
          || !payload.gym.every(isAthlete)
        ) {
          throw new Error('unreadable');
        }
        if (latestRead.current !== ticket) return;
        setReading({
          runId,
          state: 'loaded',
          gym: payload.gym as Athlete[],
          present: new Set((payload.present as Athlete[]).map((athlete) => athlete.athlete_id)),
        });
      } catch {
        if (latestRead.current === ticket) setReading({ runId, state: 'unavailable' });
      } finally {
        if (pendingRead.current === ticket) {
          pendingRead.current = null;
          // The newest read, answered after a tap made it stale: its answer was dropped, so ask again.
          if (latestRead.current !== ticket) void attempt();
        }
      }
    };
    return attempt();
  }, [runId]);

  useEffect(() => {
    void read();
  }, [read]);
  const firstRereadKey = useRef(rereadKey);
  useEffect(() => {
    if (rereadKey !== firstRereadKey.current) void read();
  }, [read, rereadKey]);

  // An answer for another class is not this class's: until this class's read lands, it is loading.
  const register: RegisterReading | { state: 'loading' } | null = useMemo(() => {
    if (!registerClassId) return null;
    return registerState && registerState.classId === registerClassId ? registerState : { state: 'loading' };
  }, [registerClassId, registerState]);

  // A background read (on return, on the timer) is quiet: it never sets registerBusy, so the button
  // keeps its label and nothing flashes; a failure shows as it always has. The button's own read is
  // the loud one. A superseded or aborted read lands nothing.
  const readRegister = useCallback(async (options?: { signal?: AbortSignal; quiet?: boolean }) => {
    if (!registerClassId) return;
    const { signal, quiet = false } = options ?? {};
    const ticket = latestRegisterRead.current + 1;
    latestRegisterRead.current = ticket;
    if (!quiet) setRegisterBusy(true);
    try {
      // One class's register (SCHEDWIN-1, App Overwatch change 1 on #2770): only the tied class, whatever
      // day the session started, so a session left open over a weekend still reads its register.
      const response = await fetch(
        `${apiBase()}/api/pilot/scheduler?class_id=${encodeURIComponent(registerClassId)}`,
        { method: 'GET', credentials: 'include', signal },
      );
      const payload = (await response.json().catch(() => null)) as unknown;
      const present = response.ok ? registerPresent(payload, registerClassId) : null;
      if (!present) throw new Error('unreadable');
      if (signal?.aborted || latestRegisterRead.current !== ticket) return;
      setRegister({ classId: registerClassId, state: 'loaded', present, readAt: Date.now() });
    } catch {
      if (!signal?.aborted && latestRegisterRead.current === ticket) setRegister({ classId: registerClassId, state: 'unavailable' });
    } finally {
      // The newest read clears the button's busy state, whichever kind it was, so a press that a
      // background read overtook cannot leave the button stuck.
      if (latestRegisterRead.current === ticket) setRegisterBusy(false);
    }
  }, [registerClassId]);

  // Reads on mount, when the screen comes back into view, and every 30 seconds while it is in view
  // (REREAD-2), so an athlete's "I'm here" shows on the coach's open class screen.
  const readRegisterBackground = useCallback((signal: AbortSignal) => readRegister({ signal, quiet: true }), [readRegister]);
  useRereadOnReturn(readRegisterBackground, { everyMs: REGISTER_REREAD_MS });

  // HERE TAPS KEPT ON THE OPEN PAGE (W4 item 7, OQ-4; OW27-34 A, OW27-35 A). A tap whose answer is
  // lost is kept and sent again until it goes through, with the milliseconds since the tap, so a late
  // one never undoes an Absent or Excused set after it (Overwatch condition 1, OQ-1's server half).
  // What each kept tap asked, in the order tapped: added once its save is kept, gone with that save's
  // own answer (a later tap of the same athlete wins), and all cleared at a drop of the queue (a
  // sign-out drop answers none of them).
  // While this list is on the page, and no kept finish will take it away; otherwise a refusal gives
  // its words to the page's list.
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  const [askedTaps, setAskedTaps] = useState<readonly AskedTap[]>([]);
  // Kept taps' refusals, one per athlete and named, as they can come back long after the tap and
  // several at once when the connection returns: each stays until that athlete's next tap is saved or
  // the coach taps OK, never cleared by an unrelated tap.
  const [keptRefusals, setKeptRefusals] = useState<ReadonlyMap<string, string>>(NO_REFUSALS);
  // Refused new notes' words, by athlete, out of sight until that athlete's notes are opened.
  const [noteWords, setNoteWords] = useState<ReadonlyMap<string, string>>(NO_REFUSALS);
  // Athletes this list has held a refused note's words for: their notes panel stays on their row even
  // when their mark no longer stands (taken back here or on another device), so the alert's "its words
  // are back in the box when this athlete's notes are next opened" stays true (Codex P2 on #2182). Only
  // for the confirmed account, and gone at any drop of the queue, as the words are.
  const [wordsHeldFor, setWordsHeldFor] = useState<ReadonlySet<string>>(NO_ATHLETES);
  const noteRefusals = useRef(0);
  // They name athletes and hold one person's note text, and come only from kept saves: any drop of the
  // queue (a sign-out, another account, a 401) takes them off the screen at once (a shared floor tablet).
  useEffect(() => {
    let seen = saveQueueGeneration();
    return subscribeSaveQueue(() => {
      if (saveQueueGeneration() === seen) return;
      seen = saveQueueGeneration();
      setKeptRefusals(NO_REFUSALS);
      setNoteWords(NO_REFUSALS);
      setWordsHeldFor(NO_ATHLETES);
      // The row's note holds the last tap's answer (a name, the register, a hold): it goes too.
      setNote(null);
    });
  }, []);
  // While the page checks again who is signed in (a sign-in elsewhere writes no device mark), they are
  // only counted, and no words go back into a box: the person at the screen may be the next one.
  const accountConfirmed = useSyncExternalStore(subscribeSaveQueue, saveQueueAccountConfirmed, () => false);
  // A kept tap's note is one person's answer: hidden while the page checks who is signed in.
  const shownNote = note && (!note.kept || accountConfirmed) ? note : null;
  // A kept note refused while its panel was closed: its own line in the alert (two are two), and its
  // words kept for the box.
  const noteRefused = useCallback((athlete: Athlete, words: string, noteText: string): boolean => {
    // This list gone too: the panel says it in the page's list instead.
    if (!onPage.current) return false;
    noteRefusals.current += 1;
    const key = `note${KEY_JOIN}${athlete.athlete_id}${KEY_JOIN}${noteRefusals.current}`;
    setKeptRefusals((current) => new Map(current).set(key, `${athlete.full_name}: ${words}`));
    if (!noteText) return true;
    setWordsHeldFor((current) => (current.has(athlete.athlete_id) ? current : new Set(current).add(athlete.athlete_id)));
    setNoteWords((current) => {
      const earlier = current.get(athlete.athlete_id);
      return new Map(current).set(athlete.athlete_id, earlier ? `${earlier}\n\n${noteText}` : noteText);
    });
    return true;
  }, []);
  const wordsReturned = useCallback((athleteId: string) => {
    setNoteWords((current) => {
      if (!current.has(athleteId)) return current;
      const next = new Map(current);
      next.delete(athleteId);
      return next;
    });
  }, []);
  // An athlete's saved tap takes away their kept refusal and their register line (registerAlertKey below).
  const forgetRefusal = useCallback((athleteId: string) => {
    setKeptRefusals((current) => {
      const keys = [athleteId, registerAlertKey(athleteId), holdAlertKey(athleteId)];
      if (!keys.some((key) => current.has(key))) return current;
      const next = new Map(current);
      for (const key of keys) next.delete(key);
      return next;
    });
  }, []);
  const asked = useMemo(() => new Map(askedTaps.map((tap) => [tap.athleteId, tap.present])), [askedTaps]);
  // Each waiting tap goes with its own answer (release, in keptTap). A drop of the queue (a sign-out,
  // another account, a 401) answers none of them, so they all go then. Not merely when the queue is
  // empty: it empties before a saved tap's answer is read, and the count would dip until it is painted
  // (round 21, reviewer A).
  useEffect(() => {
    let seen = saveQueueGeneration();
    return subscribeSaveQueue(() => {
      if (saveQueueGeneration() === seen) return;
      seen = saveQueueGeneration();
      setAskedTaps((taps) => (taps.length === 0 ? taps : []));
    });
  }, []);
  const keptTap = useCallback(
    (athlete: Athlete, present: boolean, resolved: { done: boolean }): KeptSave => {
      let refusalCode: unknown;
      const label = present ? 'Mark an athlete here' : 'Unmark an athlete here';
      // What this tap asked goes with its own answer, saved or refused.
      const release = () => {
        resolved.done = true;
        setAskedTaps((taps) => taps.filter((tap) => tap.save !== resolved));
      };
      // What this tap did, painted at once. A list read on its way was asked before this tap was written,
      // so its answer could paint over this mark: the list is read again (`reread`, or whenever one is on
      // its way), and that newer read replaces the older one's answer (#2182 round 14, reviewer B).
      const showMark = (reread: boolean): Promise<void> | undefined => {
        setReading((current) => {
          if (!current || current.runId !== runId || current.state !== 'loaded') return current;
          const next = new Set(current.present);
          if (present) next.add(athlete.athlete_id);
          else next.delete(athlete.athlete_id);
          return { ...current, present: next };
        });
        void readRegister();
        return reread || pendingRead.current !== null ? read() : undefined;
      };
      return {
        // No name: the line can outlive this list on a shared floor screen. The row names the athlete.
        label,
        // With this page's id: the run's own no-shows tap from this page came before it in tap order
        // (the queue's order), so the register lets it win over that tap's untouched Absent; one from
        // the coach's other tab or device does not (condition 1; round 12, reviewer A).
        // With the tap's own request key, the same on every resend: the server records it with the tap.
        send: ({ signal, msSinceMade, pageId, requestKey }) =>
          fetch(`${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(runId)}/athletes`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ athlete_id: athlete.athlete_id, present, tapped_ms_ago: msSinceMade, page_id: pageId, request_key: requestKey }),
            signal,
          }),
        // A yes is a yes, whatever its body (as today); the route's own refusals are a no; anything else proves nothing.
        answerOf: async (response) => {
          if (response.ok) return 'saved';
          if (!REFUSAL_STATUSES.has(response.status)) return 'unknown';
          const payload = (await response.clone().json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
          refusalCode = payload?.code ?? payload?.error;
          return 'refused';
        },
        // A refused resend, decided by this tap's own key alone (OVERWATCH 7170099938 on #2178): never by
        // the mark matching what was tapped, which another tab or device tapping the same athlete would
        // also give. Refused as no longer live, which the server says only after finding the key
        // unrecorded: not landed. Anything else: not known.
        checkLanded: async () => (refusalCode === 'SESSION_RUN_NOT_LIVE' ? false : null),
        onSaved: async (response) => {
          const seen = saveQueueGeneration();
          const answer = response
            ? ((await response.json().catch(() => null)) as { outcome?: unknown; register?: RegisterAnswer; hold_warning?: unknown; restriction_note?: unknown; replayed?: unknown; live?: unknown } | null)
            : null;
          // Released with the mark below, in one render: no flicker back while the answer was read.
          release();
          // A drop while the answer was read (a sign-out, another account): nothing of it is shown.
          if (saveQueueGeneration() !== seen) return undefined;
          // A resend of this tap, which landed earlier, is answered with the first answer. The mark is
          // painted as that answer had it (true when it landed: the row never reverts to unmarked, #2182
          // round 14, reviewer B), and the list is read again, because another tab or device may have
          // changed it since (round 13, reviewer B: the list is the server's). That read is awaited, so the
          // queue sends the next tap only after it lands.
          const replayed = answer?.replayed === true;
          // A resend of this tap, which landed earlier, on a session that has ended since: the console
          // resyncs, and this list goes with it, so the list is not read again (round 14, reviewer B).
          const runGone = replayed && answer?.live === false;
          if (runGone) onRunNotLive?.();
          if (onPage.current) {
            const reading = showMark(replayed && !runGone);
            playGymSound('chalk');
            if (replayed && !runGone) await reading;
            forgetRefusal(athlete.athlete_id);
          }
          // A drop while the list was read again: nothing of this answer is shown.
          if (saveQueueGeneration() !== seen) return undefined;
          const effect = answer?.register?.effect;
          // The register differs from what the coach tapped: it kept a change made after a late mark
          // (register_newer), kept the mark a take-back would have removed (kept), or was not written
          // (skipped). Said where a burst or a finish cannot lose it (round 13, A).
          const registerDiffers = effect === 'register_newer' || effect === 'kept' || effect === 'skipped';
          // On a tied session a tap that came back with no register answer (it changed nothing: the mark
          // already stood, from another tab or device): what the register holds is not known.
          const registerUnknown = tied && !answer?.register;
          // Every tap that marks an athlete present is answered with the hold and restriction reads, whatever
          // the register did and with or without a class (32A-F2; OVERWATCH 7681020369 on #2709). So an answer
          // with neither names none in force; only a mark here whose answer was lost (no body) cannot say, and
          // it says that, in the existing words: an unknown value never looks complete or zero (AGENT_KERNEL.md,
          // floor law 1; #2182 round 13, reviewer B; reviewer A on #2709, finding 2). It asserts no hold and no
          // restriction and blocks nothing, so it is no new warning (Jason's L1 rule).
          // An answer that is not this route's (no outcome: a cut-off body, or a proxy's page) is lost too.
          const readLost = present && typeof answer?.outcome !== 'string';
          const hold = holdAnswer(answer?.hold_warning) ?? (readLost ? 'unknown' : null);
          const restriction = checkInRestrictionFrom(answer?.restriction_note)
            ?? (readLost ? { kind: 'unreadable' as const } : null);
          // This list gone, or going with a kept finish: what the coach must still check goes to the
          // page's list, under "Saved, with something to check" (round 12, A and B), naming the athlete
          // (OVERWATCH 7170005958: the page's list has the named alert's protection, and unnamed lines
          // could not tell staff who is on a Training Hold). Waiting and refusal lines stay unnamed.
          // The run gone (this tap landed, and the session ended since): this list goes too.
          if (!onPage.current || isFinishWaiting?.() || runGone) {
            const skippedWhy = NOT_ADDED[answer?.register?.reason ?? ''] ?? 'it could not be added';
            const who = athlete.full_name;
            const checks = [
              effect === 'register_newer' ? `the class register kept a mark set there after the tap; change it on the register if ${who} is here` : '',
              effect === 'kept' ? `the class register mark had been changed since ${who} was marked here, so the take-back left it as it is; check the class register` : '',
              effect === 'skipped' ? `this tap did not put ${who} on the class register, as ${skippedWhy}` : '',
              registerUnknown && present ? `whether the class register has ${who} Present is not known; check the class register` : '',
              registerUnknown && !present ? `whether the class register still has ${who} Present is not known; check the class register` : '',
              hold === 'held' ? `${who} has an active Training Hold; the mark was NOT blocked` : '',
              hold === 'unknown' ? `whether ${who} is on a Training Hold could not be read` : '',
              restriction?.kind === 'unreadable'
                ? `whether ${who} has a USA Boxing medical restriction in force could not be read`
                : restrictionNote(who, restriction).replace(/\.$/, ''),
            ].filter((words) => words !== '');
            return checks.length > 0 ? `saved for ${who}, but ${checks.join('. And ')}.` : undefined;
          }
          // What the coach must still check stays named in the list's alert, one line each, so a burst of
          // landing taps never overwrites it (R11-S1; round 12, A and B): until OK, this athlete's next
          // saved tap, or a drop. The row's note says only what the tap did to the register.
          const name = athlete.full_name;
          const registerWords = registerDiffers
            ? registerNote(name, answer?.register, null)
            : !registerUnknown ? ''
              : present
                ? `${name} was marked here. Whether the class register has ${name} Present is not known: check the class register.`
                : `${name} was unmarked here. Whether the class register still has ${name} Present is not known: check the class register.`;
          const holdWords = registerNote(name, undefined, hold, restriction);
          if (registerWords || holdWords) {
            setKeptRefusals((current) => {
              const next = new Map(current);
              if (registerWords) next.set(registerAlertKey(athlete.athlete_id), registerWords);
              if (holdWords) next.set(holdAlertKey(athlete.athlete_id), holdWords);
              return next;
            });
          }
          // No present-tense row note for a replay: the register may have changed since the first answer.
          setNote({ athleteId: athlete.athlete_id, text: registerWords || replayed ? '' : registerNote(name, answer?.register, null), kept: true });
          return undefined;
        },
        // Refused: said in this list, where the coach tapped.
        onRefused: (_response, landed) => {
          release();
          // The run gone: the console and this list go with it, so the words go to the page's list, as
          // the no-shows tap's and the tie's do (round 14, reviewer A).
          const runGone = refusalCode === 'SESSION_RUN_NOT_LIVE' || refusalCode === 'SESSION_RUN_NOT_FOUND';
          if (runGone) onRunNotLive?.();
          if (!onPage.current || isFinishWaiting?.() || runGone) {
            if (landed !== null) return refusalText(refusalCode);
            // An untied session writes no class register (round 15, reviewer B).
            return unknownOffPage(!runGone
              ? 'Check who is marked here on the class screen.'
              : tied ? 'Check the class register, and who was marked here under Finished sessions.' : 'Check who was marked here under Finished sessions.');
          }
          // Named, as it can come back long after the tap. Not known: said, with the list as last read (a
          // read again that fails would hide the words).
          setKeptRefusals((current) => new Map(current).set(
            athlete.athlete_id,
            landed === null
              ? unknownOutcomeWords(`${present ? 'Mark' : 'Unmark'} ${athlete.full_name} here`)
              : `${athlete.full_name}: ${refusalText(refusalCode)}`,
          ));
          return undefined;
        },
      };
    },
    [forgetRefusal, isFinishWaiting, onRunNotLive, read, readRegister, runId, tied],
  );

  // The marks as read: what onPresentCount reports, and what the "marked here" line shows.
  const presentCount = reading.state === 'loaded' ? reading.present.size : null;
  useEffect(() => {
    onPresentCount?.(presentCount);
  }, [onPresentCount, presentCount]);
  // What the finish's "Athletes present" is filled in from: the marks as last read, with the taps still
  // waiting on this page applied in tap order, each athlete's latest last. The queue sends them before
  // a finish tapped after them, so this is the count that stands when that finish lands (Codex P1 on
  // #2182). The waiting taps have their own line beside the "marked here" one.
  const countForFinish = useMemo(() => {
    if (reading.state !== 'loaded') return null;
    if (askedTaps.length === 0) return reading.present.size;
    const marks = new Set(reading.present);
    for (const tap of askedTaps) {
      if (tap.present) marks.add(tap.athleteId);
      else marks.delete(tap.athleteId);
    }
    return marks.size;
  }, [askedTaps, reading]);
  useEffect(() => {
    onCountForFinish?.(countForFinish);
  }, [onCountForFinish, countForFinish]);
  // The same marks, named, in this list's order. The route names who is marked here from this gym's
  // own list (runs/[runId]/athletes/route.ts), so each mark has its name in `gym`.
  const markedForFinish = useMemo((): readonly Athlete[] | 'reading' | 'unreadable' => {
    if (reading.state === 'loading') return 'reading';
    if (reading.state !== 'loaded') return 'unreadable';
    const marks = new Set(reading.present);
    for (const tap of askedTaps) {
      if (tap.present) marks.add(tap.athleteId);
      else marks.delete(tap.athleteId);
    }
    return reading.gym
      .filter((athlete) => marks.has(athlete.athlete_id))
      .map(({ athlete_id, full_name }) => ({ athlete_id, full_name }));
  }, [askedTaps, reading]);
  useEffect(() => {
    onMarkedForFinish?.(markedForFinish);
  }, [onMarkedForFinish, markedForFinish]);

  const mark = useCallback(
    async (athlete: Athlete, present: boolean) => {
      if (busy) return;
      setBusy(athlete.athlete_id);
      setMessage('');
      setNote(null);
      // A read already on its way was asked before this tap: its answer must not paint over this one.
      // That read is asked again once it comes back (read), so the list still ends up the server's.
      latestRead.current += 1;
      try {
        // Kept on the open page (W4 item 7). Not kept (the page does not know who is signed in): sent
        // once, as before. What it asks shows once kept, unless it was answered first.
        const resolved = { done: false };
        if ((await keepSave(keptTap(athlete, present, resolved))) === 'kept') {
          if (!resolved.done) setAskedTaps((taps) => [...taps, { save: resolved, athleteId: athlete.athlete_id, present }]);
          return;
        }
        let response: Response;
        try {
          response = await fetch(
            `${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(runId)}/athletes`,
            {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ athlete_id: athlete.athlete_id, present }),
            },
          );
        } catch {
          setMessage(`The connection dropped. It is not known whether ${athlete.full_name} was ${present ? 'marked' : 'unmarked'}; the list has been read again.`);
          await read();
          return;
        }
        if (response.ok) {
          // A yes from the server is a yes, whatever its body: the mark is now what was asked for.
          // On a tied session the body also says what the tap did to the class register.
          const answer = (await response.json().catch(() => null)) as { outcome?: unknown; register?: RegisterAnswer; hold_warning?: unknown; restriction_note?: unknown } | null;
          // A mark whose answer could not be read, or is not this route's (no outcome), cannot say whether a
          // hold or restriction stands (32A-F2; reviewer on #2729).
          const readLost = present && typeof answer?.outcome !== 'string';
          setNote({
            athleteId: athlete.athlete_id,
            text: registerNote(
              athlete.full_name,
              answer?.register,
              holdAnswer(answer?.hold_warning) ?? (readLost ? 'unknown' : null),
              checkInRestrictionFrom(answer?.restriction_note) ?? (readLost ? { kind: 'unreadable' } : null),
            ),
          });
          // A kept tap's refusal for this athlete is past: this tap went through.
          forgetRefusal(athlete.athlete_id);
          setReading((current) => {
            if (!current || current.runId !== runId || current.state !== 'loaded') return current;
            const next = new Set(current.present);
            if (present) next.add(athlete.athlete_id);
            else next.delete(athlete.athlete_id);
            return { ...current, present: next };
          });
          playGymSound('chalk');
          // A list read on its way was asked before this tap was written: read again (pendingRead).
          if (pendingRead.current !== null) void read();
          // A tap on a tied session writes the class register too: what it now has is read again.
          void readRegister();
          return;
        }
        const payload = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
        if (REFUSAL_STATUSES.has(response.status)) {
          const code = payload?.code ?? payload?.error;
          setMessage(refusalText(code));
          if (code === 'SESSION_RUN_NOT_LIVE' || code === 'SESSION_RUN_NOT_FOUND') onRunNotLive?.();
          return;
        }
        setMessage(`It is not known whether ${athlete.full_name} was ${present ? 'marked' : 'unmarked'} (${response.status}); the list has been read again.`);
        await read();
      } finally {
        setBusy(null);
      }
    },
    [busy, forgetRefusal, keptTap, onRunNotLive, read, readRegister, runId],
  );

  const needle = filter.trim().toLowerCase();
  const collapsed = reading.state === 'loaded' && reading.gym.length > COLLAPSE_AT && !showAll && needle === '';
  // Present on the tied class's register and not marked here: named when on this gym's list, counted when not.
  const onRegister = register && register.state === 'loaded' ? register.present : null;
  const registerOnly = useMemo(() => {
    const named = new Set<string>();
    let unnamed = 0;
    if (onRegister && reading.state === 'loaded') {
      const known = new Set(reading.gym.map((athlete) => athlete.athlete_id));
      for (const athleteId of onRegister.keys()) {
        if (reading.present.has(athleteId)) continue;
        if (known.has(athleteId)) named.add(athleteId);
        else unnamed += 1;
      }
    }
    return { named, unnamed };
  }, [onRegister, reading]);
  // Everyone marked here or Present on the register: when someone joins, the tags are read again (OPEN-1).
  const listed = useMemo(
    () => [...(reading.state === 'loaded' ? reading.present : []), ...(onRegister?.keys() ?? [])],
    [onRegister, reading],
  );
  const { line: tagsLine, rowTags } = useSafetyTags(runId, registerClassId, listed);
  const shown = useMemo(() => {
    if (reading.state !== 'loaded') return [];
    const matching = reading.gym.filter((athlete) => needle === '' || athlete.full_name.toLowerCase().includes(needle));
    // Marked here, or asked to be and not saved yet: a waiting tap stays in view in a large gym's list.
    const isMarked = (athleteId: string) => reading.present.has(athleteId) || asked.get(athleteId) === true;
    const marked = matching.filter((athlete) => isMarked(athlete.athlete_id));
    const fromRegister = matching.filter((athlete) => !isMarked(athlete.athlete_id) && registerOnly.named.has(athlete.athlete_id));
    // Here first, then those the class register has Present, then everyone else (unless the gym is
    // too big to list), each in the server's name order.
    const rest = matching.filter((athlete) => !isMarked(athlete.athlete_id) && !registerOnly.named.has(athlete.athlete_id));
    // A large gym's list also keeps in view an athlete whose refused note's words it holds, so the
    // alert's "back in the box when this athlete's notes are next opened" can be done there (round 21,
    // reviewer B). For the confirmed account only, as the panel itself is. And anyone signed up who has a
    // tag, so the coach sees it before they come in (OPEN-1).
    const holdsWords = (athleteId: string) => accountConfirmed && wordsHeldFor.has(athleteId);
    return collapsed
      ? [...marked, ...fromRegister, ...rest.filter(({ athlete_id }) => holdsWords(athlete_id) || rowTags(athlete_id, false) !== null)]
      : [...marked, ...fromRegister, ...rest];
  }, [accountConfirmed, asked, collapsed, needle, reading, registerOnly, rowTags, wordsHeldFor]);
  // How many athletes' taps are asked and not saved yet, for the list's own status line.
  // With no list read, every asked tap is counted as waiting.
  const waitingCount = reading.state === 'loaded'
    ? [...asked].filter(([athleteId, present]) => present !== reading.present.has(athleteId)).length
    : asked.size;

  return (
    <section className="mt-[var(--s6)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s4)]" aria-labelledby={headingId}>
      <h3 id={headingId} className="t-label">Who is here</h3>

      {reading.state === 'loading' ? (
        <p className="t-body mt-[var(--s2)]" role="status">Reading who is marked here…</p>
      ) : null}

      {reading.state === 'unavailable' ? (
        <div role="alert" className={ALERT}>
          <p>Who is marked here could not be read just now. That is not the same as nobody.</p>
          <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={() => { setMessage(''); void read(); }}>
            Check again
          </button>
        </div>
      ) : null}

      {/* Kept taps' refusals stay through a list that could not be read; OK clears them. While the page
          checks again who is signed in: a count, not announced, and OK stays where it is (focus too) but
          clears nothing, so the next person cannot dismiss what they may not read. */}
      {keptRefusals.size > 0 ? (
        <div className={ALERT}>
          {accountConfirmed ? (
            <div role="alert">
              {[...keptRefusals].map(([athleteId, text]) => <p key={athleteId}>{text}</p>)}
            </div>
          ) : (
            <p>
              {keptRefusals.size === 1
                ? '1 message about a save on this list shows again once the page has checked who is signed in.'
                : `${keptRefusals.size} messages about saves on this list show again once the page has checked who is signed in.`}
            </p>
          )}
          <button
            type="button"
            className="btn btn--kiosk mt-[var(--s2)]"
            aria-disabled={accountConfirmed ? undefined : true}
            onClick={() => {
              if (accountConfirmed) setKeptRefusals(NO_REFUSALS);
            }}
          >
            OK
          </button>
        </div>
      ) : null}
      {/* Mounted always, so a screen reader announces it when it fills; each row says whose tap waits. */}
      <p role="status" className="sr-only">
        {waitingCount === 0 ? '' : waitingCount === 1 ? 'One here tap is not saved yet.' : `${waitingCount} here taps are not saved yet.`}
      </p>

      {reading.state === 'loaded' ? (
        <>
          <p className="t-body mt-[var(--s2)]" role="status">
            {reading.present.size === 0
              ? 'Nobody marked here yet. Tap each athlete in the room.'
              : `${reading.present.size} marked here.`}
          </p>
          {/* No inline size: an inline --t-xs (11.8px) beat the kiosk .t-body
              floor on this gym-floor screen (sweep finding P-1, 2026-11-23). */}
          <p className="t-body mt-[var(--s1)] text-[color:var(--bone-400)]">
            {tied
              ? 'Staff only. This session is tied to a class: a mark here also goes on that class’s register.'
              : 'Staff only. This is who was in this session; it does not change anyone’s own check-in or attendance.'}
          </p>

          {/* The tied class's register (lane 6C7, U2-6c): what it has that this session does not. */}
          {register?.state === 'loading' ? (
            <p className="t-body mt-[var(--s2)]" role="status">Reading the class register…</p>
          ) : null}
          {register?.state === 'unavailable' ? (
            <div role="alert" className={ALERT}>
              <p>The class register could not be read just now. That is not the same as nobody on it.</p>
            </div>
          ) : null}
          {register?.state === 'loaded' ? (
            <p className="t-body mt-[var(--s2)]">
              {/* Only the counts are announced: the time changes on every read, and a read follows every tap. */}
              <span role="status">{registerLine(register.present.size, registerOnly.named.size, registerOnly.unnamed)}</span>
              {` Class register read at ${formatGymTimeOfDay(register.readAt) ?? 'a time that could not be shown'}.`}
            </p>
          ) : null}
          {register && register.state !== 'loading' ? (
            /* One button for both states, never disabled, so keyboard focus stays on it through a read. */
            <button
              type="button"
              className="btn btn--ghost mt-[var(--s2)]"
              aria-disabled={registerBusy}
              onClick={() => { if (!registerBusy) void readRegister(); }}
            >
              {registerBusy ? 'Reading the class register…' : 'Read the class register again'}
            </button>
          ) : null}

          {message ? <p role="alert" className={ALERT}>{message}</p> : null}
          {/* Read out here; shown under the athlete's own row, where the coach just tapped. */}
          <p role="status" className="sr-only">{shownNote?.text ?? ''}</p>

          {reading.gym.length === 0 ? (
            <p className="t-body mt-[var(--s3)]">There are no athletes in this gym to mark.</p>
          ) : (
            <>
              <label className="field mt-[var(--s3)] block">
                <span className="t-label">Find an athlete</span>
                <input
                  /* input--kiosk: the legacy .input minimum (46px, unlayered)
                     beat both kiosk tap rules (sweep finding P-2). */
                  className="input input--kiosk"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  autoComplete="off"
                />
              </label>
              {reading.gym.length > COLLAPSE_AT && needle === '' ? (
                <button type="button" className="btn btn--ghost mt-[var(--s3)]" aria-expanded={showAll} onClick={() => setShowAll((open) => !open)}>
                  {showAll
                    ? register?.state === 'loaded' ? 'Show only those marked here or on the class register' : 'Show only those marked here'
                    : `Show all ${reading.gym.length} athletes`}
                </button>
              ) : null}
              {/* Just over the names, so a list with no tags is never read as "checked" when it was not (OPEN-1). */}
              {tagsLine.failed
                ? <p role="alert" className={ALERT}>{tagsLine.text}</p>
                : <p className="t-body mt-[var(--s3)]">{tagsLine.text}</p>}
              {shown.length === 0 ? (
                <p className="t-body mt-[var(--s3)]">
                  {needle !== ''
                    ? `No athlete’s name matches “${filter.trim()}”.`
                    : 'Find an athlete by name, or show the whole gym, to mark who is here.'}
                </p>
              ) : (
                <ul className="mt-[var(--s3)] space-y-[var(--s3)]" aria-label="Athletes of this gym">
                  {shown.map((athlete) => {
                    const askedNow = asked.get(athlete.athlete_id);
                    // The button follows what was asked; the words under it say it is not saved yet.
                    const here = askedNow ?? reading.present.has(athlete.athlete_id);
                    const waiting = askedNow !== undefined && askedNow !== reading.present.has(athlete.athlete_id);
                    const fromRegister = registerOnly.named.has(athlete.athlete_id);
                    const registerSource = fromRegister ? onRegister?.get(athlete.athlete_id) ?? null : null;
                    const tags = rowTags(athlete.athlete_id, here || fromRegister);
                    // The button is described by both, so the tag is heard before the tap.
                    const describedBy = [waiting ? 'waiting' : '', tags ? 'tags' : ''].filter(Boolean)
                      .map((part) => `${headingId}-${part}-${athlete.athlete_id}`).join(' ');
                    return (
                      <li key={athlete.athlete_id}>
                        <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
                          <span className="t-body font-semibold">{athlete.full_name}</span>
                          <button
                            type="button"
                            className={here ? 'btn' : 'btn btn--ghost'}
                            aria-pressed={here}
                            aria-describedby={describedBy || undefined}
                            disabled={busy !== null}
                            aria-busy={busy === athlete.athlete_id}
                            onClick={() => void mark(athlete, !here)}
                          >
                            {busy === athlete.athlete_id ? 'Saving…' : here ? 'Here' : 'Mark here'}
                            <span className="sr-only">{athlete.full_name}</span>
                          </button>
                        </div>
                        {tags ? (
                          <div id={`${headingId}-tags-${athlete.athlete_id}`} className="mt-[var(--s2)]">
                            {tags.held || tags.restricted ? (
                              <div className="cb flex flex-wrap gap-[var(--s2)]">
                                {tags.restricted ? <SafetyTag kind="restriction" names={[athlete.full_name]} /> : null}
                                {tags.held ? <SafetyTag kind="hold" names={[athlete.full_name]} /> : null}
                              </div>
                            ) : null}
                            {tags.notRead ? <p className="t-body">{tags.notRead}</p> : null}
                          </div>
                        ) : null}
                        {waiting ? (
                          <p id={`${headingId}-waiting-${athlete.athlete_id}`} className="t-body mt-[var(--s1)] text-[color:var(--brass-300)]">
                            {/* CLASSLINE-1 (33A-F1): a tap's own hold and restriction answer comes when it lands, so a
                                waiting one says so; someone not signed up has no tag until then (OPEN-1). It warns
                                and blocks nothing (OD-2026-10-06-024 Q1); once it saves, the real answer shows. */}
                            {`${here ? 'Marked here' : 'Unmarked here'}: not saved yet. This page keeps sending it while it stays open.${here ? ` ${HOLDS_CHECKED_ON_SAVE}` : ''}`}
                          </p>
                        ) : null}
                        {fromRegister ? (
                          <p className="t-body mt-[var(--s1)] text-[color:var(--bone-300)]">
                            {`Present on the class register${registerSource ? `, via ${registerSource}` : ''}. Not marked here yet.`}
                          </p>
                        ) : null}
                        {shownNote && shownNote.athleteId === athlete.athlete_id && shownNote.text ? (
                          <p aria-hidden="true" className="t-body mt-[var(--s1)] text-[color:var(--brass-300)]">{shownNote.text}</p>
                        ) : null}
                        {/* The server's mark, as today: a note is taken only for an athlete marked here. An
                            athlete whose refused note's words this list holds keeps the panel, to get them
                            back (the server refuses a new note for them until they are marked again). */}
                        {reading.present.has(athlete.athlete_id) || (accountConfirmed && wordsHeldFor.has(athlete.athlete_id)) ? (
                          <SessionStaffNotesPanel
                            runId={runId}
                            athleteId={athlete.athlete_id}
                            buttonLabel={`Staff notes on ${athlete.full_name}`}
                            keptOnThisPage
                            isFinishWaiting={isFinishWaiting}
                            onKeptRefused={(words, noteText) => noteRefused(athlete, words, noteText)}
                            returnedWords={accountConfirmed ? noteWords.get(athlete.athlete_id) : undefined}
                            onWordsReturned={() => wordsReturned(athlete.athlete_id)}
                          />
                        ) : null}
                        {reading.present.has(athlete.athlete_id) ? (
                          <BehaviourSampleWindow runId={runId} athleteId={athlete.athlete_id} athleteName={athlete.full_name} />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </>
      ) : null}
    </section>
  );
}
