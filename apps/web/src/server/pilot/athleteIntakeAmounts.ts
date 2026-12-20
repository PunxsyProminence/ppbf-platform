import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { gymDayIso } from '@/src/lib/gymTime';
import { INTAKE_ENERGY_MAX_KCAL, INTAKE_FLUID_MAX_ML, INTAKE_GRAMS_MAX } from '@/src/shared/nutritionLogLimits';

import type { ActorIdentity } from './access';
import { assertTargetAccess } from './athleteNutritionTargets';
import { writePilotAuditEvent } from './audit';
import { query, withTransaction } from './db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';

/**
 * An athlete's own NUMBERS for one gym day: energy, protein, carbohydrate, fat and fluid (lane NUTRI-2, N2-7 part a; docs/current/NUTRI2_PLAN.md
 * sections 2.1, 3 and 4.2; the owner's "B" ruling of 2026-12-19, OD-2026-12-19-001). One table, pilot.athlete_intake_amounts (migration M3),
 * beside the words table of NUTRI-1 (athleteNutritionLogs.ts), which this module neither imports nor changes.
 *
 * A TYPED FACT. Nothing here adds up, scores, compares or alerts: a day's numbers go in as typed and come out as stored, null where not reported.
 * Targets, bands and alerts are other modules (N2-8a).
 *
 * WHO. Two routes import this module. The athlete's own (app/api/pilot/athlete/intake-amounts) runs requireRole(athlete), takes the athlete id from the
 * athlete's own sign-in and runs assertActorCanAccessAthlete before it calls here. The staff route (app/api/pilot/coach/athlete-intake-amounts) runs
 * requireRole, and the staff functions below then run assertTargetAccess (the targets module's gate: an ACTIVE membership as coach, organization admin or
 * admin in this gym, then assertActorCanAccessAthlete for the athlete named): a second, independent check of the active membership at the data, as the other
 * NUTRI-2 routes do. The session already stops an ended membership (auth.ts readSession joins organization_memberships with active_flag = true), so this is
 * defence in depth; assertActorCanAccessAthlete alone does not look at membership. Staff READ; only a COACH corrects, and never creates a first row (the body-mass split).
 * A parent reads none of it here. athleteNutritionAmountsNoReaderYet.test.ts holds the list of importers.
 *
 * APPEND ONLY. A correction is a NEW row that points at the one it replaces (supersedes_amount_id) and the original stays. There is no UPDATE and no
 * DELETE of the table in this file. Readers show only rows nothing replaces. No time window. A correction of a row already corrected is a 409.
 *
 * BLANK IS NOT GIVEN. A missing or null value is stored as NULL; an empty string or any other non-number is refused (400). A first row for a day with nothing in it is refused (400); a correction may clear
 * every field. A grams value with more than one decimal is refused, not rounded in silence.
 *
 * THE DAY. The gym's day (gymDayIso). A first row is for today only; a correction keeps the day of the row it replaces. A second first row for a day is a
 * 409 that tells the athlete to correct it.
 *
 * "Corrected by your coach" (plan 2.7): every row returns written_by ('athlete' when the writer's account is this athlete's own, else 'staff') and written_at.
 *
 * AUDIT. One audit row per save in the same transaction, entity 'athlete_intake_amount', ids only (the numbers stay in the table), shadow_mirror false.
 */

export const INTAKE_AMOUNT_LIST_LIMIT = 200;
const AUDIT_ENTITY = 'athlete_intake_amount';
const UNIQUE_VIOLATION = '23505';

export interface IntakeAmountValues {
  energy_kcal: number | null;
  protein_g: number | null;
  carbohydrate_g: number | null;
  fat_g: number | null;
  fluid_ml: number | null;
}

/** The row as the table holds it: no athlete_version (that is a derived read, below). */
export interface IntakeAmountBase extends IntakeAmountValues {
  amount_id: string;
  logged_on: string;
  supersedes_amount_id: string | null;
  written_by: 'athlete' | 'staff';
  written_at: string;
}

