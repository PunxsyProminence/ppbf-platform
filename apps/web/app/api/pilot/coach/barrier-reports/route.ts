import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { describeHandledMarks, markBarrierReportHandled } from '@/src/server/pilot/barrierReportHandledMarks';
import { ValidationError } from '@/src/server/pilot/errors';
import { listAthletesWithBarrierReports, listBarrierReports } from '@/src/server/pilot/intake';
import { jsonError, parseSafeLimit, requirePrincipal } from '@/src/server/pilot/http';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';

/**
 * Every barrier report the caller is authorized to see, named -- the read
 * side of ParentHub's "Sent to your child's coach", which was a write-only
 * promise until this route existed.
 *
 * Same authorization shape as /api/pilot/coach/pain-reports: a guardian's
 * report that something at home is in the way of a minor's training is
 * family-sensitive information, so the role gate is the decision-loop set
 * and the athlete list is resolved first and filtered per athlete -- an
 * unauthorized coach receives no field of any kind about a report and
 * cannot learn it exists.
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);

    const limit = parseSafeLimit(request.nextUrl.searchParams.get('limit'), 25, 50);
    if (limit === null) {
      return NextResponse.json({ ok: false, error: 'limit is invalid.' }, { status: 400 });
    }

    const candidates = await listAthletesWithBarrierReports(principal.organizationId);

    const decisions = await Promise.allSettled(
      candidates.map((athleteId) => assertActorCanAccessAthlete(principal, athleteId)),
    );

    const authorized: string[] = [];
    for (const [index, decision] of decisions.entries()) {
      if (decision.status === 'fulfilled') {
        authorized.push(candidates[index]);
        continue;
      }

      // Only a refusal filters an athlete out. Anything else -- the database
      // failing part-way through the check -- has to surface as a failed
      // read, because a silently shortened list of families asking for help
      // is indistinguishable from no families asking for help.
      const reason: unknown = decision.reason;
      if (!(reason instanceof Error) || !reason.message.startsWith('Forbidden')) {
        throw reason;
      }
    }

    const page = await listBarrierReports(principal.organizationId, authorized, limit);
    // COACHNEED-1 PR c: each report's current "handled" mark, named; the marker's account id
    // stops here (staff name only, OD-2026-10-06-025).
    const handled = await describeHandledMarks(principal.organizationId, page.reports.map((report) => (
      report.handled_at && report.handled_by_role
        ? { handled_at: report.handled_at, handled_by_account_id: report.handled_by_account_id, handled_by_role: report.handled_by_role }
        : null
    )));
    const barrierReports = page.reports.map((report, index) => ({
      note_id: report.note_id,
      athlete_id: report.athlete_id,
      athlete_name: report.athlete_name,
      reporter_role: report.reporter_role,
      note_type: report.note_type,
      note_text: report.note_text,
      created_at: report.created_at,
      athlete_is_adult: report.athlete_is_adult,
      handled: handled[index],
    }));

    return NextResponse.json(
      {
        ok: true,
        truncated: page.truncated,
        barrierReports,
      },
      { headers: { 'cache-control': 'private, no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

/**
 * COACHNEED-1 PR c (23B-F5): mark one family barrier report handled (`handled: true`) or take the
 * mark back (`false`). OVERWATCH: GO on #2677 approved this permission line: the GET's readers
 * (DECISION_LOOP_ROLES, then assertActorCanAccessAthlete for the report's athlete, in
 * barrierReportHandledMarks.ts), and inside the write an active staff membership in this gym. No
 * family or athlete role reaches it. A note id that is not a barrier report of this gym answers 404.
 * The answer is one outcome word: marked, already_handled, taken_back or not_handled.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);
    if (request.nextUrl.searchParams.size > 0) {
      throw new ValidationError('Unsupported query: send note_id and handled in the body only');
    }
    const parsed: unknown = await request.json().catch(() => null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ValidationError('Request body must be a JSON object with note_id and handled');
    }
    const body = parsed as Record<string, unknown>;
    const fields = Object.keys(body).sort();
    if (fields.length !== 2 || fields[0] !== 'handled' || fields[1] !== 'note_id') {
      throw new ValidationError('Unsupported fields: send note_id and handled only');
    }
    const noteId = typeof body.note_id === 'string' ? body.note_id.trim() : '';
    if (!noteId) throw new ValidationError('Missing note_id');
    if (typeof body.handled !== 'boolean') throw new ValidationError('handled must be true or false');

    const outcome = await markBarrierReportHandled(principal, noteId, body.handled);
    return NextResponse.json({ ok: true, outcome }, { headers: { 'cache-control': 'private, no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
