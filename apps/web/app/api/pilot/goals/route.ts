import { randomUUID } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { upsertGoal } from '@/src/server/pilot/entities';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { validateGoalPayload } from '@/src/server/pilot/validation';

export const runtime = 'nodejs';

// A REQUEST KEY (optional; A-013c). A caller makes one random id for one goal
// entry and sends the same one on every retry of it; a key that already names a
// goal of this athlete with the same fields is a repeat, answered with that
// goal's id (entities.ts, ONE ENTRY, ONE GOAL). The limits are the column's own
// check, so nothing accepted here is refused by the database. Refused too: a
// NUL, which PostgreSQL cannot store in text, and half a surrogate pair, which
// would be stored as another character. Used as sent, never trimmed.
const REQUEST_KEY_MAX = 200;
const NUL = String.fromCharCode(0);
const HALF_PAIR = /\p{Surrogate}/u;

function readRequestKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > REQUEST_KEY_MAX || raw.includes(NUL) || HALF_PAIR.test(raw)) {
    throw new ValidationError(`request_key must be text of 1 to ${REQUEST_KEY_MAX} characters`);
  }
  return raw;
}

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
    const { request_key: rawKey, ...fields } = (isObject ? body : {}) as Record<string, unknown>;
    const payload = validateGoalPayload(isObject ? { ...fields, goal_id: randomUUID() } : body);
    const requestKey = readRequestKey(rawKey);
    await assertActorCanAccessAthlete(principal, payload.athlete_id);
    // The audit row commits with the goal or not at all, so a goal a retry
    // finds always has one.
    const { goalId, replayed } = await upsertGoal(principal.organizationId, payload, { mode: 'create' }, {
      requestKey,
      afterWrite: (client) => writePilotAuditEvent({
        event_type: 'create',
        actor_account_id: principal.accountId,
        actor_role: principal.role,
        organization_id: principal.organizationId,
        entity_type: 'goal',
        entity_id: payload.goal_id,
        details: { athlete_id: payload.athlete_id },
      }, client),
    });

    return NextResponse.json({ ok: true, goal_id: goalId, ...(replayed ? { replayed: true } : {}) });
  } catch (error) {
    return jsonError(error);
  }
}