/** The athlete's own earlier numbers behind a coach's correction ("See what you wrote", docs/current/NUTRI2_PLAN.md 2.7): the row, its numbers and when the athlete wrote them. */
export interface IntakeAmountVersion extends IntakeAmountValues {
  amount_id: string;
  written_at: string;
}

/** What the screens read: the row, plus (only when staff wrote it) the athlete's own latest earlier version from the same chain, else null. */
export interface IntakeAmountRow extends IntakeAmountBase {
  athlete_version: IntakeAmountVersion | null;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === 'object' && !Array.isArray(body);
}

function idField(input: Record<string, unknown>, field: string): Parsed<string | null> {
  const raw = input[field];
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > 100) return { ok: false, error: `${field} must be the id of an entry.` };
  return { ok: true, value: raw.trim() };
}

/** A number or null; `decimals` is how many decimal places the column keeps (0 = a whole number). A value past the bounds or the places is refused. */
function amountField(input: Record<string, unknown>, field: string, max: number, decimals: 0 | 1): Parsed<number | null> {
  const raw = input[field];
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, error: `${field} must be a number, or left out.` };
  if (raw < 0 || raw > max) return { ok: false, error: `${field} must be between 0 and ${max}.` };
  const scaled = raw * 10 ** decimals;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-9) {
    return { ok: false, error: decimals === 0 ? `${field} must be a whole number.` : `${field} can have one decimal place at most.` };
  }
  return { ok: true, value: Math.round(scaled) / 10 ** decimals };
}

/**
 * The values to store, and the row they correct (null for a day's first row), or the reason the body is refused. Pure. A first row with nothing in it is
 * refused here; a correction may clear every field.
 */
export function parseIntakeAmountsBody(
  body: unknown,
): { ok: true; correctsAmountId: string | null; values: IntakeAmountValues } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: 'Send the day as a JSON object.' };
  const corrects = idField(body, 'corrects_amount_id');
  if (!corrects.ok) return corrects;

  const parsed = {
    energy_kcal: amountField(body, 'energy_kcal', INTAKE_ENERGY_MAX_KCAL, 0),
    protein_g: amountField(body, 'protein_g', INTAKE_GRAMS_MAX, 1),
    carbohydrate_g: amountField(body, 'carbohydrate_g', INTAKE_GRAMS_MAX, 1),
    fat_g: amountField(body, 'fat_g', INTAKE_GRAMS_MAX, 1),
    fluid_ml: amountField(body, 'fluid_ml', INTAKE_FLUID_MAX_ML, 0),
  };
  for (const field of Object.values(parsed)) if (!field.ok) return field;
  const values = {
    energy_kcal: (parsed.energy_kcal as { value: number | null }).value,
    protein_g: (parsed.protein_g as { value: number | null }).value,
    carbohydrate_g: (parsed.carbohydrate_g as { value: number | null }).value,
    fat_g: (parsed.fat_g as { value: number | null }).value,
    fluid_ml: (parsed.fluid_ml as { value: number | null }).value,
  };
  if (corrects.value === null && Object.values(values).every((value) => value === null)) {
    return { ok: false, error: 'Enter at least one number before saving the day.' };
  }
  return { ok: true, correctsAmountId: corrects.value, values };
}

// numeric(6,1) comes back from pg as text; the columns are cast to float8 so the route returns numbers.
const COLUMNS = `i.amount_id, i.logged_on::text as logged_on, i.energy_kcal, i.protein_g::float8 as protein_g,
  i.carbohydrate_g::float8 as carbohydrate_g, i.fat_g::float8 as fat_g, i.fluid_ml, i.supersedes_amount_id,
  case when w.athlete_id is not distinct from i.athlete_id then 'athlete' else 'staff' end as written_by,
  i.created_at as written_at`;
