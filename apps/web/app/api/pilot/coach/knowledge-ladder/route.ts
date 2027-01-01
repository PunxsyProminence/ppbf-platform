import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listBehaviourKeys } from '@/src/server/pilot/behaviourObservations';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  isKnowledgeLadderWriterEnabled,
  lastClosedReviewPoint,
  writePatternSnapshots,
} from '@/src/server/pilot/knowledgeLadderWriter';

export const runtime = 'nodejs';

// SHADOW build item 14: a staff member saves one athlete's behaviour pattern standings at the review point (the end of the last
// gym day that has ended, OD-2026-11-21-004 LL-Q2 A) into the knowledge ladder (knowledgeLadderWriter.ts). One behaviour, or
// every behaviour of this gym; each in its own transaction.
//
// OFF BY DEFAULT: while PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER is not exactly 'true' every caller gets the same plain 404, once the
// session is known and before anything else is read.
//
// STAFF ONLY, THIS GYM ONLY (#2967 release gate 2): coach and organization admin (admin is the older name for it), never a
// parent, an athlete or the platform owner; the same athlete check as GET behaviour-patterns, and an athlete the caller may not
// reach answers exactly as one that does not exist. The gym is the session's, never the request's.
//
// The answer says only what was done per behaviour (written, unchanged, no readings, a later review point already saved) and never
// carries a ladder row: reading the ladder is item 16's, under its FIELD_TIERS entry.

const LADDER_WRITE_ROLES = ['coach', 'organization_admin', 'admin'] as const;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    if (!isKnowledgeLadderWriterEnabled()) return hiddenNotFound();
    requireRole(principal, [...LADDER_WRITE_ROLES]);
    // A body of null, a number or a list is not a request: read as empty, refused below.
    const parsed: unknown = await request.json().catch(() => null);
    const body = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
    const athleteId = text(body.athleteId);
    const behaviourKey = text(body.behaviourKey);
    if (!athleteId || athleteId.length > 300 || (body.behaviourKey !== undefined && (!behaviourKey || behaviourKey.length > 300))) {
      return NextResponse.json({ ok: false, error: 'athleteId is required; behaviourKey, when given, is one behaviour key.' }, { status: 400 });
    }
    try {
      await assertActorCanAccessAthlete(principal, athleteId);
    } catch {
      return hiddenNotFound();
    }

    const keys = (await listBehaviourKeys(principal.organizationId)).map((key) => key.behaviour_key);
    if (behaviourKey !== undefined && !keys.includes(behaviourKey)) {
      return NextResponse.json({ ok: false, error: "behaviourKey is not one of this gym's behaviours." }, { status: 400 });
    }
    const point = lastClosedReviewPoint(new Date());
    if (!point) throw new Error('KNOWLEDGE_LADDER_NO_REVIEW_POINT');
    const result = await writePatternSnapshots({
      organizationId: principal.organizationId,
      athleteId,
      behaviourKeys: behaviourKey !== undefined ? [behaviourKey] : keys,
      asOf: point.asOf,
    });
    return NextResponse.json({
      ok: true,
      reviewDate: point.reviewDate,
      asOf: point.asOf,
      notEvaluated: result.notEvaluated,
      writes: result.writes.map((write) => ({ behaviourKey: write.behaviourKey, outcome: write.outcome, superseded: write.superseded })),
    });
  } catch (error) {
    return jsonError(error);
  }
}
