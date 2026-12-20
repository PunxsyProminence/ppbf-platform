import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { correctDoseAmountAsCoach, listDoseAmountsAsStaff, parseDoseAmountBody, readDoseWriterIds } from '@/src/server/pilot/athleteDoseAmounts';
import { withDoseChecksSoft } from '@/src/server/pilot/athleteDoseCheck';
import { withWriterNames } from '@/src/server/pilot/coachWriterNames';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Staff read and coach correction of ONE athlete's supplement dose amounts (NUTRI-2 N2-7 part b; docs/current/NUTRI2_PLAN.md sections 3 and 4.2).
// The athlete's own route (/api/pilot/athlete/supplement-doses) is self only; this is the separate staff surface. Each dose carries the same `check` (athleteDoseCheck.ts); it only warns.
//
// TWO GATES, IN ORDER, BEFORE ANY READ OR WRITE: requireRole here, then assertTargetAccess inside the module's staff functions (an ACTIVE
// membership as coach, organization admin or admin in the caller's gym, then any live athlete of that gym; another gym, a deleted athlete, an
// id that names no one and a coach whose membership has ended all get the same refusal).
//
// GET: coach, organization_admin and admin read the doses in force for the athlete's current supplement entries, as stored, with written_by (athlete or
// staff) so a correction shows as "Corrected by your coach" (plan 2.7). Nothing derived.
// POST: a COACH ONLY corrects the dose in force for one current entry (use_id) with a new row, the original kept. The organization admin and admin do not
// correct, and a coach never creates an entry's first dose: an entry with none yet is a 400. A replaced entry is a 409, an entry that is not this
// athlete's a 404. The body is the whole dose (amount, unit, per, split).

const DOSE_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;
const DOSE_CORRECT_ROLES = ['coach'] as const;

// Never cached: a possibly minor athlete's own numbers.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DOSE_READ_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');

    const list = await listDoseAmountsAsStaff(principal, athleteId);
    const checked = await withDoseChecksSoft(principal.organizationId, athleteId, list.doses);
    // Who wrote each row a coach corrected, by name (never by account id): the same name source as the targets route.
    const doses = await withWriterNames(principal.organizationId, checked.doses, (dose) => dose.dose_id, await readDoseWriterIds(principal.organizationId, athleteId, checked.doses.map((dose) => dose.dose_id)));
    return NextResponse.json({ doses, long_road: checked.long_road, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DOSE_CORRECT_ROLES]);

    const body: unknown = await request.json().catch(() => null);
    const athleteId = body !== null && typeof body === 'object' && !Array.isArray(body)
      && typeof (body as Record<string, unknown>).athlete_id === 'string'
      ? ((body as Record<string, unknown>).athlete_id as string).trim()
      : '';
    if (!athleteId) throw new ValidationError('Missing athlete_id.');

    const parsed = parseDoseAmountBody(body);
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_SUPPLEMENT_DOSE_INVALID');
    const row = await correctDoseAmountAsCoach(principal, athleteId, parsed.useId, parsed.values);
    const checked = await withDoseChecksSoft(principal.organizationId, athleteId, [row]);
    return NextResponse.json({ dose: checked.doses[0], long_road: checked.long_road }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
