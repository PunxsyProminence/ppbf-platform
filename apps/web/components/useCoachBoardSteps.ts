'use client';

import { useCallback, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import type { BoardPlan, StepsRead } from '@/src/lib/coachBoardSteps';
import { useRereadOnReturn } from './useRereadOnReturn';

/** Ten minutes while the board is in front, as the schedule read beside it (BOARDCLASS-1). */
const STEPS_EVERY_MS = 10 * 60_000;

interface Held {
  readonly scriptId: string;
  readonly read: StepsRead;
}

/**
 * The steps of the one plan the board shows (GET /api/pilot/session-scripts?script_id=), read on
 * mount, when the chosen plan changes, on return and focus, every ten minutes while visible, and by
 * `reload()`. What it returns is for `scriptId` only: an answer held for another plan is never given
 * back, so a class's steps cannot show under another class. A read after a good one that fails keeps
 * the steps and marks them possibly old; a first failure holds nothing.
 */
export function useCoachBoardSteps(scriptId: string | null): { read: StepsRead | null; reading: boolean; reload: () => void } {
  const [held, setHeld] = useState<Held | null>(null);
  const [readingFor, setReadingFor] = useState<string | null>(null);
  const seq = useRef(0);
  const latestPlan = useRef<{ scriptId: string; plan: BoardPlan } | null>(null);

  const readSteps = useCallback(async (signal: AbortSignal) => {
    if (scriptId === null) return;
    const mine = ++seq.current;
    setReadingFor(scriptId);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/session-scripts?script_id=${encodeURIComponent(scriptId)}`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (response.status === 404) {
        if (signal.aborted || mine !== seq.current) return;
        latestPlan.current = null;
        setHeld({ scriptId, read: { state: 'notfound' } });
        return;
      }
      if (!response.ok) throw new Error('steps');
      const payload = (await response.json()) as { script?: BoardPlan | null };
      if (signal.aborted || mine !== seq.current) return;
      if (!payload.script || !Array.isArray(payload.script.blocks)) throw new Error('steps');
      latestPlan.current = { scriptId, plan: payload.script };
      setHeld({ scriptId, read: { state: 'loaded', plan: payload.script, mayBeOld: false } });
    } catch {
      if (signal.aborted || mine !== seq.current) return;
      // A failure after a good read of this same plan keeps it; the first failure holds nothing.
      const last = latestPlan.current;
      setHeld({
        scriptId,
        read: last && last.scriptId === scriptId ? { state: 'loaded', plan: last.plan, mayBeOld: true } : { state: 'failed' },
      });
    } finally {
      if (mine === seq.current) setReadingFor(null);
    }
  }, [scriptId]);

  const reload = useRereadOnReturn(readSteps, { everyMs: STEPS_EVERY_MS });
  return {
    read: scriptId !== null && held !== null && held.scriptId === scriptId ? held.read : null,
    reading: readingFor !== null,
    reload,
  };
}
