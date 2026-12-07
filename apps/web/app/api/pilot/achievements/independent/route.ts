import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  INDEPENDENT_EXECUTION_WRITER_ROLES,
  listIndependentExecutions,
  markIndependentExecution,
  withdrawIndependentExecution,
} from '@/src/server/pilot/independentExecutions';
import { roleEquals } from '@/src/server/pilot/roleAlias';

export const runtime = 'nodejs';

/**
 * INDEPENDENT EXECUTION MARKS (lane SKILL-1, PR SKILL-1b, CAP-F-013; plan
 * docs/current/SKILL1_PLAN.md sections 3, 4 and 8).
 *
 * A coach of the gym marks the day an athlete first performed one of the
 * gym's drills on their own, without the coach's cue or help, with what it
 * rests on. The coach decides: nothing here computes, suggests or awards one.
 *
 * WHO. GET is the milestone route's reader set (milestones/route.ts), behind
 * the same assertActorCanAccessAthlete: a coach or admin of the gym, the
 * athlete for their own record, a parent through a live guardian link. POST is
 * the milestone route's staff writers without the athlete -- an athlete or a
 * parent is refused (403). Nobody is admitted here who cannot already open
 * this athlete's record.
 *
 * WHAT. Staff read the ids a coach acts on. The athlete and a parent read the
 * family shape: drill, day, how it was seen, the note and who marked it -- no
 * account, mark, session or attempt id (OD-2026-10-06-025).
 *
 * A mark made in error is withdrawn, never deleted (Q3 B): POST with
 * `withdraw: true`, the mark id and a short reason. The module and the table's
 * guard do the rest; every refusal there is a typed 400 / 403 / 404 / 409.
 */

const READER_ROLES = ['coach', 'organization_admin', 'admin', 'athlete', 'parent'] as const;

/** Staff of the gym read the ids; everyone else admitted reads the family shape. */
function audienceFor(role: Parameters<typeof roleEquals>[0]): 'staff' | 'family' {
  return INDEPENDENT_EXECUTION_WRITER_ROLES.some((writer) => roleEquals(role, writer)) ? 'staff' : 'family';
}

function athleteIdFrom(value: unknown): string {
  const athleteId = typeof value === 'string' ? value.trim() : '';
  if (!athleteId) throw new ValidationError('Missing athlete_id.');
  return athleteId;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...READER_ROLES]);
    const athleteId = athleteIdFrom(request.nextUrl.searchParams.get('athlete_id'));
    await assertActorCanAccessAthlete(principal, athleteId);

    const audience = audienceFor(principal.role);
    const items = audience === 'staff'
      ? await listIndependentExecutions(principal.organizationId, athleteId, 'staff')
      : await listIndependentExecutions(principal.organizationId, athleteId, 'family');
    return NextResponse.json({ ok: true, items });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...INDEPENDENT_EXECUTION_WRITER_ROLES]);
    const raw: unknown = await request.json().catch(() => null);
    const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const athleteId = athleteIdFrom(body.athlete_id);
    await assertActorCanAccessAthlete(principal, athleteId);

    // Who writes comes from the session, never from the body.
    const writer = { organizationId: principal.organizationId, accountId: principal.accountId, role: principal.role };

    if (body.withdraw === true) {
      await withdrawIndependentExecution(writer, { athleteId, markId: body.mark_id, reason: body.reason });
      return NextResponse.json({ ok: true, withdrawn: true });
    }

    const mark = await markIndependentExecution(writer, {
      athleteId,
      drillId: body.drill_id,
      performedOn: body.performed_on,
      evidenceKind: body.evidence_kind,
      sessionId: body.session_id,
      attemptId: body.attempt_id,
      note: body.note,
    });
    return NextResponse.json({ ok: true, mark }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
