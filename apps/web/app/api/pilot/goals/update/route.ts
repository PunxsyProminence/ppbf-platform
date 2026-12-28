import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { getGoalById, upsertGoal } from '@/src/server/pilot/entities';
import { jsonError, nullIfAccessRefused, requirePrincipal } from '@/src/server/pilot/http';
import { validateGoalPayload } from '@/src/server/pilot/validation';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    // Only the athlete writes their goals (lane N8-05, owner ruling
    // 2026-10-12); coaches and guardians read them. No staff screen wrote here.
    requireRole(principal, ['athlete']);

    const payload = validateGoalPayload(await request.json());
    const current = await getGoalById(principal.organizationId, payload.goal_id);
    if (!current) {
      throw new Error('Missing goal record');
    }

    // Someone else's goal id answers exactly as an id that does not exist (F-10).
    const allowed = await nullIfAccessRefused('goals/update', () => assertActorCanAccessAthlete(principal, current.athlete_id));
    if (allowed === null) {
      throw new Error('Missing goal record');
    }
    await assertActorCanAccessAthlete(principal, payload.athlete_id);

    // Compare-and-set on the authorized owner (see sessions/update/route.ts).
    await upsertGoal(principal.organizationId, payload, { mode: 'update', expectedAthleteId: current.athlete_id });

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'goal',
      entity_id: payload.goal_id,
      details: { athlete_id: payload.athlete_id },
    });

    return NextResponse.json({ ok: true, goal_id: payload.goal_id });
  } catch (error) {
    return jsonError(error);
  }
}
