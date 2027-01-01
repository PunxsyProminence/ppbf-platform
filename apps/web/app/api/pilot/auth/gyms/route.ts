import { NextResponse, type NextRequest } from 'next/server';

import { PILOT_SESSION_COOKIE } from '@/src/server/pilot/env';
import { ValidationError } from '@/src/server/pilot/errors';
import { listOpenInvitations } from '@/src/server/pilot/gymInvitations';
import { listOwnGyms, switchGym } from '@/src/server/pilot/gymSwitch';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * One login, more than one gym (gymSwitch.ts).
 *   GET   the caller's own gyms, each with its name and their role there, and
 *         the gyms that have asked them to join (gymInvitations.ts).
 *   POST  { organization_id }: move this session to that gym.
 * Neither takes an account: both act on the session's own. requirePrincipal
 * refuses a labelling session and one that still owes a PIN change.
 */

function privateNoStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    const [gyms, invitations] = await Promise.all([listOwnGyms(principal), listOpenInvitations(principal)]);
    return privateNoStore(NextResponse.json({ gyms, invitations }));
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    const raw: unknown = await request.json().catch(() => null);
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const organizationId = typeof body.organization_id === 'string' ? body.organization_id.trim() : '';
    // Postgres text holds no NUL, and would answer one with an error of its own.
    if (!organizationId || organizationId.length > 200 || organizationId.includes('\0')) {
      throw new ValidationError('Missing organization_id');
    }

    const minted = await switchGym(principal, organizationId);
    const response = NextResponse.json({ ok: true, organization_id: minted.organizationId, role: minted.role });
    response.cookies.set(PILOT_SESSION_COOKIE, minted.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      // What is left of the old session, never a fresh day.
      maxAge: minted.secondsLeft,
    });
    return privateNoStore(response);
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}
