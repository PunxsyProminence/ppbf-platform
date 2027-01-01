'use client';

import { formatGymDay } from '@/src/lib/gymTime';

import s from './PlanCalendar.module.css';
import {
  STATUS_BADGE,
  domainLabel,
  type DevelopmentBlockStatusValue,
} from './developmentBlockDomains';

/*
 * THE PLAN, AS THE FAMILY READS IT.
 *
 * One component, rendered by both /athlete/development-blocks and
 * /parent/development-blocks, because the owner decision of 2026-08-28 makes
 * them the same view: an athlete sees their coach's plan verbatim, and a
 * guardian reads exactly what their child reads and no more. Two components
 * would be two chances for those to drift apart, and the drift would be
 * invisible -- a parent and child comparing screens in the same room is
 * precisely who would find it.
 *
 * WHAT THIS DELIBERATELY DOES NOT RENDER, and each omission is the point:
 *
 *   - no count of completed objectives, no proportion, no progress bar. Shown
 *     to a child, "3 of 5 complete" is a score about that child produced by
 *     arithmetic rather than by a coach. Whether a block went well is a human
 *     judgment and the count is not it.
 *   - no periodization label, no workload figure, no readiness, no taper. The
 *     platform does not compute those about a minor anywhere, and a family
 *     surface is the last place to start.
 *   - no control of any kind. Reading is not writing: an athlete marking
 *     their own block 'completed' is the coach judgment this table refuses to
 *     compute, and a guardian editing a coach's plan is not in the gym's
 *     authority model. The route this reads has no write verb at all.
 *   - no account id. `created_by_account_id` is an identifier, not a name, and
 *     printing a raw staff identifier to a family is a leak dressed as
 *     attribution. The route does not send it at all, so this component
 *     cannot render it even by accident.
 *
 * WHAT IT DOES NAME, since the owner decision of 2026-08-28: the coach, by
 * name. Both screens tell a family that a plan reading wrong "is a
 * conversation with the coach", and naming no coach made that sentence a
 * dead end. `created_by_name` arrives already resolved and already floored at
 * "Your coach" -- there is no id fallback on this path, unlike the coach's own
 * surface where an ugly true string beats a blank byline.
 */

export interface PlanObjective {
  objective_id: string;
  domain: string;
  objective: string;
  status: DevelopmentBlockStatusValue;
}

export interface PlanBlock {
  block_id: string;
  title: string;
  training_emphasis: string;
  starts_on: string;
  ends_on: string;
  status: DevelopmentBlockStatusValue;
  /** Already a name, never an id. See the header. */
  created_by_name?: string;
  objectives: PlanObjective[];
}

export interface DevelopmentBlockPlanViewProps {
  readonly blocks: readonly PlanBlock[];
  readonly state: 'idle' | 'loading' | 'loaded' | 'unavailable';
  /** Whose plan this is, in the second person or the child's name. */
  readonly subjectLabel: string;
  /** Shown when the read succeeded and there is genuinely nothing. */
  readonly emptyMessage: string;
  /** The new look: each block is a wall calendar (PlanCalendar.module.css).
   *  `name` is the child's, drawn on the tin of every one of them, so that no
   *  block a guardian has scrolled to is without it. The words, and the order
   *  they stand in, are the ones below in both looks. */
  readonly calendar?: { readonly name?: string };
}

/** A day, as it is said everywhere: "September 1, 2026". On a calendar it is
 *  set as a leaf off the pad, out of the same words in the same order. */
function Day({ value, leaf }: { readonly value: string; readonly leaf: boolean }) {
  const said = formatGymDay(value) ?? value;
  if (!leaf) return said;
  const parts = /^(\S+)( )(\d{1,2})(, )(\d{4})$/.exec(said);
  if (!parts) return <span className={`${s.leaf} ${s.plain}`}>{said}</span>;
  return (
    <span className={s.leaf}>
      <span className={s.month}>{parts[1]}{parts[2]}</span>
      <span className={s.number}>{parts[3]}</span>
      <span className={s.comma}>{parts[4]}</span>
      <span>{parts[5]}</span>
    </span>
  );
}