const WRITER_JOIN = `left join pilot.accounts w on w.organization_id = i.organization_id and w.account_id = i.created_by_account_id`;

/**
 * For each row a STAFF member wrote, the athlete's own latest earlier version in its supersedes_amount_id chain (docs/current/NUTRI2_PLAN.md 2.7, "See what you wrote");
 * null when staff wrote the first row too, and null for every row the athlete wrote (no query then). One query per list, however many rows. A row whose writer account cannot
 * be found reads 'staff' (the safe side, as written_by does) and so also gets its earlier athlete version. Its own module, not athleteNutritionLogs.ts (this module imports
 * nothing from that one; the same rule, written again for these numbers).
 */
async function withAthleteVersions(rows: IntakeAmountBase[], organizationId: string, athleteId: string): Promise<IntakeAmountRow[]> {
  const staffIds = rows.filter((row) => row.written_by === 'staff').map((row) => row.amount_id);
  const versions = new Map<string, IntakeAmountVersion>();
  if (staffIds.length > 0) {
    const found = await query<IntakeAmountBase & { start_id: string }>(
      `with recursive chain(start_id, cur_id, depth) as (
         select i.amount_id, i.supersedes_amount_id, 1
           from pilot.athlete_intake_amounts i
          where i.organization_id = $1 and i.athlete_id = $2 and i.amount_id = any($3::text[])
         union all
         select c.start_id, p.supersedes_amount_id, c.depth + 1
           from chain c
           join pilot.athlete_intake_amounts p on p.organization_id = $1 and p.athlete_id = $2 and p.amount_id = c.cur_id
       )
       select distinct on (c.start_id) c.start_id, ${COLUMNS}
         from chain c
         join pilot.athlete_intake_amounts i on i.organization_id = $1 and i.athlete_id = $2 and i.amount_id = c.cur_id
         ${WRITER_JOIN}
        where w.athlete_id is not distinct from i.athlete_id
        order by c.start_id, c.depth`,
      [organizationId, athleteId, staffIds],
    );
    for (const row of found) {
      versions.set(row.start_id, {
        amount_id: row.amount_id, energy_kcal: row.energy_kcal, protein_g: row.protein_g, carbohydrate_g: row.carbohydrate_g,
        fat_g: row.fat_g, fluid_ml: row.fluid_ml, written_at: row.written_at,
      });
    }
  }
  return rows.map((row) => ({ ...row, athlete_version: row.written_by === 'staff' ? versions.get(row.amount_id) ?? null : null }));
}

/**
 * For a row that was just SAVED: the same shape the reader gives, but never an error. The save has committed; a failed derived read must not come back as a 500 (the client
 * would send it again and write a second correction: the rule of withAthleteVersionSoft in athleteNutritionLogs.ts). On failure the row comes back with athlete_version null and
 * the failure is logged with ids only (the error's name, never its message).
 */
async function withAthleteVersionSoft(organizationId: string, athleteId: string, saved: IntakeAmountBase): Promise<IntakeAmountRow> {
  try {
    return (await withAthleteVersions([saved], organizationId, athleteId))[0];
  } catch (error) {
    console.error('athlete version read failed after a save', { kind: 'intake_amount', organization_id: organizationId, athlete_id: athleteId, error: error instanceof Error ? error.name : 'unknown' });
    return { ...saved, athlete_version: null };
  }
}

/** The athlete's days with the athlete's own earlier version behind each staff correction: what the athlete's and the coach's screens read. */
export async function listIntakeAmountDaysWithVersions(
  organizationId: string,
  athleteId: string,
): Promise<{ days: IntakeAmountRow[]; more: boolean }> {
  const list = await listIntakeAmountDays(organizationId, athleteId);
  return { days: await withAthleteVersions(list.days, organizationId, athleteId), more: list.more };
}

