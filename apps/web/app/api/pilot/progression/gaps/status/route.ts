import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { getProgressionGapById, moveProgressionGap, type GapMoveAction } from '@/src/server/pilot/progression';

export const runtime = 'nodejs';

/*
  POST /api/pilot/progression/gaps/status -- TRAIN-3 PR b (22C-F8).

  Staff move a training gap on: defer it, mark it done, or reopen a deferred
  one. One action per request, not a status PATCH (same shape as
  assignments/cancel). The transition rules and the audit row live in
  moveProgressionGap (progression.ts); this route decides who may ask.

  WHO: the same pair gaps POST and assignment cancel use -- requireRole plus
  assertActorCanAccessAthlete. The organization is the session's, never the
  body's. A gap in another gym, under another athlete, or one the caller
  cannot reach answers the same hidden not-found.
*/

const ACTIONS: readonly GapMoveAction[] = ['defer', 'complete', 'reopen'];

function requiredId(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const body = (await request.json().catch(() => null)) as {
      gap_id?: unknown;
      athlete_id?: unknown;
      action?: unknown;
    } | null;
    if (!body || typeof body !== 'object') {
      throw new Error('Request body must be a JSON object');
    }
    const gapId = requiredId(body.gap_id);
    const athleteId = requiredId(body.athlete_id);
    if (!gapId || !athleteId) {
      throw new Error('Missing gap_id or athlete_id');
    }
    if (typeof body.action !== 'string' || !ACTIONS.includes(body.action as GapMoveAction)) {
      throw new ValidationError('action must be defer, complete or reopen.');
    }
    const action = body.action as GapMoveAction;

    const gap = await getProgressionGapById(principal.organizationId, gapId);
    if (!gap || gap.athlete_id !== athleteId) {
      return hiddenNotFound();
    }
    try {
      await assertActorCanAccessAthlete(principal, gap.athlete_id);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Forbidden')) {
        return hiddenNotFound();
      }
      throw error;
    }

    const moved = await moveProgressionGap({
      organizationId: principal.organizationId,
      gapId,
      athleteId: gap.athlete_id,
      action,
      actorAccountId: principal.accountId,
      actorRole: principal.role,
    });
    if (!moved) {
      return hiddenNotFound();
    }
    return NextResponse.json({ gap: moved });
  } catch (error) {
    return jsonError(error);
  }
}
