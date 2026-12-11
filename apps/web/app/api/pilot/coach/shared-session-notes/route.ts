import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { jsonError, parseSafeLimit, requirePrincipal } from '@/src/server/pilot/http';
import { listAthletesWithSessionToday, listTodaySharedSessionNotes } from '@/src/server/pilot/sessionNotes';

export const runtime = 'nodejs';

// COACHNEED-1 (23B-F4): the session notes athletes shared with their coach
// today, for the coach home's needs-you list. Before this, a shared note was
// found only by opening that athlete (/api/pilot/coach/athlete-session-note).
//
// THE SAME READERS AS THAT ROUTE, asked per athlete (OVERWATCH: GO on #2602):
// the same three staff roles, then assertActorCanAccessAthlete for every
// athlete with a session today. Since issue #1480 that is every coach of the
// athlete's own gym, or an organization admin, for a live athlete (access.ts,
// assertCoachReachesAthlete), as for the pain and barrier feeds on the same
// strip. A refusal leaves that athlete out, and nothing about them is read.
// Any other failure fails the whole read: a shortened list would read as
// "nobody shared anything".
// The organization is always the session's own; there is no parameter for it.
//
// No email: no alert kind covers a session note, and a new one waits for the
// owner's alert-event list (OD-2026-11-20-001).

const SESSION_NOTE_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SESSION_NOTE_READ_ROLES]);

    const limit = parseSafeLimit(request.nextUrl.searchParams.get('limit'), 25, 50);
    if (limit === null) {
      return NextResponse.json({ ok: false, error: 'limit is invalid.' }, { status: 400 });
    }

    // One instant for both reads, so a request across gym midnight asks both about the same day.
    const now = new Date();
    const candidates = await listAthletesWithSessionToday(principal.organizationId, now);
    const decisions = await Promise.allSettled(
      candidates.map((athleteId) => assertActorCanAccessAthlete(principal, athleteId)),
    );

    const allowed: string[] = [];
    for (const [index, decision] of decisions.entries()) {
      if (decision.status === 'fulfilled') {
        allowed.push(candidates[index]);
        continue;
      }
      const reason: unknown = decision.reason;
      if (!(reason instanceof Error) || !reason.message.startsWith('Forbidden')) {
        throw reason;
      }
    }

    const page = await listTodaySharedSessionNotes(principal.organizationId, allowed, limit, now);
    return NextResponse.json(
      { ok: true, truncated: page.truncated, sharedNotes: page.notes },
      { headers: { 'cache-control': 'private, no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}
