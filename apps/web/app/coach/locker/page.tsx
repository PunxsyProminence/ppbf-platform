'use client';

import { useEffect, useState } from 'react';

import BackHome from '@/components/BackHome';
import type { RosterAthlete } from '@/components/CoachRecognitionPad';
import { EARNED_PAGE_SLUG } from '@/components/EarnedItemsCard';
import { EarnedReadingView, useEarnedReading } from '@/components/earnedRead';
import b from '@/components/KitBench.module.css';
import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';

/*
 * A coach reading what one athlete has earned (lane FLOORCARD, FC-1c; plan
 * docs/current/FLOORCARD_PLAN.md section 2). Read-only.
 *
 * ONE ATHLETE AT A TIME, picked the way /coach/recognition picks
 * (SentRecognitions): the roster is /api/pilot/athletes/list, the whole gym
 * for a coach, which is the reach FC-1a's route allows ("any coach of the
 * gym"). Nothing is read until a coach picks, and nothing on the page lists,
 * counts or ranks several athletes.
 *
 * THE SAME ITEMS THE ATHLETE SEES, "why it matters" included (the server sends
 * it to a coach, OD-2026-10-12-011), framed as a third person reads them:
 * audience 'family', with no ceremony on a coach's screen (plan section 2).
 *
 * WHO. A coach only (App Overwatch Q1 A: no gym-admin line).
 *
 * A failed read, of the roster or of the record, never reads as "none".
 */

type RosterState = 'loading' | 'ready' | 'unavailable';

export default function CoachEarnedPage() {
  // The page's own drawing in the new look: a bench with a kit bag on it. One page, two drawings: the reads, the picker
  // and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('lockers') === 'new';
  const hang = (old: string, bench: string, paper = false) =>
    newLook ? { className: bench, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [roster, setRoster] = useState<RosterAthlete[]>([]);
  const [rosterState, setRosterState] = useState<RosterState>('loading');
  const [athleteId, setAthleteId] = useState('');
  const { reading, read } = useEarnedReading();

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
      }
    })();
    return () => controller.abort();
  }, []);

  const sorted = [...roster].sort((a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? ''));
  const subject = roster.find((athlete) => athlete.athlete_id === athleteId)?.full_name || 'Unnamed athlete';

  return (
    <RoleStandaloneView
      roleLabel="Coach Workspace"
      routeLabel={`/coach/${EARNED_PAGE_SLUG}`}
      allowedRoles={['coach']}
      room="floor"
      showShellHeader={false}
    >
      <div {...hang('space-y-[var(--s5)]', `${b.page} ${b.coach}`)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', b.top)}>
          <p className="t-eyebrow">Athlete Development</p>
          <h1 {...hang('t-command mt-[var(--s3)] text-[length:var(--t-xl)]', 't-command')}>Locker</h1>
          <div {...hang('mt-[var(--s3)]', b.back)}><BackHome /></div>
          <p {...hang('mt-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]', b.about)}>
            {/* PROPOSED wording. */}
            Pick an athlete to read what they have earned here, and what earned it: the same items they see on their own page.
          </p>
        </header>

        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', b.pick, true)}>
          {rosterState === 'unavailable' && (
            <p role="alert" {...hang('text-[length:var(--t-md)] font-semibold', b.failed)}>
              The athlete list could not be read, so there is nobody to pick. Reload the page to try again.
            </p>
          )}
          {rosterState === 'ready' && roster.length === 0 && (
            <p {...hang('text-[length:var(--t-md)] text-[color:var(--bone-300)]', b.none)}>No athletes on your roster.</p>
          )}
          <div {...hang('field mt-[var(--s3)]', `field ${b.who}`)}>
            <label htmlFor="earned-athlete" {...hang('text-[length:var(--t-md)] font-semibold', b.small)}>Athlete</label>
            <select
              id="earned-athlete"
              className="select input--kiosk"
              value={athleteId}
              onChange={(event) => {
                setAthleteId(event.target.value);
                read(event.target.value);
              }}
            >
              <option value="">Choose an athlete</option>
              {sorted.map((athlete) => (
                <option key={athlete.athlete_id} value={athlete.athlete_id}>
                  {athlete.full_name || 'Unnamed athlete'}
                </option>
              ))}
            </select>
          </div>
        </section>

        <EarnedReadingView reading={reading} audience="family" subject={subject} onRetry={() => read(athleteId)} stall={newLook} />
      </div>
    </RoleStandaloneView>
  );
}
