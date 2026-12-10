import { NextResponse, type NextRequest } from 'next/server';

import { actorRunsClass, assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  addGroup,
  createPlan,
  getPlan,
  listGroups,
  listPlans,
  placeAthlete,
  removeAthlete,
} from '@/src/server/pilot/floorGroups';
import { getSchedulerClassById, listRegisteredAthleteIdsForClass } from '@/src/server/pilot/schedulerDb';

export const runtime = 'nodejs';

// Floor groups (modules 121 + 123): today's room, split for today. Coach
// surface -- coaches make the floor, so coaches write here. A placement
// is a fact about one session and carries no level, rank, or judgment;
// nothing recorded here follows an athlete to tomorrow.
//
// Placing or removing a named athlete is still a write against that
// athlete's day, so both go through assertCanPlaceOnPlan: making the floor
// is a coach act, for the athletes this coach actually has (assignment, or
// an active coverage grant) -- and, when the plan is tied to a class the
// coach runs, for every athlete registered to that class (OD-2026-10-07-008
// question card 1 item 4, "Whole class plus walk-ins"). A plan with no
// class_id has no class register to widen by, so it stays assigned-only.

const FLOOR_ROLES = ['coach', 'organization_admin', 'admin'] as const;

/* Class-scoped reach for a placement, or the assignment gate.

   Order matters for what the error says: a plan the caller cannot see
   answers the same hidden 404 the module itself gives for an unknown plan,
   so the id probe this route already refuses stays refused. Only a coach is
   widened by the class; an admin's reach is the whole gym either way, and
   assertActorCanAccessAthlete already says so. A registered athlete on a
   class this coach runs needs no assignment; anybody else -- including a
   walk-in, who holds no registration -- goes through the assignment gate
   exactly as before. */
async function assertCanPlaceOnPlan(
  principal: PilotPrincipal,
  planId: string,
  athleteId: string,
): Promise<'ok' | 'plan_missing'> {
  const plan = await getPlan(principal.organizationId, planId);
  if (!plan) return 'plan_missing';

  if (principal.role === 'coach' && plan.class_id) {
    const classItem = await getSchedulerClassById(principal.organizationId, plan.class_id);
    if (classItem && actorRunsClass(principal, classItem)) {
      const registered = await listRegisteredAthleteIdsForClass(principal.organizationId, plan.class_id);
      if (registered.includes(athleteId)) return 'ok';
    }
  }

  await assertActorCanAccessAthlete(principal, athleteId);
  return 'ok';
}

/* A floor plan is for a session that runs; a cancelled class does not
   (#1536, Overwatch on #1550). No plan is made for one, and a plan tied to one
   takes no groups or placements. Only the class's status is checked here. */
