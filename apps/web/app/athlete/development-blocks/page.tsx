'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

import DevelopmentBlockPlanView, { type PlanBlock } from '@/components/DevelopmentBlockPlanView';
import s from '@/components/PlanCalendar.module.css';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';

/*
 * An athlete reading the plan their coach wrote for them.
 *
 * Owner decision 2026-08-28: everything, verbatim -- the block, the coach's
 * stated emphasis, and every objective including the nutrition and body
 * composition domain, exactly as written. No softened second version of what
 * a coach said about a child exists, because a second version would be a
 * second truth.
 *
 * READ-ONLY, and the route behind it has no write verb to call. Nothing on
 * this page marks anything complete: an athlete deciding their own block was
 * completed is the coaching judgment this whole table refuses to compute.
 */
/** What a block is preparing for, as the route sends it (16E-F4). */
type BlockTarget = {
  kind: 'competition' | 'wrestling_event';
  name: string;
  date: string;
  location: string;
  sanctioning_body: string | null;
  status: 'planned' | 'completed' | 'cancelled';
};
type AthletePlanBlock = PlanBlock & { target?: BlockTarget | null; target_unreadable?: boolean };

const TARGET_KIND_LABEL: Record<BlockTarget['kind'], string> = {
  competition: 'Competition',
  wrestling_event: 'Wrestling event',
};

export default function AthleteDevelopmentBlocksPage() {
  const newLook = useRoomLook('myBlocks') === 'new';
  const hang = (old: string, drawn: string, paper = false) =>
    newLook ? { className: drawn, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [blocks, setBlocks] = useState<AthletePlanBlock[]>([]);
  /* Four states, not two. A failed read rendered as an empty list would tell
     an athlete their coach has not planned anything for them, which this read
     did not establish. */
  const [state, setState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        // No athlete_id: the route takes the subject from the session, and
        // ignores the parameter entirely for an athlete caller.
        const response = await fetch(`${apiBase()}/api/pilot/athlete/development-blocks`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('blocks');
        const payload = (await response.json()) as { blocks?: AthletePlanBlock[] };
        setBlocks(payload.blocks ?? []);
        setState('loaded');
      } catch (error) {
        if ((error as { name?: string }).name === 'AbortError') return;
        setBlocks([]);
        setState('unavailable');
      }
    })();
    return () => controller.abort();
  }, []);

  return (
    <RoleStandaloneView
      roleLabel="My Development Plan"
      routeLabel="/athlete/development-blocks"
      allowedRoles={['athlete']}
      showShellHeader={false}
    >
      <div {...hang('space-y-[var(--s5)]', s.room)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Athlete Development</p>
          <h1 {...hang('t-command mt-[var(--s3)] text-[length:var(--t-xl)]', 't-command')}>My Development Plan</h1>
          <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', 't-body')}>
            What your coach is working on with you over the next several weeks, in their words.
            Your guardian can see this too. If something here does not match what you understood,
            that is worth saying to your coach — this is the plan, not a score, and nothing on this
            page grades you.
          </p>
          <Link href="/athlete/dashboard" className={newLook ? 'btn btn--ghost' : 'btn btn--ghost mt-[var(--s4)]'}>
            Back to your workspace
          </Link>
        </header>

        {/* WHAT A BLOCK IS PREPARING FOR: a name, a date, where, who
            sanctions it if recorded, and whether it is cancelled. Nothing
            derived: no countdown, no weeks-out figure. Shown only for a block
            that names one; a block with none says nothing here. */}
        {state === 'loaded' && blocks.some((block) => block.target) && (
          <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]', s.events)} data-own={newLook || undefined} aria-labelledby="preparing-for-heading">
            <h2 id="preparing-for-heading" {...hang('t-eyebrow', s.tape)}>Preparing for</h2>
            <ul {...hang('space-y-[var(--s3)]', s.tickets)}>
              {blocks.filter((block) => block.target).map((block) => {
                const target = block.target as BlockTarget;
                return (
                  <li key={block.block_id} {...hang('space-y-[var(--s1)]', s.ticket, true)}>
                    <p {...hang('t-body m-0 font-semibold', s.event)}>{target.name}</p>
                    <p className={newLook ? undefined : 't-muted m-0'}>
                      {TARGET_KIND_LABEL[target.kind]}
                      {' · '}
                      {formatGymDay(target.date) ?? target.date}
                      {target.location ? ` · ${target.location}` : ''}
                      {target.sanctioning_body ? ` · ${target.sanctioning_body}` : ''}
                      {' · for '}
                      {block.title}
                    </p>
                    {target.status === 'cancelled' && (
                      <p {...hang('t-body m-0 font-semibold', s.off)}>This event was cancelled.</p>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* 21B-F2: the plan is shown; only the event is missing. */}
        {state === 'loaded' && blocks.some((block) => block.target_unreadable) && (
          <p {...hang('t-body m-0', `${s.slip} ${s.unread}`, true)} role="status">
            The event this plan is working toward could not be read right now. Reload to try again.
          </p>
        )}

        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', s.plan)} data-own={newLook || undefined}>
          <h2 {...hang('t-eyebrow', s.tape)}>Blocks</h2>
          <DevelopmentBlockPlanView
            blocks={blocks}
            state={state}
            subjectLabel="your plan"
            emptyMessage="Your coach has not written a development plan for you yet. That is normal — plans are written when a coach is planning a stretch of weeks, not for every session."
            calendar={newLook ? {} : undefined}
          />
        </section>
      </div>
    </RoleStandaloneView>
  );
}
