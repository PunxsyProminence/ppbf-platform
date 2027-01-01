import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { getMinutesTrained } from '@/src/server/pilot/timeTrained';

export const runtime = 'nodejs';

/**
 * How long the signed-in athlete has trained, in minutes: what their own phone wears with
 * (components/look/ownWear.ts). SELF ONLY, as athlete/session-log: the athlete role alone, and the athlete id of the
 * sign-in itself. There is no parameter, and one in the address is not read.
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['athlete']);
    if (!principal.athleteId) throw new ValidationError('This account is not linked to an athlete record.');
    await assertActorCanAccessAthlete(principal, principal.athleteId);
    const minutes = await getMinutesTrained(principal.organizationId, principal.athleteId);
    return NextResponse.json({ minutes }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
