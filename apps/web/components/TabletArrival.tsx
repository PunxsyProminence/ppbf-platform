'use client';

import { useLayoutEffect, useSyncExternalStore } from 'react';

import { startTabletSignOut } from './TabletIdleSignOut';
import { isGymTabletMarked, subscribeGymTabletMark } from '@/src/lib/gymTabletMark';

/**
 * ARRIVAL MODE ON A GYM TABLET (ARRIVAL-1 PR d; owner, 2026-12-15, "Yes, as
 * mocked"). On a device the gym admin marked a gym tablet, How I feel today
 * shows only the arrival steps, the athlete's name with "Not you?", and
 * "Done, sign me out" pinned to the bottom, so the next athlete at the door
 * does not land on this one's screen. The name, "Not you?" and Done stay on
 * every tab of a marked tablet ("always on screen"). AthleteWorkspace decides
 * what is hidden; this file holds the mark's reading and the way out.
 *
 * READS THE MARK, NEVER SETS IT. Only the gym admin's GymTabletSettings sets
 * it. Server snapshot false, so a server render never reads it; the athlete
 * page mounts only after the browser's role check, so its first render
 * already has the mark, which is then followed as it changes.
 *
 * THE WAY OUT IS THE TABLET'S OWN IDLE SIGN-OUT (startTabletSignOut,
 * ROUND-62 F1), started by the press. A plain cover goes over the page at
 * once and the page under it is made inert, so nothing of this athlete's is
 * usable while the server answers. Only on its "done" does the device mark a
 * session boundary (this athlete's other pages on it leave too), clear the
 * role session and load /login in full. A refusal or no answer leaves the
 * cover up saying it could not finish, and it retries every 15 seconds; a
 * request that hangs leaves it up as it is, as for the idle sign-out (no
 * clock on a sign-out: SIGNOUT-3 Q1 A, signOut.ts). The next child at the door
 * never gets this athlete's page back. One per page load: a second press
 * starts nothing.
 */

export function useGymTabletMarked(): boolean {
  return useSyncExternalStore(subscribeGymTabletMark, isGymTabletMarked, () => false);
}

/* ARRIVAL MODE, TOLD TO THE SHELL (App Overwatch, answer A on #2813).
   RoleStandaloneView draws "OPEN SHADOW CHAT" above every role's page. On a
   gym tablet's arrival screen it is left out. The workspace says when arrival
   mode is on screen (useShowArrival), and the shell reads it (useArrivalShown).
   Everywhere else the button stays where it is, as it is. Set before paint,
   and cleared when the workspace leaves. */
let arrivalShown = false;
const arrivalListeners = new Set<() => void>();
function setArrivalShown(next: boolean): void {
  if (arrivalShown === next) return;
  arrivalShown = next;
  for (const listener of arrivalListeners) listener();
}
function subscribeArrivalShown(listener: () => void): () => void {
  arrivalListeners.add(listener);
  return () => arrivalListeners.delete(listener);
}
export function useArrivalShown(): boolean {
  return useSyncExternalStore(subscribeArrivalShown, () => arrivalShown, () => false);
}
export function useShowArrival(shown: boolean): void {
  useLayoutEffect(() => {
    setArrivalShown(shown);
    return () => setArrivalShown(false);
  }, [shown]);
}

/** The athlete's name, from the fight card's read, and "Not you?". */
export function TabletWho({ name }: { readonly name: string | null }) {
  return (
    <div data-section="tablet-who" className="flex flex-wrap items-center justify-end gap-x-[var(--s3)]">
      {name ? <p className="text-[length:var(--t-md)] text-[color:var(--bone-200)]">{name}</p> : null}
      <button
        type="button"
        onClick={startTabletSignOut}
        className="btn btn--ghost min-h-[var(--tap)] text-[length:var(--t-md)]"
      >
        Not you?
      </button>
    </div>
  );
}

/** "Done, sign me out", pinned to the bottom of the screen. */
export function TabletDoneBar() {
  return (
    <div
      data-section="tablet-done"
      className="sticky bottom-0 z-20 -mx-[var(--s4)] border-t border-[color:var(--brass-700)] bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s3)]"
    >
      <button type="button" onClick={startTabletSignOut} className="btn btn--kiosk w-full">
        Done, sign me out
      </button>
    </div>
  );
}
