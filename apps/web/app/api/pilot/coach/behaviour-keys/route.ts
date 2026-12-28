import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { behaviourSkillCodes, createBehaviourKey, listBehaviourKeys, retireBehaviourKey, setBehaviourKeyDirection } from '@/src/server/pilot/behaviourObservations';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { closeIdleSessionRuns } from '@/src/server/pilot/sessionScriptRuns';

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
// PATCH with status 'retired' is that retiring (SIA-01): one way, and never a delete.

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
    if (body.status !== undefined) {
      if (body.status !== 'retired' || body.from !== undefined || body.improvementDirection !== undefined) {
        return NextResponse.json({ ok: false, error: "status can only be 'retired', sent on its own." }, { status: 400 });
      }
      // A forgotten run is settled first, so its windows do not hold the name. It throws: a sweep that
      // failed is a failed save.
      await closeIdleSessionRuns(principal.organizationId);
      const retired = await retireBehaviourKey({
        organizationId: principal.organizationId,
        behaviourKey: body.behaviourKey,
        accountId: principal.accountId,
        role: principal.role,
      });
      return NextResponse.json({ ok: true, key: retired });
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
