// /api/pilot/coach/goal-overlap: one athlete's overlapping goals, and the coach's
// links between them (CAP-C-012, lane GOAL-1b; docs/current/GOAL1_PLAN.md 2-4).
// GET ?athlete_id=: the goals the coach already reads (getGoalsByAthlete as
//   goals/list sends a coach; listFamilyGoalsForStaff), the fixed rules in
//   src/lib/goalOverlap.ts and the live links. Named fields only: no
//   why_it_matters, own_words, support_action, metric, progress or account id.
// POST { athlete_id, action: 'link', goals, lead? } | { ..., action: 'lead',
//   link_id, goal } | { ..., action: 'unlink', link_id }: pilot.goal_links only,
//   through goalLinks.ts. No goal is ever written.
// Coach only; athlete gate assertActorCanAccessAthlete; gym and writer from the
// session, never the body. No warning, gate or block is added anywhere.
import { NextResponse, type NextRequest } from 'next/server';

import { findGoalOverlaps, type OverlapGoal } from '@/src/lib/goalOverlap';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { getGoalsByAthlete } from '@/src/server/pilot/entities';
import { ValidationError } from '@/src/server/pilot/errors';
import { listFamilyGoalsForStaff } from '@/src/server/pilot/familyGoals';
import { linkGoals, listGoalLinks, setGoalLinkLead, unlinkGoalLink } from '@/src/server/pilot/goalLinks';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// goals/list's default for a coach.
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
    // Only the athlete writes these (goals, goals/update, goals/personal).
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
    // The reader leaves retired goals out and names who set each.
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
    // The plan's fields only; a linked goal also says whether it is still open.
    const named = (g: OverlapGoal) => ({ source: g.source, goal_id: g.goal_id, title: g.title, category: g.category, set_by: g.set_by });
    return NextResponse.json({
      ok: true,
      suggested: suggested.map((group) => ({ goals: group.goals.map(named), pairs: group.pairs })),
      linked: linked.map((link) => ({
        link_id: link.link_id,
        members: link.members.map((m) => ({ ...m, goal: m.goal && { ...named(m.goal), open: m.goal.open } })),
      })),
    });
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
