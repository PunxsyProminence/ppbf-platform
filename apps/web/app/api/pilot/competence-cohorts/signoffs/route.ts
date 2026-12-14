import { NextResponse, type NextRequest } from 'next/server';

import {
  getAthleteCohortReport,
  parseCohortSignoffBody,
  recordCohortSignoff,
  withdrawCohortSignoff,
} from '@/src/server/pilot/competenceCohorts';
import { jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// A coach's sign-off of an athlete into a cohort that needs one (lane COHORT-1
// PR b, outside review finding 25F-F2; the writer is PR a, #2627).
//
// POST records it and PATCH withdraws it. Body: { athlete_id, cohort_id }. The
// organization is the principal's, never the body's. The role gate here
// refuses other roles before the body is read; recordCohortSignoff and
// withdrawCohortSignoff repeat the role check and run
// assertActorCanAccessAthlete themselves, so a coach or an admin of the
// athlete's own gym is the only caller who reaches a write. Their typed errors
// carry their status: 403 another gym or role, 404 COHORT_NOT_FOUND, 400
// COHORT_NEEDS_NO_SIGNOFF, 409 COHORT_NOT_FIT.
//
// Each returns the refreshed report, so the screen shows the rooms as they now
// stand -- the shape the level POST on /api/pilot/competence-cohorts returns.

// The competence-cohorts route's own STAFF_ROLES: requireRole matches the
// listed spellings, so both admin spellings are listed.
const STAFF_ROLES = ['coach', 'admin', 'organization_admin'] as const;

async function handle(
  request: NextRequest,
  write: typeof recordCohortSignoff | typeof withdrawCohortSignoff,
) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...STAFF_ROLES]);

    const body: unknown = await request.json().catch(() => null);
    const input = parseCohortSignoffBody(body);

    const result = await write(principal, input);
    const report = await getAthleteCohortReport(principal.organizationId, input.athleteId);
    return NextResponse.json({ result, report });
  } catch (error) {
    return jsonError(error);
  }
}

/** Records a sign-off. Writes nothing when one already stands. */
export async function POST(request: NextRequest) {
  return handle(request, recordCohortSignoff);
}

/** Withdraws the standing sign-off. The row is kept; writes nothing when none stands. */
export async function PATCH(request: NextRequest) {
  return handle(request, withdrawCohortSignoff);
}
