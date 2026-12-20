import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import type { ActorIdentity } from './access';
import { assertTargetAccess } from './athleteNutritionTargets';
import { writePilotAuditEvent } from './audit';
import { query, withTransaction } from './db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';
import type { DosePer, DoseUnit } from './longRoadDoseRule';

/**
 * The number an athlete typed for one of their supplement entries (lane NUTRI-2, N2-7 part b; docs/current/NUTRI2_PLAN.md sections 2.5, 3 and 4.2; the owner's
 * "B" ruling of 2026-12-19, OD-2026-12-19-001). One table, pilot.athlete_supplement_dose_amounts (migration M4): amount, unit, per dose or day, and whether the
 * dose is split. It sits BESIDE the NUTRI-1 supplement words (athleteNutritionLogs.ts, "dose_text" stays words), which this module neither imports nor changes.
 *
 * A TYPED FACT, NO CHECK YET. This part only stores and returns the number as typed. Nothing here compares it with the Long Road or a coach's range: that is
 * the next part (N2-7 part c, the dose check), which reads the Long Road table and the ranges. A dose never blocks a log.
 *
 * WHO. Two routes import this module. The athlete's own (app/api/pilot/athlete/supplement-doses) runs requireRole(athlete), takes the athlete id from the
 * athlete's own sign-in and runs assertActorCanAccessAthlete before it calls here. The staff route (app/api/pilot/coach/athlete-supplement-doses) runs
 * requireRole, and the staff functions below then run assertTargetAccess (an ACTIVE membership as coach, organization admin or admin, then the athlete): a
 * second check at the data, as the other NUTRI-2 routes do (the session already drops an ended membership, auth.ts readSession). Staff READ; only a COACH
 * corrects, and never creates a first dose (the body-mass split). A parent reads none of it here.
 *
 * ONE SETTER. A body names the supplement entry (use_id) and the whole dose. The module finds the dose now in force for that entry and writes either a
 * CORRECTION (a new row pointing at it, the original kept) or, when the entry has no dose of its own yet, a first row. An entry the athlete has since
 * corrected has a NEW use_id (athleteNutritionLogs.ts writes a new row); a dose typed for the older entry still applies to the newer one until a new dose is
 * typed, and the reader follows that chain (nothing here edits the words module). The entry must be the athlete's own and still current (a replaced
 * entry is a 409: reload it and use the newest).
 *
 * APPEND ONLY. No UPDATE and no DELETE of the table in this file. Readers show only the dose in force. A racing second write hits the table's unique
 * indexes and is answered as a 409.
 *
 * AUDIT. One audit row per save in the same transaction, entity 'athlete_supplement_dose', ids only (the number stays in the table), shadow_mirror false.
 * "Corrected by your coach" (plan 2.7): every row returns written_by ('athlete' when the writer's account is this athlete's own, else 'staff') and written_at.
 */

export const DOSE_AMOUNT_LIST_LIMIT = 200;
const AUDIT_ENTITY = 'athlete_supplement_dose';
const UNIQUE_VIOLATION = '23505';
/** The table's own check: 0 to 100000, numeric(9,3). PROPOSED typing-slip bound, not policy. */
export const DOSE_AMOUNT_MAX = 100000;

// The M4 table's own checks. Typed against the rule module's unions, so a unit added there fails to compile here until it is added here too.
const UNITS = ['g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg'] as const satisfies readonly DoseUnit[];
const PERS = ['dose', 'day'] as const satisfies readonly DosePer[];

export interface DoseAmountValues {
  amount: number;
  unit: DoseUnit;
  per: DosePer;
  split: boolean;
}

export interface DoseAmountRow extends DoseAmountValues {
  dose_id: string;
  /** The supplement entry this dose applies to (the athlete's current entry; an older entry's dose carries forward). */
  use_id: string;
  /** Set when the dose was typed for an older version of the entry; null when typed for this one. */
  typed_for_use_id: string | null;
  supersedes_dose_id: string | null;
  written_by: 'athlete' | 'staff';
  written_at: string;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === 'object' && !Array.isArray(body);
}

function requiredId(input: Record<string, unknown>, field: string): Parsed<string> {
  const raw = input[field];
  if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > 100) return { ok: false, error: `${field} must be the id of a supplement entry.` };
  return { ok: true, value: raw.trim() };
}

