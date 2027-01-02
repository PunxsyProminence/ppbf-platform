'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Unread } from '@/components/class-board/SafetyTag';
import { GLYPH, W } from '@/components/class-board/words';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { apiBase } from '@/lib/apiBase';
import { formatGymTimeOfDay } from '@/src/lib/gymTime';
import { prepareSaveQueue, saveQueueGeneration, subscribeSaveQueue } from '@/src/lib/saveQueue';

// WHO IN THIS SESSION IS ON A TRAINING HOLD OR A MEDICAL RESTRICTION, BEFORE ANYONE TAPS (OPEN-1).
//
// Reads GET runs/[runId]/safety-tags, two lists of athlete ids: for everyone marked here, and on a tied
// session everyone signed up for the class or Present on its register. It reads when the list opens, when
// the screen comes back into view, every 30 seconds while in view, when the session's class changes, and
// whenever someone joins those marked here or Present (`listed`), however they did: a tap, a tap whose
// answer was lost, an athlete's or a parent's own check-in, the desk. It warns and blocks nothing
// (OD-2026-10-06-024). It says THAT there is a hold, never why: the server sends no reason or date.
//
// A LIST NOT READ NEVER LOOKS LIKE NOBODY. Each list fails on its own; the last good one stays, and the
// screen says it could not be checked and, once one has been read, how old the tags are. An answer that
// takes too long is a failure. One for another run or class is not this one's: until its own, "Checking".
// So too while the read for someone who just joined, or for a class just changed, is out; known tags stay.
//
// THE COACH'S HOME KEEPS THE SAME RULES (useGymSafetyTags): it reads GET coach/safety-tags, the same two
// lists for the gym's whole roster, and that answer also says whom it covers.

/** How often the open class screen checks again, as it reads the class register (REREAD-2). */
const TAGS_REREAD_MS = 30_000;
/** An answer later than this is not waited for: the screen says it could not check. */
export const TAGS_WAIT_MS = 10_000;
/** Older than this (a tablet waking up), an answer no longer speaks for now. */
const TAGS_OLD_MS = 60_000;

interface ListRead {
  /** Who the last good read named; null before one. */
  ids: ReadonlySet<string> | null;
  readAt: number | null;
  /** The newest read of this list did not answer. */
  failed: boolean;
}
const NEVER: ListRead = { ids: null, readAt: null, failed: false };
interface TagsRead {
  held: ListRead;
  restricted: ListRead;
  /** Whom the answer spoke for, when it says; null when it does not (a session's). */
  covered: ReadonlySet<string> | null;
}
const NOTHING_READ: TagsRead = { held: NEVER, restricted: NEVER, covered: null };

function listFrom(value: unknown, last: ListRead, askedAt: number): ListRead {
  return Array.isArray(value) && value.every((id) => typeof id === 'string')
    ? { ids: new Set(value as string[]), readAt: askedAt, failed: false }
    : { ...last, failed: true };
}

export interface RowTags {
  held: boolean;
  restricted: boolean;
  /** "Holds not read", for someone here whose tag may be missing because a list could not be read. */
  notRead: string | null;
}

export interface SafetyTags {
  /** The line over the list; `failed` when something could not be checked. */
  line: { failed: boolean; text: string };
  /** What to draw on one athlete's row, or null for nothing. `here`: marked here or Present on the register. */
  rowTags: (athleteId: string, here: boolean) => RowTags | null;
}

/** What one name's tag says beside Here, for the coach's home: the class screen's own words, a stop first. */
export interface TagWord {
  readonly glyph: string;
  readonly word: string;
}
export function tagWords(tags: RowTags | null): TagWord[] {
  return [
    ...(tags?.restricted ? [{ glyph: GLYPH.stop, word: W.noSparring }] : []),
    ...(tags?.held ? [{ glyph: GLYPH.hold, word: W.holdYourCall }] : []),
    ...(tags?.notRead ? [{ glyph: GLYPH.unknown, word: tags.notRead }] : []),
  ];
}

const CHECKING = 'Checking training holds and medical restrictions…';
/** Before anything is read: no tag, and the line says so. */
export const TAGS_NOT_READ_YET: SafetyTags = { line: { failed: false, text: CHECKING }, rowTags: () => null };

const NOT_CHECKED: Record<Unread, string> = {
  holds: 'Holds could not be checked just now.',
  restrictions: 'Medical restrictions could not be checked just now.',
  both: 'Holds and medical restrictions could not be checked just now.',
};

function lineFrom(held: ListRead, restricted: ListRead, unread: Unread | null, waiting: boolean, everyone: string): SafetyTags['line'] {
  if (unread) {
    const failed = [held, restricted].filter((list) => list.failed);
    const oldest = failed.every((list) => list.readAt !== null)
      ? formatGymTimeOfDay(Math.min(...failed.map((list) => list.readAt as number)))
      : null;
    return {
      failed: true,
      text: `${NOT_CHECKED[unread]} That does not mean nobody is on one. ${oldest ? `The tags here are from ${oldest}.` : `${W.checkFirst}.`}`,
    };
  }
  if (waiting || held.readAt === null) return { failed: false, text: CHECKING };
  const at = formatGymTimeOfDay(held.readAt) ?? 'a time that could not be shown';
  return {
    failed: false,
    text: `Training holds and medical restrictions checked at ${at} for everyone ${everyone}.`,
  };
}

