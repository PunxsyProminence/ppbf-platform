import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { COACHING_CONTENT_READER_ROLES } from '@/src/server/pilot/coachingContentAccess';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { readEasierOptions } from '@/src/server/pilot/regressionLibrary';

export const runtime = 'nodejs';

// The Regression Library read (CAP-D-011, lane REGLAD-1): for one drill, what
// the library records about easier options -- its own Easier (A) level -- and,
// named as what they are (never easier versions), the drills of its primary
// skill at an earlier difficulty band and the registry families its skill
// family needs first. Read-only.
//
// WHO MAY READ (Overwatch GO, 2026-12-09): the Constraint Library's gate,
// unchanged -- the shared coaching-content gate first, then the drill-library
// route's author set, coach and organization admin ('admin' is the legacy row
// name, roleAlias.ts), because the same-skill list is every CURRENT drill of
// the gym, adopted or not, which the drill-library route hands only to those
// two (drill-library/route.ts, isAuthor). Every other role is refused before
// any read: athletes and families see nothing new. The read takes the
// principal's organization and no other.
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...COACHING_CONTENT_READER_ROLES]);
    requireRole(principal, ['coach', 'organization_admin']);

    const drillId = new URL(request.url).searchParams.get('drill_id')?.trim() ?? '';
    if (!drillId) {
      return NextResponse.json({ error: 'DRILL_ID_REQUIRED' }, { status: 400 });
    }
    const options = await readEasierOptions(principal.organizationId, drillId);
    // Another gym's drill and a drill id that does not exist answer alike, as the drill-library route does.
    if (!options) {
      return NextResponse.json({ error: 'DRILL_NOT_FOUND' }, { status: 404 });
    }
    return NextResponse.json(options);
  } catch (error) {
    return jsonError(error);
  }
}
