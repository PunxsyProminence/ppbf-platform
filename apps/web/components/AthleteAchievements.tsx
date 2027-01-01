'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { forgetCelebrated, useAchievementCeremony } from './achievementCeremony';
import useGymSound from './useGymSound';
import {
  RecognitionReadError,
  addOlder,
  joinFreshPage,
  readNext,
  readRecognitionPage,
  type RecognitionCursor,
} from './recognitionPages';
import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from './useRereadOnReturn';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';
import { useRoomNames } from '@/src/client/roomNames';
import {
  DEFAULT_PROGRAM,
  PROGRAMS,
  earnedMilestoneKeys,
  isProgram,
  milestoneByKey,
  pathProgress,
  recognitionPhrase,
  type Milestone,
  type Program,
  type Track,
  type TrackProgress,
} from '@/src/shared/achievementPaths';

/**
 * WHAT AN ATHLETE HAS EARNED HERE — for every athlete, not only the ones who fight.
 *
 * This is the surface the gym's other three programs never had. The training
 * card counts sessions and the progression tables hold gaps and drills; between
 * them there was nothing that could tell a fitness-only member, or a kid who
 * comes for the mentorship, that anything they came for was being measured.
 *
 * FOUR THINGS LAND HERE, AND THEY ARE NOT THE SAME KIND OF THING:
 *
 *   THE WALL      what a coach said. First, above everything else on this
 *                 panel, because it is the only thing here that a person said
 *                 to them rather than a thing the system worked out.
 *   THE PATH      conditioning, craft, the room, showing up. Complete for every
 *                 program: what a member's program does not include is ABSENT,
 *                 never greyed out. See achievementPaths.ts rule 3.
 *   MENTORSHIP    who they look after and who looks after them.
 *   THE CEREMONY  reused, not reinvented: seal down under --e-stamp, a line of
 *                 type, and the bell for anyone who turned sound on.
 *
 * NO STREAK, NO RANK, NO GAP. Every number on this panel is cumulative or a
 * plain total of things earned. Nothing compares this athlete to another
 * athlete, and there is no per-athlete total anywhere on the panel that could
 * be lined up against somebody else's, because nothing here is ever rendered
 * beside another athlete's copy of it.
 *
 * `audience` IS FRAMING, NEVER A DIFFERENT SET OF FACTS. 'family' shows the
 * same achievements in the words a parent came to hear. It also silences the
 * ceremony — the bell belongs to the person who earned the thing, and ringing
 * it on a parent's phone for something that happened on Tuesday is a
 * notification, not a moment.
 */

export type AchievementAudience = 'athlete' | 'family';

export interface RecognitionItem {
  recognition_id: string;
  coach_display_name: string;
  kind: string;
  note: string;
  created_at: string;
}

export interface MilestoneAwardItem {
  milestone_key: string;
  awarded_by_role: string;
  note: string;
  awarded_at: string;
}

export interface MentorshipItem {
  mentorship_id: string;
  mentor_athlete_id: string | null;
  /** Null for the other child when a family is reading (toFamilyMentorship). */
  mentor_name: string | null;
  mentee_athlete_id: string | null;
  mentee_name: string | null;
  started_on: string;
  ended_on: string | null;
}

export interface AthleteAchievementsProps {
  /** Null before the session resolves; the panel says so rather than showing an empty path. */
  athleteId: string | null;
  athleteName?: string;
  audience?: AchievementAudience;
  /**
   * Lets the athlete say what they came for. Off on the family surface: a
   * parent choosing the program for a fifteen-year-old is the wrong hand on it.
   */
  allowProgramChange?: boolean;
}

type LoadState = 'loading' | 'ready' | 'unavailable';

/** When the Undo line stops being offered. The server's MILESTONE_UNDO_WINDOW_MINUTES decides. */
const UNDO_WINDOW_MS = 10 * 60 * 1000;

/** What the earned card needs to offer a take-back of the athlete's own mark. */
export interface MilestoneUndoState {
  readonly offered: boolean;
  readonly undoing: boolean;
  readonly failed?: string;
}

