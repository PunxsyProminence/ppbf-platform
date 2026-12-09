import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { COACHING_CONTENT_READER_ROLES } from '@/src/server/pilot/coachingContentAccess';
import { listConstraintLibrary } from '@/src/server/pilot/constraintLibrary';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The Constraint Library read (CAP-F-007, lane CONSTR-1): every constraint
// written into the current drill library's scale levels, with the drill levels
// that use each. Read-only; constraints are written on their drills.
//
// WHO MAY READ (Overwatch GO, 2026-12-09, at option A of this lane's question):
// the shared coaching-content gate first, unchanged, then the drill-library
// route's own author set -- coach and organization admin ('admin' is the legacy
// row name, roleAlias.ts) -- because this view lists every CURRENT drill,
// adopted or not, and those are the only roles the drill-library route hands
// that whole library to (drill-library/route.ts, isAuthor). Every other reader
// role reads only adopted drills there, and is refused here: athletes and
// families see nothing new. Both gates run before any read; the read takes the
// principal's organization and no other, and the route reads no parameter.
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...COACHING_CONTENT_READER_ROLES]);
    requireRole(principal, ['coach', 'organization_admin']);

    return NextResponse.json(await listConstraintLibrary(principal.organizationId));
  } catch (error) {
    return jsonError(error);
  }
}
