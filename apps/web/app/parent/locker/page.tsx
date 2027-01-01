'use client';

import { useEffect, useEffectEvent, useState } from 'react';

import BackHome from '@/components/BackHome';
import { EARNED_PAGE_NAME, EARNED_PAGE_SLUG } from '@/components/EarnedItemsCard';
import { EarnedReadingView, useEarnedReading } from '@/components/earnedRead';
import FamilyChildPicker, { familyChildLabel, openingChild, type FamilyChild } from '@/components/FamilyChildPicker';
import b from '@/components/KitBench.module.css';
import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';

/*
 * A guardian reading what one linked child has earned (lane FLOORCARD, FC-1c;
 * plan docs/current/FLOORCARD_PLAN.md section 2). Read-only.
 *
 * THE SAME ITEMS, IN A FAMILY'S WORDS. The card is the athlete's own card with
 * audience 'family', the framing AthleteAchievements gives a family: no
 * ceremony, the catalogue's family phrases. "Why it matters" on a reached goal
 * is not sent to a guardian (the server's readsFullGoals, OD-2026-10-12-011).
 *
 * WHICH CHILD. The family pages' one picker (FAM-11). The list is
 * /api/pilot/athletes/list, which returns only this guardian's linked children
 * under 18; it opens on the remembered child when that is one of them, else the
 * only child. Every read names the child, and FC-1a's route checks the link
 * again (assertActorCanAccessAthlete; the link goes dormant at 18).
 *
 * A failed read, of the children or of the record, never reads as "none".
 */

type ChildrenState = 'loading' | 'loaded' | 'unavailable';

export default function ParentEarnedPage() {
  // The page's own drawing in the new look: a bench with a kit bag on it. One page, two drawings: the reads, the picker
  // and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('lockers') === 'new';
  const hang = (old: string, bench: string, paper = false) =>
    newLook ? { className: bench, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [children, setChildren] = useState<FamilyChild[]>([]);
  const [childrenState, setChildrenState] = useState<ChildrenState>('loading');
  const [activeChildId, setActiveChildId] = useState('');
  const { reading, read } = useEarnedReading();

  function selectChild(nextId: string) {
    setActiveChildId(nextId);
    // A pick in the picker is remembered there, for the next family page.
    read(nextId);
  }

  // Opens on the remembered child when it is one of these, else on the only
  // child; with two or more and none remembered, nothing is picked and the
  // picker asks.
  const openChosenChild = useEffectEvent((items: FamilyChild[]) => {
    const opening = openingChild(items);
    if (opening) selectChild(opening);
  });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('children');
        const payload = (await response.json()) as { items?: unknown } | null;
        // A 200 without the list is not "no child linked".
        if (!payload || !Array.isArray(payload.items)) throw new Error('children');
        if (controller.signal.aborted) return;
        const items = payload.items as FamilyChild[];
        setChildren(items);
        setChildrenState('loaded');
        openChosenChild(items);
      } catch {
        if (controller.signal.aborted) return;
        setChildren([]);
        setChildrenState('unavailable');
      }
    })();
    return () => controller.abort();
  }, []);

  const active = children.find((child) => child.athlete_id === activeChildId);
  const subject = active ? familyChildLabel(active, children) : 'Your child';

  return (
    <RoleStandaloneView
      roleLabel={EARNED_PAGE_NAME}
      routeLabel={`/parent/${EARNED_PAGE_SLUG}`}
      allowedRoles={['parent']}
      showShellHeader={false}
    >
      <div {...hang('space-y-[var(--s5)]', `${b.page} ${b.family}`)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', b.top)}>
          <p className="t-eyebrow">Parent Hub</p>
          <h1 {...hang('t-command mt-[var(--s3)] text-[length:var(--t-xl)]', 't-command')}>Locker</h1>
          <p {...hang('mt-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]', b.about)}>
            {/* PROPOSED wording. */}
            What your child has earned here, and what earned it.
          </p>
        </header>

        {/* The family pages' one picker, on its own paper panel as on the plan
            page. It shows for two or more children only. */}
        <FamilyChildPicker
          linked={children}
          activeId={activeChildId || null}
          onChoose={selectChild}
          className={newLook ? `mat-paper ${b.pick}` : 'mat-paper rounded-[var(--r-lg)] p-[var(--s4)]'}
        />

        {/* Loading, failed, or nobody linked: the plan page's own lines. */}
        {childrenState === 'loaded' && children.length > 0 ? null : (
          <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', b.lines)}>
            {childrenState === 'loading' && (
              <p {...hang('text-[length:var(--t-md)] text-[color:var(--bone-300)]', b.slip, true)}>Loading…</p>
            )}
            {childrenState === 'unavailable' && (
              <p role="alert" {...hang('text-[length:var(--t-md)] font-semibold', `${b.slip} ${b.failed}`, true)}>
                Your linked children could not be loaded. This is not a statement that you have none. Reload and try again.
              </p>
            )}
            {childrenState === 'loaded' && children.length === 0 && (
              <p {...hang('text-[length:var(--t-md)] text-[color:var(--bone-300)]', b.slip, true)}>
                No child is linked to this account yet. The gym&apos;s administrator sets that link up.
              </p>
            )}
          </section>
        )}

        <EarnedReadingView reading={reading} audience="family" subject={subject} onRetry={() => read(activeChildId)} stall={newLook} />

        {/* The one back link (FAM-18), at the foot on the family ground. */}
        <div {...hang('flex flex-wrap gap-[var(--s3)]', b.back)}>
          <BackHome />
        </div>
      </div>
    </RoleStandaloneView>
  );
}
