/*
 * WHICH WORKOUT CARDS AN ATHLETE HAS OPEN, KEPT WHILE THEY STEP AWAY (lane
 * RH-1; Overwatch change 5 on #2798). "Log completion" and "Open drill" leave
 * the Floor for the Progress page, and the Floor is taken down; on the way back
 * each card opens again to the level it was at.
 *
 * Ids and levels only, nothing about the work. Kept in this tab's
 * sessionStorage, for one athlete at a time: a read for another athlete gets
 * nothing. Signing out, or the server refusing the session, forgets it
 * (roleSession.clearRoleSession), so the next person on a shared tablet does not
 * open to someone else's cards. Storage that is blocked or full keeps nothing,
 * and the cards start closed.
 */

const KEY = 'ppbf.athlete.openWorkCards';

export type OpenDepths = Record<string, number>;

export function readOpenWorkCards(athleteId: string): OpenDepths {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as { athleteId?: unknown; open?: unknown } | null;
    if (!stored || stored.athleteId !== athleteId || typeof stored.open !== 'object' || stored.open === null) return {};
    const open: OpenDepths = {};
    for (const [id, depth] of Object.entries(stored.open as Record<string, unknown>)) {
      if (typeof depth === 'number' && depth >= 2) open[id] = depth;
    }
    return open;
  } catch {
    return {};
  }
}

export function rememberOpenWorkCards(athleteId: string, open: OpenDepths): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ athleteId, open }));
  } catch {
    // Full or blocked: the cards start closed next time.
  }
}

export function forgetOpenWorkCards(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Blocked: nothing was kept there.
  }
}
