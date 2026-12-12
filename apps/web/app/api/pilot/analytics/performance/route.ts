import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { gymDayIso } from '@/src/lib/gymTime';
import { getAttendanceLast28Days } from '@/src/server/pilot/attendancePrecedence';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  clampWindowDays,
  getPerformanceRollup,
} from '@/src/server/pilot/performanceAnalytics';

export const runtime = 'nodejs';

// Read-only performance analytics rollup (operations-radar capability
// "Performance Analytics").
//
// Scope:
//   * coach, organization_admin and admin read every live athlete of their
//     own organization (organizationActionableRoster). A COACH'S REACH IS THE
//     WHOLE GYM (OD-2026-10-11-007, issue #1480): the screen ("Who to See
//     First") is the floor, not a labelled "my athletes" list, so a coach's
//     unassigned athletes are no longer silently left off it (COACHREACH-1).
//     The organization is always the principal's own, so no other gym's
//     athlete is read, and deleted athletes stay out.
//   * athlete, parent, and every other role: forbidden. This is a staff
//     reporting surface; athlete- and parent-facing progression views exist
//     separately and carry their own scoping.

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const windowDays = clampWindowDays(request.nextUrl.searchParams.get('window_days'));

    const roster =
      principal.role === 'coach' || isOrganizationAdminRole(principal.role)
        // Live athletes only: a deleted athlete's records are marked deleted
        // with them (scope B).
        ? await organizationActionableRoster(principal.organizationId)
        : [];

    const names = new Map(roster.map((athlete) => [athlete.athlete_id, athlete.full_name]));
    const ids = roster.map((athlete) => athlete.athlete_id);
    const today = gymDayIso();
    if (!today) throw new Error('Unable to resolve the gym date.');
    const [rollup, attendance] = await Promise.all([
      getPerformanceRollup(principal.organizationId, ids, windowDays),
      // Always the last 28 days, whatever window the page picked
      // (OD-2026-10-17-026 (c)); the same staff-only roster as the rollup.
      getAttendanceLast28Days(principal.organizationId, ids, today),
    ]);

    return NextResponse.json({
      window_days: windowDays,
      items: rollup.map((row) => ({
        ...row,
        full_name: names.get(row.athlete_id) ?? 'Unknown',
        attendance_28d: attendance.get(row.athlete_id) ?? null,
      })),
    });
  } catch (error) {
    return jsonError(error);
  }
}
