import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { listAthletesOnPlan } from '@/src/server/pilot/athletesOnPlan';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// "Athletes on this plan" (lane W6-TRK, TRK-7b).
//
// GET ?track_id=
//     the athletes this caller may reach who were started on the plan, by name,
//     each with the latest day a session of theirs was marked. Facts only
//     (Jason, 2026-11-28): no count, percent or "behind", and not ordered by
//     progress. Read only. A plan nobody was started on answers an empty list.
//
// WHO: the same list as the development-blocks route, 'coach',
// 'organization_admin' and 'admin' (owner decision 2026-08-28, "Admin and
// coaches"). The module repeats the membership floor and lists only athletes
// the caller reaches. The organization is the principal's, always.
const AUTHOR_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...AUTHOR_ROLES]);

    const trackId = request.nextUrl.searchParams.get('track_id')?.trim();
    if (!trackId) {
      throw new ValidationError('Choose a plan to list its athletes for.', 'PLAN_ATHLETES_INVALID');
    }
    const athletes = await listAthletesOnPlan(principal, trackId);
    return NextResponse.json({ ok: true, track_id: trackId, athletes }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
