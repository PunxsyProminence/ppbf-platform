import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { behaviourSkillCodes, createBehaviourKey, listBehaviourKeys, setBehaviourKeyDirection } from '@/src/server/pilot/behaviourObservations';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The gym's shared list of behaviour names (lane L49; Jason 2026-10-18 Q1, "A:
// Shared growing list"). Staff read it and any staff member adds to it; each
// name sits under one skill code, and its key is minted by the server, never
// typed. A name names a behaviour, but a coach could type a child's name into
// its label, so the list is staff only (FIELD_TIERS behaviour_keys.label) and
// the purge scrubs a purged person's name out of it. A name is never re-worded
// or deleted once made (the table's own guard): a coach retires it and adds a
// new one. GET also gives the skill codes a new name may sit under (LL-W8b),
// so a coach picks one rather than typing it. Whoever adds a name says which way
// is better, and PATCH says or corrects it on a name already there (SIA-22).

const BEHAVIOUR_KEY_ROLES = ['coach', 'organization_admin', 'admin'] as const;

/** A body of null, a number or a list is not a request: read as empty, and refused by what is missing. */
async function bodyOf(request: NextRequest): Promise<Record<string, unknown>> {
  const parsed: unknown = await request.json().catch(() => null);
  return (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...BEHAVIOUR_KEY_ROLES]);
    const keys = await listBehaviourKeys(principal.organizationId);
    return NextResponse.json({ ok: true, keys, skillCodes: behaviourSkillCodes() });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...BEHAVIOUR_KEY_ROLES]);
    const body = await bodyOf(request);
    if (typeof body.label !== 'string' || typeof body.skillId !== 'string') {
      return NextResponse.json({ ok: false, error: 'label and skillId are required.' }, { status: 400 });
    }
    const key = await createBehaviourKey({
      organizationId: principal.organizationId,
      label: body.label,
      skillId: body.skillId,
      improvementDirection: body.improvementDirection,
      createdByAccountId: principal.accountId,
      createdByRole: principal.role,
    });
    return NextResponse.json({ ok: true, key }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...BEHAVIOUR_KEY_ROLES]);
    const body = await bodyOf(request);
    if (typeof body.behaviourKey !== 'string') {
      return NextResponse.json({ ok: false, error: 'behaviourKey is required.' }, { status: 400 });
    }
    const key = await setBehaviourKeyDirection({
      organizationId: principal.organizationId,
      behaviourKey: body.behaviourKey,
      from: body.from,
      improvementDirection: body.improvementDirection,
      accountId: principal.accountId,
      role: principal.role,
    });
    return NextResponse.json({ ok: true, key });
  } catch (error) {
    return jsonError(error);
  }
}
