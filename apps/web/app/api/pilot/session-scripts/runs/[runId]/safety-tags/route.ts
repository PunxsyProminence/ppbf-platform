import { NextResponse, type NextRequest } from 'next/server';

import { readCheckInRestrictions } from '@/src/server/pilot/checkInRestrictionRead';
import { jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { athletesToCheckInOwnRun } from '@/src/server/pilot/sessionRunAthletes';
import { SessionScriptRunError } from '@/src/server/pilot/sessionScriptRuns';
import { readStaffHoldWarnings } from '@/src/server/pilot/trainingHolds';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ runId: string }>;
}

// Who in this live session is on a training hold or a USA Boxing medical restriction (OPEN-1), so the
// class screen shows its tag before anyone taps, and on its next read after an athlete's own or a
// parent's check-in. A tap reads the same two records for its one athlete (runs/[runId]/athletes);
// these are their many-athlete forms, so there is no second source.
//
// WARN ONLY (OD-2026-10-06-024, OD-2026-11-29-001): it blocks nothing and writes no mark.
//
// THAT, NEVER WHY. The screen is a shared tablet on the gym floor and most athletes are minors. The
// answer is two lists of athlete ids: no name, reason, category, scope, note, body part or date.
//
// STAFF ONLY, AND ONLY WHO RUNS THIS SESSION: the roles of every route under runs/, then the caller's own
// live run in the session's gym (athletesToCheckInOwnRun). Anyone else's run is a 404, never an empty list.
//
// A list that could not be read is 'unreadable', each on its own, never an empty list.
const RUN_ROLES = ['coach', 'admin', 'organization_admin'] as const;

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RUN_ROLES]);
    const { runId } = await context.params;
    if (!runId.trim() || runId.includes('\u0000')) {
      return NextResponse.json({ error: 'RUN_ID_INVALID' }, { status: 400 });
    }
    const athleteIds = await athletesToCheckInOwnRun(principal, runId);
    const [holds, restrictions] = await Promise.all([
      readStaffHoldWarnings(principal.role, principal.organizationId, athleteIds),
      readCheckInRestrictions(principal.role, principal.organizationId, athleteIds, new Set<string>()),
    ]);
    return NextResponse.json(
      {
        held: holds === 'unreadable' ? holds : [...new Set(holds.map((hold) => hold.athlete_id))],
        // null is "not for this role", which the gate above has ruled out: said as not read, never as none.
        restricted: restrictions === 'unreadable' || restrictions === null ? 'unreadable' : [...restrictions.keys()],
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof SessionScriptRunError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return jsonError(error);
  }
}
