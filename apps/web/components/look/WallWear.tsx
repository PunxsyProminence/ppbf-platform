'use client';

import { usePathname } from 'next/navigation';
import { lazy, Suspense, useSyncExternalStore } from 'react';

import { useRoomLook } from './roomLook';
import { staysClean } from './wear/marks';

/**
 * THE GYM WEARS OVER THE LENGTH OF A PROGRAM: by time, not by how many people come.
 * Small marks, often, a little more each week, heaviest at the end; then it starts
 * over with the next program. An athlete's own phone ages with that athlete's logged
 * hours, and never starts over.
 *
 * This hangs once, in app/layout.tsx, and draws what has landed by now (./wear). At
 * nothing it puts nothing on the page and loads nothing: the drawing is a file of its
 * own, fetched the first time there is something to draw.
 */
const Drawn = lazy(() => import('./wear/DrawnWear'));

const KEY = 'ppbf.wear';

/**
 * THE SHARE OF THE WAY, 0 TO 1, AND THE ONE PLACE IT COMES FROM.
 *
 * The real share is handed in HERE, later: for an athlete, their own logged hours; for
 * everybody else, how far the gym's program is through its weeks. Nothing under ./wear
 * asks where it came from.
 *
 * Until then it is only for whoever looks at the drawing: `?wear=0` to `?wear=100` on any
 * address, kept for that tab.
 */
function shareNow(): number {
  try {
    const asked = new URLSearchParams(window.location.search).get('wear');
    if (asked !== null && /^\d{1,3}$/.test(asked)) window.sessionStorage.setItem(KEY, String(Math.min(100, Number(asked))));
    return Math.min(100, Number(window.sessionStorage.getItem(KEY)) || 0) / 100;
  } catch {
    return 0; // Storage is blocked in private mode and in some embedded webviews. Wear is never worth breaking a page over.
  }
}
const never = () => () => {};

export default function WallWear() {
  const pathname = usePathname();
  const newLook = useRoomLook('house') === 'new';
  const share = useSyncExternalStore(never, shareNow, () => 0);
  if (!newLook || share <= 0 || staysClean(pathname)) return null;
  return <Suspense fallback={null}><Drawn share={share} pathname={pathname} /></Suspense>;
}
