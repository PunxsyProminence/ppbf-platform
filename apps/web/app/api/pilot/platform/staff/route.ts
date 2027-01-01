import { NextResponse, type NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { LoginHeldElsewhereError } from '@/src/server/pilot/errors';
import { accountIdByLoginEmail, setMembershipOrAsk } from '@/src/server/pilot/gymInvitations';
import { jsonError, requireMicrosoftAuthenticatedPrincipal, requireRole } from '@/src/server/pilot/http';
import {
  createOrUpdateMicrosoftStaffAccount,
  INVITABLE_STAFF_ROLES,
  isInvitableStaffRole,
  listOrganizationMembers,
  requireGuardianLinkForParentInvite,
  type GuardianAthleteLink,
  type VolunteerRosterAssignment,
} from '@/src/server/pilot/staffProvisioning';

export const runtime = 'nodejs';

// Lists the staff and parents of an organization. Platform-owner scoped, so
// the organization is an explicit parameter rather than the caller's own.
// Athlete logins are left out: the platform account never opens an athlete's
// record, and a login email plus has-PIN is one (OD-2026-09-28-005;
// OD-2026-10-08-003 R3, "Hide athlete rows").
export async function GET(request: NextRequest) {
  try {
    const principal = await requireMicrosoftAuthenticatedPrincipal(request);
    requireRole(principal, ['platform_owner']);

    const organizationId = request.nextUrl.searchParams.get('organization_id')?.trim() || '';
    if (!organizationId) {
      throw new Error('Missing organization_id');
    }

    const members = await listOrganizationMembers(organizationId, { includeAthletes: false });

    return NextResponse.json({ ok: true, organization_id: organizationId, members });
  } catch (error) {
    return jsonError(error);
  }
}

/**
 * Provisions a Microsoft-authenticated staff account (coach, organization
 * admin, board, staff, volunteer) in any organization.
 *
 * Not a parent. A parent login is linked to a named athlete, and the platform
 * account never opens an athlete's record (OD-2026-09-28-005), so guardian
 * invites are made by the gym's organization admin (/api/pilot/admin/staff).
 *
 * This does not send anything. It maps an email address onto a role, which is
 * what makes that person's Microsoft sign-in resolve to a PPBF session. The
 * invitee must separately exist in the PPBF Entra tenant -- as a member or a
 * B2B guest -- because the OAuth callback rejects any token whose tenant
 * claim does not match.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requireMicrosoftAuthenticatedPrincipal(request);
    requireRole(principal, ['platform_owner']);

    const body = (await request.json()) as {
      organization_id?: string;
      login_email?: string;
      role?: string;
      guardian?: {
        athlete_id?: string;
        full_name?: string;
        relationship_to_athlete?: string;
      };
      volunteer?: {
        volunteer_id?: string;
        full_name?: string;
        role_focus?: string;
        availability?: string;
        certification_status?: string;
        background_check_status?: string;
        notes?: string | null;
      };
      account_id?: string;
    };

    const organizationId = body.organization_id?.trim() || '';
    const loginEmail = body.login_email?.trim() || '';
    const role = body.role?.trim() || '';

    // Refused before anything is read or written: provisioning answers an
    // unknown, a deleted and an 18-or-over athlete id differently, and none of
    // those answers may reach this account (audit F-04).
    if (role === 'parent') {
      throw new Error("Forbidden: the platform account does not create parent logins. Guardian invites are made by the gym's organization admin.");
    }

    if (!organizationId || !loginEmail || !role) {
      throw new Error('Missing organization_id, login_email, or role');
    }

    if (!isInvitableStaffRole(role)) {
      throw new Error('Unsupported role');
    }

    const guardian: GuardianAthleteLink | undefined = body.guardian
      ? {
          athleteId: body.guardian.athlete_id ?? '',
          fullName: body.guardian.full_name ?? '',
          relationshipToAthlete: body.guardian.relationship_to_athlete ?? '',
        }
      : undefined;

    // The parent role was refused above; this refuses a guardian link sent
    // with any other role.
    requireGuardianLinkForParentInvite(role, guardian);

    // Optional -- see the org-admin staff route for why this is not required.
    const volunteer: VolunteerRosterAssignment | undefined = body.volunteer
      ? {
          volunteerId: body.volunteer.volunteer_id?.trim() || undefined,
          fullName: body.volunteer.full_name,
          roleFocus: body.volunteer.role_focus,
          availability: body.volunteer.availability,
          certificationStatus: body.volunteer.certification_status,
          backgroundCheckStatus: body.volunteer.background_check_status,
          notes: body.volunteer.notes,
        }
      : undefined;

    const provision = createOrUpdateMicrosoftStaffAccount({
      loginEmail,
      organizationId,
      role,
      accountIdHint: body.account_id?.trim() || undefined,
      guardian,
      volunteer,
      // This route is platform-owner only and provisions every invitable role
      // except parent, including the organization_admin and board seats an org
      // admin may not touch. Stating that authority is required: the peer-protection guard
      // defaults to the org-admin set, which would refuse the owner a re-role
      // of the very accounts only this route can create.
      callerInvitableRoles: INVITABLE_STAFF_ROLES,
    });
    let result: Awaited<typeof provision>;
    try {
      result = await provision;
    } catch (error) {
      // Their login is another gym's: the same rule as his other form
      // (setMembershipOrAsk). Not with roster details, which would be lost
      // without a word.
      const held = error instanceof LoginHeldElsewhereError && error.reason === 'other_organization' && !volunteer
        ? await accountIdByLoginEmail(loginEmail)
        : null;
      if (held) {
        const set = await setMembershipOrAsk(principal, organizationId, held, role, true);
        const said = { ok: true, organization_id: organizationId, account_id: held, login_email: loginEmail, role };
        return set.done === 'asked'
          ? NextResponse.json({ ...said, invited: true, login_off: set.loginOff }, { status: 202 })
          : NextResponse.json({ ...said, created: false, login_off: set.done === 'set' && set.loginOff });
      }
      throw error;
    }

    await writePilotAuditEvent({
      event_type: result.created ? 'create' : 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: organizationId,
      entity_type: 'account',
      entity_id: result.accountId,
      details: {
        action: 'platform_owner_provision_staff',
        role: result.role,
        login_email: result.loginEmail,
        auth_provider: 'microsoft',
        ...(result.volunteerLink ? { volunteer_id: result.volunteerLink.volunteerId } : {}),
      },
    });

    return NextResponse.json({
      ok: true,
      account_id: result.accountId,
      organization_id: result.organizationId,
      role: result.role,
      login_email: result.loginEmail,
      created: result.created,
      volunteer_link: result.volunteerLink ? { volunteer_id: result.volunteerLink.volunteerId } : null,
      // Surfaced so the console can tell the operator the invite is only half
      // done until the identity exists in the tenant.
      requires_entra_guest_invite: true,
    });
  } catch (error) {
    return jsonError(error);
  }
}
