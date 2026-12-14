import { NextResponse, type NextRequest } from 'next/server';

import { queryOne } from '@/src/server/pilot/db';
import { getSessionsByAthlete } from '@/src/server/pilot/entities';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { isFamilyRecordCaller, toFamilySession } from '@/src/server/pilot/familyRecordView';
import { jsonError, parseSafeLimit, requirePrincipal } from '@/src/server/pilot/http';
import { sweepInactiveSessionsOnRead } from '@/src/server/pilot/sessionAutoClose';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach', 'athlete']);

    const athleteId = request.nextUrl.searchParams.get('athlete_id');
    if (!athleteId) throw new Error('Missing athlete_id');

    // See goals/list/route.ts: one caller, no completeness-dependent
    // consumer, so a real default cap applies rather than opt-in-only.
    const limit = parseSafeLimit(request.nextUrl.searchParams.get('limit'), 200, 500);
    if (limit === null) {
      return NextResponse.json({ error: 'Invalid limit parameter' }, { status: 400 });
    }

    await assertActorCanAccessAthlete(principal, athleteId);
    // Lazy auto-close (OD-2026-10-06-024 Q4): before anyone reads this
    // organization's sessions, close the ones nobody checked out of that
    // have had no saved activity for 20 minutes, so the list never shows a
    // stale open row as current. Org-wide, not just this athlete, because the
    // rule is about the record being right, not about who is looking. It
    // never throws; a failed sweep is logged and the list still answers.
    await sweepInactiveSessionsOnRead(principal.organizationId);
    const sessions = await getSessionsByAthlete(principal.organizationId, athleteId, { limit });
    const items = isFamilyRecordCaller(principal.role) ? sessions.map(toFamilySession) : sessions;
    // CAPS-1 (19E-F1): the training card counts every session, not the newest
    // rows it is handed. Opt in with summary=1; every other caller's body is
    // exactly `{ items }`. Two counts and the earliest date, from the same
    // organization and athlete the access check above passed.
    if (request.nextUrl.searchParams.get('summary') === '1') {
      const totals = await queryOne<{ completed_count: string; total_count: string; first_session_date: string | null }>(
        `select count(*) filter (where completed_flag) as completed_count,
                count(*) as total_count,
                min(date) as first_session_date
           from pilot.sessions
          where organization_id = $1 and athlete_id = $2`,
        [principal.organizationId, athleteId],
      );
      return NextResponse.json({
        items,
        summary: {
          completed_count: Number(totals?.completed_count ?? 0),
          total_count: Number(totals?.total_count ?? 0),
          first_session_date: totals?.first_session_date ?? null,
        },
      });
    }
    // The athlete gets named fields (#1558 item three); staff keep the row.
    return NextResponse.json({ items });
  } catch (error) {
    return jsonError(error);
  }
}
