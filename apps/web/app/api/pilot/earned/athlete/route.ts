import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { readEarnedItems } from '@/src/server/pilot/earnedItems';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/**
 * WHAT ONE ATHLETE HAS EARNED (lane FLOORCARD, FC-1a; plan
 * docs/current/FLOORCARD_PLAN.md). Read-only: session seals, milestones, coach
 * recognitions, goals reached and confirmed 1% Club, each with what earned it
 * (Jason 2026-12-04, "C: Every user", option B for athletes).
 *
 * WHO MAY READ. The athlete, any coach of the gym, and a linked guardian, and
 * nobody else (App Overwatch, plan Q1 A: "you, your coach, your guardian", as
 * the design says). requireRole admits exactly those three roles, so the gym
 * admin, staff, volunteers, the board and the platform owner are refused here
 * even though some of them can read parts of this elsewhere; this route
 * narrows nothing that exists. assertActorCanAccessAthlete then decides which
 * athlete: the athlete their own record only; a coach any live athlete of
 * their gym (Jason 2026-10-12, issue #1480; OD-2026-10-12-016); a guardian
 * only a linked child, and the link goes dormant at 18 (OD-2026-10-07-008
 * ruling 3; an unknown date of birth reads as a minor).
 *
 * The path is "earned", not the page's name: the page is named by Jason at
 * build time (FC-1b), and an API path nobody reads is not where a name lives.
 *
 * NOT ON THE TV. Nothing here is served to the gym TV, the wall or any
 * signed-out page (OD-2026-10-07-008 ruling 1); earnedItemsStaysOffTheWall.test.ts
 * holds the wall and TV modules apart from this read.
 */

const EARNED_PAGE_READER_ROLES = ['athlete', 'coach', 'parent'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...EARNED_PAGE_READER_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) {
      throw new Error('Missing athlete_id');
    }

    await assertActorCanAccessAthlete(principal, athleteId);

    const earned = await readEarnedItems({
      organizationId: principal.organizationId,
      athleteId,
      readerRole: principal.role,
    });

    return NextResponse.json({ ok: true, ...earned });
  } catch (error) {
    return jsonError(error);
  }
}