export default function AthleteAchievements({
  athleteId,
  athleteName,
  audience = 'athlete',
  allowProgramChange = true,
}: AthleteAchievementsProps) {
  // The mentors heading in the gym's words, the athlete's and the family's form (RN-3; Q-A A).
  const names = useRoomNames();
  const [recognitions, setRecognitions] = useState<RecognitionItem[]>([]);
  const [awards, setAwards] = useState<MilestoneAwardItem[]>([]);
  const [mentorships, setMentorships] = useState<MentorshipItem[]>([]);
  const [program, setProgram] = useState<Program>(DEFAULT_PROGRAM);
  const [completedSessions, setCompletedSessions] = useState(0);
  const [state, setState] = useState<LoadState>('loading');
  const [recognitionFailed, setRecognitionFailed] = useState(false);
  // CAPS-2 (23F-F8): where "Show older" starts (the position of the LAST row shown), and its own state.
  const [recognitionNext, setRecognitionNext] = useState<RecognitionCursor | null>(null);
  const [olderState, setOlderState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [olderShown, setOlderShown] = useState(false);
  // The wall as one pair, for reads that finish after a render.
  const wall = useRef<{ items: RecognitionItem[]; next: RecognitionCursor | null }>({ items: [], next: null });
  // A read of the whole panel is out (loud or quiet): "Show older" does nothing until it lands.
  const loadsOut = useRef(0);
  const [loadOut, setLoadOut] = useState(false);
  const wallListRef = useRef<HTMLUListElement | null>(null);
  const focusRow = useRef<string | null>(null);
  // MENTOR-1 (23F-F5): a mentorship read that could not be read is said, not hidden.
  const [mentorshipFailed, setMentorshipFailed] = useState(false);
  const [savingProgram, setSavingProgram] = useState(false);
  // Save truth (WO-N5-02): a press that is saving says so, and one the server did not keep says
  // that, instead of leaving the screen as if nothing had been pressed. Success is the screen
  // itself changing after the server answers.
  const [programSave, setProgramSave] = useState<SaveState>('idle');
  // Keyed by athlete and milestone, so the line sits on the card that was pressed, one card's
  // answer never overwrites another's, and a kiosk switched to another athlete shows none of them.
  const [milestoneSave, setMilestoneSave] = useState<Readonly<Record<string, SaveState>>>({});
  // One mark per press (#1529). "Did it" had no in-flight guard at all.
  const markingRef = useRef(false);
  // "Undo" for the athlete's own mark made in the last ten minutes
  // (OD-2026-10-17-003). The server decides the window and the owner
  // (undoSelfMilestone); this clock only decides when to stop offering the line.
  // Ticked in an effect, not read in render.
  const [clockMs, setClockMs] = useState(() => Date.now());
  const undoingRef = useRef<Set<string>>(new Set());
  const [undoing, setUndoing] = useState<ReadonlySet<string>>(new Set());
  const [undoFailed, setUndoFailed] = useState<Readonly<Record<string, string>>>({});
  // Marks the server has answered 409 for. A device clock behind the server's
  // would otherwise keep offering an Undo the server will only refuse again.
  const [closedMarks, setClosedMarks] = useState<ReadonlySet<string>>(new Set());

  const isFamily = audience === 'family';
  const newest = useRef(0);
  const loudLoads = useRef(0);
  // The athlete the panel on screen was read for: a failed read keeps it only for the same athlete.
  const readFor = useRef('');

  /** `quiet` is a read on mount or on return (REREAD-4): a failure keeps a panel already read, and an answer for another athlete or an older read is dropped (`signal`). */
  const load = useCallback(async (signal?: AbortSignal, quiet = false) => {
    if (!athleteId) return;
    // A return read waits while a first, retry or post-save read is in flight; every read is
    // numbered and only the newest lands, so an older answer never replaces a newer one.
    if (quiet && loudLoads.current > 0) return;
    const mine = ++newest.current;
    loadsOut.current += 1;
    setLoadOut(true);
    // An older read still out is dropped by the number above: do not leave it on "Reading".
    setOlderState((current) => (current === 'loading' ? 'idle' : current));
    if (!quiet) loudLoads.current += 1;
    // Set when the server refused the read (signed out, no longer allowed): a refusal drops the panel.
    let refused = false;

    try {
      const [milestoneResponse, recognitionResponse, mentorshipResponse] = await Promise.all([
        fetch(`${apiBase()}/api/pilot/achievements/milestones?athlete_id=${encodeURIComponent(athleteId)}`,
          { method: 'GET', credentials: 'include', signal }),
        fetch(`${apiBase()}/api/pilot/achievements/recognition?athlete_id=${encodeURIComponent(athleteId)}`,
          { method: 'GET', credentials: 'include', signal }),
        fetch(`${apiBase()}/api/pilot/achievements/mentorships?athlete_id=${encodeURIComponent(athleteId)}`,
          { method: 'GET', credentials: 'include', signal }).catch(() => null),
      ]);

      if (!milestoneResponse.ok) {
        refused = milestoneResponse.status === 401 || milestoneResponse.status === 403 || milestoneResponse.status === 404;
        throw new Error('unavailable');
      }

      const milestoneBody = (await milestoneResponse.json()) as {
        program?: string;
        completed_sessions?: number;
        items?: MilestoneAwardItem[];
      };

      if (signal?.aborted || newest.current !== mine) return;
      setProgram(isProgram(milestoneBody.program) ? milestoneBody.program : DEFAULT_PROGRAM);
      setCompletedSessions(Number(milestoneBody.completed_sessions) || 0);
      setAwards(milestoneBody.items ?? []);

      /* Recognition and mentorship failing is not the panel failing. The path
         still stands on its own, and an error banner over somebody's wall of
         compliments is louder than the thing it is apologising for. But the
         wall must not claim "nothing here yet" when it simply could not be
         read, so a failed read gets one quiet line in place of that sentence.
         Mentorship has no empty sentence (the section hides when empty), but a failed read says so (MENTOR-1). */
      if (recognitionResponse.ok) {
        const body = (await recognitionResponse.json()) as { items?: RecognitionItem[]; next?: unknown };
        if (signal?.aborted || newest.current !== mine) return;
        const fresh = body.items ?? [];
        let freshNext: RecognitionCursor | null = null;
        let unreadable = false;
        try {
          freshNext = readNext(body.next);
        } catch {
          // An answer in the wrong shape is an unreadable answer, as on the coach's list.
          unreadable = true;
        }
        // The same athlete's wall a moment later: new rows in front, every row shown stays, and
        // "Show older" keeps the position of the last row shown. A page that shares no row with it,
        // or another athlete, starts again from the fresh page and its own position.
        if (unreadable) {
          setRecognitionFailed(true);
        } else {
          const joined = readFor.current === athleteId
            ? joinFreshPage(wall.current.items, wall.current.next, fresh, freshNext)
            : { items: fresh, next: freshNext, restarted: true };
          // A list that started again from the fresh page no longer has the older rows
          // "Older ones are shown." was about.
          if (joined.restarted) {
            setOlderState('idle');
            setOlderShown(false);
          }
          wall.current = { items: joined.items, next: joined.next };
          setRecognitions(joined.items);
          setRecognitionNext(joined.next);
          setRecognitionFailed(false);
        }
      } else {
        setRecognitionFailed(true);
      }
      // MENTOR-1 (23F-F5): a failed read says so and keeps the last good list, but only for the
      // athlete it was read for; a refusal (signed out, not allowed) drops the list.
      let mentorshipBody: { items?: MentorshipItem[] } | null = null;
      let mentorshipRefused = false;
      if (mentorshipResponse?.ok) {
        mentorshipBody = (await mentorshipResponse.json().catch(() => null)) as { items?: MentorshipItem[] } | null;
      } else if (mentorshipResponse) {
        mentorshipRefused = [401, 403, 404].includes(mentorshipResponse.status);
      }
      if (signal?.aborted || newest.current !== mine) return;
      if (mentorshipBody) {
        setMentorships(mentorshipBody.items ?? []);
        setMentorshipFailed(false);
      } else {
        setMentorshipFailed(true);
        if (mentorshipRefused || readFor.current !== athleteId) setMentorships([]);
      }

      if (signal?.aborted || newest.current !== mine) return;
      readFor.current = athleteId;
      setState('ready');
    } catch {
      if (signal?.aborted || newest.current !== mine) return;
      const sameAthlete = readFor.current === athleteId;
      setState((current) => (quiet && sameAthlete && !refused && current === 'ready' ? current : 'unavailable'));
    } finally {
      if (!quiet) loudLoads.current -= 1;
      loadsOut.current -= 1;
      if (loadsOut.current <= 0) setLoadOut(false);
    }
  }, [athleteId]);

  /** "Show older": the next page by the last row's position, under the rows shown. */
  async function showOlder() {
    const cursor = wall.current.next;
    if (!cursor || !athleteId || loadsOut.current > 0 || olderState === 'loading') return;
    // The same number as every read of the panel: a re-read that lands during this one drops it.
    const mine = ++newest.current;
    const forAthlete = athleteId;
    setOlderState('loading');
    setOlderShown(false);
    try {
      const page = await readRecognitionPage<RecognitionItem>(forAthlete, { before: cursor });
      if (newest.current !== mine || readFor.current !== forAthlete) return;
      const items = addOlder(wall.current.items, page.items);
      focusRow.current = items.length > wall.current.items.length ? items[wall.current.items.length].recognition_id : null;
      wall.current = { items, next: page.next };
      setRecognitions(items);
      setRecognitionNext(page.next);
      setOlderState('idle');
      setOlderShown(true);
    } catch (error) {
      if (newest.current !== mine) return;
      // Only a refusal (signed out, not allowed, gone) drops the panel, as a refused first read does.
      // A 400 is a fault in our own position, a 5xx or a dropped line is not known: the wall stays.
      if (error instanceof RecognitionReadError && error.refused) {
        setState('unavailable');
        return;
      }
      setOlderState('failed');
    }
  }

  // Focus the first row just added, so it does not fall back to the top of the page.
  useEffect(() => {
    if (!focusRow.current) return;
    const id = focusRow.current;
    focusRow.current = null;
    const row = Array.from(wallListRef.current?.children ?? []).find((el) => el.getAttribute('data-recognition-id') === id);
    (row as HTMLElement | undefined)?.focus();
  }, [recognitions]);

  // On mount and whenever the screen comes back into view (REREAD-4), so a mark or a note another
  // person made shows without a reload.
  const reread = useCallback((signal: AbortSignal) => load(signal, true), [load]);
  useRereadOnReturn(reread);

  const earned = useMemo(
    () => earnedMilestoneKeys({
      completedSessions,
      awardedKeys: awards.map((award) => award.milestone_key),
    }),
    [completedSessions, awards],
  );

  const tracks = useMemo(
    () => pathProgress(program, {
      completedSessions,
      awardedKeys: awards.map((award) => award.milestone_key),
    }),
    [program, completedSessions, awards],
  );

  /* The gym's own bell. play() is safe to call unconditionally: it returns
     false and does nothing when sound is off, which is the default and stays
     the default on every floor kiosk. */
  const { play } = useGymSound();
  const ring = useCallback(() => { play('bell'); }, [play]);

  const pressed = useAchievementCeremony({
    earned,
    athleteId: athleteId ?? undefined,
    // Never on the family surface, and never before the first read has landed:
    // an empty list is "nobody has said yet", not "nothing earned".
    active: !isFamily && state === 'ready',
    onCross: ring,
  });

  // Only while it is still earned: after an Undo the pressed key stays for the
  // visit, but the panel must not keep saying "Earned."
  const pressedMilestone = pressed && earned.includes(pressed) ? milestoneByKey(pressed) : null;

  const chooseProgram = useCallback(async (next: string) => {
    if (!athleteId || !isProgram(next) || savingProgram) return;
    setSavingProgram(true);
    setProgramSave('saving');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/achievements/milestones`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ athlete_id: athleteId, program: next }),
      });
      if (response.ok) {
        setProgram(next);
        setProgramSave('idle');
      } else {
        setProgramSave('failed');
      }
    } catch {
      // The previous program stays showing -- the path on screen is still the
      // one the server holds -- and the line below says the press was not kept.
      setProgramSave('failed');
    } finally {
      setSavingProgram(false);
    }
  }, [athleteId, savingProgram]);

  const markMilestone = useCallback(async (milestone: Milestone) => {
    if (!athleteId || isFamily || markingRef.current) return;
    markingRef.current = true;
    const key = `${athleteId}:${milestone.key}`;
    setMilestoneSave((now) => ({ ...now, [key]: 'saving' }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/achievements/milestones`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ athlete_id: athleteId, milestone_key: milestone.key }),
      });
      if (response.ok) {
        await load();
        setMilestoneSave((now) => withoutKey(now, key));
        // A fresh mark starts with no leftover line from an earlier Undo.
        setUndoFailed((now) => withoutKey(now, key));
      } else {
        setMilestoneSave((now) => ({ ...now, [key]: 'failed' }));
      }
    } catch {
      // The milestone stays unmarked, which is the truth, and its card says so.
      setMilestoneSave((now) => ({ ...now, [key]: 'failed' }));
    } finally {
      markingRef.current = false;
    }
  }, [athleteId, isFamily, load]);

  useEffect(() => {
    if (isFamily) return undefined;
    const timer = setInterval(() => setClockMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [isFamily]);

  const undoMilestone = useCallback(async (milestone: Milestone) => {
    if (!athleteId || isFamily) return;
    const key = `${athleteId}:${milestone.key}`;
    if (undoingRef.current.has(key)) return;
    const markedAt = awards.find((item) => item.milestone_key === milestone.key)?.awarded_at ?? '';
    undoingRef.current.add(key);
    setUndoing(new Set(undoingRef.current));
    setUndoFailed((now) => withoutKey(now, key));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/achievements/milestones`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ athlete_id: athleteId, milestone_key: milestone.key, undo: true }),
      });
      if (response.ok) {
        // The slip came off the record, so the real reach later rings (F-134).
        forgetCelebrated(athleteId, milestone.key);
        await load();
      } else {
        // 409: past the window, as the server counts it, or already undone
        // elsewhere: read again so the panel shows what is stored. PROPOSED wording.
        setUndoFailed((now) => ({
          ...now,
          [key]: response.status === 409 ? 'That can no longer be undone.' : 'That did not undo. Try again.',
        }));
        if (response.status === 409) {
          setClosedMarks((now) => new Set(now).add(`${key}@${markedAt}`));
          await load();
        }
      }
    } catch {
      setUndoFailed((now) => ({ ...now, [key]: 'That did not undo. Try again.' }));
    } finally {
      undoingRef.current.delete(key);
      setUndoing(new Set(undoingRef.current));
    }
  }, [athleteId, isFamily, load, awards]);

  // Only the athlete's own mark, and only while it is new. A coach's award, a
  // count-earned seal (the count would earn it straight back) and anything on
  // the family surface never offer it.
  const undoOf = (milestoneKey: string): MilestoneUndoState => {
    const award = awards.find((item) => item.milestone_key === milestoneKey);
    const key = `${athleteId}:${milestoneKey}`;
    const offered = !isFamily
      && award?.awarded_by_role === 'self'
      && milestoneByKey(milestoneKey)?.evidence !== 'session_count'
      && !closedMarks.has(`${key}@${award.awarded_at}`)
      && clockMs - Date.parse(award.awarded_at) < UNDO_WINDOW_MS;
    return { offered, undoing: undoing.has(key), failed: undoFailed[key] };
  };

  if (!athleteId) {
    return null;
  }

  if (state === 'unavailable') {
    return (
      <section className={SHELL(isFamily)} aria-label="Achievements">
        <p className={isFamily ? 't-body' : 'text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'} role="alert">
          This did not load. It is a connection problem, not an empty record —
          nothing already earned has gone anywhere.
        </p>
        <button type="button" onClick={() => void load()} className={`${PAPER_BTN(isFamily)} mt-[var(--s3)] min-h-[var(--tap)]`}>
          Try again
        </button>
      </section>
    );
  }

  /* A path drawn before the ledger has been read would say "0 of 6" and
     "nothing here yet" to somebody who has trained for a year. An empty record
     and an unread one look identical and mean opposite things, so this waits
     rather than guessing -- the same distinction the error state above draws. */
  if (state === 'loading') {
    return (
      <section className={SHELL(isFamily)} aria-label="Achievements">
        <span className="working">Reading the record...</span>
      </section>
    );
  }

  const earnedCount = earned.length;

  return (
    <section className={SHELL(isFamily)} aria-label={isFamily ? 'What they have earned' : 'What you have earned'}>
      <header className="flex flex-wrap items-end justify-between gap-[var(--s3)]">
        <div>
          <h3 className={isFamily ? 't-label' : 'tcard-title'}>
            {isFamily ? 'What they have earned' : 'Earned'}
          </h3>
          <p className="tcard-sub">
            {athleteName ? `${athleteName} · ` : ''}
            {earnedCount} {earnedCount === 1 ? 'thing' : 'things'} earned
          </p>
          {/* "Nothing here ever comes off" stopped being true when the athlete's own
              ten-minute Undo arrived (OD-2026-10-17-003). PROPOSED wording (Overwatch, L43). */}
          <p className="tcard-sub">
            {isFamily
              ? 'Earned milestones stay.'
              : 'Earned milestones stay. If you marked one yourself by mistake, you can undo it for 10 minutes.'}
          </p>
        </div>
      </header>

      {/* ------------------------------------------------------------------ */}
      {/* THE WALL — what a coach said. First, because a person said it.      */}
      {/* ------------------------------------------------------------------ */}
      <div className="mt-[var(--s5)]">
        <h4 className={isFamily ? 't-label ach-paper-label' : 't-label ach-paper-label'}>
          {isFamily ? 'What the coaches have said' : 'What your coaches have said'}
        </h4>

        {recognitionFailed ? (
          <p className={`mt-[var(--s3)] ${isFamily ? 't-muted' : 'text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'}`}>
            The coaches’ notes could not be loaded just now.
          </p>
        ) : recognitions.length === 0 ? (
          <p className={`mt-[var(--s3)] ${isFamily ? 't-muted' : 'text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'}`}>
            {isFamily
              ? 'Nothing here yet. Coaches write these when they catch somebody doing well.'
              : 'Nothing here yet. This fills up when a coach catches you doing something right.'}
          </p>
        ) : (
          <ul ref={wallListRef} className="mt-[var(--s3)] space-y-[var(--s3)]" role="list">
            {recognitions.map((item) => {
              const phrase = recognitionPhrase(item.kind);
              const said = isFamily
                ? phrase?.family ?? item.kind
                : phrase?.said ?? item.kind;
              return (
                <li
                  key={item.recognition_id}
                  data-recognition-id={item.recognition_id}
                  tabIndex={-1}
                  className={NOTE_CARD(isFamily)}
                >
                  {/* Typed on a card, not rendered as a system row: the hand
                      font is what makes it read as something a person wrote. */}
                  <p
                    className={isFamily
                      ? 't-body text-[length:var(--t-md)]'
                      : 'text-[length:var(--t-md)] text-[color:var(--card-ink)]'}
                    style={{ fontFamily: 'var(--font-type)' }}
                  >
                    {said}
                  </p>
                  {item.note && (
                    <p
                      className={isFamily
                        ? 't-body mt-[var(--s2)]'
                        : 'mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--card-ink)]'}
                      style={{ fontFamily: 'var(--font-hand)' }}
                    >
                      “{item.note}”
                    </p>
                  )}
                  <p className={isFamily ? 't-muted mt-[var(--s3)]' : 'tcard-sub mt-[var(--s3)]'}>
                    — {item.coach_display_name}, {formatDay(item.created_at)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}

        {/* Older ones exist: said in words, in the athlete's form and the family's, with no number. */}
        {!recognitionFailed && recognitionNext ? (
          <div className="mt-[var(--s3)]">
            <p className={isFamily ? 't-muted' : 'text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'}>
              {isFamily ? 'There are older ones from the coaches.' : 'There are older ones from your coaches.'}
            </p>
            {olderState === 'failed' ? (
              <p className={isFamily ? 't-muted mt-[var(--s1)]' : 'mt-[var(--s1)] text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'}>
                Older ones could not be read just now.
              </p>
            ) : null}
            <button
              type="button"
              className={`${PAPER_BTN(isFamily)} mt-[var(--s2)] min-h-[var(--tap)] disabled:cursor-not-allowed disabled:opacity-60`}
              disabled={loadOut || olderState === 'loading'}
              onClick={() => void showOlder()}
            >
              {olderState === 'loading' ? 'Reading older ones…' : olderState === 'failed' ? 'Try again' : 'Show older'}
            </button>
          </div>
        ) : null}
        {olderShown ? <p role="status" className={isFamily ? 't-muted mt-[var(--s2)]' : 'mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'}>Older ones are shown.</p> : null}
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* MENTORSHIP — visible on both sides.                                 */}
      {/* ------------------------------------------------------------------ */}
      {(mentorships.length > 0 || mentorshipFailed) && (
        <div className="mt-[var(--s5)]">
          <h4 className="t-label ach-paper-label">{isFamily ? names.name('card:who-they-train-with') : names.name('card:who-you-train-with')}</h4>
          {mentorshipFailed && (
            <p
              className={`mt-[var(--s3)] ${isFamily ? 't-muted' : 'text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'}`}
              data-testid="mentorship-unreadable"
            >
              {`${isFamily ? names.name('card:who-they-train-with') : names.name('card:who-you-train-with')} could not be read just now.`}
            </p>
          )}
          <ul className="mt-[var(--s3)] space-y-[var(--s2)]" role="list">
            {mentorships.map((link) => {
              const iAmMentor = link.mentor_athlete_id === athleteId;
              const other = iAmMentor ? link.mentee_name : link.mentor_name;
              const closed = link.ended_on !== null;
              const line = iAmMentor
                ? (isFamily ? `Mentors ${other || 'your partner'}` : `You mentor ${other || 'your partner'}`)
                : (isFamily ? `${other || 'Your partner'} mentors them` : `${other || 'Your partner'} mentors you`);
              return (
                <li
                  key={link.mentorship_id}
                  className={isFamily
                    ? 't-body rounded-[var(--r-md)] border border-[color:rgba(0,0,0,.14)] bg-[var(--paper-2)] px-[var(--s4)] py-[var(--s3)]'
                    : 'rounded-[var(--r-md)] border border-[color:rgba(0,0,0,.24)] bg-[var(--paper)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--card-ink)]'}
                >
                  {line}
                  {/* A closed pairing is history, never a failure — the copy
                      says "since", never "ended badly", because the record has
                      no such field to read. */}
                  <span className={isFamily ? 't-muted ml-[var(--s3)]' : 'tcard-sub ml-[var(--s3)]'}>
                    {closed ? `${formatDay(link.started_on)} – ${formatDay(link.ended_on!)}` : `since ${formatDay(link.started_on)}`}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* THE CEREMONY, IN WORDS. The channel that carries the whole message   */}
      {/* on its own — volume down, reduced motion, screen reader.            */}
      {/* ------------------------------------------------------------------ */}
      {pressedMilestone && !isFamily && (
        <p className="tcard-earned mt-[var(--s5)]" role="status">
          <b>{pressedMilestone.label}</b>
          {/* Not "never comes off" while the athlete can still take back their own slip. PROPOSED. */}
          <span>{undoOf(pressedMilestone.key).offered ? 'Earned.' : 'Earned. It never comes off.'}</span>
        </p>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* THE PATH. Only the tracks this program includes — a track that is    */}
      {/* not part of somebody's programme is absent, never greyed out.       */}
      {/* ------------------------------------------------------------------ */}
      <div className="mt-[var(--s5)] space-y-[var(--s5)]">
        {tracks.map((track) => (
          <TrackPanel
            key={track.track}
            track={track}
            isFamily={isFamily}
            pressedKey={pressed}
            saveOf={(milestoneKey) => milestoneSave[`${athleteId}:${milestoneKey}`]}
            onMark={isFamily ? undefined : markMilestone}
            undoOf={undoOf}
            onUndo={isFamily ? undefined : undoMilestone}
          />
        ))}
      </div>

      {/* Programme choice. Not a rank and not a level: the four do not order,
          and changing it changes which tracks are shown and nothing else. */}
      {allowProgramChange && !isFamily && (
        <div className="mt-[var(--s5)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s4)]">
          <h4 className="t-label ach-paper-label">What you came here for</h4>
          <p className="tcard-sub mt-[var(--s2)]">
            This only changes which parts of the path you see. None of them is above another.
          </p>
          <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]">
            {PROGRAMS.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => void chooseProgram(option)}
                disabled={savingProgram}
                aria-pressed={program === option}
                className={
                  'ach-program inline-flex min-h-[var(--tap)] items-center rounded-[var(--r-md)] border-2 px-[var(--s4)] font-mono text-[length:var(--t-md)] font-bold uppercase tracking-[0.08em] transition focus-visible:outline-none focus-visible:shadow-[var(--focus)] '
                  + (program === option
                    ? 'border-[color:var(--hide-950)] bg-[var(--brass-400)] text-[color:var(--hide-950)]'
                    : 'border-[color:var(--card-ink-muted)] bg-[var(--paper-2)] text-[color:var(--card-ink)]')
                }
              >
                {PROGRAM_LABEL[option]}
              </button>
            ))}
          </div>
          <SaveNote state={programSave} />
        </div>
      )}
    </section>
  );
}

export type SaveState = 'idle' | 'saving' | 'failed';

/** The same record without `key`: a kept press leaves no line behind. */
export function withoutKey<T>(saves: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const next = { ...saves };
  delete next[key];
  return next;
}

/** One quiet line for a press that is saving or was not kept. Nothing at rest. Floor-sized: this is
    read on the gym kiosk (AGENT_KERNEL rule 2). */
export function SaveNote({ state }: { state: SaveState | undefined }) {
  if (!state || state === 'idle') return null;
  return (
    <p className="mt-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--card-ink)]" role="status">
      {state === 'saving' ? 'Saving...' : 'That did not save. Try again.'}
    </p>
  );
}

const PROGRAM_LABEL: Readonly<Record<Program, string>> = {
  fitness: 'Fitness',
  youth: 'Youth program',
  recreational: 'Boxing, for me',
  competitive: 'Competing',
};

/* Both grounds (Law 6): this panel renders on leather inside the athlete
   workspace and on the family canvas inside the parent hub, so the shell and
   the note card are chosen once here rather than at every call site. */
function SHELL(isFamily: boolean): string {
  return isFamily
    ? 'mat-paper rounded-[var(--r-lg)] p-[var(--s5)]'
    : 'pap pap--card age-1 lift-1 tcard';
}

function NOTE_CARD(isFamily: boolean): string {
  return isFamily
    ? 'rounded-[var(--r-md)] border-2 border-[color:var(--brass-700)] bg-[var(--paper)] p-[var(--s4)]'
    : 'rounded-[var(--r-md)] border-2 border-[color:var(--brass-700)] bg-[var(--paper)] p-[var(--s4)]';
}

/* A button on the athlete's paper card takes the plain .btn face: the ghost
   face is bone on a black wash, made for leather, and on paper it read cream on
   grey-beige (UI walk U-03). The family hub is .on-canvas, which restates the
   ghost in ink, so it keeps it. */
function PAPER_BTN(isFamily: boolean): string {
  return isFamily ? 'btn btn--ghost' : 'btn';
}

/* A small drawing beside each track's name. Decoration only: the name beside it
   says everything, so the mark is aria-hidden and never the only signal (Law 3).
   No people and no words in a drawing. Typed Record<Track, ...> so a track added
   to the path without a mark fails tsc. */
const TRACK_MARK: Readonly<Record<Track, ReactNode>> = {
  consistency: (
    <>
      <path d="M6 28h20" />
      <path d="M9 28V4h14v24" />
      <path d="M9 4l8 3v23l-8-2z" />
      <circle cx="14.5" cy="18" r="1" fill="currentColor" />
    </>
  ),
  conditioning: (
    <>
      <path d="M7 4v8" strokeWidth={4} />
      <path d="M25 4v8" strokeWidth={4} />
      <path d="M7 12c0 20 18 20 18 0" />
    </>
  ),
  craft: (
    <>
      <circle cx="11" cy="18" r="7" />
      <circle cx="11" cy="18" r="2.5" />
      <path d="M11 11h16v4h-9" />
    </>
  ),
  community: (
    <>
      <path d="M4 28h24" />
      <path d="M8 28V5" strokeWidth={3.5} />
      <path d="M8 10q10 2.5 20 1" />
      <path d="M8 16q10 2.5 20 1" />
      <path d="M8 22q10 2.5 20 1" />
    </>
  ),
  competition: (
    <>
      <path d="M16 6v5" />
      <path d="M12 6h8" />
      <path d="M6 23a10 10 0 0 1 20 0z" />
      <path d="M3 26h26" />
      <circle cx="16" cy="23" r="1.6" fill="currentColor" />
    </>
  ),
};

function TrackPanel({
  track,
  isFamily,
  pressedKey,
  saveOf,
  onMark,
  undoOf,
  onUndo,
}: {
  track: TrackProgress;
  isFamily: boolean;
  pressedKey: string | null;
  saveOf: (milestoneKey: string) => SaveState | undefined;
  onMark?: (milestone: Milestone) => void;
  undoOf?: (milestoneKey: string) => MilestoneUndoState;
  onUndo?: (milestone: Milestone) => void;
}) {
  const total = track.earned.length + track.ahead.length;

  return (
    <section aria-label={isFamily ? track.meta.family : track.meta.label}>
      <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
        <h4 className="t-label ach-track-name inline-flex items-center gap-[var(--s3)]">
          <span aria-hidden="true" className="ach-track-mark">
            <svg
              viewBox="0 0 32 32"
              width="26"
              height="26"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              focusable="false"
            >
              {TRACK_MARK[track.track]}
            </svg>
          </span>
          {isFamily ? track.meta.family : track.meta.label}
        </h4>
        {/* A total of this athlete's own things, never a position among others.
            Printed as text so it is never colour alone (Law 3). */}
        <span className={isFamily ? 't-muted' : 'tcard-sub'}>
          {track.earned.length} of {total}
        </span>
      </div>
      <p className={isFamily ? 't-muted mt-[var(--s2)]' : 'tcard-sub mt-[var(--s2)]'}>
        {track.meta.blurb}
      </p>

      <ul className="mt-[var(--s3)] grid gap-[var(--s2)] md:grid-cols-2" role="list">
        {track.earned.map((milestone) => (
          <li
            key={milestone.key}
            className={
              (isFamily
                ? 'rounded-[var(--r-md)] border-2 border-[color:var(--brass-700)] bg-[var(--paper)] px-[var(--s4)] py-[var(--s3)] t-body'
                : 'rounded-[var(--r-md)] border-2 border-[color:var(--brass-700)] bg-[var(--paper)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--card-ink)]')
              + (pressedKey === milestone.key ? ' tcard-seal-slot--pressed' : '')
            }
          >
            <span aria-hidden="true" className="mr-[var(--s2)]">✓</span>
            {isFamily ? milestone.family : milestone.label}
            <span className="sr-only"> — earned</span>
            <UndoLine milestone={milestone} state={undoOf?.(milestone.key)} onUndo={onUndo} />
          </li>
        ))}

        {track.ahead.map((milestone) => (
          <li
            key={milestone.key}
            className={isFamily
              ? 'rounded-[var(--r-md)] border border-dashed border-[color:rgba(0,0,0,.24)] bg-[var(--paper-2)] px-[var(--s4)] py-[var(--s3)] t-muted'
              : 'rounded-[var(--r-md)] border border-dashed border-[color:rgba(0,0,0,.24)] bg-[var(--paper)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--card-ink-muted)]'}
          >
            {/* "Ahead", never "locked". No unearned milestone anywhere states a
                reason it is unearned, so its absence cannot be read backwards
                into a medical, disciplinary or ability fact about anybody. */}
            <span className="sr-only">Ahead of you: </span>
            {isFamily ? milestone.family : milestone.label}
            {/* A real space, not only the button's margin: without it the page
                text and a screen reader ran "Wraps your own handsI did it" (F-118). */}
            {onMark && milestone.evidence !== 'coach_marked' && milestone.evidence !== 'session_count' && (
              <>
                {' '}
                <button
                  type="button"
                  onClick={() => onMark(milestone)}
                  className="btn ml-[var(--s3)] min-h-[var(--tap)]"
                >
                  I did it
                </button>
              </>
            )}
            <SaveNote state={saveOf(milestone.key)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One tap marks it; a slip can be taken back for ten minutes (OD-2026-10-17-003). PROPOSED wording, as #1704's goals. */
function UndoLine({
  milestone,
  state,
  onUndo,
}: {
  milestone: Milestone;
  state: MilestoneUndoState | undefined;
  onUndo?: (milestone: Milestone) => void;
}) {
  if (!state) return null;
  return (
    <>
      {onUndo && state.offered && (
        <p className="mt-[var(--s2)]">
          Marked.{' '}
          <button
            type="button"
            onClick={() => onUndo(milestone)}
            disabled={state.undoing}
            aria-label={`Undo "${milestone.label}"`}
            className="btn min-h-[var(--tap)] disabled:opacity-60"
          >
            {state.undoing ? 'Undoing…' : 'Undo'}
          </button>
        </p>
      )}
      {state.failed && <p className="tcard-sub mt-[var(--s2)]" role="status">{state.failed}</p>}
    </>
  );
}

/**
 * Dates arrive as an instant (created_at) or a bare YYYY-MM-DD (a calendar
 * day). A bare day is printed as it is. An instant is first reduced to the
 * gym's day: slicing the ISO text names the UTC day, which is tomorrow for a
 * note sent after 8 PM gym time (F-045).
 */
function formatDay(raw: string): string {
  const ymd = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : (gymDayIso(raw) ?? raw.slice(0, 10));
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return raw;
  // One date form across the app (UXB-30): "Oct 16, 2026".
  return formatCalendarDay(ymd);
}
