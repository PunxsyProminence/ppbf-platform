import { NextResponse, type NextRequest } from 'next/server';

import { type ActorIdentity, requireRole } from '@/src/server/pilot/access';
import { getCoachDisplayNameOrNull } from '@/src/server/pilot/achievements';
import { withoutWriterAccountIds } from '@/src/server/pilot/withoutWriterAccountIds';
import {
  CONTACT_CAP_ROLES,
  CONTACT_STAGES,
  type AthleteContactCapRow,
  contactCapAccessibleAthleteIds,
  type ContactStage,
  isCapSet,
  listContactCapHistory,
  setContactCap,
} from '@/src/server/pilot/athleteContactCaps';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A coach's sparring caps for one athlete (map item 15).
 *
 *   GET  ?athlete_id=   the cap in force (null = no cap set) and its history
 *   POST { action: 'accessible_athletes', athlete_ids }
 *                       of these ids, the ones this caller may open (the cap
 *                       page's roster, which is otherwise the whole gym)
 *   POST { athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note }
 *                       records a new cap; both limits null clears it. Both
 *                       limit keys must be PRESENT (null or "" to leave one
 *                       empty): a body that omits them is refused, so a
 *                       partial or stale client can never clear a cap by
 *                       accident.
 *
 * Coach-set data only: the route stores what a coach chose and reads it back.
 * It proposes no number and computes no score (see athleteContactCaps.ts), and
 * it blocks nothing -- exceeding a cap warns on the entry screen, coach
 * decides (Jason, 2026-10-04: "Warn only").
 *
 * Authorization lives in the module (membership role here + the athlete
 * chokepoint); requireRole is the cheap first refusal for roles that can
 * never pass it.
 */

const MAX_ROSTER_IDS = 1000;

function actorOf(principal: ActorIdentity): ActorIdentity {
  return {
    accountId: principal.accountId,
    role: principal.role,
    organizationId: principal.organizationId,
    athleteId: principal.athleteId,
  };
}

/** set_by_name is null when nobody can be named (never the floor phrase "A coach" or "Your coach"): the screen says "a coach" (App Overwatch 2026-12-20). */
async function withNames(organizationId: string, rows: AthleteContactCapRow[]) {
  const names = new Map<string, string | null>();
  for (const id of new Set(rows.map((row) => row.set_by_account_id))) {
    names.set(id, await getCoachDisplayNameOrNull(organizationId, id));
  }
  return rows.map((row) => ({ ...withoutWriterAccountIds(row), set_by_name: names.get(row.set_by_account_id) ?? null }));
}

function stageOrNull(value: unknown): ContactStage | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !(CONTACT_STAGES as readonly string[]).includes(value)) {
    throw new ValidationError(`highest_allowed_stage must be one of: ${CONTACT_STAGES.join(', ')}, or empty`);
  }
  return value as ContactStage;
}

function sessionsOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ValidationError('max_hard_open_sessions_per_7_days must be a whole number, or empty');
  }
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...CONTACT_CAP_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() ?? '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');

    // One read: the cap in force IS the newest history row, so the two can
    // never disagree because a write landed between two queries.
    const history = await listContactCapHistory(actorOf(principal), athleteId);
    const named = await withNames(principal.organizationId, history);
    const current = named[0] ?? null;

    return NextResponse.json(
      {
        ok: true,
        cap: isCapSet(history[0] ?? null) ? current : null,
        history: named,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...CONTACT_CAP_ROLES]);

    const parsed: unknown = await request.json().catch(() => null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ValidationError('Request body must be a JSON object');
    }
    const body = parsed as Record<string, unknown>;

    if ('action' in body) {
      if (body.action !== 'accessible_athletes') {
        throw new ValidationError('action must be accessible_athletes, or omitted to set a cap');
      }
      const ids = body.athlete_ids;
      if (!Array.isArray(ids) || ids.length > MAX_ROSTER_IDS || !ids.every((id) => typeof id === 'string')) {
        throw new ValidationError(`athlete_ids must be a list of at most ${MAX_ROSTER_IDS} ids`);
      }
      const accessible = await contactCapAccessibleAthleteIds(actorOf(principal), ids as string[]);
      return NextResponse.json(
        { ok: true, athlete_ids: [...accessible] },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const athleteId = typeof body.athlete_id === 'string' ? body.athlete_id.trim() : '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');
    for (const key of ['highest_allowed_stage', 'max_hard_open_sessions_per_7_days']) {
      if (!(key in body)) {
        throw new ValidationError(`${key} is required (send null to leave it empty)`);
      }
    }
    if (body.note !== undefined && typeof body.note !== 'string') {
      throw new ValidationError('note must be text');
    }

    const row = await setContactCap({
      actor: actorOf(principal),
      athleteId,
      highestAllowedStage: stageOrNull(body.highest_allowed_stage),
      maxHardOpenSessionsPer7Days: sessionsOrNull(body.max_hard_open_sessions_per_7_days),
      note: typeof body.note === 'string' ? body.note : '',
    });

    const [named] = await withNames(principal.organizationId, [row]);
    return NextResponse.json({ ok: true, cap: isCapSet(row) ? named : null, written: named });
  } catch (error) {
    return jsonError(error);
  }
}
