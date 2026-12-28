'use client';

import { useCallback, useEffect, useRef } from 'react';

/** Return events (visibilitychange and focus usually arrive together) closer than this to the last read are one read; a return inside it gets one catch-up read when the gap ends (REREAD-3). */
const RETURN_GAP_MS = 1000;

/** The monotonic clock: a change to the device clock does not move it. Not a number when the browser cannot give it. */
function monotonicNow(): number {
  try {
    return performance.now();
  } catch {
    return NaN;
  }
}

/** False for a negative gap and for one that is not a number. */
function insideGap(gap: number): boolean {
  return gap >= 0 && gap < RETURN_GAP_MS;
}

export interface RereadOptions {
  /** A light timer for the few screens a coach keeps open. It reads only while the document is visible. */
  readonly everyMs?: number;
}

/**
 * Re-reads a panel when the screen comes back into view (REREAD-1).
 *
 * `read` is the panel's own read, unchanged: it fetches and sets state. It
 * must be a stable callback (`useCallback`) whose identity changes when the
 * person or panel state it is for changes (an `athleteId`, a class). The hook
 * runs it on mount, when the document becomes visible, when the window gains
 * focus, and (if `everyMs` is given) on a timer while visible.
 *
 * Each run aborts the one before it, and a changed `read` or an unmount aborts
 * the last. The panel checks `signal.aborted` before it sets state after every
 * await, so a late answer for a different person or panel state is dropped,
 * never shown (the WRONGREC-1 pattern).
 *
 * "Close to the last read" is measured on two clocks (REREAD-CLOCK-1), and a
 * return waits only when both agree. The wall clock alone stops the re-reads
 * when the device clock is set back; the monotonic clock alone can stand still
 * while a tablet sleeps. Any doubt reads at once.
 *
 * Returns `reload()`: an immediate re-read.
 */
export function useRereadOnReturn(
  read: (signal: AbortSignal) => Promise<void>,
  options: RereadOptions = {},
): () => void {
  const { everyMs } = options;
  const controllerRef = useRef<AbortController | null>(null);
  const startedAtRef = useRef({ wall: NaN, monotonic: NaN });
  const catchUpRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Whether the last read was itself begun by a return event: the other half of a
  // visibilitychange + focus pair then asks for nothing new.
  const byReturnRef = useRef(false);
  const readRef = useRef(read);

  const run = useCallback((byReturn = false) => {
    byReturnRef.current = byReturn;
    // A read starting now covers any catch-up still waiting.
    if (catchUpRef.current) {
      clearTimeout(catchUpRef.current);
      catchUpRef.current = null;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    startedAtRef.current = { wall: Date.now(), monotonic: monotonicNow() };
    void Promise.resolve()
      .then(() => readRef.current(controller.signal))
      .catch(() => {
        // The panel owns its own failure state; a thrown read is not ours to show.
      });
  }, []);

  useEffect(() => {
    readRef.current = read;
    run();
    const onReturn = () => {
      if (document.visibilityState === 'hidden') return;
      const wallGap = Date.now() - startedAtRef.current.wall;
      const monotonicGap = monotonicNow() - startedAtRef.current.monotonic;
      if (insideGap(wallGap) && insideGap(monotonicGap)) {
        // Too close to the last read to be a second one, but the return is real:
        // one catch-up read for the rest of the gap, never more than one waiting.
        if (!catchUpRef.current && !byReturnRef.current) {
          catchUpRef.current = setTimeout(() => {
            catchUpRef.current = null;
            if (document.visibilityState !== 'hidden') run(true);
          }, RETURN_GAP_MS - Math.max(wallGap, monotonicGap));
        }
        return;
      }
      run(true);
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    const timer = everyMs && everyMs > 0
      ? setInterval(() => {
        if (document.visibilityState !== 'hidden') run();
      }, everyMs)
      : null;
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      if (timer) clearInterval(timer);
      if (catchUpRef.current) {
        clearTimeout(catchUpRef.current);
        catchUpRef.current = null;
      }
      controllerRef.current?.abort();
    };
  }, [read, everyMs, run]);

  return useCallback(() => run(), [run]);
}
