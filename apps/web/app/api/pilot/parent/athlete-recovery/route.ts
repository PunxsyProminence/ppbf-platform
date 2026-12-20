import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { readRecoveryAgeState } from '@/src/server/pilot/parentRecoveryAge';
import { readYouthRecovery } from '@/src/server/pilot/youthRecoveryRead';

export const runtime = 'nodejs';

// A parent's read of their linked child's recovery log (NUTRI-1 PR 11b; OD-2026-12-16-005 ruling 2):
// the sleep opportunity and fatigue from the morning check-in, and the after-training log. Read only,
// YOUTH only, from the gym day after the athlete's own "who can see this" lines went live (see
// youthRecoveryRead.ts: the floor fails closed). The pattern is /api/pilot/parent/body-mass.
//
// PARENT ONLY, and only for a child the parent is linked to: assertActorCanAccessAthlete's parent arm
// checks the guardian link in the parent's own organization, and refuses everything else with the
// same 403 whether or not the athlete exists. The organization comes from the session, never the
// request. A guardian link made when the athlete was 16 outlives their 18th birthday, so age is
// checked here, not assumed from the link: the guardian gate already ends a link at 18 (403), and the youth
// check below is the second wall (as for body mass): an adult's rows are never read, and a floor not yet set is
// { recovery: null }. An athlete with NO date of birth on file is refused with { recovery: null, withheld:
// 'no_date_of_birth' } and nothing of the log is read (App Overwatch, 2026-12-20: a parent's read fails closed on age; the
// app's isMinor(null) = true is for safety limits and does not grant disclosure).
//
// No audit event for a parent's read, as for body mass (App Overwatch's ruling on #2855).
// Nothing derived goes out, and nothing of the rest of the check-in (energy, sleep hours, mood, the
// note) or of the personal baseline.

// Never cached: a possibly minor athlete's own words.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['parent']);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);
    // Fails CLOSED on age: only a date of birth ON FILE that shows under 18 reads. No date of birth is its own answer, with its reason, and no check-in or log is read.
    const ageState = await readRecoveryAgeState(principal.organizationId, athleteId);
    if (ageState === 'no_date_of_birth') {
      return NextResponse.json({ recovery: null, withheld: 'no_date_of_birth' }, { headers: NO_STORE });
    }
    if (ageState !== 'under_18') {
      return NextResponse.json({ recovery: null }, { headers: NO_STORE });
    }
    const recovery = await readYouthRecovery(principal.organizationId, athleteId);
    return NextResponse.json({ recovery }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