export default function DevelopmentBlockPlanView({
  blocks,
  state,
  subjectLabel,
  emptyMessage,
  calendar,
}: DevelopmentBlockPlanViewProps) {
  const hang = (old: string, drawn: string, paper = false) =>
    calendar ? { className: drawn, ...(paper ? { 'data-paper': true } : {}) } : { className: old };

  if (state === 'idle') return null;

  if (state === 'loading') {
    return <p {...hang('t-muted m-0', s.slip, true)}>Loading {subjectLabel}...</p>;
  }

  /* A FAILED READ IS NEVER RENDERED AS "THERE IS NO PLAN". The two are
     different facts, and the wrong one told to a family is worse here than on
     a staff screen: a parent who reads "no plan" when the read merely failed
     concludes the gym is not planning for their child. */
  if (state === 'unavailable') {
    return (
      <div {...hang('rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]', `${s.slip} ${s.unread}`, true)}>
        <p className={calendar ? undefined : 'm-0 text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]'}>
          This could not be loaded just now. That is not the same as there being no plan —
          please reload before concluding anything from an empty screen.
        </p>
      </div>
    );
  }

  if (blocks.length === 0) {
    return <p {...hang('t-body text-[color:var(--bone-300)]', s.slip, true)}>{emptyMessage}</p>;
  }

  return (
    <ul {...hang('space-y-[var(--s4)] list-none p-0 m-0', s.wall)}>
      {blocks.map((block) => (
        <li
          key={block.block_id}
          {...hang('mat-paper rounded-[var(--r-md)] border-l-4 border-[color:var(--brass-500)] p-[var(--s4)] space-y-[var(--s3)]', s.sheet, true)}
          data-for={calendar?.name}
        >
          <div {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.head)}>
            <h3 className={calendar ? undefined : 't-command m-0 text-[length:var(--t-md)]'}>{block.title}</h3>
            <span className={`badge ${STATUS_BADGE[block.status].className}`}>
              {STATUS_BADGE[block.status].label}
            </span>
          </div>

          <p {...hang('t-muted m-0', s.when)}>
            <Day value={block.starts_on} leaf={Boolean(calendar)} />
            {calendar ? <span className={s.to}>{' to '}</span> : ' to '}
            <Day value={block.ends_on} leaf={Boolean(calendar)} />
          </p>

          {/* Who to go and talk to. Rendered only when the route actually sent
              a name -- an absent one prints nothing rather than a placeholder
              byline, because "Written by" over an empty space reads as a
              missing person rather than an unresolved lookup. */}
          {block.created_by_name && (
            <p {...hang('t-muted m-0', s.by)}>Written by {block.created_by_name}</p>
          )}

          {/* The coach's own words, verbatim. Not trimmed, not reflowed, not
              summarised, and not softened for the reader -- owner decision
              2026-08-28. whitespace-pre-wrap is doing real work: a coach who
              wrote line breaks meant them. */}
          <p {...hang('t-body m-0 whitespace-pre-wrap', s.words)}>{block.training_emphasis}</p>

          {block.objectives.length > 0 && (
            <ul {...hang('space-y-[var(--s3)] list-none p-0 m-0 border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s3)]', s.areas)}>
              {block.objectives.map((objective) => (
                <li key={objective.objective_id} {...hang('space-y-[var(--s2)]', s.area)}>
                  <div {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.day)}>
                    <span {...hang('t-label', s.domain)}>{domainLabel(objective.domain)}</span>
                    <span className={`badge ${STATUS_BADGE[objective.status].className}`}>
                      {STATUS_BADGE[objective.status].label}
                    </span>
                  </div>
                  <p {...hang('t-body m-0 whitespace-pre-wrap', s.task)}>{objective.objective}</p>
                </li>
              ))}
            </ul>
          )}

          {/* A block with no objectives is an ordinary state, not a fault, and
              it says so rather than rendering an empty rule. */}
          {block.objectives.length === 0 && (
            <p {...hang('t-muted m-0', s.none)}>
              No per-area objectives written for this block.
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
