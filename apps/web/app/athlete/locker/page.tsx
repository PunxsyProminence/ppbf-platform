'use client';

import { useCallback, useState } from 'react';

import EarnedItemsCard, { EARNED_PAGE_NAME, EARNED_PAGE_SLUG, type EarnedItemsPayload } from '@/components/EarnedItemsCard';
import { EarnedReadError, readEarnedFor, wasRefused } from '@/components/earnedRead';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';

/*
 * The athlete's own earned page (lane FLOORCARD, FC-1b; plan
 * docs/current/FLOORCARD_PLAN.md section 2). Read-only: what they have
 * earned here, each with what earned it.
 *
 * THEIR OWN RECORD. The page names no athlete of its own choosing: it asks the
 * session who is signed in and reads that athlete, and the route checks the
 * id against the session again (assertActorCanAccessAthlete: an athlete reads
 * only their own).
 *
 * A failed read never reads as "nothing earned yet": it says it could not be
 * read and offers a retry.
 *
 * The name is EARNED_PAGE_NAME ("Locker", Jason's) and the directory
 * EARNED_PAGE_SLUG (components/EarnedItemsCard.tsx). The Room Map's room
 * "The Locker" is a different thing and keeps its name. The <h1> stays a literal because the door
 * label test reads it (components/doorLabelsMatchTitles.test.ts); page.test.tsx
 * holds the h1, the door label, the constant and the directory equal.
 */

type LoadState = 'loading' | 'loaded' | 'failed';

async function readOwnEarned(signal?: AbortSignal): Promise<EarnedItemsPayload> {
  const sessionResponse = await fetch(`${apiBase()}/api/pilot/auth/session`, {
    method: 'POST',
    credentials: 'include',
    signal,
  });
  const session = (await sessionResponse.json()) as { authenticated?: boolean; athlete_id?: string };
  if (!sessionResponse.ok) throw new EarnedReadError(sessionResponse.status);
  if (!session.authenticated || !session.athlete_id) throw new EarnedReadError(401);

  // The one read and shape check the guardian's and coach's pages use too.
  return readEarnedFor(session.athlete_id, signal);
}

export default function AthleteEarnedPage() {
  const [earned, setEarned] = useState<EarnedItemsPayload | null>(null);
  const [state, setState] = useState<LoadState>('loading');

  /** The retry: reads again and shows the result. */
  async function show() {
    try {
      setEarned(await readOwnEarned());
      setState('loaded');
    } catch {
      setState('failed');
    }
  }

  // Read on mount and again whenever the screen comes back into view (REREAD-4), so something a
  // coach marked meanwhile shows without a reload. A failed re-read keeps the card; the "could
  // not be read" line is only for a card never read.
  const read = useCallback(async (signal: AbortSignal) => {
    try {
      const next = await readOwnEarned(signal);
      if (signal.aborted) return;
      setEarned(next);
      setState('loaded');
    } catch (error) {
      if (signal.aborted) return;
      // The card stays through a network error or a server fault; a refusal (signed out) drops it.
      setState((current) => (current === 'loaded' && !wasRefused(error) ? current : 'failed'));
    }
  }, []);
  useRereadOnReturn(read);

  return (
    <RoleStandaloneView
      roleLabel={EARNED_PAGE_NAME}
      routeLabel={`/athlete/${EARNED_PAGE_SLUG}`}
      allowedRoles={['athlete']}
      showShellHeader={false}
    >
      <div className="space-y-[var(--s5)]">
        <header className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]">
          <p className="t-eyebrow">Athlete · Personal</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)]">Locker</h1>
          <p className="mt-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
            {/* PROPOSED wording. No line about who else can see it: which coaches and
                guardians may (and until when) is the route's to decide, and a short line
                would say it wrongly for somebody. */}
            What you have earned here, and what earned it.
          </p>
        </header>

        <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]">
          {/* Only the status lines are announced, not the whole card when it lands. PROPOSED wording. */}
          <div aria-live="polite">
            {state === 'loading' && (
              <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">Reading what you have earned…</p>
            )}
            {state === 'failed' && (
              <p className="text-[length:var(--t-md)] text-[color:var(--bone-100)]">
                This page could not be read right now. Nothing you earned has gone anywhere.
              </p>
            )}
          </div>
          {state === 'failed' && (
            <div className="mt-[var(--s3)]">
              <button
                type="button"
                className="btn btn--kiosk min-h-[var(--tap)] text-[length:var(--t-md)]"
                onClick={() => {
                  setState('loading');
                  void show();
                }}
              >
                Try again
              </button>
            </div>
          )}
          {state === 'loaded' && earned && (
            // A refused "Show older" (signed out, no longer allowed) drops the card, as a refused read does.
            <EarnedItemsCard earned={earned} audience="athlete" onRefused={() => setState('failed')} />
          )}
        </section>
      </div>
    </RoleStandaloneView>
  );
}
