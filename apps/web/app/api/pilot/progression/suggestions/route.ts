import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { getGapSuggestions } from '@/src/server/pilot/progressionSuggestions';

export const runtime = 'nodejs';

// Deterministic gap suggestions for the coach's board (owner decision
// 2026-08-15). Staff-only, and deliberately MORE restricted than the gaps
// themselves: an athlete or parent may read confirmed gaps, but a suggestion
// is a machine's unconfirmed observation and reaches nobody but the coach who
// must confirm or dismiss it. Nothing here writes; confirmation happens
// through the ordinary POST /api/pilot/progression/gaps by the coach's own
// hand.
//
// A coach reads every live athlete of their own gym, as an admin does
// (OD-2026-10-11-007, issue #1480; COACHREACH-1): "Suggested Gaps" is not a
// labelled "my athletes" list, so a coach's unassigned athletes are no longer
// silently left off it. The organization is always the principal's own.

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const roster =
      principal.role === 'coach' || isOrganizationAdminRole(principal.role)
        // Live athletes only: a deleted athlete's records are marked deleted
        // with them (scope B).
        ? await organizationActionableRoster(principal.organizationId)
        : [];

    const names = new Map(roster.map((athlete) => [athlete.athlete_id, athlete.full_name]));
    const suggestions = await getGapSuggestions(
      principal.organizationId,
      roster.map((athlete) => athlete.athlete_id),
    );

    return NextResponse.json({
      items: suggestions.map((suggestion) => ({
        ...suggestion,
        full_name: names.get(suggestion.athlete_id) ?? 'Unknown',
      })),
    });
  } catch (error) {
    return jsonError(error);
  }
}
