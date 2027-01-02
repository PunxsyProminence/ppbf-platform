import { NextResponse, type NextRequest } from 'next/server';

import { notesForAssignedWork } from '@/src/server/pilot/appNotes';
import { NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { issueImprovementOption, type IssueAnswer, type IssueOptionRequest } from '@/src/server/pilot/improvementIssue';
import { refuseSaveMadeByAnotherAccount, SAVE_MADE_BY_FIELD } from '@/src/server/pilot/queuedSaveAccount';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';
import { readStaffHoldWarning } from '@/src/server/pilot/trainingHolds';

export const runtime = 'nodejs';

/*
  POST /api/pilot/shadow/options/issue -- a coach gives an accepted option out to its athlete, once
  (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Issue"; what is checked and stored is improvementIssue.ts).

  WHO, and the account the save was made on: as .../accept. Every other field is refused by the function.

  NOTHING GIVEN OUT, LOOK FIRST is a 409 with a code: a limit changed since the option was accepted, the option passes one
  only now, or there is one only the coach can answer for. As with .../accept, a limit that changed is its name and its new
  row, so a page shows the athlete's limits as they are now before it sends the same request again.

  THE NOTES are those of today's own assign (progression/assignments, workout-templates/issue): a training hold, a medical
  restriction on file, and the athlete's app notes for work at a sparring level, here the drill's or its level's, or that of
  any step. They inform and refuse nothing. A
  repeat says the first two again, because its first answer may never have arrived; of the third it says that it could not
  be checked, as a repeat of a workout does there.

  A WORKOUT may have brought drills into the gym's own, or up to a newer version: the answer names them, and the drills in it
  that no coach of this gym has floor-tested (OD-2026-10-11-005, ruling 1), each list as workout-templates/issue has it.
*/

const REQUIRED_TABLES = ['improvement_drafts', 'improvement_issues'];

/** Never cached, refusals included: a possibly minor athlete's record on a shared tablet. */
function uncached(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

type Issued = Extract<IssueAnswer, { kind: 'issued' }>;

/** Nothing given out by this request. */
function notIssued(answer: Exclude<IssueAnswer, Issued>): NextResponse {
  if (answer.kind === 'stopped') {
    return NextResponse.json({
      error: 'Nothing was given out. The limits for this athlete are not all set, or could not be checked.',
      code: 'IMPROVEMENT_LIMITS_STOP',
      reason: answer.stop.reason, missing: answer.stop.missing, unreadable: answer.stop.unreadable,
    }, { status: 409 });
  }
  const { limitRows, changed, pastLimits, toAnswer, noSevenDayNumber } = answer;
  return NextResponse.json({
    error: "Nothing was given out yet. Look at this athlete's limits as they are now before you go on.",
    code: 'IMPROVEMENT_ISSUE_TO_CONFIRM',
    limitRows, changed, pastLimits, toAnswer, noSevenDayNumber,
  }, { status: 409 });
}

async function issued(who: { organizationId: string; accountId: string; role: string }, answer: Issued): Promise<NextResponse> {
  const { created, acceptanceId, athleteId, work, broughtIn, atSparringLevel, restrictionNote } = answer;
  const said = work.kind === 'drill' ? { assignmentId: work.assignmentId, status: work.status } : { workoutIssueId: work.workoutIssueId, steps: work.steps, status: work.status };
  if (work.status === 'cancelled') {
    return NextResponse.json({
      error: 'This work was given out and then cancelled. Nothing was given out now. To give work out again, ask for a new list.',
      code: 'IMPROVEMENT_ISSUE_WORK_CANCELLED', acceptanceId, ...said,
    }, { status: 409 });
  }
  const holdWarning = await readStaffHoldWarning(who.role, who.organizationId, athleteId);
  const appNotes = created ? await notesForAssignedWork({
    organizationId: who.organizationId, shownToAccountId: who.accountId,
    kind: work.kind === 'drill' ? 'drill_assignment' : 'workout_issue', members: [{ athleteId, sourceId: work.kind === 'drill' ? work.assignmentId : work.workoutIssueId }],
    // As the medical check read it: the drill, its level, and for a workout each step's own contact too.
    isSparringLevel: async () => atSparringLevel === true,
  }).catch(() => null) : null;
  return NextResponse.json({
    ok: true, created, acceptanceId, ...said,
    ...(broughtIn ? { adopted_drills: broughtIn.adopted, updated_drills: broughtIn.updated, untested_drills: broughtIn.untested } : {}),
    ...(holdWarning ? { hold_warning: holdWarning } : {}),
    ...(restrictionNote ? { medical_restriction_note: restrictionNote } : {}),
    ...(appNotes !== undefined ? { app_notes: appNotes } : {}),
  }, { status: created ? 201 : 200 });
}

const answerOf = async (who: Parameters<typeof issued>[0], answer: IssueAnswer) => (answer.kind === 'issued' ? issued(who, answer) : notIssued(answer));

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
    return uncached(await answerOf(principal, await issueImprovementOption(principal, sent as unknown as IssueOptionRequest)));
  } catch (error) {
    // An acceptance that is not there, and one this person may not read: one answer.
    return uncached(error instanceof NotFoundError && error.code === 'IMPROVEMENT_DRAFT_NOT_FOUND' ? hiddenNotFound() : jsonError(error));
  }
}
