'use client';

import { useCallback, useEffect, useRef } from 'react';

/** Return events (visibilitychange and focus usually arrive together) closer than this to the last read are one read. */
const RETURN_GAP_MS = 1000;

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
 * Returns `reload()`: an immediate re-read.
 */
export function useRereadOnReturn(
  read: (signal: AbortSignal) => Promise<void>,
  options: RereadOptions = {},
): () => void {
  const { everyMs } = options;
  const controllerRef = useRef<AbortController | null>(null);
  const startedAtRef = useRef(0);
  const readRef = useRef(read);

  const run = useCallback(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    startedAtRef.current = Date.now();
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
      if (Date.now() - startedAtRef.current < RETURN_GAP_MS) return;
      run();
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
      controllerRef.current?.abort();
    };
  }, [read, everyMs, run]);

  return run;
}
