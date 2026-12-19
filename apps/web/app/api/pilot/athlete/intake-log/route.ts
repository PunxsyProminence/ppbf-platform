import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listIntakeDays, parseIntakeBody, saveOwnIntakeRow } from '@/src/server/pilot/athleteNutritionLogs';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The athlete's own food, fluid and tolerance notes, one row per gym day, with the optional note for
// the coach about body mass (NUTRI-1 PR 7; docs/current/NUTRI1_PLAN.md sections 3 and 4.2).
//
// SELF ONLY, as /api/pilot/athlete/supplements: the athlete role alone, the athlete id from the
// athlete's own sign-in, no athlete_id or organization_id from the request, every other role
// stopped at requireRole. Coach reads and corrections are PR 8, the parent read is PR 10.
//
// GET: the athlete's own days, the current row for each (nothing replaces it), newest day first.
// POST: saves today's first row for the gym day, or with corrects_intake_id corrects the current
// row of one of their own days with a new row for the same day (any day, no time window; the
// original stays). A second first row for a day is a 409 telling them to correct it. Words only.

// Never cached: a possibly minor athlete's own health words, often on a shared tablet.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function ownAthleteId(request: NextRequest) {
  const principal = await requirePrincipal(request);
  requireRole(principal, ['athlete']);
  if (!principal.athleteId) throw new ValidationError('This account is not linked to an athlete record.');
  await assertActorCanAccessAthlete(principal, principal.athleteId);
  return { principal, athleteId: principal.athleteId };
}

export async function GET(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const list = await listIntakeDays(principal.organizationId, athleteId);
    return NextResponse.json({ days: list.days, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const parsed = parseIntakeBody(await request.json().catch(() => null));
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_INTAKE_INVALID');
    const row = await saveOwnIntakeRow(principal, athleteId, parsed.correctsIntakeId, parsed.values);
    return NextResponse.json({ day: row }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