/** `listed`: everyone marked here or Present on the class register, a stable list while nobody changes. */
export function useSafetyTags(runId: string, classId: string | null, listed: readonly string[]): SafetyTags {
  const path = `/api/pilot/session-scripts/runs/${encodeURIComponent(runId)}/safety-tags`;
  return useTagsRead(path, classId, classId !== null ? 'signed up, checked in or marked here' : 'marked here', listed);
}

/** The coach's home. `listed`: everyone it draws, a stable list while nobody changes. */
export function useGymSafetyTags(listed: readonly string[]): SafetyTags {
  // The home keeps no saves, so nothing else here starts the watch on who is signed in that takes the tags off.
  useEffect(() => { prepareSaveQueue(); }, []);
  return useTagsRead('/api/pilot/coach/safety-tags', null, "on the gym's roster", listed);
}

/** `everyone`: whom the answer speaks for, as the line over the names says it. */
function useTagsRead(path: string, classId: string | null, everyone: string, listed: readonly string[]): SafetyTags {
  const [state, setState] = useState<(TagsRead & { path: string; classId: string | null }) | null>(null);
  // Someone joined, the run or class changed, or the last answer grew old, and none has landed or failed since.
  const [waiting, setWaiting] = useState(false);
  const lastAnswer = useRef<number | null>(null);
  const [asked, setAsked] = useState({ path, classId });
  if (asked.path !== path || asked.classId !== classId) {
    setAsked({ path, classId });
    setWaiting(true);
  }

  const read = useCallback(async (signal: AbortSignal) => {
    // "Checked at 5:18 PM" has no date: after a night asleep it must not stand while the new read is out.
    const askedAt = Date.now();
    const age = lastAnswer.current === null ? 0 : askedAt - lastAnswer.current;
    if (!(age >= 0 && age <= TAGS_OLD_MS)) setWaiting(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answer: { held?: unknown; restricted?: unknown; covered?: unknown } | null = null;
    try {
      answer = await Promise.race([
        fetch(`${apiBase()}${path}`, {
          method: 'GET', credentials: 'include', signal,
        }).then(async (response) => (response.ok ? response.json() : null)),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), TAGS_WAIT_MS); }),
      ]);
    } catch {
      // Not read: said below, never shown as nobody.
    } finally {
      clearTimeout(timer);
    }
    if (signal.aborted) return;
    // Asked before the tablet slept and landing after it: last night's answer, so not read.
    if (Date.now() - askedAt > TAGS_OLD_MS) answer = null;
    lastAnswer.current = Date.now();
    setWaiting(false);
    setState((current) => {
      const last = current?.path === path && current.classId === classId ? current : NOTHING_READ;
      return {
        path, classId, held: listFrom(answer?.held, last.held, askedAt), restricted: listFrom(answer?.restricted, last.restricted, askedAt),
        covered: Array.isArray(answer?.covered) ? new Set(answer.covered as string[]) : last.covered,
      };
    });
  }, [classId, path]);
  // A new run or class is a new `read`: the hook drops the answer on its way for the old one and asks at once.
  const recheck = useRereadOnReturn(read, { everyMs: TAGS_REREAD_MS });

  const seen = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const before = seen.current;
    seen.current = new Set(listed);
    if (!listed.some((id) => !before.has(id))) return;
    setWaiting(true);
    recheck();
  }, [listed, recheck]);

  // Any drop of the save queue (a sign-out, another account, a 401) takes the tags off this shared screen
  // at once, as it does the list's own hold lines; whoever is signed in now is read for afresh.
  useEffect(() => {
    let seen = saveQueueGeneration();
    return subscribeSaveQueue(() => {
      if (saveQueueGeneration() === seen) return;
      seen = saveQueueGeneration();
      setState(null);
      recheck();
    });
  }, [recheck]);

  return useMemo((): SafetyTags => {
    const { held, restricted, covered } = state?.path === path && state.classId === classId ? state : NOTHING_READ;
    const unread: Unread | null = held.failed && restricted.failed ? 'both' : held.failed ? 'holds' : restricted.failed ? 'restrictions' : null;
    return {
      line: lineFrom(held, restricted, unread, waiting, everyone),
      rowTags: (athleteId, here) => {
        const isHeld = held.ids?.has(athleteId) ?? false;
        const isRestricted = restricted.ids?.has(athleteId) ?? false;
        const missing = unread !== null && here && ((held.failed && !isHeld) || (restricted.failed && !isRestricted));
        // Drawn, but not among those asked about (taken off the roster since the page opened): nobody looked.
        const notRead = covered !== null && !covered.has(athleteId) ? W.notReadWhat.both : missing ? W.notReadWhat[unread] : null;
        return isHeld || isRestricted || notRead !== null ? { held: isHeld, restricted: isRestricted, notRead } : null;
      },
    };
  }, [classId, everyone, path, state, waiting]);
}
