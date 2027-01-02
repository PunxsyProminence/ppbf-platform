import { NextResponse, type NextRequest } from 'next/server';

import { NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { acceptImprovementOption, type AcceptAnswer, type AcceptOptionRequest } from '@/src/server/pilot/improvementOutcomes';
import { refuseSaveMadeByAnotherAccount, SAVE_MADE_BY_FIELD } from '@/src/server/pilot/queuedSaveAccount';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';

/*
  POST /api/pilot/shadow/options/accept -- a coach takes one option of a list, once
  (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Accept"; what is stored, and when it is not, is improvementOutcomes.ts).

  WHO: the SHADOW decision roles, and then whoever may read that list. The gym and the person are the session's. The body
  names the account the save was made on only so that a resend under the next person's sign-in is refused
  (queuedSaveAccount.ts); it never says who decided. Every other field is refused by the function.

  NOTHING SAVED, LOOK FIRST is a 409 with a code: a limit changed, this option passes one, or there is one only the coach
  can answer for. A limit that changed comes back as its name and its new row; what it now says comes only with a contact
  limit this option passes, and the stored list keeps what each said when it was made. So a page has to read the
  athlete's limits as they are now and show them before it asks the coach and sends the same request again.
*/

// A decision records the medical status on file with it, so that table too (as shadow/decisions does).
const REQUIRED_TABLES = ['improvement_drafts', 'shadow_recommendations', 'shadow_decisions', 'shadow_audit_entries', 'shadow_medical_administrative_status'];

/** Never cached, refusals included: a possibly minor athlete's record on a shared tablet. */
function uncached(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

/** Its own fields by name: one added beside them in the function's answer is not sent by itself. */
function answerOf(answer: AcceptAnswer): NextResponse {
  if (answer.kind === 'stopped') {
    return NextResponse.json({
      error: 'Nothing was saved. The limits for this athlete are not all set, or could not be checked.',
      code: 'IMPROVEMENT_LIMITS_STOP',
      reason: answer.stop.reason, missing: answer.stop.missing, unreadable: answer.stop.unreadable,
    }, { status: 409 });
  }
  if (answer.kind === 'to_confirm') {
    const { limitRows, changed, pastLimits, toAnswer, noSevenDayNumber } = answer;
    return NextResponse.json({
      error: "Nothing was saved yet. Look at this athlete's limits as they are now before you go on.",
      code: 'IMPROVEMENT_OPTION_TO_CONFIRM',
      limitRows, changed, pastLimits, toAnswer, noSevenDayNumber,
    }, { status: 409 });
  }
  const { created, acceptanceId, draftId, decisionId, reason, acceptedOn, option, standing } = answer;
  // How the gym stands to each drill, as it was accepted: null for a request that had already accepted it.
  return NextResponse.json({ ok: true, created, acceptanceId, draftId, decisionId, reason, acceptedOn, option, standing: standing?.drills ?? null });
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

    await assertShadowRuntimeReadiness({ requiredTables: REQUIRED_TABLES });
    return uncached(answerOf(await acceptImprovementOption(principal, sent as unknown as AcceptOptionRequest)));
  } catch (error) {
    // A list that is not there, and one this person may not read: one answer.
    return uncached(error instanceof NotFoundError && error.code === 'IMPROVEMENT_DRAFT_NOT_FOUND' ? hiddenNotFound() : jsonError(error));
  }
}
