/*
 * HOW WORN THIS DEVICE IS, KEPT BETWEEN PAGE LOADS (components/look/ownWear.ts), so that an athlete's next page is drawn by
 * it at once and no mark jumps. One share, 0 to 1, for one athlete at a time: signing out, or the server refusing the
 * session, forgets it (roleSession.clearRoleSession), and so does its answer that nobody is signed in
 * (GlobalRoleHeader.tsx), so a brother on the same phone does not start with somebody else's.
 * Storage that is blocked or full keeps it for as long as the page is open.
 */
const KEY = 'ppbf.wear.own';

let inHand: number | null | undefined;
const listeners = new Set<() => void>();

export function subscribeKeptWear(tell: () => void): () => void {
  listeners.add(tell);
  return () => { listeners.delete(tell); };
}

export function readKeptWear(): number | null {
  if (inHand === undefined) {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(KEY);
    } catch {
      // Blocked: nothing was kept there.
    }
    const share = stored ? Number(stored) : NaN;
    inHand = share >= 0 && share <= 1 ? share : null;
  }
  return inHand;
}

export function keepWear(share: number | null): void {
  if (readKeptWear() === share) return;
  inHand = share;
  try {
    if (share === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, String(share));
  } catch {
    // Blocked or full: kept in hand only.
  }
  for (const tell of listeners) tell();
}
