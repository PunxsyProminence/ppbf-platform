import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { MUST_ACCEPT_FIRST, upsertOrganizationMembership } from '@/src/server/pilot/auth';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotRole } from '@/src/server/pilot/contracts';
import { ConflictError } from '@/src/server/pilot/errors';
import { askToJoin, isOwnerAskableRole } from '@/src/server/pilot/gymInvitations';
import { jsonError, requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// No 'athlete': an athlete login is created and administered by its own gym
// (activation codes). Assigning the role here made an adult login an athlete
// one with no athlete record, which upsertOrganizationMembership then refuses
// to change back (audit CL-A5).
//
// No 'parent' (audit F-04, App Overwatch on #3012): a login made a parent again
// reaches every child its guardian record in that gym still names, and the
// platform account never opens an athlete's record (OD-2026-09-28-005). The
// gym's organization admin handles guardians.
const MANAGEABLE_ROLES: PilotRole[] = ['organization_admin', 'admin', 'coach', 'board', 'volunteer', 'staff'];

function isManageableRole(role: string): role is Exclude<PilotRole, 'platform_owner'> {
  return MANAGEABLE_ROLES.includes(role as PilotRole);
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requireMicrosoftAuthenticatedPrincipal(request);
    requireRole(principal, ['platform_owner']);

    const body = (await request.json()) as {
      organization_id?: string;
      account_id?: string;
      role?: string;
      active_flag?: boolean;
    };

    const organizationId = body.organization_id?.trim() || '';
    const accountId = body.account_id?.trim() || '';
    const role = body.role?.trim() || '';
    const activeFlag = body.active_flag;

    // Said plainly, before anything is read or written; the role list below
    // would refuse it too.
    if (role === 'parent') {
      throw new Error("Forbidden: the platform account does not set the parent role. Guardian invites are made by the gym's organization admin.");
    }

    if (!organizationId || !accountId || !role || typeof activeFlag !== 'boolean') {
      throw new Error('Missing organization_id, account_id, role, or active_flag');
    }

    if (!isManageableRole(role)) {
      throw new Error('Unsupported role');
    }

    try {
      await upsertOrganizationMembership(accountId, organizationId, role, activeFlag);
    } catch (error) {
      // They belong to another gym, so they are asked and nothing is set
      // (OD-2026-12-31-002). 'admin' is the old word for the same seat.
      const asked = role === 'admin' ? 'organization_admin' : role;
      if (
        error instanceof ConflictError && error.code === MUST_ACCEPT_FIRST
        && isOwnerAskableRole(asked) && await askToJoin(principal, organizationId, { accountId }, asked)
      ) {
        return NextResponse.json({ ok: true, invited: true, organization_id: organizationId, account_id: accountId, role: asked }, { status: 202 });
      }
      throw error;
    }

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: organizationId,
      entity_type: 'organization_membership',
      entity_id: `${organizationId}:${accountId}`,
      details: {
        action: 'manage_organization_membership',
        role,
        active_flag: activeFlag,
      },
    });

    return NextResponse.json({
      ok: true,
      organization_id: organizationId,
      account_id: accountId,
      role,
      active_flag: activeFlag,
    });
  } catch (error) {
    return jsonError(error);
  }
}
