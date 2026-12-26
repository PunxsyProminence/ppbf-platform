import { randomUUID } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { upsertGoal } from '@/src/server/pilot/entities';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { validateGoalPayload } from '@/src/server/pilot/validation';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    // Only the athlete writes their goals (lane N8-05, owner ruling
    // 2026-10-12); coaches and guardians read them. No staff screen wrote here.
    requireRole(principal, ['athlete']);

    // The server picks every new goal id (A-013). A client id is replaced, not
    // read, so a create cannot tell a taken id from an unused one, and there is
    // no stored goal for this route to check or rewrite. A random id is what
    // OWASP API1:2023 "How To Prevent" asks for:
    // https://owasp.org/API-Security/editions/2023/en/0xa1-broken-object-level-authorization/
    const body: unknown = await request.json();
    const isObject = typeof body === 'object' && body !== null && !Array.isArray(body);
    const payload = validateGoalPayload(isObject ? { ...body, goal_id: randomUUID() } : body);
    await assertActorCanAccessAthlete(principal, payload.athlete_id);
    await upsertGoal(principal.organizationId, payload, { mode: 'create' });

    await writePilotAuditEvent({
      event_type: 'create',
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
