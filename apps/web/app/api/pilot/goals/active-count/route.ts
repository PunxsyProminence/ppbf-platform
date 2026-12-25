import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { countAllGoals, countSmartGoals } from '@/src/server/pilot/goalCounts';
import { readsFullGoals } from '@/src/server/pilot/goalProjection';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/** One athlete's goal counts, with no page limit (28C-F6). Who may ask, whose
 *  athlete, and who is told about own-words goals are goals/list's rules. */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach', 'athlete', 'parent']);

    const athleteId = request.nextUrl.searchParams.get('athlete_id');
    if (!athleteId) throw new Error('Missing athlete_id');

    await assertActorCanAccessAthlete(principal, athleteId);

    // goals/list sends own-words rows to full readers only, so their number
    // goes to full readers only.
    const counts = readsFullGoals(principal.role)
      ? await countAllGoals(principal.organizationId, athleteId)
      : await countSmartGoals(principal.organizationId, athleteId);
    return NextResponse.json(counts);
  } catch (error) {
    return jsonError(error);
  }
}
