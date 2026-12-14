import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { getRetestTraining } from '@/src/server/pilot/retestTraining';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Each repeated physical test, beside the training recorded between (lane ADAPT-1,
// CAP-D-009; OVERWATCH: GO on #2534). Read-only staff surface over ONE athlete's own
// records: test results, register days, attempts logged, holds and rest or away
// marks. Nothing here writes, scores, labels, ranks or says what caused a change.
//
// The same gate as the coach assessments route and the staff attempt, attendance and
// hold reads: the role gate says a staff member may read this; assertActorCanAccessAthlete
// says WHICH athlete: a live athlete of the caller's own gym. The gym is always the
// caller's organization; there is no organization parameter. Athletes and families
// have no path.

const RETEST_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RETEST_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const readout = await getRetestTraining(
      {
        accountId: principal.accountId,
        role: principal.role,
        organizationId: principal.organizationId,
        athleteId: principal.athleteId ?? null,
      },
      athleteId,
    );
    return NextResponse.json(
      { ok: true, athlete_id: athleteId, ...readout },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}
