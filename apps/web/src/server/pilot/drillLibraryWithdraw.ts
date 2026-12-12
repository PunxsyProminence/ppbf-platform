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
// LOCKS, AND WHY IN THIS ORDER. Each lock is its own statement, and the check
// reads after them, so under READ COMMITTED it sees whatever a writer holding
// those rows committed while this one waited (the same pattern as Restore,
// drills.ts#updateDrill).
//   1. The gym's pilot.drills rows that pin any version, FOR UPDATE, FIRST.
//      Restore, Reinstate, Update to newer version and Adopt a change proposal
//      each lock their lineage's pilot.drills rows before anything else, and the
//      last three then insert a row whose foreign key key-share-locks the catalog
//      row it pins. Taking the gym rows first is their order (gym drills, then
//      catalog), so neither waits for the other in a circle: whichever goes
//      first, the other waits and then sees its result. (Catalog first
//      deadlocked against those three; reviewer finding on #2696.)
//   2. The catalog rows of the lineage, FOR UPDATE. A Promote's insert holds a
//      share lock on the row it pins until it commits (drills.ts
//      promoteReferenceDrill, FOR SHARE; and the foreign key's key-share), so
//      this waits for it and the check then sees the new drill; a Promote that
//      comes later waits here and then finds the row withdrawn. A template issue
//      reads these rows FOR SHARE (workoutTemplates.ts assertIssueStillCurrent)
//      and waits the same way.
//   2a. AGAIN, until no new version appears. A version written while step 2
//      waited (an edit or an import revision of the head) is not in that
//      statement's snapshot, and a first-time Promote of it may already have
//      committed. Each pass is a new statement, so it sees and locks such a
//      version, and the gym rows pinning it (reviewer finding on #2696).
//   3. The check asks the whole lineage afresh, and the update is its own
//      statement too, so nothing written meanwhile is missed by either.

export interface WithdrawLibraryDrillResult {
  drill_id: string;
  lineage_id: string;
  name: string;
  withdrawn_drill_ids: string[];
}

export const DRILL_ALREADY_WITHDRAWN_CODE = 'DRILL_ALREADY_WITHDRAWN';
export const DRILL_IN_USE_CODE = 'DRILL_RUN_BY_THIS_GYM';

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

    const lockGymDrills = (ids: string[]) => tx.query(
      `select 1 from pilot.drills
        where organization_id = $1 and reference_drill_id = any($2::text[])
        order by drill_id
          for update`,
      [organizationId, ids],
    );
    const lineageIds = async (lock: boolean) => (await tx.query<{ drill_id: string }>(
      `select drill_id from pilot.drill_library
        where organization_id = $1 and lineage_id = $2
        order by drill_id${lock ? `
          for update` : ''}`,
      [organizationId, lineageId],
    )).rows.map((row) => row.drill_id);

    // 1. The gym's drills that pin any version.
    const locked = new Set(await lineageIds(false));
    await lockGymDrills([...locked]);
    // 2 and 2a. The catalog rows, until the set stops growing.
    for (;;) {
      const fresh = (await lineageIds(true)).filter((id) => !locked.has(id));
      if (fresh.length === 0) break;
      fresh.forEach((id) => locked.add(id));
      await lockGymDrills(fresh);
    }

    // The check, read after every lock, over the whole lineage as it is now.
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
