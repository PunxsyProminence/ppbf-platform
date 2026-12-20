import { NextResponse, type NextRequest } from 'next/server';

import { type ActorIdentity, requireRole } from '@/src/server/pilot/access';
import { getCoachDisplayNameOrNull } from '@/src/server/pilot/achievements';
import { type WriterAccountIdKey, withoutWriterAccountIds } from '@/src/server/pilot/withoutWriterAccountIds';
import {
  DOSE_PERS,
  DOSE_UNITS,
  type DoseRangeRow,
  readDoseRanges,
  setDoseRange,
} from '@/src/server/pilot/athleteDoseRanges';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The dose range a coach sets for one athlete and one Long Road row (NUTRI-2 N2-6b part 3, OD-2026-12-19-001).
 *
 *   GET  ?athlete_id=   the range in force per pick (a pick whose newest row is a clear is not listed) and the recent history. Coach, organization admin, admin.
 *   POST { athlete_id, long_road_pick, range_low, range_high, unit, per, reason }
 *                       records a range; all four of range_low, range_high, unit and per null clears it. Every field must be PRESENT (null for none), so a
 *                       partial or stale client can never clear a range by accident; a reason is required either way. A COACH only.
 *
 * Coach-set data only: the route stores what a coach chose and reads it back. It does not cap the range, compare it with the Long Road number or check any dose
 * (that is the dose module's, N2-7, and what a dose outside a range does waits on the owner's answer to Question 1). The athlete id in a POST names the athlete
 * being written about; the actor always comes from the session. Authorization lives in the module (membership role, the athlete chokepoint, and coach only to
 * set); requireRole is the cheap first refusal for roles that can never pass it.
 */

const READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;

function actorOf(principal: ActorIdentity): ActorIdentity {
  return { accountId: principal.accountId, role: principal.role, organizationId: principal.organizationId, athleteId: principal.athleteId };
}

/** set_by_name is null when nobody can be named (never the floor phrase "Your coach"): the screen says "a coach" (App Overwatch 2026-12-20). */
type Named = Omit<DoseRangeRow, WriterAccountIdKey> & { set_by_name: string | null };

async function withNames(organizationId: string, rows: DoseRangeRow[]): Promise<Named[]> {
  const names = new Map<string, string | null>();
  for (const id of new Set(rows.map((row) => row.set_by_account_id))) names.set(id, await getCoachDisplayNameOrNull(organizationId, id));
  return rows.map((row) => ({ ...withoutWriterAccountIds(row), set_by_name: names.get(row.set_by_account_id) ?? null }));
}

function present(body: Record<string, unknown>, field: string): unknown {
  if (!(field in body)) throw new ValidationError(`${field} is required (send null for none)`);
  return body[field];
}
function numberOrNull(body: Record<string, unknown>, field: string): number | null {
  const value = present(body, field);
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) throw new ValidationError(`${field} must be a number, or null`);
  return value;
}
function textOrNull(body: Record<string, unknown>, field: string): string | null {
  const value = present(body, field);
  if (value !== null && typeof value !== 'string') throw new ValidationError(`${field} must be text, or null`);
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...READ_ROLES]);
    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() ?? '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');
    const reading = await readDoseRanges(actorOf(principal), athleteId);
    const history = await withNames(principal.organizationId, reading.history);
    const byId = new Map(history.map((row) => [row.range_id, row]));
    const ranges = await Promise.all(reading.ranges.map(async (row) => byId.get(row.range_id) ?? (await withNames(principal.organizationId, [row]))[0]));
    return NextResponse.json(
      { ok: true, units: DOSE_UNITS, pers: DOSE_PERS, ranges, history },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...READ_ROLES]);

    const parsed: unknown = await request.json().catch(() => null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ValidationError('Request body must be a JSON object');
    const body = parsed as Record<string, unknown>;

    const athleteId = typeof body.athlete_id === 'string' ? body.athlete_id.trim() : '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');
    if (typeof body.long_road_pick !== 'string') throw new ValidationError('long_road_pick is required');
    if (typeof body.reason !== 'string') throw new ValidationError('reason is required');
    const unit = textOrNull(body, 'unit');
    const per = textOrNull(body, 'per');
    const row = await setDoseRange({
      actor: actorOf(principal),
      athleteId,
      longRoadPick: body.long_road_pick,
      rangeLow: numberOrNull(body, 'range_low'),
      rangeHigh: numberOrNull(body, 'range_high'),
      unit: unit as (typeof DOSE_UNITS)[number] | null,
      per: per as (typeof DOSE_PERS)[number] | null,
      reason: body.reason,
    });
    const [named] = await withNames(principal.organizationId, [row]);
    return NextResponse.json({ ok: true, range: row.range_low === null ? null : named, written: named });
  } catch (error) {
    return jsonError(error);
  }
}
