'use client';

// What the cards of "Show options" share on one page (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2; slice 15c-3c): the gym's
// behaviour names, read once; who reads, so that no card shows what another sign-in reads beside it; the end of all of them,
// which one card learns; and that a choice was made, which the list of choices reads again for.

import { useEffect, useRef, useState } from 'react';

import { ask } from '@/components/GapStartDay';

/** One active behaviour name of the gym. */
export interface BehaviourChoice { behaviour_key: string; label: string }
export type BehaviourNames = readonly BehaviourChoice[] | 'reading' | 'failed';

export interface OptionCards {
  /** The first account that answered any card of this page is its reader. */
  isReader: (account: string) => boolean;
  ended: boolean;
  onEnded: () => void;
  /** How many choices were made here for this athlete. */
  chosen: number;
  onChosen: () => void;
}

/** What a card says when another one learned it: it cannot tell what became of a save of its own that was on its way. */
export const ENDED_ELSEWHERE = 'The sign-in changed, or your access to this athlete has ended. Reload the page. What was being saved here may have been saved.';

export function useOptionCards(athleteId: string): OptionCards {
  const reader = useRef<string | null>(null);
  const [of, setOf] = useState({ athleteId, ended: false, chosen: 0 });
  // Another athlete: nothing ended and nothing chosen for the one before is about this one.
  if (of.athleteId !== athleteId) setOf({ athleteId, ended: false, chosen: 0 });
  const put = (next: (now: typeof of) => Partial<typeof of>) => setOf((now) => (now.athleteId === athleteId ? { ...now, ...next(now) } : now));
  return {
    isReader: (account) => { reader.current ??= account; return reader.current === account; },
    ended: of.ended, onEnded: () => put(() => ({ ended: true })),
    chosen: of.chosen, onChosen: () => put(({ chosen }) => ({ chosen: chosen + 1 })),
  };
}

function namesIn(keys: unknown): readonly BehaviourChoice[] | 'failed' {
  const all = Array.isArray(keys) ? keys as Array<Record<string, unknown> | null> : null;
  if (!all || !all.every((each) => typeof each?.behaviour_key === 'string' && typeof each.label === 'string' && typeof each.status === 'string')) return 'failed';
  return all.filter((each) => each!.status === 'active').map((each) => ({ behaviour_key: each!.behaviour_key as string, label: each!.label as string }));
}
/** The gym's active names, once an athlete is picked. A read that leaving the page stopped is made again on the way back. */
export function useBehaviourNames(wanted: boolean): BehaviourNames {
  const [names, setNames] = useState<BehaviourNames>('reading');
  const read = wanted && names === 'reading';
  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    void ask('/api/pilot/coach/behaviour-keys', undefined, controller.signal).then((answer) => {
      if (!controller.signal.aborted) setNames(answer?.status === 200 ? namesIn(answer.body.keys) : 'failed');
    });
    return () => controller.abort();
  }, [read]);
  return names;
}
