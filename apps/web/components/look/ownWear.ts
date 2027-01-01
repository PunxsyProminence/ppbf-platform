import { usePathname } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';

import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { apiBase } from '@/lib/apiBase';
import { isGymTabletMarked, subscribeGymTabletMark } from '@/src/lib/gymTabletMark';
import { keepWear, readKeptWear, subscribeKeptWear } from '@/src/lib/keptWear';
import { ownWear } from '@/src/shared/gymWear';

import { staysClean } from './wear/marks';

/**
 * AN ATHLETE'S OWN PHONE WEARS WITH THAT ATHLETE'S HOURS, not with the gym's program, and never starts over. A tablet of
 * the gym's (gymTabletMark.ts) wears with the gym, whoever has signed in on it.
 *
 * The last share is kept on the device (keptWear.ts), so that the next page is drawn by it at once, before anybody has
 * said who is signed in: marks come and never jump. It is let go of at a sign-out, and when somebody who is no athlete
 * signs in here.
 */
/** The hours change when a session ends, so an app left open for days asks again, on the next page after this long. */
const FRESH_MS = 10 * 60_000;
/** A question nobody answers is given up after this long, or no page would ask again. */
const PATIENCE_MS = 10_000;

let answeredAt = Number.NEGATIVE_INFINITY;
let asking: AbortController | null = null;

/** Asks how long the athlete has trained. No answer leaves the phone as worn as it was, and the next page asks again. */
async function ask(): Promise<void> {
  if (asking || Date.now() - answeredAt < FRESH_MS) return;
  const mine = new AbortController();
  asking = mine;
  const enough = setTimeout(() => mine.abort(), PATIENCE_MS);
  try {
    const response = await fetch(`${apiBase()}/api/pilot/athlete/time-trained`, { credentials: 'include', cache: 'no-store', signal: mine.signal });
    const { minutes } = (response.ok ? await response.json() : {}) as { minutes?: unknown };
    if (typeof minutes !== 'number' || mine.signal.aborted) return;
    answeredAt = Date.now();
    keepWear(ownWear(minutes));
  } catch {
    // Wear is never worth a word on a page.
  } finally {
    clearTimeout(enough);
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
  const share = useSyncExternalStore(subscribeKeptWear, readKeptWear, () => null);
  const theirs = on && role === 'athlete' && !tablet;
  const wanted = theirs && !staysClean(pathname);

  useEffect(() => (theirs ? forgetTheAnswer : undefined), [theirs]);
  useEffect(() => { if (wanted) void ask(); }, [wanted, pathname]);
  useEffect(() => { if (tablet || (role !== null && role !== 'athlete')) keepWear(null); }, [role, tablet]);

  if (tablet) return null;
  if (role === 'athlete') return share ?? 0;
  // Nobody has said yet who is signed in, or nobody is. An athlete's page waits for it rather than wear with the gym.
  return role === null ? share ?? (pathname?.startsWith('/athlete') ? 0 : null) : null;
}
