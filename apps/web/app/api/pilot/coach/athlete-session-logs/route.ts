import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listSessionLogs } from '@/src/server/pilot/athleteSessionLogs';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Staff read of ONE athlete's after-training logs (NUTRI-1 PR 4; docs/current/NUTRI1_PLAN.md
// section 4.2). The athlete's own route (/api/pilot/athlete/session-log) is self only; this is the
// separate staff surface, as coach/athlete-check-in is for the check-in.
//
// TWO GATES, IN ORDER, BEFORE ANY READ. requireRole(coach, organization_admin, admin) says a staff
// member may read logs; assertActorCanAccessAthlete says whose: any live athlete of the caller's own
// gym (issue #1480 for a coach; the organization arm for an admin). A deleted athlete, another gym's
// athlete and an id that names no one get the same refusal. Athlete, parent, board, platform owner
// and every other role stop at the first gate: no family, board or platform read here. A linked
// parent of a youth gets its own route in NUTRI-1 PR 11 (OD-2026-12-16-005 ruling 2; plan 4.5).
//
// READ ONLY, AND NOTHING DERIVED. GET is the only export. Newest session first, only logs whose
// session is still that athlete's, each value as stored and null where not reported: no band,
// average, count, flag or readiness reading (D-PK74-4). The organization is the caller's own and
// never taken from the request.

const SESSION_LOG_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;

const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SESSION_LOG_READ_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const list = await listSessionLogs(principal.organizationId, athleteId);
    return NextResponse.json({ logs: list.logs, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
