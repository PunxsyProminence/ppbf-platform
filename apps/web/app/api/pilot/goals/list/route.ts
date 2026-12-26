import { NextResponse, type NextRequest } from 'next/server';

import { getGoalsByAthlete } from '@/src/server/pilot/entities';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { readsFullGoals, toFamilySmartGoals } from '@/src/server/pilot/goalProjection';
import { jsonError, parseSafeLimit, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    // A guardian reads their own child's goals and reported progress (lane
    // N8-05); assertActorCanAccessAthlete below is what makes it their child.
    requireRole(principal, ['organization_admin', 'coach', 'athlete', 'parent']);

    const athleteId = request.nextUrl.searchParams.get('athlete_id');
    if (!athleteId) throw new Error('Missing athlete_id');

    // Unbounded before this: SELECT * with no LIMIT over one athlete's
    // whole goal history. This route has exactly one caller and nothing
    // else depends on seeing every goal ever set, so a real default cap
    // applies here rather than the opt-in-only treatment the org-wide
    // roster/audit queries needed.
    const limit = parseSafeLimit(request.nextUrl.searchParams.get('limit'), 200, 500);
    if (limit === null) {
      return NextResponse.json({ error: 'Invalid limit parameter' }, { status: 400 });
    }

    // Optional paging offset (ATHWORK-1): with smart_only a reader pages past
    // the limit so no SMART goal drops off. Absent, the answer is as before.
    const offsetRaw = request.nextUrl.searchParams.get('offset');
    let offset: number | null = null;
    if (offsetRaw !== null) {
      if (!/^\d{1,9}$/.test(offsetRaw)) {
        return NextResponse.json({ error: 'Invalid offset parameter' }, { status: 400 });
      }
      offset = Number(offsetRaw);
    }

    await assertActorCanAccessAthlete(principal, athleteId);
    // The full row carries own_words and why_it_matters. Anyone not named as a
    // full reader (a guardian or the gym admin today) is sent the family
    // projection instead: SMART goals only (filtered in SQL, so the limit
    // counts them), from named fields.
    if (!readsFullGoals(principal.role)) {
      const goals = await getGoalsByAthlete(principal.organizationId, athleteId, { limit, ...(offset !== null ? { offset } : {}), smartOnly: true });
      return NextResponse.json({ items: toFamilySmartGoals(goals) });
    }
    // A caller that only lists SMART goals (the coach's read-only goals panel)
    // asks for them with smart_only=1, so the limit counts those rows and an
    // older SMART goal is not pushed out by own-words ones. Same rows, minus
    // own-words; without the parameter the answer is exactly as before.
    const smartOnly = request.nextUrl.searchParams.get('smart_only') === '1';
    const goals = await getGoalsByAthlete(principal.organizationId, athleteId, { limit, ...(offset !== null ? { offset } : {}), ...(smartOnly ? { smartOnly: true } : {}) });
    return NextResponse.json({ items: goals });
  } catch (error) {
    return jsonError(error);
  }
}
