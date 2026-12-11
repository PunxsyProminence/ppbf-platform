import { NextResponse, type NextRequest } from 'next/server';

import { endLabellingMode, logoutWithToken } from '@/src/server/pilot/auth';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { sanitizedSqlState } from '@/src/server/pilot/db';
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
// The session is already ended when this runs, so a lost audit row must not
// withhold the cookie clear or answer an error: that left the device holding
// a revoked token and told it the sign-out had failed (review 21G-F3). Same
// non-fatal shape as auth/login's auditLoginEvent and labelling-mode's
// auditSessionEvent: the row is still attempted, and a failure logs only a
// fixed event name, the route's own fixed action word and a valid SQLSTATE.
async function auditLogoutEvent(event: Parameters<typeof writePilotAuditEvent>[0]): Promise<void> {
  try {
    await writePilotAuditEvent(event);
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    const code = sanitizedSqlState(rawCode);
    const action = typeof event.details.action === 'string' ? event.details.action : undefined;
    console.error({ event: 'pilot-auth-logout-audit-write-failed', ...(action ? { action } : {}), ...(code ? { code } : {}) });
  }
}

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

    // A revoke that throws never gets here: it answers an error below and the
    // device stays signed in, which is then the truth.
    await auditLogoutEvent({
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
