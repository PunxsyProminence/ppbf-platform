import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { getCoachPassbookGapQueue } from '@/src/server/pilot/passbook';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'admin', 'coach']);

    // A coach's queue covers every live athlete of their own gym
    // (OD-2026-10-11-007, which replaced OD-2026-10-05-024 item 2;
    // COACHREACH-1): the screen is not a labelled "my athletes" list.
    const athleteIds = isOrganizationAdminRole(principal.role)
      ? null
      : (await organizationActionableRoster(principal.organizationId)).map((athlete) => athlete.athlete_id);
    const items = await getCoachPassbookGapQueue(principal.organizationId, athleteIds);
    return NextResponse.json({ items });
  } catch (error) {
    return jsonError(error);
  }
}
