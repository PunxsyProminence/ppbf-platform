'use client';

import { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from './useRereadOnReturn';

export interface CardsToVerify {
  readonly state: 'loading' | 'error' | 'loaded';
  readonly count: number;
}

/**
 * The coach home's "Cards to verify" count (R1 C-F7): one read of the route Cards itself uses
 * (GET /api/pilot/coach/cards: a coach gets the cards they issued, inside their own gym), counting the
 * completions still pending.
 *
 * It reads when the home opens and again when the coach comes back to the screen (useRereadOnReturn:
 * visible or focus, once per return, no timer), so a card another coach verified does not stay counted
 * until reload.
 *
 * A failed or refused read is "error", shown as "?" and "not checked", never as 0. A RE-read that fails
 * keeps the count already shown ("not known" must not replace a number the coach can still read); a
 * refusal (401/403: sign-in ended, access changed) does not keep it. An answer for a read that was
 * superseded (unmount) is dropped.
 */
export function useCardsToVerify(): CardsToVerify {
  const [cards, setCards] = useState<CardsToVerify>({ state: 'loading', count: 0 });
  const read = useCallback(async (signal: AbortSignal) => {
    let refused = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/cards`, { method: 'GET', credentials: 'include', signal });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) refused = true;
        throw new Error('cards');
      }
      const payload = (await response.json()) as {
        items?: Array<{ cards?: Array<{ completions?: Array<{ verification_status?: unknown }> }> }>;
      };
      // A body without the list is not "nothing to verify".
      if (!Array.isArray(payload.items)) throw new Error('cards');
      let count = 0;
      for (const group of payload.items) {
        for (const card of group.cards ?? []) {
          for (const completion of card.completions ?? []) {
            if (completion.verification_status === 'pending') count += 1;
          }
        }
      }
      if (signal.aborted) return;
      setCards({ state: 'loaded', count });
    } catch {
      if (signal.aborted) return;
      setCards((current) => (current.state === 'loaded' && !refused ? current : { state: 'error', count: 0 }));
    }
  }, []);
  useRereadOnReturn(read);
  return cards;
}
