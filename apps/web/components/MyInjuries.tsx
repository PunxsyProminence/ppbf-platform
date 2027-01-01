'use client';

import { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { MyPastTrainingHolds } from './PastTrainingHolds';
import { useRereadOnReturn } from './useRereadOnReturn';
import { humanizeContactLevel } from '@/src/lib/drillPresentation';
import { formatGymDateNumeric } from '@/src/lib/gymTime';

/**
 * The athlete's injury record, read-only, for the athlete (no athleteId: the
 * route uses the signed-in athlete) and for a linked guardian (athleteId of
 * the child). Owner decision 2026-10-04. It shows only what
 * /api/pilot/athlete/injuries sends -- no staff note ever reaches this
 * audience -- and a failed read says so instead of reading as "no injuries".
 *
 * An ADULT athlete also reads their own return-to-training weeks and their past
 * training holds (RETURN-1, 25E-F1 and 25E-F5; Overwatch ruling in the lane
 * brief). The route decides who is an adult and sends `return_plans` (or
 * `return_plans_unavailable` when they could not be read) to an adult athlete
 * only; a parent and a minor get neither key, and this screen then shows
 * exactly what it showed before. Past holds are mounted only on an adult's
 * answer, for the same reason.
 */

interface FamilyInjury {
  injury_id: string;
  injury_date: string;
  body_area: string;
  injury_type: string;
  context: string;
  reported_by: string;
  expected_return_date: string | null;
  returned_on: string | null;
}

const TYPES: Record<string, string> = {
  sprain_strain: 'Sprain / strain', cut: 'Cut', fracture: 'Fracture', head_injury: 'Head injury', other: 'Other',
};
const REPORTED_BY: Record<string, string> = {
  athlete: 'Reported by the athlete', parent_guardian: 'Reported by a parent or guardian',
  coach_observed: 'Seen by a coach', clinician: 'Stated by a clinician',
};

function words(value: string): string {
  const text = value.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function day(value: string): string {
  return formatGymDateNumeric(`${value.slice(0, 10)}T12:00:00Z`) ?? value;
}

interface OwnReturnStage {
  week_number: number;
  intensity_label: string;
  permitted_contact: string;
  permitted_scale_level: string | null;
  done_on: string | null;
  current: boolean;
}

interface OwnReturnPlan {
  triggering_event: string;
  event_date: string;
  status: string;
  stages: OwnReturnStage[];
}

/** An adult's plans as read, unreadable, or not sent at all (a parent, a minor: nothing new is shown). */
type ReturnPart = { kind: 'none' } | { kind: 'unavailable' } | { kind: 'plans'; plans: OwnReturnPlan[] };

const PLAN_STATE: Record<string, string> = { active: 'In progress', completed: 'Finished', cancelled: 'Cancelled' };

function isStage(value: unknown): value is OwnReturnStage {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return typeof s.week_number === 'number'
    && typeof s.intensity_label === 'string'
    && typeof s.permitted_contact === 'string'
    && (s.permitted_scale_level === null || typeof s.permitted_scale_level === 'string')
    && (s.done_on === null || typeof s.done_on === 'string')
    && typeof s.current === 'boolean';
}

function isOwnPlan(value: unknown): value is OwnReturnPlan {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return typeof p.triggering_event === 'string'
    && typeof p.event_date === 'string'
    && typeof p.status === 'string'
    && Array.isArray(p.stages) && p.stages.every(isStage);
}

/** What the route sent about the adult's plans. A malformed list is unreadable, never a blank list. */
function returnPartOf(payload: { return_plans?: unknown; return_plans_unavailable?: unknown }): ReturnPart {
  if ('return_plans' in payload) {
    return Array.isArray(payload.return_plans) && payload.return_plans.every(isOwnPlan)
      ? { kind: 'plans', plans: payload.return_plans }
      : { kind: 'unavailable' };
  }
  return payload.return_plans_unavailable === true ? { kind: 'unavailable' } : { kind: 'none' };
}

function stageWhen(stage: OwnReturnStage, planActive: boolean): string {
  if (stage.done_on) return `Done ${day(stage.done_on)}`;
  if (stage.current) return 'This week';
  return planActive ? 'Coming up' : 'Not reached';
}

export default function MyInjuries({ athleteId }: { readonly athleteId?: string }) {
  const [injuries, setInjuries] = useState<FamilyInjury[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [returnPart, setReturnPart] = useState<ReturnPart>({ kind: 'none' });

  // Each read is for one athlete; a parent page mounts one per child. A new
  // athleteId makes a new read, and the hook drops the old person's late answer.
  // Read again when the screen comes back into view (REREAD-1).
  const read = useCallback(async (signal: AbortSignal) => {
    const query = athleteId ? `?athlete_id=${encodeURIComponent(athleteId)}` : '';
    try {
      const res = await fetch(`${apiBase()}/api/pilot/athlete/injuries${query}`, { credentials: 'include', signal });
      const payload = res.ok
        ? ((await res.json()) as { injuries?: unknown; return_plans?: unknown; return_plans_unavailable?: unknown } | null)
        : null;
      if (signal.aborted) return;
      if (!payload || !Array.isArray(payload.injuries)) throw new Error('unreadable');
      setInjuries(payload.injuries as FamilyInjury[]);
      // Only the signed-in athlete's own answer can carry these; a parent's never does.
      setReturnPart(athleteId ? { kind: 'none' } : returnPartOf(payload));
      setFailed(false);
    } catch {
      if (!signal.aborted) setFailed(true);
    }
  }, [athleteId]);
  useRereadOnReturn(read);

  return (
    <section aria-label="Injury record" className="mt-[var(--s4)]" data-kept="">
      <p className="t-label">Injury record</p>
      {failed ? (
        <p className="t-body mt-[var(--s2)]">The injury record could not be read right now. Ask your coach.</p>
      ) : injuries === null ? (
        <p className="working mt-[var(--s2)]">Loading...</p>
      ) : injuries.length === 0 ? (
        <p className="t-body mt-[var(--s2)]">No injuries on record.</p>
      ) : (
        <ul className="mt-[var(--s2)] flex flex-col gap-[var(--s2)]">
          {injuries.map((i) => (
            /* The rows speak in the design system's voices, not raw sizes
               and colours: body for what happened, muted for who reported it
               and when the athlete is expected back. The raw --bone-400 this
               line carried was written for leather and read 2.11:1 to 1.74:1
               on the parent Safety page's paper (AS9-5, Overwatch Q-D = A);
               .t-muted is restated in ink for paper and canvas and stays bone
               on the athlete's dark floor. Both pages that draw this list are
               kiosk surfaces, where the floor lifts both voices to --t-md. */
            <li key={i.injury_id} className="t-body">
              <p>
                {day(i.injury_date)} · {words(i.body_area)} · {TYPES[i.injury_type] ?? words(i.injury_type)} ·{' '}
                {i.context === 'competition' ? 'Competition' : 'Training'}
              </p>
              <p className="t-muted">
                {REPORTED_BY[i.reported_by] ?? words(i.reported_by)}
                {i.returned_on
                  ? ` · Back ${day(i.returned_on)}`
                  : i.expected_return_date
                    ? ` · Expected back ${day(i.expected_return_date)}`
                    : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
      {!failed && returnPart.kind === 'unavailable' && (
        <div aria-label="Return to training" className="mt-[var(--s4)]">
          <p className="t-label">Return to training</p>
          <p className="t-body mt-[var(--s2)]">Your return-to-training plan could not be read right now. Ask your coach.</p>
        </div>
      )}
      {!failed && returnPart.kind === 'plans' && (
        <div aria-label="Return to training" className="mt-[var(--s4)]">
          <p className="t-label">Return to training</p>
          {returnPart.plans.length === 0 ? (
            <p className="t-body mt-[var(--s2)]">No return-to-training plan on record.</p>
          ) : (
            <ul className="mt-[var(--s2)] flex flex-col gap-[var(--s3)]">
              {returnPart.plans.map((plan, index) => (
                <li key={`${plan.event_date}-${index}`} className="t-body">
                  <p>
                    {words(plan.triggering_event)}, {day(plan.event_date)} · {PLAN_STATE[plan.status] ?? words(plan.status)}
                  </p>
                  {plan.stages.length === 0 ? (
                    <p className="t-muted">No weeks written yet.</p>
                  ) : (
                    <ol className="mt-[var(--s1)] flex flex-col gap-[var(--s1)]">
                      {plan.stages.map((stage) => (
                        <li key={stage.week_number} aria-current={stage.current ? 'step' : undefined}>
                          <p>Week {stage.week_number}: {stage.intensity_label}</p>
                          <p className="t-muted">
                            Contact: {humanizeContactLevel(stage.permitted_contact)}
                            {stage.permitted_scale_level ? ` · Scale ${stage.permitted_scale_level}` : ''}
                            {' · '}{stageWhen(stage, plan.status === 'active')}
                          </p>
                        </li>
                      ))}
                    </ol>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {!failed && returnPart.kind !== 'none' && <MyPastTrainingHolds />}
    </section>
  );
}