/** The athlete's days, the current row of each (nothing replaces it), newest day first. Without athlete_version: the rules module reads this and needs no versions. */
export async function listIntakeAmountDays(
  organizationId: string,
  athleteId: string,
): Promise<{ days: IntakeAmountBase[]; more: boolean }> {
  const rows = await query<IntakeAmountBase>(
    `select ${COLUMNS}
       from pilot.athlete_intake_amounts i
       ${WRITER_JOIN}
      where i.organization_id = $1 and i.athlete_id = $2
        and not exists (
          select 1 from pilot.athlete_intake_amounts s
           where s.organization_id = i.organization_id and s.supersedes_amount_id = i.amount_id)
      order by i.logged_on desc, i.amount_id desc
      limit ${INTAKE_AMOUNT_LIST_LIMIT + 1}`,
    [organizationId, athleteId],
  );
  return { days: rows.slice(0, INTAKE_AMOUNT_LIST_LIMIT), more: rows.length > INTAKE_AMOUNT_LIST_LIMIT };
}

function isUniqueViolation(error: unknown, index: string): boolean {
  const failure = error as { code?: string; constraint?: string } | null;
  return failure?.code === UNIQUE_VIOLATION && failure.constraint === index;
}

/** FOR SHARE conflicts with the soft delete's UPDATE: a delete under way makes this wait. */
async function assertLiveAthlete(client: PoolClient, organizationId: string, athleteId: string) {
  const athlete = await client.query<{ deleted_at: string | null }>(
    `select deleted_at from pilot.athletes where organization_id = $1 and athlete_id = $2 for share`,
    [organizationId, athleteId],
  );
  if (!athlete.rows[0] || athlete.rows[0].deleted_at !== null) throw noSuchDay();
}

const noSuchDay = () => new NotFoundError('No such entry.', 'ATHLETE_INTAKE_AMOUNT_NOT_FOUND');
const staleDay = () =>
  new ConflictError('This day was already corrected. Reload it and correct the newest one.', 'ATHLETE_INTAKE_AMOUNT_STALE');
const dayAlreadyHasEntry = () =>
  new ConflictError('This day already has numbers. Correct them instead of adding new ones.', 'ATHLETE_INTAKE_AMOUNT_DAY_EXISTS');

