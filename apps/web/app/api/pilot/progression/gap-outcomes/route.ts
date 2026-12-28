import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { readGapOutcomes } from '@/src/server/pilot/gapOutcomeResults';
import {
  hiddenNotFound,
  jsonError,
  nullIfAccessRefused,
  requirePrincipal,
  requireRole,
} from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The staff-only read behind the gap card: "Readings before and after" and the
// start-day control (SHADOW U5 design sections 2 and 7.1). Its own route on
// purpose: the other gap routes admit athletes and parents, and nothing here may
// travel on them. It also names the account that read (the caller's own), so the
// page saves as the account whose read it shows.
//
// Coach and organization admin only; the platform owner never opens an athlete
// record (OD-2026-09-28-005). An athlete of another gym, a deleted one and an id
// that does not exist all get the same 404.
//
// Never cached, refusals included: a possibly minor athlete's readings, and a
// pending start-day change must hide them on the very next read.
export async function GET(request: NextRequest) {
  const response = await answer(request);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

async function answer(request: NextRequest): Promise<NextResponse> {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const athleteId = request.nextUrl.searchParams.get('athlete_id');
    if (!athleteId) {
      throw new Error('Missing athlete_id');
    }

    const allowed = await nullIfAccessRefused(
      'progression/gap-outcomes',
      () => assertActorCanAccessAthlete(principal, athleteId),
    );
    if (allowed === null) return hiddenNotFound();

    // Null: the athlete was deleted after the check above.
    const items = await readGapOutcomes(principal.organizationId, athleteId);
    return items === null ? hiddenNotFound() : NextResponse.json({ items, read_by_account_id: principal.accountId });
  } catch (error) {
    return jsonError(error);
  }
}
