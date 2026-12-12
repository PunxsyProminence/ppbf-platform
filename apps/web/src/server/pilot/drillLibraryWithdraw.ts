import type { PoolClient } from 'pg';

import { writePilotAuditEvent } from './audit';
import { assertImportActor } from './contentImport/actor';
import { ContentImportRefusal } from './contentImport/refusal';
import type { PilotRole } from './contracts';
import { withTransaction } from './db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';

// THE GYM ADMIN WITHDRAWS A CATALOG DRILL (lane DRILLOUT-1, D26 -- an AI
// decision made under Jason's words of 2026-12-11, "i am going to let AI finsih
// an approve everything, ill review everything at the end of the build"; not
// his own ruling). The importer has always said withdrawing is its own action
// (contentImport/specs/drills.ts, the `active` column; datasets/drills.ts keeps
// a withdrawn head withdrawn on a revision), and OD-2026-09-19-001 /
// OD-2026-09-19-002 already say what a withdrawn (inactive) reference means to
// every reader. Until now nothing set it. This is that writer, and nothing else.
//
// WHAT IT WRITES. `active = false` on every still-active version of the drill's
// lineage in this gym, and one audit row. Nothing is deleted. No child row
// (scale levels, stop rules, cues, skills, transfer claims), no version number,
// no superseded_at, no assignment and no completion is touched. Every version,
// not only the head: a revision leaves the old head active because gyms and
// issued work pin it (datasets/drills.ts header, drillLibraryEdit.ts header),
// and the athlete reads judge the pinned version, so withdrawing the head alone
// would leave the drill readable through an older version.
//
// WHAT THE READERS ALREADY DO WITH IT (unchanged here). The catalog browse lists
// active heads only; the lifecycle reads 'unavailable' (or 'retired' where the gym
// adopted and retired it); Learn and every athlete
// read withhold a withdrawn reference, on open work too (OD-2026-09-19-002
// point 2); Promote and Restore refuse it; a workout template whose step names
// it cannot be issued (workoutTemplates.ts, adoption readiness).
//
// WHO. The content importer's own rule, checked again in the database
// (contentImport/actor.ts#assertImportActor): an active, undeleted account with
// role organization_admin or admin, NOT the platform owner, with an ACTIVE
// membership in this gym. The route gates the same roles first.
//
// REFUSED WHILE THIS GYM RUNS IT (App Overwatch, answer A on #2696): an active
// pilot.drills row pinning any version of the lineage refuses the withdrawal;
// the admin retires the gym's drill first. A retired adoption does not refuse.
//
// LOCKS: IT NEVER WAITS FOR A DRILL ROW WHILE HOLDING ONE. The other writers already lock in
// opposite orders -- a template issue takes the catalog rows FOR SHARE and then
// the gym's drill lineage (workoutTemplates.ts assertIssueStillCurrent, then
// updateDrillToReferenceVersion); Update to newer version, Reinstate and Adopt a
// change proposal take the gym's drill rows and then, through their insert's
// foreign key, the catalog row -- so any fixed order here would deadlock against
// one of them (both reviewer rounds on #2696 reproduced it). Instead every lock
// is taken NOWAIT: if a row is busy the whole transaction rolls back and is tried
// again a moment later, so the withdrawal is never part of a cycle, and whoever
// it met finishes first. Each attempt:
//   1. The catalog rows of the lineage, FOR UPDATE NOWAIT. Busy while an edit or
//      an import revision holds the head (so a new version cannot appear
//      mid-attempt), while a Promote's insert is open (it holds the row it pins
//      FOR SHARE, drills.ts promoteReferenceDrill, and the foreign key's
//      key-share), and while a template issue holds it FOR SHARE.
//   2. The gym's pilot.drills rows that pin any version, FOR UPDATE NOWAIT: busy
//      while a Restore, Reinstate, Update to newer version or Adopt is open on
//      them.
//   3. The check, a fresh statement over the whole lineage, then the update.
// Anyone who comes after step 2 waits for this short transaction and then sees
// the drill withdrawn: Promote's insert and Restore's guard re-read the row, a
// template issue's FOR SHARE read returns it inactive. After WITHDRAW_ATTEMPTS
// busy attempts (about two seconds) the answer is a 409 to try again, and
// nothing is written. The update and the audit insert after step 2 can still
// wait on a table lock (no app writer takes one; the operator script
// pilot-duplicate-reference-drills.mjs does), so a deadlock answer (40P01) is
// treated like a busy row: the attempt was rolled back whole, and it tries again.

export interface WithdrawLibraryDrillResult {
  drill_id: string;
  lineage_id: string;
  name: string;
  withdrawn_drill_ids: string[];
}

export const DRILL_ALREADY_WITHDRAWN_CODE = 'DRILL_ALREADY_WITHDRAWN';
export const DRILL_IN_USE_CODE = 'DRILL_RUN_BY_THIS_GYM';
export const DRILL_BUSY_CODE = 'DRILL_BUSY';
/** PostgreSQL's answer to a NOWAIT lock on a busy row. */
const LOCK_NOT_AVAILABLE = '55P03';
const DEADLOCK_DETECTED = '40P01';
export const WITHDRAW_ATTEMPTS = 40;
const WITHDRAW_RETRY_MS = 50;

