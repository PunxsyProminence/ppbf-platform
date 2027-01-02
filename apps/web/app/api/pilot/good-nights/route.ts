import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { gymGoodNights, ownGoodNights } from '@/src/server/pilot/goodNights';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/**
 * The days that hang as strips of tape (components/look/NightTape.tsx): dates, and nothing about who or what.
 * An athlete gets their own, by the athlete id of the sign-in itself. A coach gets the gym's, which name nobody, so a
 * coach's reach over athletes does not come into it. There is no parameter, and one in the address is not read.
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['athlete', 'coach']);
    let days: string[];
    if (principal.role === 'athlete') {
      if (!principal.athleteId) throw new ValidationError('This account is not linked to an athlete record.');
      await assertActorCanAccessAthlete(principal, principal.athleteId);
      days = await ownGoodNights(principal.organizationId, principal.athleteId);
    } else {
      days = await gymGoodNights(principal.organizationId);
    }
    return NextResponse.json({ days }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
