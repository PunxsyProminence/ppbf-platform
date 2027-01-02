import { NextResponse, type NextRequest } from 'next/server';

import { readCheckInRestrictions } from '@/src/server/pilot/checkInRestrictionRead';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { ForbiddenError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { staffNoteRoleInOrganization } from '@/src/server/pilot/sessionStaffNotes';
import { readStaffHoldWarnings } from '@/src/server/pilot/trainingHolds';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Who in this gym is on a training hold or a USA Boxing medical restriction, for the tags on the coach's
// home. The class screen's route (session-scripts/runs/[runId]/safety-tags) with the same two reads and the
// same rules, for the gym's whole roster: the home draws everyone, here tonight or not.
//
// WARN ONLY, AND THAT, NEVER WHY: lists of athlete ids. No name, reason, category, scope, note or date.
//
// STAFF ONLY, IN THEIR OWN GYM: the class route's roles, then an active staff membership here, as that route
// asks. Anyone else is refused, never answered with nobody.
//
// WHO IS ASKED ABOUT comes from the server: the gym's live athletes, which is also who the floor read names
// (onTheFloor.ts). `covered` is that roster's ids. The home stays open for hours, so it can still draw
// someone taken off the roster since: not in `covered`, they are shown as not read, never as clear.
//
// A list that could not be read is 'unreadable', each on its own. With no roster both are: asked about
// nobody, the hold read would answer "none".
const TAG_ROLES = ['coach', 'admin', 'organization_admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...TAG_ROLES]);
    if (!(await staffNoteRoleInOrganization(principal))) {
      throw new ForbiddenError('Forbidden: only a coach or the gym admin of this gym reads who is on a hold');
    }
    const athleteIds = await liveAthleteIds(principal.organizationId);
    const [holds, restrictions] = athleteIds === 'unreadable' ? [athleteIds, athleteIds] : await Promise.all([
      readStaffHoldWarnings(principal.role, principal.organizationId, athleteIds),
      readCheckInRestrictions(principal.role, principal.organizationId, athleteIds, new Set<string>()),
    ]);
    return NextResponse.json(
      {
        held: holds === 'unreadable' ? holds : [...new Set(holds.map((hold) => hold.athlete_id))],
        // null is "not for this role", which the gate above has ruled out: said as not read, never as none.
        restricted: restrictions === 'unreadable' || restrictions === null ? 'unreadable' : [...restrictions.keys()],
        covered: athleteIds,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

async function liveAthleteIds(organizationId: string): Promise<string[] | 'unreadable'> {
  try {
    return (await organizationActionableRoster(organizationId)).map((athlete) => athlete.athlete_id);
  } catch (error) {
    console.error({ event: 'coach-safety-tags-roster-read-failed', errorClass: error instanceof Error ? error.name : typeof error });
    return 'unreadable';
  }
}
