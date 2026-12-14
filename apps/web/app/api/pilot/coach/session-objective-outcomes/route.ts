import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { getDevelopmentBlock } from '@/src/server/pilot/athleteDevelopmentBlocks';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  listOutcomesForBlock,
  parseOutcomeInput,
  recordSessionObjectiveOutcome,
} from '@/src/server/pilot/sessionObjectiveOutcomes';
import { coachNamesByAccount } from '@/src/server/pilot/staffNameLookup';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * What a delivered session did for an objective it addressed, in the coach's
 * words (lane OUTCOME-1, CAP-D-012).
 *
 * THE SAME ADMITS AS THE OBJECTIVE LINKS, AND NO OTHERS. The roles are the
 * objective-link route's (coach, organization_admin, admin), and every path is
 * gated on the block through getDevelopmentBlock, with "no such block" and
 * "not your athlete" deliberately indistinguishable. block_id is always
 * required: a group session may serve several children's blocks, so every read
 * and write is confined to the one block the caller cleared. No athlete,
 * parent or other role reaches this route; a coach's session note is staff
 * only (OD-2026-10-10-003 ruling 3).
 *
 * THE COACH STATES IT. Nothing here suggests, defaults, counts or derives an
 * outcome, and no response carries a count, a tally or a percentage.
 *
 * NO EDIT AND NO DELETE. A changed mind is a new row (036a section 5, D1), so
 * there is no PATCH or DELETE handler. No audit event, as the objective-link
 * route (OVERWATCH GO on #2504).
 */

const OUTCOME_ROLES = ['coach', 'organization_admin', 'admin'] as const;

/* The rows as the screen gets them: who recorded each by name, never the
   account id (OD-2026-10-06-025, "Show coach name, hide ID"). A recording
   account that was since removed reads as the same floor. */
async function named<T extends { recorded_by_account_id: string | null }>(organizationId: string, rows: T[]) {
  const names = await coachNamesByAccount(organizationId, rows.map((row) => row.recorded_by_account_id));
  return rows.map(({ recorded_by_account_id: accountId, ...rest }) => ({
    ...rest,
    recorded_by_name: (accountId && names.get(accountId)) || 'Your coach',
  }));
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...OUTCOME_ROLES]);

    const blockId = request.nextUrl.searchParams.get('block_id')?.trim() ?? '';
    if (!blockId) {
      throw new ValidationError('block_id is required.', 'SESSION_OBJECTIVE_OUTCOME_INVALID');
    }

    // The one gate. Null covers both "no such block" and "not your athlete".
    const block = await getDevelopmentBlock(principal, blockId);
    if (!block) {
      return NextResponse.json({ ok: false, error: 'Block not found.' }, { status: 404 });
    }

    const outcomes = await named(principal.organizationId, await listOutcomesForBlock(principal.organizationId, blockId));
    return NextResponse.json({ ok: true, outcomes }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...OUTCOME_ROLES]);

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const runId = typeof body?.run_id === 'string' ? body.run_id.trim() : '';
    const objectiveId = typeof body?.objective_id === 'string' ? body.objective_id.trim() : '';
    const blockId = typeof body?.block_id === 'string' ? body.block_id.trim() : '';
    if (!runId || !objectiveId || !blockId) {
      throw new ValidationError(
        'run_id, objective_id and block_id are all required.',
        'SESSION_OBJECTIVE_OUTCOME_INVALID',
      );
    }
    // The four words and the note cap, refused as a bad request before any read.
    const { outcome, note } = parseOutcomeInput(body?.outcome, body?.note);

    const block = await getDevelopmentBlock(principal, blockId);
    if (!block) {
      return NextResponse.json({ ok: false, error: 'Block not found.' }, { status: 404 });
    }

    const recorded = await recordSessionObjectiveOutcome({
      organizationId: principal.organizationId,
      runId,
      objectiveId,
      blockId,
      outcome,
      note,
      recordedByAccountId: principal.accountId,
    });
    if (!recorded) {
      /* The session is not marked as addressing this objective on this block,
         or the session is still live. Indistinguishable on purpose. */
      return NextResponse.json(
        { ok: false, error: 'That session is not a delivered session marked as addressing this objective.' },
        { status: 404 },
      );
    }

    const [outcomeRow] = await named(principal.organizationId, [recorded]);
    return NextResponse.json(
      { ok: true, outcome: outcomeRow },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}
