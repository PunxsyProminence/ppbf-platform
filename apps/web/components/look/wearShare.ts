/**
 * THE SHARE THAT IS DRAWN, 0 to 1, and what may be laid over the real one, in this tab and for nobody else: Play, on the
 * page where the gym's dates are picked, while it runs; or `?wear=0` to `?wear=100` on any address, kept for the tab until
 * `?wear=off`.
 */
const KEY = 'ppbf.wear';

let playing: number | null = null;
let told: number | null = null;
const listeners = new Set<() => void>();

/** The page where the dates are picked has them as they are now; what came with this page is as old as the page. Null lets go. */
export function tellWear(share: number | null): void {
  told = share;
  for (const tell of listeners) tell();
}

/** Lays a share over the real one until it is called with null. */
export function playWear(share: number | null): void {
  playing = share;
  for (const tell of listeners) tell();
}
export function subscribeWear(tell: () => void): () => void {
  listeners.add(tell);
  return () => { listeners.delete(tell); };
}

/** `own` is an athlete's own phone's (ownWear.ts), which follows no date; without one it is the gym's. */
export function wearNow(gym: number, own: number | null = null): number {
  if (playing !== null) return playing;
  const real = own ?? told ?? gym;
  try {
    const asked = new URLSearchParams(window.location.search).get('wear');
    if (asked === 'off') window.sessionStorage.removeItem(KEY);
    else if (asked !== null && /^\d{1,3}$/.test(asked)) window.sessionStorage.setItem(KEY, String(Math.min(100, Number(asked))));
    const kept = window.sessionStorage.getItem(KEY);
    return kept === null ? real : Math.min(100, Number(kept) || 0) / 100;
  } catch {
    return real; // Storage is blocked in private mode and in some embedded webviews. Wear is never worth breaking a page over.
  }
}
