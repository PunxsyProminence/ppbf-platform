import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import { listAthleteIdsCheckedInToday } from '@/src/server/pilot/athleteCheckIns';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { getReadinessBoard } from '@/src/server/pilot/readinessBoard';

export const runtime = 'nodejs';

// The coach floor's readiness feed (register module 169).
//
// A COACH'S REACH IS THE WHOLE GYM (OD-2026-10-11-007, issue #1480): a coach
// reads every live athlete of their own organization, the same set an
// organization admin reads and the access gate admits for both
// (organizationActionableRoster; accessibleAthleteIds' coach arm). The board
// colours the workspace roster, which already lists the whole gym; scoped to
// "my athletes" it left every other athlete UNKNOWN and "not checked in"
// whatever their day was (REVIEW-3P 18H-F3). The organization is always the
// principal's own, so no other gym's athlete is ever read. Athletes without a
// fresh, interpretable reading are absent from `items` -- the client renders
// them UNKNOWN, and unknown is never clear.
//
// checked_in_today (F-040): the athletes, of the same audience, with their own
// check-in for the gym's today (pilot.athlete_check_ins). The board's `items`
// come from pilot.readiness, which holds staff-entered intake scores, so an
// athlete's own check-in never reached the floor's "Readings" count. Ids only:
// a self-report carries no band here, and nothing is derived from its answers.

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'organization_admin', 'admin']);

    const athleteIds = principal.role === 'coach' || isOrganizationAdminRole(principal.role)
      // Live athletes only: a deleted athlete's records are marked deleted
      // with them (scope B).
      ? (await organizationActionableRoster(principal.organizationId)).map((athlete) => athlete.athlete_id)
      : [];

    const [items, checkedInToday] = await Promise.all([
      getReadinessBoard(principal.organizationId, athleteIds),
      listAthleteIdsCheckedInToday(principal.organizationId, athleteIds),
    ]);

    return NextResponse.json({ items, checked_in_today: checkedInToday });
  } catch (error) {
    return jsonError(error);
  }
}