/** Parses the POST body: `{ drill_id }` and nothing else that matters. */
export function parseWithdrawRequest(body: Record<string, unknown>): { drillId: string } {
  if (typeof body.drill_id !== 'string' || !body.drill_id.trim()) {
    throw new ValidationError('Missing drill_id');
  }
  return { drillId: body.drill_id.trim() };
}

async function assertActor(tx: PoolClient, organizationId: string, actorAccountId: string) {
  try {
    return await assertImportActor(tx, organizationId, actorAccountId);
  } catch (error) {
    if (error instanceof ContentImportRefusal) {
      // The importer's own words name account ids; this answer does not.
      throw new ForbiddenError("Only an active organization admin of this gym may withdraw this gym's drills.", error.code);
    }
    throw error;
  }
}

export async function withdrawLibraryDrill(input: {
  organizationId: string;
  actorAccountId: string;
  /** The session's role, recorded on the audit row as every audit write records it. */
  actorRole: PilotRole;
  drillId: string;
}): Promise<WithdrawLibraryDrillResult> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await withdrawOnce(input);
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      if (code !== LOCK_NOT_AVAILABLE && code !== DEADLOCK_DETECTED) throw error;
      if (attempt >= WITHDRAW_ATTEMPTS) {
        throw new ConflictError('This drill is being changed right now. Nothing was withdrawn; try again in a moment.', DRILL_BUSY_CODE);
      }
      await new Promise((resolve) => setTimeout(resolve, WITHDRAW_RETRY_MS));
    }
  }
}

async function withdrawOnce(input: {
  organizationId: string;
  actorAccountId: string;
  actorRole: PilotRole;
  drillId: string;
}): Promise<WithdrawLibraryDrillResult> {
  const { organizationId, actorAccountId, actorRole, drillId } = input;
  return withTransaction(async (tx) => {
    await assertActor(tx, organizationId, actorAccountId);

    // Organization-scoped: another gym's drill id reads as not found.
    const target = await tx.query<{ lineage_id: string }>(
      'select lineage_id from pilot.drill_library where organization_id = $1 and drill_id = $2',
      [organizationId, drillId],
    );
    const lineageId = target.rows[0]?.lineage_id;
    if (!lineageId) {
      throw new NotFoundError('No such drill in this gym\'s library.', 'DRILL_NOT_FOUND');
    }

    // 1. The catalog rows.
    await tx.query(
      `select 1 from pilot.drill_library
        where organization_id = $1 and lineage_id = $2
        order by drill_id
          for update nowait`,
      [organizationId, lineageId],
    );
    // 2. The gym's drills that pin any version.
    await tx.query(
      `select 1 from pilot.drills g
         join pilot.drill_library r
           on r.organization_id = g.organization_id and r.drill_id = g.reference_drill_id
        where g.organization_id = $1 and r.lineage_id = $2
        order by g.drill_id
          for update of g nowait`,
      [organizationId, lineageId],
    );

    // 3. The check, read after both locks, over the whole lineage as it is now.
    const running = await tx.query<{ name: string }>(
      `select g.name from pilot.drills g
         join pilot.drill_library r
           on r.organization_id = g.organization_id and r.drill_id = g.reference_drill_id
        where g.organization_id = $1 and r.lineage_id = $2 and g.active
        order by g.name
        limit 1`,
      [organizationId, lineageId],
    );
    if (running.rows[0]) {
      throw new ConflictError(
        `This gym runs this drill as "${running.rows[0].name}". Retire the gym's drill first, then withdraw it.`,
        DRILL_IN_USE_CODE,
      );
    }

    // 3. The withdrawal.
    const withdrawn = await tx.query<{ drill_id: string }>(
      `update pilot.drill_library
          set active = false, updated_at = now()
        where organization_id = $1 and lineage_id = $2 and active
        returning drill_id`,
      [organizationId, lineageId],
    );
    if (withdrawn.rows.length === 0) {
      throw new ConflictError('This drill has already been withdrawn.', DRILL_ALREADY_WITHDRAWN_CODE);
    }
    const withdrawnIds = withdrawn.rows.map((row) => row.drill_id).sort();

    // The head names the drill: the newest version of the lineage.
    const head = await tx.query<{ drill_id: string; name: string }>(
      `select drill_id, name from pilot.drill_library
        where organization_id = $1 and lineage_id = $2
        order by version desc
        limit 1`,
      [organizationId, lineageId],
    );
    const { drill_id: headId, name } = head.rows[0];

    // One audit row, in the same transaction: it commits with the withdrawal or
    // not at all. The same event and entity type an in-app edit writes
    // (drillLibraryEdit.ts), so no new audit vocabulary.
    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: actorAccountId,
      actor_role: actorRole,
      organization_id: organizationId,
      entity_type: 'drill_library',
      entity_id: headId,
      details: { action: 'withdraw', lineage_id: lineageId, withdrawn_drill_ids: withdrawnIds },
    }, tx);

    return { drill_id: headId, lineage_id: lineageId, name, withdrawn_drill_ids: withdrawnIds };
  });
}
