import { NextResponse, type NextRequest } from 'next/server';

import { gymDayIso } from '@/src/lib/gymTime';
import { requireRole } from '@/src/server/pilot/access';
import { getBarrierAttendance, parseCompletePastQuarter } from '@/src/server/pilot/barrierAttendance';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Barriers and attendance, gym-wide (lane BARRIER-1a, CAP-AD-006; OVERWATCH: GO
 * on #2518). Grouped figures only; the rules are barrierAttendance.ts's.
 *
 *   GET ?quarter=YYYY-Qn
 *     -> { ok, scope, quarter, from, to, minimum_group_size, time_zone,
 *          kinds: [{ kind, status, reported, not_reported }] }
 *
 * GATE: the barrier-reports route's roles (DECISION_LOOP_ROLES: coach,
 * organization_admin, admin), then an active staff membership in this gym (the
 * module; 403 without one), as the stopped-coming list. Athletes, parents, the
 * board, staff, volunteers and the platform owner are refused before anything
 * is read. The organization comes from the session. The one field is a
 * complete past calendar quarter (Overwatch, Q period = A); a missing,
 * malformed, current or future quarter, or any other field, is a 400.
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);
    const params = request.nextUrl.searchParams;
    if ([...params.keys()].some((key) => key !== 'quarter') || params.getAll('quarter').length !== 1) {
      throw new ValidationError('This read takes exactly one field: quarter');
    }
    const today = gymDayIso();
    if (!today) throw new Error('Unable to resolve the gym date.');
    const window = parseCompletePastQuarter(params.get('quarter'), today);
    if (!window) {
      throw new ValidationError('quarter must be a complete past calendar quarter, as YYYY-Qn');
    }
    const figures = await getBarrierAttendance(principal, window);
    return NextResponse.json({ ok: true, ...figures }, { headers: { 'cache-control': 'private, no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
