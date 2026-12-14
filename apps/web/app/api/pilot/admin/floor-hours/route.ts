import { NextResponse, type NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import {
  getFloorHoursAdmin,
  listActivityAdjustments,
  listPersonActivities,
  recordActivityAdjustment,
} from '@/src/server/pilot/floorHours';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

const ADMIN_ROLES = ['organization_admin', 'admin'] as const;

/** A real calendar day, not only the right shape: 2026-02-31 is refused here, not by the database. */
function isRealDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * "Show older" for a person's sessions: both values of the last row already
 * read, or neither. A cursor is a position in the list's order, not an offset.
 */
function readCursor(searchParams: URLSearchParams): { occurred_on: string; activity_id: string } | null {
  const occurredOn = searchParams.get('before_occurred_on');
  const activityId = searchParams.get('before_activity_id');
  if (occurredOn === null && activityId === null) return null;
  if (!occurredOn || !activityId || !activityId.trim()) {
    throw new ValidationError('before_occurred_on and before_activity_id go together');
  }
  if (!isRealDay(occurredOn)) {
    throw new ValidationError('before_occurred_on must be a real date, YYYY-MM-DD');
  }
  return { occurred_on: occurredOn, activity_id: activityId };
}

// Per-person detail plus the adjustment trail -- admin-only, unlike the
// sibling public route. GET reads pilot.v_floor_hours_admin; POST appends
// a correction (see floorHours.ts's own header: this route never edits
// or deletes a recorded activity row).
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...ADMIN_ROLES]);

    const { searchParams } = new URL(request.url);
    const personAccountId = searchParams.get('person_account_id') ?? undefined;
    const activityDomain = searchParams.get('activity_domain') ?? undefined;
    const after = readCursor(searchParams);
    if (after && !personAccountId) {
      throw new ValidationError('before_occurred_on needs person_account_id');
    }

    const rows = await getFloorHoursAdmin(principal.organizationId, {
      personAccountId,
      athleteId: searchParams.get('athlete_id') ?? undefined,
      activityDomain,
    });

    /* The rows a correction can actually name, and ONLY when the caller has
       scoped to a person.

       POST below takes an activity_id, and until now every read here returned
       per-person-per-quarter AGGREGATES with no activity identifier in them --
       so the append-only correction ledger had no way to be driven from any
       screen. This is that read.

       `null` rather than `[]` when unscoped, deliberately: "you did not ask
       for a person's detail" and "that person has no activities" are
       different answers, and a console that rendered the first as the second
       would show an empty ledger for a whole gym and look like a finished
       page. */
    const activities = personAccountId
      ? await listPersonActivities(principal.organizationId, personAccountId, { activityDomain }, after)
      : null;

    /* The corrections already filed against one activity. Asked for by
       activity id because that is what an operator is looking at when they
       want to know whether somebody already fixed this -- and filing a second
       correction for a mistake a colleague corrected an hour ago is the
       obvious way an append-only ledger goes wrong. */
    const activityId = searchParams.get('activity_id');
    const adjustments = activityId
      ? await listActivityAdjustments(principal.organizationId, activityId)
      : null;

    return NextResponse.json({ floor_hours: rows, activities, adjustments }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...ADMIN_ROLES]);

    const body = (await request.json()) as {
      activity_id?: string;
      person_account_id?: string;
      delta_minutes?: number;
      reason?: string;
    };

    if (!body.activity_id || typeof body.delta_minutes !== 'number' || !body.reason?.trim()) {
      throw new Error('Missing activity_id, delta_minutes, or reason');
    }

    const adjustment = await recordActivityAdjustment({
      organizationId: principal.organizationId,
      activityId: body.activity_id,
      // Optional: when the screen names the person, a session that is not
      // theirs is refused (WRONGREC-1, 9A-F1).
      personAccountId: typeof body.person_account_id === 'string' && body.person_account_id.trim() !== ''
        ? body.person_account_id.trim()
        : null,
      deltaMinutes: body.delta_minutes,
      reason: body.reason.trim(),
      adjustedByAccountId: principal.accountId,
      adjustedByRole: principal.role,
    });

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'activity_log_adjustment',
      entity_id: adjustment.adjustment_id,
      details: { activity_id: adjustment.activity_id, delta_minutes: adjustment.delta_minutes },
    });

    return NextResponse.json({ adjustment }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
