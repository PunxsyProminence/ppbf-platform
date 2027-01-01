'use client';

import { usePathname } from 'next/navigation';
import { Component, lazy, type ReactNode, Suspense, useEffect, useSyncExternalStore } from 'react';

import { useOwnWear } from './ownWear';
import { useRoomLook } from './roomLook';
import { staysClean } from './wear/marks';
import { subscribeWear, tellWear, wearNow } from './wearShare';

/**
 * THE GYM WEARS OVER THE LENGTH OF A PROGRAM: by time, not by how many people come.
 * Small marks, often, a little more each week, heaviest at the end; then it starts
 * over with the next program. An athlete's own phone ages with that athlete's logged
 * hours instead, and never starts over (./ownWear.ts).
 *
 * This hangs once, in app/layout.tsx, and draws what has landed by now (./wear). At
 * nothing it puts nothing on the page and loads nothing: the drawing is a file of its
 * own, fetched the first time there is something to draw.
 */
const Drawn = lazy(() => import('./wear/DrawnWear'));

/**
 * This hangs over every page, and nothing above it catches. A drawing that does not come (weak Wi-Fi, a release in between)
 * or that goes wrong leaves the gym clean, and the page alone.
 */
class OrNothing extends Component<{ readonly children: ReactNode }, { readonly lost: boolean }> {
  state = { lost: false };
  static getDerivedStateFromError() { return { lost: true }; }
  render() { return this.state.lost ? null : this.props.children; }
}

/**
 * `gym` IS HOW FAR THE GYM IS THROUGH ITS PROGRAM TODAY, 0 to 1, worked out on the server for every page
 * (src/server/pilot/gymWear.ts). It is drawn in the browser only, after the page: the server draws no wear.
 */
export default function WallWear({ gym = 0 }: { readonly gym?: number }) {
  const pathname = usePathname();
  const newLook = useRoomLook('house') === 'new';
  const own = useOwnWear(newLook);
  const share = useSyncExternalStore(subscribeWear, () => wearNow(gym, own), () => 0);
  // A newer share from the server counts again over what the office's page said.
  useEffect(() => () => tellWear(null), [gym]);
  if (!newLook || share <= 0 || staysClean(pathname)) return null;
  return <OrNothing><Suspense fallback={null}><Drawn share={share} pathname={pathname} /></Suspense></OrNothing>;
}
