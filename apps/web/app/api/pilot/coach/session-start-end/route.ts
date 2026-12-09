import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  getSessionStartEnd,
  isStartEndPeriodDays,
  START_END_DEFAULT_DAYS,
} from '@/src/server/pilot/sessionStartEnd';

export const runtime = 'nodejs';

// Start and end of a session (lane FATIGUE-1, CAP-D-021; OVERWATCH GO on
// #2520). Read-only staff surface over ONE athlete's own session attempts: the
// first 3 beside the last 3 of one measure, read the right way round for its
// direction. Nothing here writes, scores, labels or decides.
//
// The same gate as the transfer check, which reads the same ledger: the role
// gate says a staff member may read this; assertActorCanAccessAthlete says
// WHICH athlete: a live athlete of the caller's own gym, for a coach as for an
// admin (a coach's reach is the whole gym, issue #1480, access.ts). The gym is
// always the caller's own organization. Athletes and families have no path.

const START_END_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...START_END_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const rawDays = request.nextUrl.searchParams.get('days');
    const days = rawDays === null ? START_END_DEFAULT_DAYS : Number(rawDays);
    if (!isStartEndPeriodDays(days)) throw new ValidationError('days must be 30, 60 or 90.');

    const readout = await getSessionStartEnd(principal.organizationId, athleteId, days);
    return NextResponse.json(readout);
  } catch (error) {
    return jsonError(error);
  }
}