async function writeIntakeAmounts(
  actor: ActorIdentity,
  athleteId: string,
  correctsAmountId: string | null,
  values: IntakeAmountValues,
  now: Date,
): Promise<IntakeAmountBase> {
  const organizationId = actor.organizationId;
  const amountId = randomUUID();
  return withTransaction(async (client: PoolClient) => {
    await assertLiveAthlete(client, organizationId, athleteId);
    let loggedOn: string;
    if (correctsAmountId !== null) {
      const target = await client.query<{ logged_on: string }>(
        `select logged_on::text as logged_on from pilot.athlete_intake_amounts
          where organization_id = $1 and athlete_id = $2 and amount_id = $3 for update`,
        [organizationId, athleteId, correctsAmountId],
      );
      if (!target.rows[0]) throw noSuchDay();
      const replaced = await client.query(
        `select 1 from pilot.athlete_intake_amounts where organization_id = $1 and supersedes_amount_id = $2`,
        [organizationId, correctsAmountId],
      );
      if (replaced.rows[0]) throw staleDay();
      loggedOn = target.rows[0].logged_on;
    } else {
      const today = gymDayIso(now);
      if (!today) throw new Error('Could not read the gym day');
      loggedOn = today;
    }
    try {
      await client.query(
        `insert into pilot.athlete_intake_amounts
           (organization_id, amount_id, athlete_id, logged_on, energy_kcal, protein_g, carbohydrate_g, fat_g, fluid_ml,
            supersedes_amount_id, created_by_account_id, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          organizationId, amountId, athleteId, loggedOn, values.energy_kcal, values.protein_g, values.carbohydrate_g,
          values.fat_g, values.fluid_ml, correctsAmountId, actor.accountId, now,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, 'idx_athlete_intake_amounts_day_root')) throw dayAlreadyHasEntry();
      if (isUniqueViolation(error, 'idx_athlete_intake_amounts_successor')) throw staleDay();
      throw error;
    }
    const saved = await client.query<IntakeAmountBase>(
      `select ${COLUMNS}
         from pilot.athlete_intake_amounts i
         ${WRITER_JOIN}
        where i.organization_id = $1 and i.amount_id = $2`,
      [organizationId, amountId],
    );
    const row = saved.rows[0];
    if (!row) throw new Error('Athlete intake amounts insert returned no row');
    await writePilotAuditEvent({
      event_type: correctsAmountId === null ? 'create' : 'update',
      actor_account_id: actor.accountId,
      actor_role: actor.role,
      organization_id: organizationId,
      entity_type: AUDIT_ENTITY,
      entity_id: amountId,
      details: { athlete_id: athleteId, amount_id: amountId, supersedes_amount_id: correctsAmountId },
      shadow_mirror: false,
    }, client);
    return row;
  });
}

/** The athlete's own save: today's first row, or a correction of one of their own days. The athlete id is the one the route bound from the sign-in. */
export async function saveOwnIntakeAmounts(
  actor: ActorIdentity,
  athleteId: string,
  correctsAmountId: string | null,
  values: IntakeAmountValues,
  now: Date = new Date(),
): Promise<IntakeAmountRow> {
  return withAthleteVersionSoft(actor.organizationId, athleteId, await writeIntakeAmounts(actor, athleteId, correctsAmountId, values, now));
}

/** The account that wrote each of these rows, for the COACH reader's writer names only (coachWriterNames.ts); never returned to a client. */
export async function readIntakeAmountWriterIds(organizationId: string, athleteId: string, ids: readonly string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const rows = await query<{ id: string; writer: string | null }>(
    `select amount_id as id, created_by_account_id as writer from pilot.athlete_intake_amounts where organization_id = $1 and athlete_id = $2 and amount_id = any($3::text[])`,
    [organizationId, athleteId, [...ids]],
  );
  return new Map(rows.map((row) => [row.id, row.writer]));
}

/** Staff read of one athlete's days: the targets module's gate first (active staff membership in this gym, and the athlete reachable), then the same list. */
export async function listIntakeAmountDaysAsStaff(
  actor: ActorIdentity,
  athleteId: string,
): Promise<{ days: IntakeAmountRow[]; more: boolean }> {
  await assertTargetAccess(actor, athleteId);
  return listIntakeAmountDaysWithVersions(actor.organizationId, athleteId);
}

/**
 * A COACH's correction of the current row of one of an athlete's days (any day); never a first row (the body-mass pattern, NUTRI-1 PR 8). The route has
 * already run requireRole(coach); the gate here is assertTargetAccess, and the membership it returns must be coach (an organization admin or admin reads
 * but does not correct). A new row, the original kept; the audit's actor is the coach.
 */
export async function correctIntakeAmountsAsCoach(
  actor: ActorIdentity,
  athleteId: string,
  correctsAmountId: string | null,
  values: IntakeAmountValues,
  now: Date = new Date(),
): Promise<IntakeAmountRow> {
  const role = await assertTargetAccess(actor, athleteId);
  if (role !== 'coach') throw new ForbiddenError('Only a coach may correct an athlete\'s numbers.', 'ATHLETE_INTAKE_AMOUNT_COACH_ONLY');
  if (correctsAmountId === null) {
    throw new ValidationError('A coach corrects an existing day; name it with corrects_amount_id.', 'ATHLETE_INTAKE_AMOUNT_INVALID');
  }
  return withAthleteVersionSoft(actor.organizationId, athleteId, await writeIntakeAmounts(actor, athleteId, correctsAmountId, values, now));
}
