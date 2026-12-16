'use client';

import { useCallback, useRef, useState, useSyncExternalStore } from 'react';

import { clearRoleSession } from './roleSession';
import { isGymTabletMarked, markSessionBoundary, subscribeGymTabletMark } from '@/src/lib/gymTabletMark';
import { endThisSessionWithOutcome, leaveForLogin, SIGN_OUT_WORDS, type SignOutOutcome } from '@/src/lib/signOut';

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
 * THE WAY OUT IS THE ONE THE TABLET ALREADY TAKES (TabletIdleSignOut,
 * Shadow's Logout): end the session and wait for the server's answer; only on
 * "done" mark a session boundary (so this athlete's other pages on this device
 * leave too, as after the idle sign-out), clear the role session, and load
 * /login in full, so nothing of this page stays in memory. Any other answer
 * keeps the athlete signed in and says why, in the session bar's own words.
 */

export function useGymTabletMarked(): boolean {
  return useSyncExternalStore(subscribeGymTabletMark, isGymTabletMarked, () => false);
}

export type TabletLeaveState = null | 'pending' | Exclude<SignOutOutcome, 'done'>;

export function useTabletLeave(): { readonly state: TabletLeaveState; readonly leave: () => void } {
  const [state, setState] = useState<TabletLeaveState>(null);
  const inFlight = useRef(false);
  const leave = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState('pending');
    void endThisSessionWithOutcome().then((outcome) => {
      if (outcome !== 'done') {
        inFlight.current = false;
        setState(outcome);
        return;
      }
      markSessionBoundary();
      clearRoleSession();
      leaveForLogin();
    });
  }, []);
  return { state, leave };
}

interface LeaveProps {
  readonly state: TabletLeaveState;
  readonly leave: () => void;
}

/** The athlete's name, from the fight card's read, and "Not you?". */
export function TabletWho({ name, state, leave }: LeaveProps & { readonly name: string | null }) {
  return (
    <div data-section="tablet-who" className="flex flex-wrap items-center justify-end gap-x-[var(--s3)]">
      {name ? <p className="text-[length:var(--t-md)] text-[color:var(--bone-200)]">{name}</p> : null}
      <button
        type="button"
        onClick={leave}
        disabled={state === 'pending'}
        className="btn btn--ghost min-h-[var(--tap)] text-[length:var(--t-md)] disabled:opacity-50"
      >
        Not you?
      </button>
    </div>
  );
}

/** "Done, sign me out", pinned to the bottom of the screen. */
export function TabletDoneBar({ state, leave }: LeaveProps) {
  return (
    <div
      data-section="tablet-done"
      className="sticky bottom-0 z-20 -mx-[var(--s4)] border-t border-[color:var(--brass-700)] bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s3)]"
    >
      <button
        type="button"
        onClick={leave}
        disabled={state === 'pending'}
        className="btn btn--kiosk w-full disabled:opacity-50"
      >
        {state === 'pending' ? 'Signing out…' : 'Done, sign me out'}
      </button>
      {state === 'refused' || state === 'unanswered' ? (
        <p role="alert" className="mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-100)]">
          <span aria-hidden="true">▲ </span>
          {SIGN_OUT_WORDS[state]}
        </p>
      ) : null}
    </div>
  );
}
