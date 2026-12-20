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

/** The row as the table holds it: no athlete_version (a derived read, below). */
export interface DoseAmountBase extends DoseAmountValues {
  dose_id: string;
  /** The supplement entry this dose applies to (the athlete's current entry; an older entry's dose carries forward). */
  use_id: string;
  /** Set when the dose was typed for an older version of the entry; null when typed for this one. */
  typed_for_use_id: string | null;
  supersedes_dose_id: string | null;
  written_by: 'athlete' | 'staff';
  written_at: string;
}

/** The athlete's own earlier dose behind a coach's correction ("See what you wrote", docs/current/NUTRI2_PLAN.md 2.7): the dose row and when the athlete typed it. */
export interface DoseAmountVersion extends DoseAmountValues {
  dose_id: string;
  written_at: string;
}

/** What the screens read: the row, plus (only when staff wrote it) the athlete's own latest earlier dose from its supersedes_dose_id chain, else null. */
export interface DoseAmountRow extends DoseAmountBase {
  athlete_version: DoseAmountVersion | null;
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

/** The nearest earlier dose WRITTEN BY THE ATHLETE in the supersedes_dose_id chains of these doses (never the dose itself, never a staff dose): start_id -> that dose. */
async function chainVersions(doseIds: readonly string[], organizationId: string, athleteId: string): Promise<Map<string, DoseAmountVersion>> {
  const versions = new Map<string, DoseAmountVersion>();
  if (doseIds.length === 0) return versions;
  const found = await query<DoseAmountVersion & { start_id: string }>(
    `with recursive chain(start_id, cur_id, depth) as (
       select d.dose_id, d.supersedes_dose_id, 1
         from pilot.athlete_supplement_dose_amounts d
        where d.organization_id = $1 and d.athlete_id = $2 and d.dose_id = any($3::text[])
       union all
       select c.start_id, p.supersedes_dose_id, c.depth + 1
         from chain c
         join pilot.athlete_supplement_dose_amounts p on p.organization_id = $1 and p.athlete_id = $2 and p.dose_id = c.cur_id
     )
     select distinct on (c.start_id) c.start_id, d.dose_id, d.amount::float8 as amount, d.unit, d.per, d.split, d.created_at as written_at
       from chain c
       join pilot.athlete_supplement_dose_amounts d on d.organization_id = $1 and d.athlete_id = $2 and d.dose_id = c.cur_id
       left join pilot.accounts w on w.organization_id = d.organization_id and w.account_id = d.created_by_account_id
      where w.athlete_id is not distinct from d.athlete_id
      order by c.start_id, c.depth`,
    [organizationId, athleteId, [...doseIds]],
  );
  for (const row of found) {
    versions.set(row.start_id, { dose_id: row.dose_id, amount: row.amount, unit: row.unit, per: row.per, split: row.split, written_at: row.written_at });
  }
  return versions;
}

/** The dose in force on the nearest OLDER version of this entry (the dose a corrected entry carries), as IN_FORCE_SQL picks it: nearest entry first, the dose nothing replaces. Null when no older version has a dose. */
async function carriedDoseOf(
  useId: string,
  organizationId: string,
  athleteId: string,
): Promise<(DoseAmountVersion & { use_id: string; supersedes_dose_id: string | null; written_by: 'athlete' | 'staff' }) | null> {
  const rows = await query<DoseAmountVersion & { use_id: string; supersedes_dose_id: string | null; written_by: 'athlete' | 'staff' }>(
    `with recursive older(use_id, depth) as (
       select u.supersedes_use_id, 1
         from pilot.athlete_supplement_uses u
        where u.organization_id = $1 and u.athlete_id = $2 and u.use_id = $3 and u.supersedes_use_id is not null
       union all
       select u.supersedes_use_id, o.depth + 1
         from older o
         join pilot.athlete_supplement_uses u on u.organization_id = $1 and u.athlete_id = $2 and u.use_id = o.use_id
        where u.supersedes_use_id is not null
     )
     select d.dose_id, d.use_id, d.supersedes_dose_id, d.amount::float8 as amount, d.unit, d.per, d.split, d.created_at as written_at,
            case when w.athlete_id is not distinct from d.athlete_id then 'athlete' else 'staff' end as written_by
       from older o
       join pilot.athlete_supplement_dose_amounts d on d.organization_id = $1 and d.athlete_id = $2 and d.use_id = o.use_id
        and not exists (select 1 from pilot.athlete_supplement_dose_amounts s where s.organization_id = d.organization_id and s.supersedes_dose_id = d.dose_id)
       left join pilot.accounts w on w.organization_id = d.organization_id and w.account_id = d.created_by_account_id
      order by o.depth, d.created_at desc, d.dose_id desc
      limit 1`,
    [organizationId, athleteId, useId],
  );
  return rows[0] ?? null;
}

/**
 * The athlete's own dose behind a coach dose that REPLACED A CARRIED DOSE (S2b; App Overwatch 2026-12-20, amending the S2 rule). Such a dose starts its own chain (a carry leaves
 * supersedes_dose_id null), so its own chain holds no athlete dose; the value to keep visible is the one the athlete had typed on the older entry:
 *   - the carried dose was written by the athlete: that dose;
 *   - the carried dose was a coach's: the athlete's latest earlier dose in THAT dose's own chain, and, if its chain holds none, whatever the carry behind its chain's root gives,
 *     further back along the older entries (bounded at 12 hops, then null); null when no athlete dose exists anywhere back there.
 * A carried dose that nobody replaced is not asked about here (it is not a coach's replacement): it keeps only the version from its own chain.
 */
async function carriedVersion(useId: string, organizationId: string, athleteId: string): Promise<DoseAmountVersion | null> {
  let at = useId;
  for (let hops = 0; hops < 12; hops += 1) {
    const carried = await carriedDoseOf(at, organizationId, athleteId);
    if (!carried) return null;
    if (carried.written_by === 'athlete') return { dose_id: carried.dose_id, amount: carried.amount, unit: carried.unit, per: carried.per, split: carried.split, written_at: carried.written_at };
    const own = (await chainVersions([carried.dose_id], organizationId, athleteId)).get(carried.dose_id);
    if (own) return own;
    // No athlete dose in that coach dose's own chain: the chain lives on ONE entry (carried.use_id) and its root, a coach dose, replaced a carry or was a seed, so the next
    // older version of that entry is the next place to look (a seed with nothing behind it ends the walk at the top of this loop).
    at = carried.use_id;
  }
  return null;
}

/**
 * For each dose a STAFF member wrote, the athlete's own latest earlier dose in ITS OWN supersedes_dose_id chain (App Overwatch 2026-12-20: the chain). A dose CARRIED forward from
 * an older version of the entry is not a link in that chain (a carry leaves supersedes_dose_id null: writeDoseAmount starts the newer entry's own first row), so:
 *   - a carried dose nobody replaced gets nothing from the older entry (an athlete dose: null; a coach dose: only the version from its own chain);
 *   - a coach dose that REPLACED a carried dose, with no athlete dose in its own chain, takes the athlete's dose from the carry (carriedVersion, S2b).
 * null also when no athlete dose exists to show, and for every row the athlete wrote (no query then). One chain query per list, plus a carry read only for a coach dose that
 * replaced a carried dose. A writer whose account cannot be found reads 'staff' (the safe side, as written_by does). Its own module, not athleteNutritionLogs.ts.
 */
async function withAthleteVersions(rows: DoseAmountBase[], organizationId: string, athleteId: string): Promise<DoseAmountRow[]> {
  const staff = rows.filter((row) => row.written_by === 'staff');
  const versions = await chainVersions(staff.map((row) => row.dose_id), organizationId, athleteId);
  // A coach dose typed for THIS entry (typed_for_use_id null) whose chain holds no athlete dose: its chain's root replaced a carried dose (or was a seed), however many times a coach
  // has corrected it since (the whole chain sits on this entry), so the athlete's dose is found the same way, from this entry. A carried coach dose (typed_for_use_id set) is not
  // asked: nobody replaced it on this entry.
  for (const row of staff) {
    if (versions.has(row.dose_id) || row.typed_for_use_id !== null) continue;
    const carried = await carriedVersion(row.use_id, organizationId, athleteId);
    if (carried) versions.set(row.dose_id, carried);
  }
  return rows.map((row) => ({ ...row, athlete_version: row.written_by === 'staff' ? versions.get(row.dose_id) ?? null : null }));
}

/**
 * For a row that was just SAVED: the same shape the reader gives, but never an error. The save has committed; a failed derived read must not come back as a 500 (the client
 * would send it again and write a second correction). On failure the row comes back with athlete_version null and the failure is logged with ids only.
 */
async function withAthleteVersionSoft(organizationId: string, athleteId: string, saved: DoseAmountBase): Promise<DoseAmountRow> {
  try {
    return (await withAthleteVersions([saved], organizationId, athleteId))[0];
  } catch (error) {
    console.error('athlete version read failed after a save', { kind: 'supplement_dose', organization_id: organizationId, athlete_id: athleteId, error: error instanceof Error ? error.name : 'unknown' });
    return { ...saved, athlete_version: null };
  }
}

/** The doses in force for an athlete's current supplement entries, newest first, without athlete_version: the rules module reads this and needs no versions. */
export async function listDoseAmounts(organizationId: string, athleteId: string): Promise<{ doses: DoseAmountBase[]; more: boolean }> {
  const rows = await query<DoseAmountBase>(IN_FORCE_SQL, [organizationId, athleteId, null]);
  return { doses: rows.slice(0, DOSE_AMOUNT_LIST_LIMIT), more: rows.length > DOSE_AMOUNT_LIST_LIMIT };
}

/** The same list with the athlete's own earlier dose behind each staff correction: what the athlete's and the coach's screens read. */
export async function listDoseAmountsWithVersions(organizationId: string, athleteId: string): Promise<{ doses: DoseAmountRow[]; more: boolean }> {
  const list = await listDoseAmounts(organizationId, athleteId);
  return { doses: await withAthleteVersions(list.doses, organizationId, athleteId), more: list.more };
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
): Promise<DoseAmountBase> {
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
    const saved = await client.query<DoseAmountBase>(IN_FORCE_SQL, [organizationId, athleteId, useId]);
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
export async function saveOwnDoseAmount(
  actor: ActorIdentity,
  athleteId: string,
  useId: string,
  values: DoseAmountValues,
  now: Date = new Date(),
): Promise<DoseAmountRow> {
  return withAthleteVersionSoft(actor.organizationId, athleteId, await writeDoseAmount(actor, athleteId, useId, values, false, now));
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
  return listDoseAmountsWithVersions(actor.organizationId, athleteId);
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
  return withAthleteVersionSoft(actor.organizationId, athleteId, await writeDoseAmount(actor, athleteId, useId, values, true, now));
}
