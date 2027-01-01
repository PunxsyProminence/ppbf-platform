'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Unread } from '@/components/class-board/SafetyTag';
import { W } from '@/components/class-board/words';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { apiBase } from '@/lib/apiBase';
import { formatGymTimeOfDay } from '@/src/lib/gymTime';
import { saveQueueGeneration, subscribeSaveQueue } from '@/src/lib/saveQueue';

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

/** How often the open class screen checks again, as it reads the class register (REREAD-2). */
const TAGS_REREAD_MS = 30_000;
/** An answer later than this is not waited for: the screen says it could not check. */
export const TAGS_WAIT_MS = 10_000;

interface ListRead {
  /** Who the last good read named; null before one. */
  ids: ReadonlySet<string> | null;
  readAt: number | null;
  /** The newest read of this list did not answer. */
  failed: boolean;
}
const NEVER: ListRead = { ids: null, readAt: null, failed: false };

function listFrom(value: unknown, last: ListRead): ListRead {
  return Array.isArray(value) && value.every((id) => typeof id === 'string')
    ? { ids: new Set(value as string[]), readAt: Date.now(), failed: false }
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

const NOT_CHECKED: Record<Unread, string> = {
  holds: 'Holds could not be checked just now.',
  restrictions: 'Medical restrictions could not be checked just now.',
  both: 'Holds and medical restrictions could not be checked just now.',
};

function lineFrom(held: ListRead, restricted: ListRead, unread: Unread | null, waiting: boolean, tied: boolean): SafetyTags['line'] {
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
  if (waiting || held.readAt === null) return { failed: false, text: 'Checking training holds and medical restrictions…' };
  const at = formatGymTimeOfDay(held.readAt) ?? 'a time that could not be shown';
  return {
    failed: false,
    text: `Training holds and medical restrictions checked at ${at} for everyone ${tied ? 'signed up, checked in or marked here' : 'marked here'}.`,
  };
}

/** `listed`: everyone marked here or Present on the class register, a stable list while nobody changes. */
export function useSafetyTags(runId: string, classId: string | null, listed: readonly string[]): SafetyTags {
  const [state, setState] = useState<{ runId: string; classId: string | null; held: ListRead; restricted: ListRead } | null>(null);
  // Someone joined, or the run or class changed, and no answer has landed or failed since.
  const [waiting, setWaiting] = useState(false);
  const [asked, setAsked] = useState({ runId, classId });
  if (asked.runId !== runId || asked.classId !== classId) {
    setAsked({ runId, classId });
    setWaiting(true);
  }

  const read = useCallback(async (signal: AbortSignal) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answer: { held?: unknown; restricted?: unknown } | null = null;
    try {
      answer = await Promise.race([
        fetch(`${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(runId)}/safety-tags`, {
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
    setWaiting(false);
    setState((current) => {
      const last = current?.runId === runId && current.classId === classId ? current : { held: NEVER, restricted: NEVER };
      return { runId, classId, held: listFrom(answer?.held, last.held), restricted: listFrom(answer?.restricted, last.restricted) };
    });
  }, [classId, runId]);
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
    const { held, restricted } = state?.runId === runId && state.classId === classId ? state : { held: NEVER, restricted: NEVER };
    const unread: Unread | null = held.failed && restricted.failed ? 'both' : held.failed ? 'holds' : restricted.failed ? 'restrictions' : null;
    return {
      line: lineFrom(held, restricted, unread, waiting, classId !== null),
      rowTags: (athleteId, here) => {
        const isHeld = held.ids?.has(athleteId) ?? false;
        const isRestricted = restricted.ids?.has(athleteId) ?? false;
        const missing = unread !== null && here && ((held.failed && !isHeld) || (restricted.failed && !isRestricted));
        return isHeld || isRestricted || missing
          ? { held: isHeld, restricted: isRestricted, notRead: missing ? W.notReadWhat[unread] : null }
          : null;
      },
    };
  }, [classId, runId, state, waiting]);
}
