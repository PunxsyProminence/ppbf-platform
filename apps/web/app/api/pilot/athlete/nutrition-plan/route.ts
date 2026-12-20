import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { readOwnNutritionPlan } from '@/src/server/pilot/athleteNutritionTargets';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// What the athlete reads of their OWN plan (NUTRI-2 N2-11a; docs/current/NUTRI2_PLAN.md 4.2; App Overwatch's rulings of 2026-12-19): the targets their coach set (each in its own units,
// nothing converted or calculated), the meal plan, the sleep band in force and the coach's supervision words. READ ONLY; no new table.
//
// SELF ONLY, as /api/pilot/athlete/intake-amounts: the athlete role alone, the athlete id from the athlete's own sign-in, no athlete_id or organization_id from the request (any such
// key in the query is ignored), the live-row rule from assertActorCanAccessAthlete, every other role stopped at requireRole (staff read through the coach routes; a parent has no route
// here). THE WHOLE ANSWER OR NOTHING: if any part cannot be read the request fails (jsonError); a partial or guessed plan is never returned. Not returned: history, reasons, method or
// source keys, who set anything, the date of birth, or whether the athlete is a minor.

// Never cached: a possibly minor athlete's own plan, often on a shared tablet.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function ownAthleteId(request: NextRequest) {
  const principal = await requirePrincipal(request);
  requireRole(principal, ['athlete']);
  if (!principal.athleteId) throw new ValidationError('This account is not linked to an athlete record.');
  await assertActorCanAccessAthlete(principal, principal.athleteId);
  return { principal, athleteId: principal.athleteId };
}

export async function GET(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const plan = await readOwnNutritionPlan(principal.organizationId, athleteId);
    return NextResponse.json(plan, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