/** The use and the dose to store, or the reason the body is refused. Pure. Every field is required: a dose is a whole statement, not a patch. */
export function parseDoseAmountBody(
  body: unknown,
): { ok: true; useId: string; values: DoseAmountValues } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: 'Send the dose as a JSON object.' };
  const use = requiredId(body, 'use_id');
  if (!use.ok) return use;
  const amount = body.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return { ok: false, error: 'amount must be a number.' };
  if (amount < 0 || amount > DOSE_AMOUNT_MAX) return { ok: false, error: `amount must be between 0 and ${DOSE_AMOUNT_MAX}.` };
  const scaled = amount * 1000;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return { ok: false, error: 'amount can have three decimal places at most.' };
  const unit = body.unit;
  if (typeof unit !== 'string' || !(UNITS as readonly string[]).includes(unit)) return { ok: false, error: `unit must be one of ${UNITS.join(', ')}.` };
  const per = body.per;
  if (typeof per !== 'string' || !(PERS as readonly string[]).includes(per)) return { ok: false, error: `per must be one of ${PERS.join(', ')}.` };
  const split = body.split;
  if (typeof split !== 'boolean') return { ok: false, error: 'split must be true or false.' };
  return { ok: true, useId: use.value, values: { amount: Math.round(scaled) / 1000, unit: unit as DoseUnit, per: per as DosePer, split } };
}

/**
 * The dose in force for each CURRENT supplement entry of one athlete: for an entry, the dose typed for it, else the dose typed for the nearest older version of
 * it (an entry's correction has a new id). `typed_for_use_id` is the version the dose was typed for, or null when it was this one.
 */
const IN_FORCE_SQL = `
  with recursive current_uses as (
    select u.use_id from pilot.athlete_supplement_uses u
     where u.organization_id = $1 and u.athlete_id = $2
       and not exists (select 1 from pilot.athlete_supplement_uses s where s.organization_id = u.organization_id and s.supersedes_use_id = u.use_id)
       and ($3::text is null or u.use_id = $3)
  ), chain as (
    select c.use_id as current_use, c.use_id as use_id, 0 as depth from current_uses c
    union all
    select ch.current_use, u.supersedes_use_id, ch.depth + 1
      from chain ch
      join pilot.athlete_supplement_uses u on u.organization_id = $1 and u.athlete_id = $2 and u.use_id = ch.use_id
     where u.supersedes_use_id is not null
  ), found as (
    select distinct on (ch.current_use)
           ch.current_use, ch.use_id as typed_for, d.dose_id, d.amount::float8 as amount, d.unit, d.per, d.split, d.supersedes_dose_id,
           d.created_by_account_id, d.created_at
      from chain ch
      join pilot.athlete_supplement_dose_amounts d
        on d.organization_id = $1 and d.athlete_id = $2 and d.use_id = ch.use_id
       and not exists (select 1 from pilot.athlete_supplement_dose_amounts s where s.organization_id = d.organization_id and s.supersedes_dose_id = d.dose_id)
     order by ch.current_use, ch.depth
  )
  select f.dose_id, f.current_use as use_id, case when f.typed_for = f.current_use then null else f.typed_for end as typed_for_use_id,
         f.amount, f.unit, f.per, f.split, f.supersedes_dose_id,
         case when w.athlete_id is not distinct from $2 then 'athlete' else 'staff' end as written_by, f.created_at as written_at
    from found f
    left join pilot.accounts w on w.organization_id = $1 and w.account_id = f.created_by_account_id
   order by f.created_at desc, f.dose_id desc
   limit ${DOSE_AMOUNT_LIST_LIMIT + 1}`;

/** The doses in force for an athlete's current supplement entries, newest first. */
export async function listDoseAmounts(organizationId: string, athleteId: string): Promise<{ doses: DoseAmountRow[]; more: boolean }> {
  const rows = await query<DoseAmountRow>(IN_FORCE_SQL, [organizationId, athleteId, null]);
  return { doses: rows.slice(0, DOSE_AMOUNT_LIST_LIMIT), more: rows.length > DOSE_AMOUNT_LIST_LIMIT };
}

function isUniqueViolation(error: unknown, index: string): boolean {
  const failure = error as { code?: string; constraint?: string } | null;
  return failure?.code === UNIQUE_VIOLATION && failure.constraint === index;
}

const noSuchEntry = () => new NotFoundError('No such entry.', 'ATHLETE_SUPPLEMENT_DOSE_NOT_FOUND');
const staleEntry = () =>
  new ConflictError('This entry was already corrected, or its dose just changed. Reload and use the newest.', 'ATHLETE_SUPPLEMENT_DOSE_STALE');

