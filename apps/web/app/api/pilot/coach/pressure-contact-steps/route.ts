import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  getPressureContactSteps,
  isPressurePeriodDays,
  PRESSURE_DEFAULT_DAYS,
} from '@/src/server/pilot/pressureContactSteps';
import { isAttemptMetricKind } from '@/src/server/pilot/trainingAttempts';

export const runtime = 'nodejs';

// Practice to live (lane PRESS-1, CAP-G-009; OVERWATCH GO on #2523). Read-only
// staff surface over ONE athlete's own attempts of one measure: what was
// recorded in each context, controlled practice then live sparring, counts and
// values as recorded. Nothing here writes, scores, labels or decides.
//
// The same gate as the transfer check, which reads the same ledger: the role
// gate says a staff member may read this; assertActorCanAccessAthlete says
// WHICH athlete: a live athlete of the caller's own gym. The gym is always the
// caller's own organization. Athletes and families have no path.

const PRESSURE_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...PRESSURE_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const rawMetric = request.nextUrl.searchParams.get('metric_kind');
    const metricKind = rawMetric === null || rawMetric === '' ? null : rawMetric;
    if (metricKind !== null && !isAttemptMetricKind(metricKind)) throw new ValidationError('Unknown metric_kind.');

    const rawDays = request.nextUrl.searchParams.get('days');
    const days = rawDays === null ? PRESSURE_DEFAULT_DAYS : Number(rawDays);
    if (!isPressurePeriodDays(days)) throw new ValidationError('days must be 30, 60 or 90.');

    const readout = await getPressureContactSteps(principal.organizationId, athleteId, metricKind, days);
    return NextResponse.json(readout);
  } catch (error) {
    return jsonError(error);
  }
}
