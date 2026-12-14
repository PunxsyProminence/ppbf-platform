'use client';

import { useCallback, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { COACH_TILES_REFRESH_MS } from './CoachLiveTiles';
import { parseClassesRead, type ClassesState } from './OnTheFloorClassesLine';
import { parseFloorNames, type FloorRead } from './OnTheFloorStaffLine';
import { useRereadOnReturn } from './useRereadOnReturn';

/**
 * WHO IS ON THE FLOOR, ONCE FOR THE COACH HOME (CHALKBOARD-1 PR b3; Overwatch GO of 13:08Z on #2772).
 *
 * The board's Here, its order and its count come only from GET /api/pilot/on-the-floor, the gym's one
 * answer under OD-2026-11-25-002 (a family's own check-in counts from its class's start, a staff mark
 * from when it is written, a later Absent or Excused takes a session's mark off). The "On the floor now"
 * line shows the same answer, with GET /api/pilot/on-the-floor/classes above the names: both are read
 * at the same moments, so new names never stand beside old classes.
 *
 * Read on open, on return and focus, every two minutes while in view, and by the board's Try again
 * (`reload`). Numbered as each starts: an older answer never replaces a newer one. A tab change does
 * not read it (the workspace stays mounted). A failed read keeps the last good names, marked failed.
 */
export interface CoachFloorRead {
  readonly names: FloorRead;
  readonly classes: ClassesState;
  /** A read is out. */
  readonly reading: boolean;
  readonly reload: () => void;
}

export function useCoachFloorRead(): CoachFloorRead {
  const [names, setNames] = useState<FloorRead>({ state: 'loading', last: null });
  const [classes, setClasses] = useState<ClassesState>({ state: 'loading' });
  const [reading, setReading] = useState(false);
  const readSeq = useRef(0);

  const load = useCallback(async (signal: AbortSignal) => {
    const readNo = ++readSeq.current;
    setReading(true);
    const get = async (path: string) => {
      try {
        const response = await fetch(`${apiBase()}${path}`, { credentials: 'include', cache: 'no-store', signal });
        return { ok: response.ok, payload: (await response.json().catch(() => null)) as unknown };
      } catch {
        return null;
      }
    };
    try {
      const [floor, line] = await Promise.all([get('/api/pilot/on-the-floor'), get('/api/pilot/on-the-floor/classes')]);
      if (signal.aborted || readNo !== readSeq.current) return;
      const athletes = floor ? parseFloorNames(floor.ok, floor.payload) : null;
      setNames((prior) => (athletes ? { state: 'loaded', last: athletes } : { state: 'failed', last: prior.last }));
      const read = line?.ok ? parseClassesRead(line.payload, 'coach') : null;
      setClasses(read ? { state: 'read', read } : { state: 'failed' });
    } catch {
      // An answer that could not be taken apart is a failed read, never a value.
      if (signal.aborted || readNo !== readSeq.current) return;
      setNames((prior) => ({ state: 'failed', last: prior.last }));
      setClasses({ state: 'failed' });
    } finally {
      // Only the newest read clears it: an older one leaving never turns off a read still out.
      if (readNo === readSeq.current) setReading(false);
    }
  }, []);

  const reload = useRereadOnReturn(load, { everyMs: COACH_TILES_REFRESH_MS });
  return { names, classes, reading, reload };
}
