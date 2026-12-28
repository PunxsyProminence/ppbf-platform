import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { getGoalById } from '@/src/server/pilot/entities';
import { readsFullGoals, toFamilyGoal } from '@/src/server/pilot/goalProjection';
import { jsonError, nullIfAccessRefused, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach', 'athlete']);

    const body = (await request.json()) as { goal_id?: string };
    const goalId = body.goal_id?.trim() || '';
    if (!goalId) {
      throw new Error('Missing goal_id');
    }

    const goal = await getGoalById(principal.organizationId, goalId);
    if (!goal) {
      return NextResponse.json({ found: false });
    }

    // Someone else's id answers exactly as an id that does not exist (F-10).
    const allowed = await nullIfAccessRefused('goals/get', () => assertActorCanAccessAthlete(principal, goal.athlete_id));
    if (allowed === null) {
      return NextResponse.json({ found: false });
    }

    // The full row carries own_words and why_it_matters, which the owner ruling
    // gives to the coach only: the gym admin is sent named fields (F-100).
    if (!readsFullGoals(principal.role)) {
      return NextResponse.json({ found: true, goal: toFamilyGoal(goal) });
    }
    return NextResponse.json({ found: true, goal });
  } catch (error) {
    return jsonError(error);
  }
}
