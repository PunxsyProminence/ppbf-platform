import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import type { PilotRole } from '@/src/server/pilot/contracts';
import { setMembershipOrAsk } from '@/src/server/pilot/gymInvitations';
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

    const result = await setMembershipOrAsk(principal, organizationId, accountId, role, activeFlag);
    if (result.done === 'asked') {
      return NextResponse.json({
        ok: true, invited: true, login_off: result.loginOff, organization_id: organizationId, account_id: accountId, role: result.role,
      }, { status: 202 });
    }
    if (result.done === 'taken_back') {
      return NextResponse.json({ ok: true, question_taken_back: true, organization_id: organizationId, account_id: accountId });
    }

    return NextResponse.json({
      ok: true,
      organization_id: organizationId,
      account_id: accountId,
      role,
      active_flag: activeFlag,
      // True when another gym has them too: nothing of that gym's was changed.
      this_gym_only: result.thisGymOnly,
      login_off: result.loginOff,
    });
  } catch (error) {
    return jsonError(error);
  }
}
