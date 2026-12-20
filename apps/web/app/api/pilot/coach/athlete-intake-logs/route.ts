import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { correctIntakeRowAsCoach, listIntakeDays, parseIntakeBody, readIntakeWriterIds } from '@/src/server/pilot/athleteNutritionLogs';
import { withWriterNames } from '@/src/server/pilot/coachWriterNames';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Staff read and coach correction of ONE athlete's food, fluid and tolerance notes (NUTRI-1 PR 8;
// docs/current/NUTRI1_PLAN.md sections 3 and 4.2), including the athlete's optional note for the coach about
// body mass, shown as typed. The athlete's own route (/api/pilot/athlete/intake-log) is self only; this is the
// separate staff surface.
//
// TWO GATES, IN ORDER, BEFORE ANY READ OR WRITE, as coach/athlete-supplements: requireRole, then
// assertActorCanAccessAthlete (any live athlete of the caller's own gym; another gym, a deleted athlete and an
// id that names no one get the same refusal).
//
// GET: coach, organization_admin and admin read the athlete's days, the current row of each (nothing replaces
// it), newest day first, as stored; nothing derived, null where not reported.
// POST: a COACH ONLY corrects the current row of one of the athlete's days with a new row for the same day
// (any day, no time window; the original stays). The organization admin and admin do not correct, and a coach
// never creates a day's first row: corrects_intake_id is required. A stale target is a 409, a row that is not
// this athlete's is a 404. The body is the whole corrected day (a coach may clear a field by leaving it out).

const INTAKE_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;
const INTAKE_CORRECT_ROLES = ['coach'] as const;

// Never cached: a possibly minor athlete's own health words.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...INTAKE_READ_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const list = await listIntakeDays(principal.organizationId, athleteId);
    // Who wrote each row a coach corrected, by name (never by account id): the same name source as the targets route.
    const days = await withWriterNames(principal.organizationId, list.days, (day) => day.intake_id, await readIntakeWriterIds(principal.organizationId, athleteId, list.days.map((day) => day.intake_id)));
    return NextResponse.json({ days, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...INTAKE_CORRECT_ROLES]);

    const body: unknown = await request.json().catch(() => null);
    const athleteId = body !== null && typeof body === 'object' && !Array.isArray(body)
      && typeof (body as Record<string, unknown>).athlete_id === 'string'
      ? ((body as Record<string, unknown>).athlete_id as string).trim()
      : '';
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const parsed = parseIntakeBody(body);
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_INTAKE_INVALID');
    const row = await correctIntakeRowAsCoach(principal, athleteId, parsed.correctsIntakeId, parsed.values);
    return NextResponse.json({ day: row }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
