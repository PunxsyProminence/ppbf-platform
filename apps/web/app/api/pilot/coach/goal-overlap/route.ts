// /api/pilot/coach/goal-overlap -- which of one athlete's open goals overlap,
// and the coach's links between them (CAP-C-012, lane GOAL-1, PR GOAL-1b; plan
// docs/current/GOAL1_PLAN.md sections 2-4, OVERWATCH GO on #2486).
//
// GET ?athlete_id=: the athlete's goals and the child's family goals, read with
// the readers the coach already has (getGoalsByAthlete, as goals/list sends a
// coach; listFamilyGoalsForStaff, as coach/family-goals does), run through the
// fixed rules in src/lib/goalOverlap.ts, plus the live links. Each goal goes out
// as named fields only: source, goal_id, title, category (an athlete's SMART
// goal only), set_by, open. No why_it_matters, own_words, support_action,
// metric, progress or account id.
// POST { athlete_id, action: 'link', goals: [{ source, goal_id }, ...], lead? }
//      { athlete_id, action: 'lead', link_id, goal }
//      { athlete_id, action: 'unlink', link_id }
// writes pilot.goal_links only, through goalLinks.ts. No goal is written: not a
// title, status, progress, date or a family's words.
//
// Coach only (plan section 4). The athlete gate is assertActorCanAccessAthlete.
// The gym and the writer come from the session, never the body. Nothing is sent
// to anyone; no warning, gate or block is added anywhere.
import { NextResponse, type NextRequest } from 'next/server';

import { findGoalOverlaps, type OverlapGoal } from '@/src/lib/goalOverlap';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { getGoalsByAthlete } from '@/src/server/pilot/entities';
import { ValidationError } from '@/src/server/pilot/errors';
import { listFamilyGoalsForStaff } from '@/src/server/pilot/familyGoals';
import { linkGoals, listGoalLinks, setGoalLinkLead, unlinkGoalLink } from '@/src/server/pilot/goalLinks';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/** As many of the athlete's goals as goals/list sends a coach by default. */
const ATHLETE_GOAL_LIMIT = 200;

function athleteIdFrom(value: unknown): string {
  const athleteId = typeof value === 'string' ? value.trim() : '';
  if (!athleteId) throw new ValidationError('Missing athlete_id');
  return athleteId;
}

async function readPool(organizationId: string, athleteId: string): Promise<OverlapGoal[]> {
  const [athleteGoals, familyGoals] = await Promise.all([
    getGoalsByAthlete(organizationId, athleteId, { limit: ATHLETE_GOAL_LIMIT }),
    listFamilyGoalsForStaff(organizationId, athleteId),
  ]);
  return [
    // Only the athlete writes these (goals, goals/update, goals/personal admit
    // the athlete alone), so every one was set by the athlete.
    ...athleteGoals.map((g): OverlapGoal => {
      const smart = g.goal_kind !== 'own_words';
      return {
        source: 'athlete',
        goal_id: g.goal_id,
        title: g.title,
        category: smart ? g.category ?? null : null,
        smart,
        set_by: 'The athlete',
        open: g.status !== 'completed',
      };
    }),
    // Retired goals are already left out by the reader; set_by is the reader's
    // own ("A guardian", or the staff member's name).
    ...familyGoals.map((f): OverlapGoal => ({
      source: 'family',
      goal_id: f.goal_id,
      title: f.title,
      category: null,
      smart: false,
      set_by: f.set_by,
      open: f.state === 'active',
    })),
  ];
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach']);
    const athleteId = athleteIdFrom(new URL(request.url).searchParams.get('athlete_id'));
    await assertActorCanAccessAthlete(principal, athleteId);

    const [goals, links] = await Promise.all([
      readPool(principal.organizationId, athleteId),
      listGoalLinks(principal.organizationId, athleteId),
    ]);
    const { suggested, linked } = findGoalOverlaps(goals, links);
    return NextResponse.json({ ok: true, suggested, linked });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach']);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const athleteId = athleteIdFrom(body?.athlete_id);
    await assertActorCanAccessAthlete(principal, athleteId);

    const writer = { organizationId: principal.organizationId, accountId: principal.accountId, role: principal.role };
    switch (body?.action) {
      case 'link': {
        const link = await linkGoals({ writer, athleteId, goals: body.goals, lead: body.lead });
        return NextResponse.json({ ok: true, link });
      }
      case 'lead': {
        const link = await setGoalLinkLead({ writer, athleteId, linkId: body.link_id, goal: body.goal });
        return NextResponse.json({ ok: true, link });
      }
      case 'unlink':
        await unlinkGoalLink({ writer, athleteId, linkId: body.link_id });
        return NextResponse.json({ ok: true });
      default:
        throw new ValidationError('action must be link, lead or unlink');
    }
  } catch (error) {
    return jsonError(error);
  }
}
