import type { PoolClient } from 'pg';

import { NAME_FOR_FAMILIES_MAX, refusalForNameForFamilies } from '@/src/shared/nameForFamilies';
import { query } from './db';
import { getAthleteForUpdate } from './entities';
import { ConflictError, ValidationError } from './errors';

/*
 * THE NAME OTHER FAMILIES SEE (WORK ITEM FAMILY-NAME-1 PR b; Jason 2026-12-26).
 * Stored on pilot.athletes by pilot_slice_postgres_name_for_families_migration.sql,
 * whose trigger clears it whenever full_name changes.
 */

export interface NameForFamiliesInput {
  athleteId: string;
  /** The text staff confirm; '' takes a confirmed name away. */
  name: string;
  /** The recorded name on the screen when they confirmed. */
  recordedName: string;
  /** The confirmed name on the screen then, or null. */
  shownName: string | null;
}

export function parseNameForFamiliesInput(body: unknown): NameForFamiliesInput {
  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const { athlete_id: athleteId, name, recorded_name: recordedName, shown_name: shownName } = record;
  if (typeof athleteId !== 'string' || !athleteId.trim() || typeof name !== 'string' || typeof recordedName !== 'string'
    || (shownName !== null && typeof shownName !== 'string')) {
    throw new ValidationError('Send athlete_id, name, recorded_name and shown_name.');
  }
  const trimmed = name.trim();
  if (trimmed.length > NAME_FOR_FAMILIES_MAX) {
    throw new ValidationError(`Keep the name other families see to ${NAME_FOR_FAMILIES_MAX} characters.`);
  }
  // Control and invisible characters: staff could not see what they confirm. A
  // joiner between two letters is part of the spelling in some scripts.
  if (/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(trimmed.replace(/(?<=[\p{L}\p{M}])[\u200C\u200D](?=\p{L})/gu, ''))) {
    throw new ValidationError('That name holds a character that does not show. Type it again.');
  }
  return { athleteId: athleteId.trim(), name: trimmed, recordedName, shownName };
}

/**
 * Confirms (or, with '', takes away) the name on the caller's transaction. The
 * row is locked first, so a correction of the recorded name either is seen here
 * and refused, or waits and then clears this confirmation. Returns when it was
 * confirmed by the database's clock, or null when it was taken away.
 */
export async function setNameForFamilies(
  client: PoolClient,
  organizationId: string,
  accountId: string,
  input: NameForFamiliesInput,
): Promise<{ confirmedAt: Date | null }> {
  const athlete = await getAthleteForUpdate(client, organizationId, input.athleteId);
  // The access check read the row before this lock: an athlete deleted since is
  // refused on the same condition, in the same words (assertAthleteBelongsToOrganization).
  if (!athlete || (athlete as { deleted_at?: unknown }).deleted_at) {
    throw new Error('Forbidden: athlete does not belong to organization');
  }
  if (athlete.full_name !== input.recordedName) {
    throw new ConflictError(
      'Someone changed the recorded name since you opened it. Nothing was saved.',
      'ATHLETE_RECORD_CHANGED',
    );
  }
  // Another member of staff confirmed or removed one since this screen read it.
  const stored = (athlete as { name_for_families?: string | null }).name_for_families ?? null;
  if (stored !== input.shownName) {
    throw new ConflictError(
      'Someone changed the name other families see since you opened it. Nothing was saved.',
      'ATHLETE_RECORD_CHANGED',
    );
  }
  const refusal = input.name ? refusalForNameForFamilies(input.name, athlete.full_name) : null;
  if (refusal) throw new ValidationError(refusal);
  const updated = await client.query<{ confirmed_at: Date | null }>(
    `update pilot.athletes
        set name_for_families = $3::text,
            name_for_families_confirmed_by = case when $3::text is null then null else $4::text end,
            name_for_families_confirmed_at = case when $3::text is null then null else now() end
      where organization_id = $1 and athlete_id = $2
      returning name_for_families_confirmed_at as confirmed_at`,
    [organizationId, input.athleteId, input.name || null, accountId],
  );
  return { confirmedAt: updated.rows[0].confirmed_at };
}

/** Confirmed names by athlete id, for these athletes of this gym. An athlete with none is absent. */
export async function confirmedNamesForFamilies(
  organizationId: string,
  athleteIds: readonly string[],
): Promise<Map<string, string>> {
  if (athleteIds.length === 0) return new Map();
  const rows = await query<{ athlete_id: string; name_for_families: string }>(
    `select athlete_id, name_for_families from pilot.athletes
      where organization_id = $1 and athlete_id = any($2::text[])
        and name_for_families_confirmed_at is not null and deleted_at is null`,
    [organizationId, [...athleteIds]],
  );
  return new Map(rows.map((row) => [row.athlete_id, row.name_for_families]));
}
