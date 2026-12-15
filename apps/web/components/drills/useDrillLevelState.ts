'use client';

// The open level and the drill read of every card in a list, held by the list
// and not by each card (lane RH-1), so a card stays open and keeps its drill
// across a re-read of the list. Keyed by the assignment (athlete) or the item
// (coach). Several cards can be open at once.
//
// Each drill is read once, on its card's first opening, and kept while the
// page is open. A read that does not answer within 15 seconds counts as failed
// (Overwatch change 3 on #2798); "Try again" reads again. Only the newest read
// of a card may paint.

import { useCallback, useEffect, useRef, useState } from 'react';

import type { OpenedInstruction } from './drillInstructionRead';
import type { DrillRead } from './DrillLevels';

export const DRILL_READ_DEADLINE_MS = 15_000;

export interface DrillLevelState {
  depthOf: (key: string) => number;
  setDepth: (key: string, depth: number) => void;
  readOf: (key: string) => DrillRead;
  startRead: (key: string) => void;
}

export function useDrillLevelState(
  readDrill: (key: string, signal: AbortSignal) => Promise<OpenedInstruction>,
  initialDepths: () => Record<string, number>,
  onDepthsChange?: (depths: Record<string, number>) => void,
): DrillLevelState {
  const [depths, setDepths] = useState<Record<string, number>>(initialDepths);
  const [reads, setReads] = useState<Record<string, DrillRead>>({});
  const latest = useRef<Record<string, AbortController>>({});

  useEffect(() => () => {
    for (const controller of Object.values(latest.current)) controller.abort();
  }, []);

  // The caller passes a stable callback (useCallback).
  useEffect(() => {
    onDepthsChange?.(depths);
  }, [depths, onDepthsChange]);

  const setDepth = useCallback((key: string, depth: number) => {
    setDepths((was) => {
      const next = { ...was };
      if (depth >= 2) next[key] = depth;
      else delete next[key];
      return next;
    });
  }, []);

  const startRead = useCallback((key: string) => {
    latest.current[key]?.abort();
    const controller = new AbortController();
    latest.current[key] = controller;
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, DRILL_READ_DEADLINE_MS);
    setReads((was) => ({ ...was, [key]: { status: 'loading' } }));
    readDrill(key, controller.signal)
      .then((opened) => {
        if (latest.current[key] !== controller || controller.signal.aborted) return;
        setReads((was) => ({ ...was, [key]: { status: 'ready', view: opened.state === 'available' ? opened.view : null } }));
      })
      .catch(() => {
        // Superseded or unmounted: say nothing. Past the deadline, or refused: it failed.
        if (latest.current[key] !== controller || (controller.signal.aborted && !timedOut)) return;
        setReads((was) => ({ ...was, [key]: { status: 'failed' } }));
      })
      .finally(() => clearTimeout(deadline));
  }, [readDrill]);

  return {
    depthOf: (key) => depths[key] ?? 0,
    setDepth,
    readOf: (key) => reads[key] ?? { status: 'idle' },
    startRead,
  };
}
