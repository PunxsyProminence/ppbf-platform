import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, nullIfAccessRefused, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { readOtherRawFacts } from '@/src/server/pilot/improvementOtherRawFacts';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';

// "Other raw facts" around each piece of work of one athlete: tier, test days, load (ALGO-IMPROVE slice 15a;
// docs/current/SHADOW_IMPROVE_DESIGN.md 7.2). Staff only, with the SHADOW decision-loop roles: no athlete or parent route reads it.
// The gym is the signed-in person's. An athlete of another gym, a deleted one and an id that does not exist get the same 404. Only
// athlete_id is read. Never cached: a child's heights, check-ins and load are in it.

export async function GET(request: NextRequest) {
  const response = await answer(request);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

async function answer(request: NextRequest): Promise<NextResponse> {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);
    const params = request.nextUrl.searchParams;
    const athleteId = params.get('athlete_id');
    if (!athleteId || [...params.keys()].length !== 1) throw new ValidationError('Send athlete_id, once, and nothing else.');
    const allowed = await nullIfAccessRefused('progression/raw-facts', () => assertActorCanAccessAthlete(principal, athleteId));
    if (allowed === null) return hiddenNotFound();
    const read = await readOtherRawFacts(principal, athleteId);
    return read === null ? hiddenNotFound() : NextResponse.json(read);
  } catch (error) {
    return jsonError(error);
  }
}
