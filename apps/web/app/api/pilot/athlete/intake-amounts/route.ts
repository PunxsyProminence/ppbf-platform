import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listIntakeAmountDaysWithVersions, parseIntakeAmountsBody, saveOwnIntakeAmounts } from '@/src/server/pilot/athleteIntakeAmounts';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The athlete's own numbers for a gym day: energy, protein, carbohydrate, fat and fluid (NUTRI-2 N2-7 part a;
// docs/current/NUTRI2_PLAN.md sections 3 and 4.2; OD-2026-12-19-001).
//
// SELF ONLY, as /api/pilot/athlete/intake-log: the athlete role alone, the athlete id from the athlete's own sign-in,
// no athlete_id or organization_id from the request, every other role stopped at requireRole. The coach's correction
// is /api/pilot/coach/athlete-intake-amounts.
//
// GET: the athlete's own days, the current row for each (nothing replaces it), newest day first, as stored: null
// where not reported, nothing added up or compared, and who wrote each row (written_by athlete or staff).
// POST: saves today's first row for the gym day, or with corrects_amount_id corrects the current row of one of their
// own days with a new row for the same day (any day, no time window; the original stays). A second first row for a
// day is a 409 telling them to correct it. A youth logs their own (OD-2026-12-16-005 ruling 1).

// Never cached: a possibly minor athlete's own numbers, often on a shared tablet.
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
    const list = await listIntakeAmountDaysWithVersions(principal.organizationId, athleteId);
    return NextResponse.json({ days: list.days, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const parsed = parseIntakeAmountsBody(await request.json().catch(() => null));
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_INTAKE_AMOUNT_INVALID');
    const row = await saveOwnIntakeAmounts(principal, athleteId, parsed.correctsAmountId, parsed.values);
    return NextResponse.json({ day: row }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