async function writeDoseAmount(
  actor: ActorIdentity,
  athleteId: string,
  useId: string,
  values: DoseAmountValues,
  coachCorrection: boolean,
  now: Date,
): Promise<DoseAmountRow> {
  const organizationId = actor.organizationId;
  const doseId = randomUUID();
  return withTransaction(async (client: PoolClient) => {
    // FOR SHARE conflicts with the soft delete's UPDATE: a delete under way makes this wait.
    const athlete = await client.query<{ deleted_at: string | null }>(
      `select deleted_at from pilot.athletes where organization_id = $1 and athlete_id = $2 for share`,
      [organizationId, athleteId],
    );
    if (!athlete.rows[0] || athlete.rows[0].deleted_at !== null) throw noSuchEntry();
    // The entry must be this athlete's own, and FOR UPDATE makes a racing correction of the entry wait.
    const target = await client.query(
      `select 1 from pilot.athlete_supplement_uses where organization_id = $1 and athlete_id = $2 and use_id = $3 for update`,
      [organizationId, athleteId, useId],
    );
    if (!target.rows[0]) throw noSuchEntry();
    const replaced = await client.query(
      `select 1 from pilot.athlete_supplement_uses where organization_id = $1 and supersedes_use_id = $2`,
      [organizationId, useId],
    );
    if (replaced.rows[0]) throw staleEntry();

    const inForce = await client.query<{ dose_id: string; typed_for_use_id: string | null }>(IN_FORCE_SQL, [organizationId, athleteId, useId]);
    const current = inForce.rows[0] ?? null;
    if (coachCorrection && !current) {
      throw new ValidationError('A coach corrects an existing dose; this entry has none yet.', 'ATHLETE_SUPPLEMENT_DOSE_INVALID');
    }
    // A dose typed for THIS entry is corrected with a new row pointing at it; one typed for an older version, or none, starts this entry's own first row.
    const supersedes = current && current.typed_for_use_id === null ? current.dose_id : null;
    try {
      await client.query(
        `insert into pilot.athlete_supplement_dose_amounts
           (organization_id, dose_id, athlete_id, use_id, amount, unit, per, split, supersedes_dose_id, created_by_account_id, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [organizationId, doseId, athleteId, useId, values.amount, values.unit, values.per, values.split, supersedes, actor.accountId, now],
      );
    } catch (error) {
      if (
        isUniqueViolation(error, 'idx_athlete_supplement_dose_amounts_use_root')
        || isUniqueViolation(error, 'idx_athlete_supplement_dose_amounts_successor')
      ) throw staleEntry();
      throw error;
    }
    const saved = await client.query<DoseAmountRow>(IN_FORCE_SQL, [organizationId, athleteId, useId]);
    const row = saved.rows[0];
    if (!row) throw new Error('Athlete supplement dose insert returned no row');
    await writePilotAuditEvent({
      // An update whenever a dose was already in force for this entry's chain, including one carried from an older version (carried_dose_id says which).
      event_type: current === null ? 'create' : 'update',
      actor_account_id: actor.accountId,
      actor_role: actor.role,
      organization_id: organizationId,
      entity_type: AUDIT_ENTITY,
      entity_id: doseId,
      details: { athlete_id: athleteId, dose_id: doseId, use_id: useId, supersedes_dose_id: supersedes, carried_dose_id: current && supersedes === null ? current.dose_id : null },
      shadow_mirror: false,
    }, client);
    return row;
  });
}

/** The athlete's own save: sets the dose for one of their own current supplement entries. The athlete id is the one the route bound from the sign-in. */
export function saveOwnDoseAmount(
  actor: ActorIdentity,
  athleteId: string,
  useId: string,
  values: DoseAmountValues,
  now: Date = new Date(),
): Promise<DoseAmountRow> {
  return writeDoseAmount(actor, athleteId, useId, values, false, now);
}

/** The account that wrote each of these rows, for the COACH reader's writer names only (coachWriterNames.ts); never returned to a client. */
export async function readDoseWriterIds(organizationId: string, athleteId: string, ids: readonly string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const rows = await query<{ id: string; writer: string | null }>(
    `select dose_id as id, created_by_account_id as writer from pilot.athlete_supplement_dose_amounts where organization_id = $1 and athlete_id = $2 and dose_id = any($3::text[])`,
    [organizationId, athleteId, [...ids]],
  );
  return new Map(rows.map((row) => [row.id, row.writer]));
}

/** Staff read of one athlete's doses: the targets module's gate first (active staff membership in this gym, and the athlete reachable), then the same list. */
export async function listDoseAmountsAsStaff(actor: ActorIdentity, athleteId: string): Promise<{ doses: DoseAmountRow[]; more: boolean }> {
  await assertTargetAccess(actor, athleteId);
  return listDoseAmounts(actor.organizationId, athleteId);
}

/**
 * A COACH's correction of the dose in force for one of an athlete's current supplement entries; never a first dose (the body-mass pattern, NUTRI-1 PR 8). The
 * route has already run requireRole(coach); the gate here is assertTargetAccess, and the membership it returns must be coach. A new row, the original kept.
 */
export async function correctDoseAmountAsCoach(
  actor: ActorIdentity,
  athleteId: string,
  useId: string,
  values: DoseAmountValues,
  now: Date = new Date(),
): Promise<DoseAmountRow> {
  const role = await assertTargetAccess(actor, athleteId);
  if (role !== 'coach') throw new ForbiddenError('Only a coach may correct an athlete\'s dose.', 'ATHLETE_SUPPLEMENT_DOSE_COACH_ONLY');
  return writeDoseAmount(actor, athleteId, useId, values, true, now);
}
