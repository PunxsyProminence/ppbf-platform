import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { listBehaviourDrafts, makeBehaviourDraft } from '@/src/server/pilot/behaviourDrafts';
import type { ContextRef } from '@/src/server/pilot/behaviourObservations';
import { readUploadBody } from '@/src/server/pilot/contentImport/upload';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Pose drafts (ALGO-POSE-SLICE-4, issue #3005, GO 8143179056; docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4). GET lists the gym's
// drafts; POST makes one from a run file. Staff only: no athlete, parent or public surface. Who may do what, and the four locks,
// are the server functions' (behaviourDrafts.ts): making is the organization admin's alone. Their refusals go out as they are.
// The actor is the session's, never the body's.

const DRAFT_ROLES = ['coach', 'organization_admin', 'admin'] as const;

/** The whole request. A run file of twelve chances is about a fifth of this. */
const MAX_BODY_BYTES = 1024 * 1024;

/** A string of a usable length, or undefined. No control character is in an id, and the database refuses a NUL as a fault. */
const text = (value: unknown): string | undefined => (
  typeof value === 'string' && value !== '' && value.length <= 300 && !/\p{Cc}/u.test(value) ? value : undefined);

/** Exactly one of a library drill, a session block, or a training context. */
function contextFrom(body: Record<string, unknown>): ContextRef | null {
  const given = (['drillId', 'blockId', 'attemptContext'] as const).filter((key) => body[key] !== undefined);
  const value = given.length === 1 ? text(body[given[0]]) : undefined;
  return value ? { [given[0]]: value } as ContextRef : null;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRAFT_ROLES]);
    return NextResponse.json({ ok: true, drafts: await listBehaviourDrafts(principal) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRAFT_ROLES]);
    // A body of null, a number or a list is not a request: read as empty, refused below.
    const parsed = await readUploadBody(request, MAX_BODY_BYTES);
    const body = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
    const { runFile } = body;
    const videoSessionId = text(body.videoSessionId);
    const athleteId = text(body.athleteId);
    const behaviourKey = text(body.behaviourKey);
    const taskConstraint = text(body.taskConstraint);
    const context = contextFrom(body);
    if (typeof runFile !== 'string' || !videoSessionId || !athleteId || !behaviourKey || !taskConstraint || !context) {
      return NextResponse.json({
        ok: false,
        error: 'runFile (its text), videoSessionId, athleteId, behaviourKey, taskConstraint, and one of drillId, blockId or attemptContext are required.',
      }, { status: 400 });
    }
    const draft = await makeBehaviourDraft({ actor: principal, runFile, videoSessionId, athleteId, behaviourKey, context, taskConstraint });
    return NextResponse.json({ ok: true, draft }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
