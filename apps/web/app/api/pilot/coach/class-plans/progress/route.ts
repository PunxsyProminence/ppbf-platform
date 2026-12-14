import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { getAthletePlanProgress } from '@/src/server/pilot/athletePlanProgress';
import { markTrackSession, unmarkTrackSession } from '@/src/server/pilot/athleteTrackProgress';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The coach's marks on a started class plan (lane W6-TRK, TRK-5) and where an
// athlete is in each plan they were started on (TRK-6a).
//
// GET    ?athlete_id=[&track_id=]
//        the athlete's started plans: each plan's blocks in order, each block's
//        sessions in order with the coach's mark, the next session (the first
//        with no mark), the last day a mark was made, and the block targets.
//        Facts only (Jason, 2026-11-28): no count, percent or "behind" is
//        returned. Read only.
// POST   { block_id, block_session_id, state, marked_on, issue_id? }
//        marks one session of an athlete's plan block 'done' or 'skipped', or
//        changes the mark it has. marked_on is the day the coach states
//        (YYYY-MM-DD, not after today). issue_id is an optional reference to a
//        workout issued to this athlete, never proof the session was done.
// DELETE { block_id, block_session_id }
//        takes the mark back. Answers ok with removed: false when there was none.
//
// A coach's statement, nothing inferred, no free text (OVERWATCH, PR 2268,
// O-DONE A). The organization is the principal's, always: a client-supplied
// organization_id is never read.
//
// WHO: the same list as the development-blocks route, 'coach',
// 'organization_admin' and 'admin' (owner decision 2026-08-28, "Admin and
// coaches"). The module repeats the membership floor and checks that the
// actor reaches the block's athlete; a block it will not reach is a hidden 404.
const AUTHOR_ROLES = ['coach', 'organization_admin', 'admin'] as const;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ValidationError('The request body must be JSON.', 'TRACK_MARK_INVALID');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('The request body must be a JSON object.', 'TRACK_MARK_INVALID');
  }
  return body as Record<string, unknown>;
}

const NOT_FOUND = { error: 'Block not found in this organization.' };

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...AUTHOR_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) {
      throw new ValidationError('Choose an athlete to see their plans for.', 'TRACK_MARK_INVALID');
    }
    // Optional: only the starts of this plan, whichever version of it each was started on.
    const trackId = request.nextUrl.searchParams.get('track_id')?.trim() || null;
    const progress = await getAthletePlanProgress(principal, athleteId, trackId);
    // Null: the athlete is not in this organization or not one this caller can reach.
    if (!progress) return NextResponse.json({ error: 'Athlete not found in this organization.' }, { status: 404 });
    return NextResponse.json({ ok: true, ...progress }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...AUTHOR_ROLES]);
    const body = await readBody(request);

    const mark = await markTrackSession({
      actor: principal,
      blockId: text(body.block_id),
      blockSessionId: text(body.block_session_id),
      state: text(body.state),
      markedOn: text(body.marked_on),
      issueId: text(body.issue_id) || null,
    });
    if (!mark) return NextResponse.json(NOT_FOUND, { status: 404 });
    return NextResponse.json({ ok: true, mark }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...AUTHOR_ROLES]);
    const body = await readBody(request);

    const result = await unmarkTrackSession({
      actor: principal,
      blockId: text(body.block_id),
      blockSessionId: text(body.block_session_id),
    });
    if (!result) return NextResponse.json(NOT_FOUND, { status: 404 });
    return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