async function refuseCancelledClass(organizationId: string, classId: string | null | undefined): Promise<void> {
  if (!classId) return;
  const classItem = await getSchedulerClassById(organizationId, classId);
  if (classItem?.status === 'cancelled') {
    throw new ValidationError('This class was cancelled.');
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...FLOOR_ROLES]);

    const planId = request.nextUrl.searchParams.get('plan_id')?.trim();
    if (planId) {
      const groups = await listGroups(principal.organizationId, planId);
      return NextResponse.json({ groups });
    }
    const plans = await listPlans(principal.organizationId);
    return NextResponse.json({ plans });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...FLOOR_ROLES]);

    const body = (await request.json()) as Record<string, unknown>;

    if (body.action === 'create_plan') {
      const planOn = text(body.plan_on)?.trim();
      if (!planOn || !ISO_DATE.test(planOn)) throw new ValidationError('plan_on must be a date (YYYY-MM-DD).');

      const rotationMinutes = body.rotation_minutes;
      if (rotationMinutes !== undefined && rotationMinutes !== null) {
        if (typeof rotationMinutes !== 'number' || !Number.isInteger(rotationMinutes)
          || rotationMinutes < 1 || rotationMinutes > 120) {
          throw new ValidationError('rotation_minutes must be a whole number of minutes from 1 to 120, or omitted.');
        }
      }

      // A plan tied to a class names a class of this gym (#1550 follow-up):
      // an unknown id, or another gym's, answers the same hidden 404 as an
      // unknown plan, and nothing is written. Any coach of the gym may plan
      // for any of its classes (OD-2026-10-11-007, "coaches to whole gym"),
      // so whether the caller runs the class is not asked here; the register
      // widening at placement asks it (assertCanPlaceOnPlan).
      const classId = text(body.class_id)?.trim() || null;
      if (classId && !(await getSchedulerClassById(principal.organizationId, classId))) return hiddenNotFound();
      await refuseCancelledClass(principal.organizationId, classId);

      const item = await createPlan({
        organizationId: principal.organizationId,
        planOn,
        classId,
        title: text(body.title),
        rotationMinutes: (rotationMinutes as number | undefined) ?? null,
        notes: text(body.notes),
        createdByAccountId: principal.accountId,
      });
      if (!item) return hiddenNotFound();
      await audit(principal, item.plan_id, { action: 'create_plan', plan_on: item.plan_on });
      return NextResponse.json({ item });
    }

    if (body.action === 'add_group') {
      const planId = text(body.plan_id)?.trim();
      const groupName = text(body.group_name)?.trim();
      if (!planId) throw new ValidationError('Missing plan_id.');
      if (!groupName) throw new ValidationError('Missing group_name.');
      const plan = await getPlan(principal.organizationId, planId);
      if (!plan) return hiddenNotFound();
      await refuseCancelledClass(principal.organizationId, plan.class_id);

      const item = await addGroup({
        organizationId: principal.organizationId,
        planId,
        groupName,
        stationName: text(body.station_name),
        focus: text(body.focus),
        rotationOrder: typeof body.rotation_order === 'number' ? body.rotation_order : null,
        coachAccountId: text(body.coach_account_id)?.trim() || null,
      });
      if (!item) return hiddenNotFound();
      return NextResponse.json({ item });
    }

    if (body.action === 'place') {
      const planId = text(body.plan_id)?.trim();
      const groupId = text(body.group_id)?.trim();
      const athleteId = text(body.athlete_id)?.trim();
      if (!planId || !groupId || !athleteId) {
        throw new ValidationError('place needs plan_id, group_id, and athlete_id.');
      }
      if ((await assertCanPlaceOnPlan(principal, planId, athleteId)) === 'plan_missing') return hiddenNotFound();
      await refuseCancelledClass(principal.organizationId, (await getPlan(principal.organizationId, planId))?.class_id);

      const groups = await placeAthlete({
        organizationId: principal.organizationId,
        planId,
        groupId,
        athleteId,
      });
      if (!groups) return hiddenNotFound();
      return NextResponse.json({ groups });
    }

    if (body.action === 'remove') {
      const planId = text(body.plan_id)?.trim();
      const athleteId = text(body.athlete_id)?.trim();
      if (!planId || !athleteId) throw new ValidationError('remove needs plan_id and athlete_id.');
      if ((await assertCanPlaceOnPlan(principal, planId, athleteId)) === 'plan_missing') return hiddenNotFound();
      await refuseCancelledClass(principal.organizationId, (await getPlan(principal.organizationId, planId))?.class_id);

      // Optional: the group the screen showed the athlete in. When sent, only
      // that placement is removed, and none answers not found (WRONGREC-1).
      const groupId = text(body.group_id)?.trim() || null;
      const groups = await removeAthlete({
        organizationId: principal.organizationId,
        planId,
        athleteId,
        groupId,
      });
      if (!groups) return hiddenNotFound();
      return NextResponse.json({ groups });
    }

    throw new ValidationError("action must be 'create_plan', 'add_group', 'place', or 'remove'.");
  } catch (error) {
    return jsonError(error);
  }
}

async function audit(principal: PilotPrincipal, entityId: string, details: Record<string, unknown>) {
  await writePilotAuditEvent({
    event_type: 'create',
    actor_account_id: principal.accountId,
    actor_role: principal.role,
    organization_id: principal.organizationId,
    entity_type: 'floor_plan',
    entity_id: entityId,
    details,
  });
}
