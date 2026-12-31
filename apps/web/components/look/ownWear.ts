import { usePathname } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';

import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { apiBase } from '@/lib/apiBase';
import { isGymTabletMarked, subscribeGymTabletMark } from '@/src/lib/gymTabletMark';
import { ownWear } from '@/src/shared/gymWear';

import { staysClean } from './wear/marks';

/**
 * AN ATHLETE'S OWN PHONE WEARS WITH THAT ATHLETE'S HOURS, not with the gym's program, and never starts over. A tablet of
 * the gym's (gymTabletMark.ts) wears with the gym, whoever has signed in on it.
 *
 * The last share is kept on the device, so that the next page is drawn by it at once, before anybody has said who is
 * signed in: marks come and never jump. It is a number between 0 and 1. When somebody who is no athlete signs in here,
 * it is let go of.
 */
const KEY = 'ppbf.wear.own';
/** The hours change when a session ends, so an app left open for days asks again, on the next page after this long. */
const FRESH_MS = 10 * 60_000;

let inHand: number | null | undefined;
let answeredAt = Number.NEGATIVE_INFINITY;
let asking: AbortController | null = null;
const listeners = new Set<() => void>();
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => { listeners.delete(tell); };
};

function kept(): number | null {
  if (inHand === undefined) {
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(KEY); } catch { /* A device that keeps nothing asks on every load. */ }
    const share = stored === null || stored === '' ? NaN : Number(stored);
    inHand = share >= 0 && share <= 1 ? share : null;
  }
  return inHand;
}

function keep(share: number | null): void {
  if (kept() === share) return;
  inHand = share;
  try {
    if (share === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, String(share));
  } catch { /* Then it is kept for as long as the page is open. */ }
  for (const tell of listeners) tell();
}

/** Asks how long the athlete has trained. No answer leaves the phone as worn as it was, and the next page asks again. */
async function ask(): Promise<void> {
  if (asking || Date.now() - answeredAt < FRESH_MS) return;
  const mine = new AbortController();
  asking = mine;
  try {
    const response = await fetch(`${apiBase()}/api/pilot/athlete/time-trained`, { credentials: 'include', cache: 'no-store', signal: mine.signal });
    const { minutes } = (response.ok ? await response.json() : {}) as { minutes?: unknown };
    if (typeof minutes !== 'number' || mine.signal.aborted) return;
    answeredAt = Date.now();
    keep(ownWear(minutes));
  } catch {
    // Wear is never worth a word on a page.
  } finally {
    if (asking === mine) asking = null;
  }
}

function forgetTheAnswer(): void {
  asking?.abort();
  asking = null;
  answeredAt = Number.NEGATIVE_INFINITY;
}

/** The share of this phone's own wear, or null where the gym's is drawn. `on` is false in the old look, which has none. */
export function useOwnWear(on: boolean): number | null {
  const pathname = usePathname();
  const role = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null)?.role ?? null;
  const tablet = useSyncExternalStore(subscribeGymTabletMark, isGymTabletMarked, () => false);
  const share = useSyncExternalStore(subscribe, kept, () => null);
  const theirs = on && role === 'athlete' && !tablet;
  const wanted = theirs && !staysClean(pathname);

  useEffect(() => (theirs ? forgetTheAnswer : undefined), [theirs]);
  useEffect(() => { if (wanted) void ask(); }, [wanted, pathname]);
  useEffect(() => { if (tablet || (role !== null && role !== 'athlete')) keep(null); }, [role, tablet]);

  if (tablet) return null;
  if (role === 'athlete') return share ?? 0;
  // Nobody has said yet who is signed in, or nobody is. An athlete's page waits for it rather than wear with the gym.
  return role === null ? share ?? (pathname?.startsWith('/athlete') ? 0 : null) : null;
}
