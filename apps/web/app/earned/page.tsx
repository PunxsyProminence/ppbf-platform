'use client';

import { useEffect, useState } from 'react';

import { ADULT_EARNED_PAGE_NAME, ADULT_EARNED_PAGE_SLUG, AdultEarnedCard, type AdultEarnedPayload } from '@/components/EarnedItemsCard';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';

import s from './Billfold.module.css';

/*
 * An adult's own earned page (lane FLOORCARD, FC-3b; plan
 * docs/current/FLOORCARD_PLAN.md section 4). Read-only: what the signed-in
 * coach, gym admin, staff member, volunteer, board member or parent has
 * earned here, each with what earned it.
 *
 * THEIR OWN CARD. The page names nobody: GET /api/pilot/earned/me takes no id
 * and reads only the signed-in account's records (App Overwatch, plan Q4 A:
 * the person only). A parent's child's page is a different page
 * (/parent/EARNED_PAGE_SLUG, the child's Locker).
 *
 * THE GATE. The plan's seven roles (section 5, line 6) as the client spells
 * them: organization_admin and admin are both 'admin' here
 * (mapPilotRoleToClubRole). The route refuses everyone else again.
 *
 * A failed read never reads as "nothing here yet": it says it could not be
 * read and offers a retry. The read is never cached (a shared gym tablet must
 * not show the last person's card).
 *
 * NO LINE ABOUT WHO ELSE SEES WHAT. The page is the person's own, but the
 * certifications on it are also listed on Certified & Cleared for every
 * signed-in member (plan section 4), so "only you see this" would mislead.
 *
 * The name is ADULT_EARNED_PAGE_NAME and the directory ADULT_EARNED_PAGE_SLUG
 * (components/EarnedItemsCard.tsx). The <h1> stays a literal because the door
 * label test reads it (components/doorLabelsMatchTitles.test.ts); page.test.tsx
 * holds the h1, the door label, the constant and the directory equal.
 */

const ADULT_CARD_PAGE_ROLES: Array<'coach' | 'parent' | 'admin' | 'staff' | 'volunteer' | 'board'> = [
  'coach', 'parent', 'admin', 'staff', 'volunteer', 'board',
];

type LoadState = 'loading' | 'loaded' | 'failed';

const LISTS = [
  'sessions_coached',
  'drills_floor_tested',
  'development_goals_completed',
  'certifications',
  'family_goals_met',
] as const;

async function readOwnCard(signal?: AbortSignal): Promise<AdultEarnedPayload> {
  const response = await fetch(`${apiBase()}/api/pilot/earned/me`, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error('earned');
  const payload = (await response.json()) as Partial<AdultEarnedPayload>;
  if (!Array.isArray(payload.parts) || LISTS.some((list) => !Array.isArray(payload[list]))) {
    throw new Error('shape');
  }
  return payload as AdultEarnedPayload;
}

export default function AdultEarnedPage() {
  // The new look (Billfold.module.css) is the same page in other clothes: an open leather billfold.
  const newLook = useRoomLook('myCard') === 'new';
  const [earned, setEarned] = useState<AdultEarnedPayload | null>(null);
  const [state, setState] = useState<LoadState>('loading');

  /** The retry: reads again and shows the result. */
  async function show() {
    try {
      setEarned(await readOwnCard());
      setState('loaded');
    } catch {
      setState('failed');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const read = await readOwnCard(controller.signal);
        setEarned(read);
        setState('loaded');
      } catch {
        if (controller.signal.aborted) return;
        setState('failed');
      }
    })();
    return () => controller.abort();
  }, []);

  return (
    <RoleStandaloneView
      roleLabel={ADULT_EARNED_PAGE_NAME}
      routeLabel={`/${ADULT_EARNED_PAGE_SLUG}`}
      allowedRoles={ADULT_CARD_PAGE_ROLES}
      showShellHeader={false}
    >
      <div className={newLook ? s.billfold : 'space-y-[var(--s5)]'}>
        <header className={newLook ? s.window : 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]'} data-paper={newLook || undefined}>
          <h1 className={newLook ? undefined : 't-command text-[length:var(--t-xl)]'}>What You Have Earned</h1>
          <p className="mt-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
            {/* PROPOSED wording. */}
            What you have earned here yourself, and what earned it.
          </p>
        </header>

        <section className={newLook ? s.pockets : 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]'} data-paper={(newLook && state !== 'loading') || undefined}>
          {/* Only the status lines are announced, not the whole card when it lands. PROPOSED wording. */}
          <div aria-live="polite">
            {state === 'loading' && (
              <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">Reading what you have earned…</p>
            )}
            {state === 'failed' && (
              <p className="text-[length:var(--t-md)] text-[color:var(--bone-100)]">
                This page could not be read right now.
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
          {state === 'loaded' && earned && <AdultEarnedCard earned={earned} />}
        </section>
      </div>
    </RoleStandaloneView>
  );
}
