import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { neutralLoginRefusal } from '@/src/server/pilot/errors';
import { moveGuardianToLogin } from '@/src/server/pilot/guardianLoginMove';
import { jsonError, requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/**
 * Moves one guardian record to the parent login for a new email -- made here
 * if it does not exist yet -- on purpose
 * (OD-2026-09-29-004 R4) -- for a parent who changed their email. Intake
 * refuses this move; this is the deliberate path.
 *
 * An organization admin with a Microsoft sign-in, in their own organization:
 * the organization comes from the session, never the request. The platform
 * owner is not an organization admin and is refused, as it is from every
 * organization-private family record. from_account_id is the login the
 * admin's screen showed; if the record is on another login by now, the move
 * is refused rather than taking it from whoever holds it.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requireMicrosoftAuthenticatedPrincipal(request);
    requireRole(principal, ['organization_admin']);

    const parsed: unknown = await request.json().catch(() => null);
    const body = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');

    const moved = await moveGuardianToLogin({
      organizationId: principal.organizationId,
      parentId: text(body.parent_id),
      fromAccountId: text(body.from_account_id),
      toEmail: text(body.to_email),
      actor: { accountId: principal.accountId, role: principal.role },
    });

    return NextResponse.json({
      ok: true,
      parent_id: moved.parentId,
      from_account_id: moved.fromAccountId,
      to_account_id: moved.toAccountId,
      login_created: moved.loginCreated,
      athlete_ids: moved.athleteIds,
      old_login_switched_off: moved.oldLoginSwitchedOff,
    });
  } catch (error) {
    // A login of another gym and the platform owner's get one answer (F-13).
    return jsonError(neutralLoginRefusal(error, 'admin/guardian-login'));
  }
}
