import { query, queryOne } from './db';
import { ConflictError, NotFoundError } from './errors';

// SAFE TO DO AT HOME (lane HOME-1; CAP-L-014 "Parent-safe exercise library").
//
// A coach or organization admin of a gym marks one of the gym's drills safe to
// do at home; parents read the marked drills through the drill library's athlete
// projection (OD-2026-10-08-008 D9). Who may write is the drills route's
// DRILL_AUTHOR_ROLES, checked there; this file only ever sees one organization,
// the caller's.
//
// ONE MARK PER GYM DRILL, kept on its LINEAGE (pilot.drill_home_safe_marks), so a
// new version of the gym's drill keeps it: every new version is a coach's or
// admin's own act in that gym, and they clear the mark with one click if the new
// version is not right for home (Overwatch, PR #2482, Q1 = A).
//
// ONLY A DRILL ADOPTED FROM THE LIBRARY. Families read reference drills the gym
// runs and nothing else (drillLibraryV3.ts, ATHLETE_PROMOTED_AND_LIVE), so a mark
// on a drill the gym wrote itself would reach no one. It is refused, not stored.

export const HOME_SAFE_NEEDS_LIBRARY_DRILL = 'Only a drill adopted from the library can be shown to families.';

export interface DrillHomeSafeResult {
  drill_id: string;
  home_safe: boolean;
  /** False when the drill already had this value: nothing was written. */
  changed: boolean;
}

/**
 * Marks or clears one gym drill. The drill is looked up by the caller's
 * organization and no other, so another gym's drill id reads as not found and
 * writes nothing. Setting the value the drill already has is not an error.
 */
export async function setDrillHomeSafe(input: {
  organizationId: string;
  drillId: string;
  homeSafe: boolean;
}): Promise<DrillHomeSafeResult> {
  const drill = await queryOne<{ drill_id: string; lineage_id: string; reference_drill_id: string | null }>(
    `select drill_id, lineage_id, reference_drill_id
     from pilot.drills
     where organization_id = $1 and drill_id = $2`,
    [input.organizationId, input.drillId],
  );
  if (!drill) {
    throw new NotFoundError('Not found');
  }
  if (drill.reference_drill_id === null) {
    throw new ConflictError(HOME_SAFE_NEEDS_LIBRARY_DRILL, 'HOME_SAFE_NEEDS_LIBRARY_DRILL');
  }

  const written = input.homeSafe
    ? await query<{ lineage_id: string }>(
      `insert into pilot.drill_home_safe_marks (organization_id, lineage_id)
       values ($1, $2)
       on conflict (organization_id, lineage_id) do nothing
       returning lineage_id`,
      [input.organizationId, drill.lineage_id],
    )
    : await query<{ lineage_id: string }>(
      `delete from pilot.drill_home_safe_marks
       where organization_id = $1 and lineage_id = $2
       returning lineage_id`,
      [input.organizationId, drill.lineage_id],
    );
  return { drill_id: drill.drill_id, home_safe: input.homeSafe, changed: written.length > 0 };
}

/**
 * Whether this gym's drill for a reference drill is marked safe at home, for
 * the coach's view of that reference. Null when no drill of this gym points at
 * the reference (bool_or over no rows): there is nothing to mark.
 */
export async function readReferenceHomeSafe(organizationId: string, referenceDrillId: string): Promise<boolean | null> {
  const row = await queryOne<{ home_safe: boolean | null }>(
    `select bool_or(m.lineage_id is not null) as home_safe
     from pilot.drills od
     left join pilot.drill_home_safe_marks m
       on m.organization_id = od.organization_id
      and m.lineage_id = od.lineage_id
     where od.organization_id = $1
       and od.reference_drill_id = $2`,
    [organizationId, referenceDrillId],
  );
  return row?.home_safe ?? null;
}
