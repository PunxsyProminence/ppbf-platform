import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { correctIntakeAmountsAsCoach, listIntakeAmountDaysAsStaff, parseIntakeAmountsBody, readIntakeAmountWriterIds } from '@/src/server/pilot/athleteIntakeAmounts';
import { withWriterNames } from '@/src/server/pilot/coachWriterNames';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Staff read and coach correction of ONE athlete's numbers for a gym day (NUTRI-2 N2-7 part a; docs/current/NUTRI2_PLAN.md
// sections 3 and 4.2). The athlete's own route (/api/pilot/athlete/intake-amounts) is self only; this is the separate staff surface.
//
// TWO GATES, IN ORDER, BEFORE ANY READ OR WRITE: requireRole here, then assertTargetAccess inside the module's staff functions (an ACTIVE
// membership as coach, organization admin or admin in the caller's gym, then any live athlete of that gym; another gym, a deleted athlete, an
// id that names no one and a coach whose membership has ended all get the same refusal).
//
// GET: coach, organization_admin and admin read the athlete's days, the current row of each, newest day first, as stored, with
// written_by (athlete or staff) so a correction shows as "Corrected by your coach" (plan 2.7). Nothing derived, null where not reported.
// POST: a COACH ONLY corrects the current row of one of the athlete's days with a new row for the same day (any day, no time
// window; the original stays). The organization admin and admin do not correct, and a coach never creates a day's first row:
// corrects_amount_id is required. A stale target is a 409, a row that is not this athlete's a 404. The body is the whole corrected
// day (a coach may clear a number by leaving it out).

const AMOUNT_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;
const AMOUNT_CORRECT_ROLES = ['coach'] as const;

// Never cached: a possibly minor athlete's own numbers.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...AMOUNT_READ_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');

    const list = await listIntakeAmountDaysAsStaff(principal, athleteId);
    // Who wrote each row a coach corrected, by name (never by account id): the same name source as the targets route.
    const days = await withWriterNames(principal.organizationId, list.days, (day) => day.amount_id, await readIntakeAmountWriterIds(principal.organizationId, athleteId, list.days.map((day) => day.amount_id)));
    return NextResponse.json({ days, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...AMOUNT_CORRECT_ROLES]);

    const body: unknown = await request.json().catch(() => null);
    const athleteId = body !== null && typeof body === 'object' && !Array.isArray(body)
      && typeof (body as Record<string, unknown>).athlete_id === 'string'
      ? ((body as Record<string, unknown>).athlete_id as string).trim()
      : '';
    if (!athleteId) throw new ValidationError('Missing athlete_id.');

    const parsed = parseIntakeAmountsBody(body);
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_INTAKE_AMOUNT_INVALID');
    const row = await correctIntakeAmountsAsCoach(principal, athleteId, parsed.correctsAmountId, parsed.values);
    return NextResponse.json({ day: row }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
