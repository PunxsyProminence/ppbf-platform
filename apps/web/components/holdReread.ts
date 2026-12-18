'use client';

import { useEffect, useState } from 'react';

/*
 * HOLDREAD-1 (6A-F1; plan docs/current/HOLDREAD1_PLAN.md, #2849): the medical hold board re-reads the holds
 * of the athletes on screen when the coach comes back to it. These are its constants and pure pieces, so
 * each can be tested on its own. The board (app/coach/sports-medicine/page.tsx) does the reading and the
 * settling; this file decides WHICH rows, HOW MANY AT ONCE, and WHEN a row's age is worth saying.
 */

/**
 * The most athletes re-read on one return. One GET of the per-athlete training-holds route each, so this is
 * also the read count per return. ROSTER SIZE: to confirm from the live app (UNVERIFIED by the build lane
 * when this was written); if the roster in view is usually larger, raise this or page the board.
 */
export const HOLD_REREAD_CAP = 25;
/** A row tried less than this long ago is not tried again on a return (per ROW, by last attempt). */
export const HOLD_REREAD_FLOOR_MS = 60_000;
/** How many holds are read at once within a pass. */
export const HOLD_REREAD_CONCURRENCY = 3;
/** A row whose last successful read is this old says how old it is ("as of 3:42 PM"). */
export const HOLD_AGE_MARK_MS = 120_000;
/** The display-only clock: it re-renders so the age marks appear on a board left open. It reads nothing. */
export const HOLD_CLOCK_TICK_MS = 30_000;

export interface RereadCandidate {
  readonly athlete_id: string;
  /** Last ATTEMPT to read this row's hold (success or failure), epoch ms. Absent: never tried. */
  readonly hold_tried_at?: number;
}

/**
 * Which of the SHOWN rows to re-read now: not busy (a write in flight owns its row), last attempt at least
 * HOLD_REREAD_FLOOR_MS ago, oldest attempt first (so a row that fails every time takes its turn like any other
 * and the cap rotates), at most `cap`.
 */
export function chooseRowsToReread(
  shown: readonly RereadCandidate[],
  busy: ReadonlySet<string>,
  now: number,
  cap: number = HOLD_REREAD_CAP,
  floorMs: number = HOLD_REREAD_FLOOR_MS,
): string[] {
  return shown
    .filter((row) => !busy.has(row.athlete_id) && now - (row.hold_tried_at ?? 0) >= floorMs)
    .sort((a, b) => (a.hold_tried_at ?? 0) - (b.hold_tried_at ?? 0))
    .slice(0, Math.max(0, cap))
    .map((row) => row.athlete_id);
}

/**
 * Runs `work` over `ids`, at most `limit` at a time, and starts no new one once `signal` is aborted. A
 * worker that throws does not stop the others (each row settles on its own answer).
 */
export async function runLimited(
  ids: readonly string[],
  limit: number,
  signal: AbortSignal,
  work: (id: string) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (!signal.aborted && next < ids.length) {
      const id = ids[next];
      next += 1;
      try {
        await work(id);
      } catch {
        // The row's own settling owns its failure.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, ids.length)) }, lane));
}

/** Whether a row last read at `readAt` is old enough to say so. A row never read successfully always says so. */
export function holdIsOldEnoughToMark(readAt: number | undefined, now: number, markMs: number = HOLD_AGE_MARK_MS): boolean {
  return readAt === undefined || now - readAt >= markMs;
}

/**
 * A clock for DISPLAY only: `now` re-renders every `everyMs` while the document is visible, and at once when
 * it becomes visible again. It makes no request (App Overwatch's ruling on #2849: a re-render-only tick is not
 * polling; timer READS are).
 */
export function useClockNow(everyMs: number = HOLD_CLOCK_TICK_MS): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== 'hidden') setNow(Date.now());
    };
    const timer = setInterval(tick, everyMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [everyMs]);
  return now;
}
