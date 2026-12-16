import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listSessionLogs, parseSessionLogBody, saveOwnSessionLog } from '@/src/server/pilot/athleteSessionLogs';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The athlete's own after-training log (NUTRI-1 PR 4; docs/current/NUTRI1_PLAN.md section 4.2).
//
// SELF ONLY. The athlete role alone, bound to the athlete id on the athlete's own sign-in. There
// is no athlete_id or organization_id parameter: any such key in the body is ignored. The live-row
// rule comes from assertActorCanAccessAthlete's athlete arm, so a deleted athlete's sign-in that
// outlived the deletion is refused. Every other role stops at requireRole: a coach or organization
// admin reads through /api/pilot/coach/athlete-session-logs; no parent, board or platform path.
//
// GET: the athlete's own logs, newest session first, only those whose session is still theirs.
// POST: saves the log for one of their own sessions (session_id in the body). A session that is not
// theirs, or does not exist, is the same 404. See athleteSessionLogs.ts for what is stored and for
// a session that has moved between athletes.
//
// Nothing derived goes out: the stored values, null where not reported.

// Never cached: a possibly minor athlete's own words, often on a shared tablet.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function ownAthleteId(request: NextRequest) {
  const principal = await requirePrincipal(request);
  requireRole(principal, ['athlete']);
  if (!principal.athleteId) throw new ValidationError('This account is not linked to an athlete record.');
  await assertActorCanAccessAthlete(principal, principal.athleteId);
  return { principal, athleteId: principal.athleteId };
}

export async function GET(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const list = await listSessionLogs(principal.organizationId, athleteId);
    return NextResponse.json({ logs: list.logs, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const parsed = parseSessionLogBody(await request.json().catch(() => null));
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_SESSION_LOG_INVALID');
    const log = await saveOwnSessionLog(principal, athleteId, parsed.sessionId, parsed.values);
    return NextResponse.json({ log }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
