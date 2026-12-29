'use client';

import { useEffect, useState } from 'react';

import CoachIndependentMarker from '@/components/CoachIndependentMarker';
import CoachMentorshipPairing from '@/components/CoachMentorshipPairing';
import CoachMilestoneMarker from '@/components/CoachMilestoneMarker';
import CoachRecognitionPad, { type RosterAthlete } from '@/components/CoachRecognitionPad';
import RoleSessionGate from '@/components/RoleSessionGate';
import SentRecognitions from '@/components/SentRecognitions';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import BackHome from '@/components/BackHome';

import s from './AwardsCorner.module.css';

/**
 * THE ROOM WHERE A COACH SAYS SOMETHING GOOD.
 *
 * Its own surface rather than another tab inside the coach workspace, for one
 * reason: this has to be reachable in the time between two rounds. A coach who
 * has to find the workspace, find the right tab, and scroll past a review queue
 * is a coach who does it on Sunday from a laptop, if at all — and a compliment
 * delivered on Sunday about Tuesday is a report, not a moment.
 *
 * The page holds the roster and hands it to both panels, so picking a name is
 * one request per visit rather than one per panel.
 */
function CoachRecognitionRoom() {
  // The new look (AwardsCorner.module.css) dresses the same panels from here; none of them knows of it.
  const newLook = useRoomLook('goodWork') === 'new';
  const [roster, setRoster] = useState<RosterAthlete[]>([]);
  const [rosterState, setRosterState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  // Bumped by each send, so the read-back below shows what was just sent.
  const [sentCount, setSentCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('unavailable');
        const body = (await response.json()) as { items?: unknown } | null;
        if (controller.signal.aborted) return;
        // A 200 without the list is not an empty gym.
        if (!body || !Array.isArray(body.items)) throw new Error('unavailable');
        setRoster(body.items as RosterAthlete[]);
        setRosterState('ready');
      } catch {
        if (!controller.signal.aborted) setRosterState('unavailable');
        /* The pad fetches its own roster too and reports its own failure; the
           read-back below says this one failed rather than show no athletes. */
      }
    })();
    return () => controller.abort();
  }, []);

  /* data-surface="kiosk" -- Law 5. This page states its own case in the blurb
     below: "built to be used with taped hands in the forty seconds you
     actually have". CoachRecognitionPad already sizes its own two taps at the
     call site; the attribute carries the same floor to the milestone marker,
     the mentorship pairing and this header's own link, so the surface is as
     tall as the page rather than as tall as the controls somebody remembered
     to mark. */
  return (
    <main data-surface="kiosk" className="room room--floor min-h-screen bg-[var(--hide-950)] px-[var(--s5)] py-[var(--s6)] text-[color:var(--bone-200)]">
      <div id={newLook ? s.awards : undefined} className={newLook ? s.corner : 'mx-auto max-w-5xl'}>
        <header className={newLook ? s.top : 'border-b-[3px] border-[color:var(--brass-700)] pb-[var(--s5)]'}>
          <p className="t-eyebrow">Coach</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-2xl)]">Recognition</h1>
          <p className="t-body mt-[var(--s3)] max-w-3xl text-[color:var(--bone-300)]">
            The platform could tell an athlete what they had not done yet, and could not tell them
            they had done well. This is that, and it is built to be used with taped hands in the
            forty seconds you actually have.
          </p>
          <BackHome className="btn btn--ghost mt-[var(--s4)] min-h-[var(--tap)]" />
        </header>

        <div className={newLook ? s.wall : 'mt-[var(--s6)] space-y-[var(--s6)]'}>
          <CoachRecognitionPad onSent={() => setSentCount((count) => count + 1)} />
          <SentRecognitions roster={roster} rosterState={rosterState} reloadKey={sentCount} />
          <CoachMilestoneMarker roster={roster} />
          <CoachIndependentMarker roster={roster} />
          <CoachMentorshipPairing roster={roster} />
        </div>
      </div>
    </main>
  );
}

export default function CoachRecognitionPage() {
  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <CoachRecognitionRoom />
    </RoleSessionGate>
  );
}
