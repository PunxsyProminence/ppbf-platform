import { NextResponse, type NextRequest } from 'next/server';

import { endLabellingMode, logoutWithToken } from '@/src/server/pilot/auth';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { PILOT_SESSION_COOKIE } from '@/src/server/pilot/env';
import { jsonError, requireLabellingPrincipal, requirePrincipalForSignOut } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/**
 * Ends the one session in the caller's own cookie.
 *
 * requirePrincipalForSignOut, not requirePrincipal: a session that still owes
 * a PIN change must be able to sign out of a shared gym tablet. This route
 * serves no data -- it only revokes the caller's token and clears the cookie
 * -- so the bootstrap-PIN stop protects nothing here (http.ts).
 *
 * For the same reason a labelling session (PUNCH-1 item 4, ruling 4a-1-Q A)
 * signs out here too, through requireLabellingPrincipal, tried only when the
 * full reader finds nobody; that ends its whole labelling mode, as DELETE
 * labelling-mode does. logout-all does not take one.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipalForSignOut(request).catch((error: unknown) => {
      if (error instanceof Error && error.message === 'Unauthorized') return requireLabellingPrincipal(request);
      throw error;
    });
    const token = request.cookies.get(PILOT_SESSION_COOKIE)?.value;
    const labelling = 'labellingModeId' in principal && principal.labellingModeId ? principal : null;

    if (labelling) {
      await endLabellingMode(labelling);
    } else if (token) {
      await logoutWithToken(token);
    }

    await writePilotAuditEvent({
      event_type: 'logout',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'account',
      entity_id: principal.accountId,
      details: labelling ? { action: 'labelling_mode_logout' } : {},
    });

    const response = NextResponse.json({ ok: true });
    response.cookies.set(PILOT_SESSION_COOKIE, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 0,
    });

    return response;
  } catch (error) {
    return jsonError(error);
  }
}
