import { NextResponse, type NextRequest } from 'next/server';

import { gymDayIso } from '@/src/lib/gymTime';
import { isMinor } from '@/src/lib/minorAge';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listFamilyInjuries, type FamilyInjury } from '@/src/server/pilot/athleteInjuries';
import { queryOne } from '@/src/server/pilot/db';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  listReturnToTrainingPlans,
  listReturnToTrainingSteps,
  type ReturnToTrainingPlanRow,
  type ReturnToTrainingStepRow,
} from '@/src/server/pilot/safetyFlags';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * An athlete's injury record, to the athlete and their linked guardians
 * (owner decision 2026-10-04: "Yes, read-only own"). READ-ONLY: one verb.
 *
 * WHAT THEY RECEIVE is listFamilyInjuries' projection -- date, body area, type,
 * training or competition, who it came from, expected return, returned date.
 * The staff note, who recorded or edited it, and the ids of linked staff
 * records are never read for this audience (privacyTiers.ts
 * 'athlete_injuries.staff_note' names this route as their enforcer). Staff
 * read the full record through /api/pilot/coach/injuries.
 *
 * WHO: athlete and parent only -- staff, platform_owner and board are refused
 * by the role gate before anything is read. assertActorCanAccessAthlete then
 * admits an athlete only for themselves (and only while their record is
 * live) and a parent only for a linked child; a refusal is a 403, not an empty
 * list, so a guardian is never told "no injuries" about a child they may not
 * see.
 *
 * AN ADULT ATHLETE ALSO READS THEIR OWN RETURN-TO-TRAINING PLANS (RETURN-1,
 * 25E-F1; Overwatch ruling in the lane brief, Q1 A on #2664). Only for the
 * athlete role, and only when the stored date of birth says 18 or over on the
 * gym's day (isMinor, src/lib/minorAge.ts; an unknown or unreadable date is a
 * minor, OD-2026-10-04-010). The answer then carries `return_plans`, built field
 * by field below (ownReturnPlan): the plan's event, date and state, and per
 * week the week number, the coach's own words for the week's ceiling, the
 * contact and scale level, the day it was done and whether it is this week.
 * Never the coach's step notes, the plan note, who set the rest period (it can
 * name a physician), rest days, clearance on file, any id or who advanced a
 * week. A plan read that fails after the athlete is known to be an adult sends
 * `return_plans_unavailable: true` instead, with the injuries intact. A parent,
 * a minor, an athlete with no date of birth on file, and an athlete whose age
 * could not be read get exactly the answer above, with neither key, so a
 * minor's screen learns nothing from it. The date of birth never leaves
 * isAdultHere: not in the answer, a log line or an error.
 */

const FAMILY_ROLES = ['athlete', 'parent'] as const;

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

/** True only for a live athlete row in this gym whose stored date of birth says 18 or over today. */
async function isAdultHere(organizationId: string, athleteId: string): Promise<boolean> {
  const row = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob
       from pilot.athletes
      where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  return row !== null && row !== undefined && !isMinor(row.dob, new Date());
}

/** The gym's calendar day of a stored instant, or null when it cannot be read. */
function dayOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const instant = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(instant.getTime()) ? null : gymDayIso(instant);
}

/** One plan as the adult athlete may read it: an allowlist, never a spread of the row. */
function ownReturnPlan(plan: ReturnToTrainingPlanRow, steps: ReturnToTrainingStepRow[]): OwnReturnPlan {
  const ordered = [...steps].sort((a, b) => a.week_number - b.week_number);
  const currentId = plan.status === 'active' ? ordered.find((step) => step.advanced_at === null)?.step_id ?? null : null;
  return {
    triggering_event: plan.triggering_event,
    event_date: String(plan.event_date).slice(0, 10),
    status: plan.status,
    stages: ordered.map((step) => ({
      week_number: step.week_number,
      intensity_label: step.intensity_label,
      permitted_contact: step.permitted_contact,
      permitted_scale_level: step.permitted_scale_level,
      done_on: dayOf(step.advanced_at),
      current: step.step_id === currentId,
    })),
  };
}

/**
 * The adult athlete's own plans, newest first; `unavailable` when they could not be read.
 * Null when the athlete is not known to be an adult -- a minor, no date of birth, or an age that could not be read.
 */
async function ownReturnPlans(
  organizationId: string,
  athleteId: string,
): Promise<{ plans: OwnReturnPlan[] } | { unavailable: true } | null> {
  try {
    if (!(await isAdultHere(organizationId, athleteId))) return null;
  } catch (error) {
    console.error('athlete injuries: age read failed', error instanceof Error ? error.name : 'unknown');
    return null;
  }
  try {
    const plans = await listReturnToTrainingPlans(organizationId, { athleteId });
    const withSteps = await Promise.all(
      plans.map(async (plan) => ownReturnPlan(plan, await listReturnToTrainingSteps(organizationId, plan.plan_id))),
    );
    return { plans: withSteps };
  } catch (error) {
    console.error('athlete injuries: return plans read failed', error instanceof Error ? error.name : 'unknown');
    return { unavailable: true };
  }
}

/**
 * The response row, picked field by field a second time here, so that a wider
 * row from the data layer still could not carry a staff field to a family.
 */
function familyRow(row: FamilyInjury): FamilyInjury {
  return {
    injury_id: row.injury_id,
    injury_date: row.injury_date,
    body_area: row.body_area,
    injury_type: row.injury_type,
    context: row.context,
    reported_by: row.reported_by,
    expected_return_date: row.expected_return_date,
    returned_on: row.returned_on,
  };
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...FAMILY_ROLES]);

    let athleteId: string;
    if (principal.role === 'athlete') {
      if (!principal.athleteId) {
        throw new ValidationError('This account is not linked to an athlete record.', 'ATHLETE_RECORD_NOT_LINKED');
      }
      athleteId = principal.athleteId;
    } else {
      athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() ?? '';
      if (!athleteId) throw new ValidationError('Naming which child this is for is required.', 'ATHLETE_ID_REQUIRED');
    }

    await assertActorCanAccessAthlete(principal, athleteId);

    const injuries = (await listFamilyInjuries(principal.organizationId, athleteId)).map(familyRow);
    // The adult's own plans: the athlete role only, never a parent, whoever the child is.
    const own = principal.role === 'athlete' ? await ownReturnPlans(principal.organizationId, athleteId) : null;
    const extra = own === null ? {} : 'plans' in own ? { return_plans: own.plans } : { return_plans_unavailable: true };
    return NextResponse.json({ ok: true, injuries, ...extra }, { headers: { 'cache-control': 'private, no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
