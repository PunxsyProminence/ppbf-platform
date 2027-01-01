/*
 * DRILL EASIER LINKS (CAP-D-011, lane EASYLINK-1, PR 1b; plan docs/current/EASYLINK1_PLAN.md):
 * a coach's or organization admin's record that drill Y of this gym is an easier option for
 * drill X. Writes only pilot.drill_easier_links, never a drill; the table's guard checks the
 * writer's seat and that both drills are current versions of this gym. A read lists the live
 * links recorded on one drill, alphabetical, and follows none further (Overwatch, Q2 = A).
 * Every statement names the caller's organization: link_id is unique only within a gym.
 */
import { query } from './db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';
import { notParked } from './parkedDrills';

export interface EasierLinkWriter {
  organizationId: string;
  accountId: string;
  role: string;
}

export type EasierLinkRole = 'coach' | 'organization_admin' | 'admin';

/** One live link on a drill; the easier drill as its lineage's current version, else the version recorded. */
export interface EasierLink {
  link_id: string;
  drill_id: string;
  name: string;
  difficulty: string;
  version: number;
  recorded_version: number;
  note: string | null;
  recorded_by_role: EasierLinkRole;
  recorded_at: string;
}

/** The table's note check: at most 300 characters, never blank. */
export const EASIER_LINK_NOTE_MAX = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Another gym's drill and a drill id that does not exist answer alike.
const NO_DRILL = 'Not found: that drill is not in this library.';
const NO_LINK = 'Not found: that link is not one you can remove.';

export function cleanDrillId(value: unknown, field: string): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 200) throw new ValidationError(`Missing ${field}.`, 'VALIDATION');
  return id;
}

export function cleanNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ValidationError('The note must be text.', 'VALIDATION');
  const note = value.trim();
  if (!note) return null;
  if (note.length > EASIER_LINK_NOTE_MAX) {
    throw new ValidationError(`The note can be at most ${EASIER_LINK_NOTE_MAX} characters.`, 'VALIDATION');
  }
  return note;
}

// The guard's and the table's refusals (SQLSTATE:constraint, the 1a migration), as the route's codes.
const REFUSALS: Record<string, () => Error> = {
  '23514:pilot_drill_easier_links_writer_of_this_gym': () =>
    new ForbiddenError('Forbidden: your coach or organization admin seat in this gym is not active.'),
  '23503:pilot_drill_easier_links_drill_of_this_gym': () => new NotFoundError(NO_DRILL, 'DRILL_NOT_FOUND'),
  '23503:pilot_drill_easier_links_drill_fk': () => new NotFoundError(NO_DRILL, 'DRILL_NOT_FOUND'),
  '23503:pilot_drill_easier_links_easier_drill_fk': () => new NotFoundError(NO_DRILL, 'DRILL_NOT_FOUND'),
  '23514:pilot_drill_easier_links_current_version': () =>
    new ConflictError('Only the current version of a drill can be linked.', 'NOT_CURRENT_VERSION'),
  '23514:pilot_drill_easier_links_two_drills_check': () =>
    new ConflictError('A drill cannot be an easier option for itself.', 'SAME_DRILL'),
  '23505:uq_drill_easier_links_live_pair': () =>
    new ConflictError('That drill is already recorded as an easier option for this one.', 'LINK_EXISTS'),
  '23514:pilot_drill_easier_links_note_check': () =>
    new ValidationError(`The note can be at most ${EASIER_LINK_NOTE_MAX} characters.`, 'VALIDATION'),
};

/** A refusal named above as its route error; a deadlock or serialization failure as try again; anything else as it came. */
export function mapWriteError(error: unknown): unknown {
  const e = (error ?? {}) as { code?: unknown; constraint?: unknown };
  const known = REFUSALS[`${String(e.code)}:${String(e.constraint)}`];
  if (known) return known();
  if (e.code === '40P01' || e.code === '40001') {
    return new ConflictError('This drill changed while you were linking it. Reload and try again.');
  }
  return error;
}

/**
 * The live links recorded on one drill (by its lineage: a link shows on every
 * version of drill X). The easier drill is named as its lineage's current
 * version (one head per lineage, content-import migration), else as the version
 * recorded, so a retired or withdrawn drill keeps its name and its lifecycle
 * word. A drill parked for now (parkedDrills.ts) is left out; its link stays recorded. Alphabetical; no count, rank or order of its own.
 */
export async function listEasierLinks(organizationId: string, lineageId: string): Promise<EasierLink[]> {
  const rows = await query<{
    link_id: string; drill_id: string; name: string; difficulty: string; version: number;
    recorded_version: number; note: string | null; recorded_by_role: EasierLinkRole; recorded_at: Date | string;
  }>(
    `select l.link_id::text as link_id,
            coalesce(c.drill_id, r.drill_id) as drill_id,
            coalesce(c.name, r.name) as name,
            coalesce(c.difficulty, r.difficulty) as difficulty,
            coalesce(c.version, r.version) as version,
            r.version as recorded_version,
            l.note,
            l.created_by_role as recorded_by_role,
            l.created_at as recorded_at
       from pilot.drill_easier_links l
       join pilot.drill_library r
         on r.organization_id = l.organization_id and r.drill_id = l.easier_drill_id
       left join pilot.drill_library c
         on c.organization_id = l.organization_id and c.lineage_id = l.easier_lineage_id
        and c.active and c.superseded_at is null
      where l.organization_id = $1 and l.drill_lineage_id = $2 and l.removed_at is null
        and${notParked('r')}`,
    [organizationId, lineageId],
  );
  return rows
    .map((row) => ({
      ...row,
      version: Number(row.version),
      recorded_version: Number(row.recorded_version),
      recorded_at: row.recorded_at instanceof Date ? row.recorded_at.toISOString() : String(row.recorded_at),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.drill_id.localeCompare(b.drill_id));
}

/** Records drill easierDrillId as an easier option for drill drillId; both must be current versions of this gym. */
export async function addEasierLink(
  writer: EasierLinkWriter,
  drillId: string,
  easierDrillId: string,
  note: string | null,
): Promise<{ link_id: string }> {
  try {
    const rows = await query<{ link_id: string }>(
      `insert into pilot.drill_easier_links
         (organization_id, drill_id, easier_drill_id, note, created_by_account_id, created_by_role)
       values ($1, $2, $3, $4, $5, $6)
       returning link_id::text as link_id`,
      [writer.organizationId, drillId, easierDrillId, note, writer.accountId, writer.role],
    );
    return rows[0];
  } catch (error) {
    throw mapWriteError(error);
  }
}

/** Removes one live link of this gym; the row is kept with who removed it and when. */
export async function removeEasierLink(writer: EasierLinkWriter, linkId: string): Promise<{ link_id: string }> {
  // Ids are gen_random_uuid()s: anything else names no link, and never reaches the database.
  if (!UUID.test(linkId)) throw new NotFoundError(NO_LINK, 'LINK_NOT_FOUND');
  let rows: { link_id: string }[];
  try {
    rows = await query<{ link_id: string }>(
      `update pilot.drill_easier_links
          set removed_by_account_id = $3, removed_by_role = $4, removed_at = now()
        where organization_id = $1 and link_id = $2::uuid and removed_at is null
        returning link_id::text as link_id`,
      [writer.organizationId, linkId, writer.accountId, writer.role],
    );
  } catch (error) {
    throw mapWriteError(error);
  }
  if (rows.length === 0) throw new NotFoundError(NO_LINK, 'LINK_NOT_FOUND');
  return rows[0];
}
