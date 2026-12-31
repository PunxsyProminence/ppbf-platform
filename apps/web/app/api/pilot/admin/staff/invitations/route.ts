import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { listSentInvitations, withdrawInvitation } from '@/src/server/pilot/gymInvitations';
import { jsonError, requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The people this gym has asked to join and who have not answered
 * (gymInvitations.ts). Asking is POST /api/pilot/admin/staff, when the address
 * it is given already has a login elsewhere.
 *   GET     the open questions of the admin's own gym.
 *   DELETE  { login_email }: take one back.
 */

async function requireGymAdmin(request: NextRequest) {
  const principal = await requireMicrosoftAuthenticatedPrincipal(request);
  if (!isOrganizationAdminRole(principal.role)) {
    throw new Error('Forbidden: role not allowed');
  }
  return principal;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requireGymAdmin(request);
    return NextResponse.json({ invitations: await listSentInvitations(principal.organizationId) });
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const principal = await requireGymAdmin(request);
    const raw: unknown = await request.json().catch(() => null);
    const email = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).login_email : undefined;
    if (typeof email !== 'string' || !email.trim() || email.length > 320 || email.includes('\0')) {
      throw new ValidationError('Missing login_email');
    }
    await withdrawInvitation(principal, email);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}
