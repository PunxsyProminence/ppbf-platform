import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listDoseAmountsWithVersions, parseDoseAmountBody, saveOwnDoseAmount } from '@/src/server/pilot/athleteDoseAmounts';
import { withDoseChecksSoft } from '@/src/server/pilot/athleteDoseCheck';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The number an athlete typed for one of their own supplement entries: amount, unit, per dose or day, and whether it is split (NUTRI-2 N2-7 part b;
// docs/current/NUTRI2_PLAN.md sections 2.5, 3 and 4.2; OD-2026-12-19-001). The words (dose_text) stay on the supplements route.
//
// SELF ONLY, as /api/pilot/athlete/intake-amounts: the athlete role alone, the athlete id from the athlete's own sign-in, no athlete_id or
// organization_id from the request, every other role stopped at requireRole. The coach's correction is /api/pilot/coach/athlete-supplement-doses.
//
// GET: the dose in force for each of the athlete's current supplement entries (use_id), as stored, with who wrote it (written_by athlete or staff).
// THE DOSE CHECK (N2-7 part c2, athleteDoseCheck.ts): each dose carries a `check` (words and numbers from a comparison with the coach's range, else the Long Road for an adult), and the response says whether the Long Road table could be read (`long_road`: available, or a reason code, no content). A check only WARNS: it never blocks or changes a save (Question 1 is open).
// POST: { use_id, amount, unit, per, split } sets the dose for one of their own current entries: a first row, or a new row replacing the one in force (the
// original stays). An entry that has since been corrected, or a racing write, is a 409. An entry that is not theirs is a 404. A youth logs their own
// (OD-2026-12-16-005 ruling 1).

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
    const list = await listDoseAmountsWithVersions(principal.organizationId, athleteId);
    const checked = await withDoseChecksSoft(principal.organizationId, athleteId, list.doses);
    return NextResponse.json({ doses: checked.doses, long_road: checked.long_road, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const parsed = parseDoseAmountBody(await request.json().catch(() => null));
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_SUPPLEMENT_DOSE_INVALID');
    const row = await saveOwnDoseAmount(principal, athleteId, parsed.useId, parsed.values);
    const checked = await withDoseChecksSoft(principal.organizationId, athleteId, [row]);
    return NextResponse.json({ dose: checked.doses[0], long_road: checked.long_road }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
