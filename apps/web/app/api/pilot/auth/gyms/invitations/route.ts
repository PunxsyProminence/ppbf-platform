import { NextResponse, type NextRequest } from 'next/server';

import { ValidationError } from '@/src/server/pilot/errors';
import { answerInvitation, listOpenInvitations } from '@/src/server/pilot/gymInvitations';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A gym has asked the signed-in person to join it (gymInvitations.ts).
 *   GET   the questions still open to them.
 *   POST  { organization_id, role, accept }: their answer to one, `role` as they were shown it.
 * Neither takes an account: both act on the session's own.
 */

function privateNoStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    return privateNoStore(NextResponse.json({ invitations: await listOpenInvitations(principal) }));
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
    const role = typeof body.role === 'string' ? body.role : '';
    // Postgres text holds no NUL, and would answer one with an error of its own.
    if (!organizationId || organizationId.length > 200 || !role || role.length > 50 || /\0/.test(organizationId + role)) {
      throw new ValidationError('Missing organization_id or role');
    }
    // Never a default: joining a gym is not something a missing field may mean.
    if (typeof body.accept !== 'boolean') {
      throw new ValidationError('Missing accept: send true or false');
    }
    await answerInvitation(principal, organizationId, role, body.accept);
    return privateNoStore(NextResponse.json({ ok: true, joined: body.accept }));
  } catch (error) {
    return privateNoStore(jsonError(error));
  }
}
