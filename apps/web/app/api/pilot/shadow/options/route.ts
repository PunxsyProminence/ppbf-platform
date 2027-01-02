import { NextResponse, type NextRequest } from 'next/server';

import { NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { WHERE_LIMIT_IS_SET } from '@/src/server/pilot/improvementLimits';
import { readOpenChoices } from '@/src/server/pilot/improvementOpenChoices';
import { askForOptions, type OptionsAnswer, optionsRequestOf, readOptions } from '@/src/server/pilot/improvementOptionsAnswer';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';

/*
  /api/pilot/shadow/options -- "Show options" (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2; improvementDrafts.ts makes and
  keeps the list, improvementOptionsAnswer.ts adds what is read now).

    POST                 asks for a list for one athlete and keeps it. It writes, so it is not a read. Its body is
                         optionsRequestOf's. The same request key gets the same list.
    GET ?draftId=<id>    one list again.
    GET ?athleteId=<id>  what was chosen for one athlete and not given out yet, and what was given out and not started
                         (improvementOpenChoices.ts).

  WHO: the SHADOW decision roles, and then whoever reaches the athlete. The gym and the person are the session's, and the
  day is the server's. An athlete this person does not reach, one who is not there and a list that is not there: one answer.

  A STOP IS AN ANSWER, not an error: a minor's limit is not set, or a limit could not be read. It comes with what is
  missing and where each is set, with no option, and nothing is kept. So it is for a list opened again too.
*/

const REQUIRED_TABLES = ['improvement_drafts'];
const GIVEN_OUT_TABLES = [...REQUIRED_TABLES, 'improvement_issues'];

/** Never cached, refusals included: a possibly minor athlete's record on a shared tablet. */
function uncached(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

/**
 * Its own fields by name: one added beside them in the functions' answers is not sent by itself. With whose sign-in read it,
 * as progression/gap-outcomes gives: a choice made from this list is saved as theirs, or refused (queuedSaveAccount.ts).
 */
function answerOf(answer: OptionsAnswer, readBy: string): NextResponse {
  if (answer.kind === 'stopped') {
    const where = (limits: typeof answer.stop.missing) => limits.map((limit) => ({ limit, whereSet: WHERE_LIMIT_IS_SET[limit] }));
    return NextResponse.json({ ok: true, listed: false, read_by_account_id: readBy, reason: answer.stop.reason, missing: where(answer.stop.missing), unreadable: where(answer.stop.unreadable) });
  }
  const { draft, created, athleteIsMinor, limits, changed, askFor, drills, gymStopRules, spars, hold, restriction } = answer;
  const { draftId, athleteId, createdAt, askedOn, target, gapId, harderThan, ordering, list, names } = draft;
  const named = (options: unknown) => (options as Array<{ key: string }>).map((option) => ({ ...option, name: names[option.key], spars: spars[option.key] }));
  return NextResponse.json({
    ok: true, listed: true, read_by_account_id: readBy, created, draftId, athleteId, createdAt, askedOn, target, gapId, harderThan, ordering,
    athleteIsMinor, askFor, notes: list.notes, options: named(list.options), pastALimit: named(list.pastALimit),
    limits, changed, drills, gymStopRules, hold, restriction,
  });
}

const refusalOf = (error: unknown) => uncached(error instanceof NotFoundError && error.code === 'IMPROVEMENT_DRAFT_NOT_FOUND' ? hiddenNotFound() : jsonError(error));

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);
    const asked = optionsRequestOf(await request.json().catch(() => null));
    await assertShadowRuntimeReadiness({ requiredTables: REQUIRED_TABLES });
    return uncached(answerOf(await askForOptions(principal, asked), principal.accountId));
  } catch (error) {
    return refusalOf(error);
  }
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);
    const draftId = request.nextUrl.searchParams.get('draftId');
    const athleteId = request.nextUrl.searchParams.get('athleteId');
    if (draftId && !athleteId) {
      await assertShadowRuntimeReadiness({ requiredTables: REQUIRED_TABLES });
      return uncached(answerOf(await readOptions(principal, draftId), principal.accountId));
    }
    if (!athleteId || draftId) throw new ValidationError('Send draftId or athleteId, one of the two.');
    await assertShadowRuntimeReadiness({ requiredTables: GIVEN_OUT_TABLES });
    return uncached(NextResponse.json({ ok: true, read_by_account_id: principal.accountId, ...await readOpenChoices(principal, athleteId) }));
  } catch (error) {
    return refusalOf(error);
  }
}
