import { NextResponse, type NextRequest } from 'next/server';

import { NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { closeImprovementDraft, type CloseDraftRequest } from '@/src/server/pilot/improvementOutcomes';
import { refuseSaveMadeByAnotherAccount, SAVE_MADE_BY_FIELD } from '@/src/server/pilot/queuedSaveAccount';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';

/*
  POST /api/pilot/shadow/options/close -- a coach ends a list of options without taking one, once
  (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Close without accepting"; improvementOutcomes.ts stores it).

  WHO, the account in the body and the one answer for a list that is not there: as its sibling, accept/route.ts.
*/

/** Never cached, refusals included: a possibly minor athlete's record on a shared tablet. */
function uncached(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('The request body must be a JSON object.');
    // Required here, and checked before the helper, which lets a missing one through.
    const { [SAVE_MADE_BY_FIELD]: madeBy, ...sent } = body;
    if (typeof madeBy !== 'string') throw new ValidationError(`${SAVE_MADE_BY_FIELD} is required.`);
    refuseSaveMadeByAnotherAccount(body, principal);

    await assertShadowRuntimeReadiness({ requiredTables: ['improvement_drafts'] });
    const { created, outcomeId, draftId, closedAs, reason, closedOn } = await closeImprovementDraft(principal, sent as unknown as CloseDraftRequest);
    return uncached(NextResponse.json({ ok: true, created, outcomeId, draftId, closedAs, reason, closedOn }));
  } catch (error) {
    return uncached(error instanceof NotFoundError && error.code === 'IMPROVEMENT_DRAFT_NOT_FOUND' ? hiddenNotFound() : jsonError(error));
  }
}
