import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { gymDayIso } from '@/src/lib/gymTime';
import {
  INTAKE_COACH_NOTE_MAX,
  INTAKE_NOTE_MAX,
  SUPPLEMENT_BATCH_MAX,
  SUPPLEMENT_DOSE_TEXT_MAX,
  SUPPLEMENT_LONG_ROAD_PICK_MAX,
  SUPPLEMENT_NOTE_MAX,
  SUPPLEMENT_PRODUCT_MAX,
  SUPPLEMENT_TIMINGS,
  type SupplementTiming,
} from '@/src/shared/nutritionLogLimits';

import type { ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
import { query, withTransaction } from './db';
import { ConflictError, NotFoundError, ValidationError } from './errors';

/**
 * The athlete's own food and supplements log (lane NUTRI-1, PR 7; docs/current/NUTRI1_PLAN.md
 * sections 2, 3 and 4.2; docs/current/NUTRI1_PR6_10_PLAN.md). Two tables from PRs 6a and 6b:
 * pilot.athlete_supplement_uses (one product over a date or a run of dates) and
 * pilot.athlete_intake_logs (one athlete's food, fluid and tolerance notes for one gym day, with
 * the optional note for the coach about body mass).
 *
 * WORDS ONLY. Nothing here stores, parses, adds up, compares or derives a number: no calories, no
 * macros, no dose value, no Long Road lookup. A dose is text the person wrote; the Long Road
 * information is a different route (PR 9) that this module neither imports nor reads
 * (athleteNutritionLogsNoReaderYet.test.ts).
 *
 * WHO. Only four routes import this module, each gated before it calls here: the athlete's own
 * (app/api/pilot/athlete/supplements and app/api/pilot/athlete/intake-log) bind the athlete id from
 * the athlete's own sign-in; the staff routes (app/api/pilot/coach/athlete-supplements and
 * app/api/pilot/coach/athlete-intake-logs, NUTRI-1 PR 8) run requireRole and
 * assertActorCanAccessAthlete for the athlete they name. Nothing in a request names an organization.
 * A youth logs their own (OD-2026-12-16-005 ruling 1). Staff READ (coach, organization admin, admin)
 * and a COACH corrects (never creates, and the organization admin and admin do not correct: the
 * body-mass split); the parent read is PR 10.
 *
 * APPEND ONLY. A correction is a NEW row that points at the one it replaces (supersedes_*), and
 * the original stays. There is no UPDATE and no DELETE of these tables in this file (a test reads
 * the source for it). Every reader here shows only rows nothing replaces. No time window: any day
 * and any entry may be corrected. A correction of a row that has already been corrected is
 * refused as a conflict (409): the person reloads and corrects the current one.
 *
 * BLANK IS NOT GIVEN. A text that is missing, null or only spaces is stored as NULL, and goes out
 * as null ("Not reported" on the screen). The product of a supplement is the one required text: a
 * blank product is refused (400), as is a first intake row for a day with nothing in it (a
 * correction may clear every field: that is a legitimate answer).
 *
 * THE DAY. An intake day is the gym's day (gymDayIso). A first intake row is for today at the gym
 * only; a correction keeps the day of the row it replaces and cannot change it (the table's own key
 * enforces that too). A second first row for the same day (a double tap, a second device) hits the
 * table's one-first-row-per-day index and is answered as a conflict that tells the athlete the day
 * already has an entry and to correct it.
 *
 * AUDIT. One audit row per save, in the same transaction, on entity 'athlete_supplement_use' or
 * 'athlete_intake_log', with ids only (the words stay in the table, as for the check-in and the
 * after-training log), shadow_mirror: false so nothing reaches the SHADOW event feed.
 */

export const NUTRITION_LIST_LIMIT = 200;

const SUPPLEMENT_AUDIT_ENTITY = 'athlete_supplement_use';
const INTAKE_AUDIT_ENTITY = 'athlete_intake_log';
const UNIQUE_VIOLATION = '23505';

export interface SupplementValues {
  product: string;
  batch_number: string | null;
  /** The day it began; null in a request means "not sent": today for a new entry, the original's day for a correction. */
  started_on: string | null;
  ended_on: string | null;
  dose_text: string | null;
  timing: SupplementTiming | null;
  note: string | null;
  long_road_pick: string | null;
}

/** Who wrote a row (NUTRI-2 plan 2.7): 'athlete' when the writer's account is the athlete's own, otherwise 'staff'. */
export type WrittenBy = 'athlete' | 'staff';

export interface SupplementEntry extends SupplementValues {
  started_on: string;
  use_id: string;
  supersedes_use_id: string | null;
  created_at: Date | string;
  written_by: WrittenBy;
  written_at: Date | string;
  /** Set only when this row was written by staff: the athlete's own latest earlier version in the same chain (null when there is none). */
  athlete_version: (SupplementValues & { use_id: string; written_at: Date | string }) | null;
}

export interface IntakeValues {
  intake_before: string | null;
  intake_during: string | null;
  intake_after: string | null;
  hydration_note: string | null;
  tolerance_note: string | null;
  body_mass_coach_note: string | null;
}

export interface IntakeRow extends IntakeValues {
  intake_id: string;
  /** The gym day (YYYY-MM-DD). */
  logged_on: string;
  supersedes_intake_id: string | null;
  created_at: Date | string;
  written_by: WrittenBy;
  written_at: Date | string;
  /** Set only when this row was written by staff: the athlete's own latest earlier version of the day (null when there is none). */
  athlete_version: (IntakeValues & { intake_id: string; written_at: Date | string }) | null;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Characters as Postgres char_length counts them (code points, not UTF-16 units). */
function characterCount(text: string): number {
  return [...text].length;
}

function isRecord(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === 'object' && !Array.isArray(body);
}

/** A trimmed text, or null for missing, null or blank; an error line for a wrong type, a null character or too long. */
function optionalText(input: Record<string, unknown>, field: string, max: number): Parsed<string | null> {
  const value = input[field];
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: `${field} must be text, or left out.` };
  if (value.includes('\u0000')) return { ok: false, error: `${field} must not contain a null character.` };
  const trimmed = value.trim();
  if (characterCount(trimmed) > max) return { ok: false, error: `${field} must be ${max} characters or fewer.` };
  return { ok: true, value: trimmed === '' ? null : trimmed };
}

/** A real calendar day as YYYY-MM-DD. */
function isCalendarDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

function optionalDay(input: Record<string, unknown>, field: string): Parsed<string | null> {
  const value = input[field];
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string' || !isCalendarDay(value)) {
    return { ok: false, error: `${field} must be a date as YYYY-MM-DD, or left out.` };
  }
  return { ok: true, value };
}

function idField(input: Record<string, unknown>, field: string): Parsed<string | null> {
  const value = input[field];
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\u0000')) {
    return { ok: false, error: `${field} is not an id.` };
  }
  return { ok: true, value: value.trim() };
}

/**
 * The supplement entry to store, and the entry it corrects (null for a new one), or the reason the
 * body is refused. Pure. Any athlete_id or organization_id in the body is ignored: the route binds
 * those. A correction sends the whole entry again (what is sent is what is stored).
 */
export function parseSupplementBody(
  body: unknown,
): { ok: true; correctsUseId: string | null; values: SupplementValues } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: 'Send the entry as a JSON object.' };

  const corrects = idField(body, 'corrects_use_id');
  if (!corrects.ok) return corrects;

  const rawProduct = body.product;
  if (typeof rawProduct !== 'string') return { ok: false, error: 'product is required.' };
  if (rawProduct.includes('\u0000')) return { ok: false, error: 'product must not contain a null character.' };
  const product = rawProduct.trim();
  if (product === '') return { ok: false, error: 'product is required.' };
  if (characterCount(product) > SUPPLEMENT_PRODUCT_MAX) {
    return { ok: false, error: `product must be ${SUPPLEMENT_PRODUCT_MAX} characters or fewer.` };
  }

  const batch = optionalText(body, 'batch_number', SUPPLEMENT_BATCH_MAX);
  if (!batch.ok) return batch;
  const dose = optionalText(body, 'dose_text', SUPPLEMENT_DOSE_TEXT_MAX);
  if (!dose.ok) return dose;
  const note = optionalText(body, 'note', SUPPLEMENT_NOTE_MAX);
  if (!note.ok) return note;
  const pick = optionalText(body, 'long_road_pick', SUPPLEMENT_LONG_ROAD_PICK_MAX);
  if (!pick.ok) return pick;

  const startedOn = optionalDay(body, 'started_on');
  if (!startedOn.ok) return startedOn;
  const endedOn = optionalDay(body, 'ended_on');
  if (!endedOn.ok) return endedOn;
  // A new entry starts today when no start is sent; a correction that sends none keeps the original's start
  // (the module resolves it). The end is checked against the start sent, or here against today's default for a
  // new entry; saveOwnSupplementEntry checks it again against the resolved start.
  const started = startedOn.value;
  if (started !== null && endedOn.value !== null && endedOn.value < started) {
    return { ok: false, error: 'ended_on must be on or after started_on.' };
  }

  const timing = body.timing;
  let timingValue: SupplementTiming | null = null;
  if (timing !== undefined && timing !== null && timing !== '') {
    if (typeof timing !== 'string' || !(SUPPLEMENT_TIMINGS as readonly string[]).includes(timing)) {
      return { ok: false, error: `timing must be one of ${SUPPLEMENT_TIMINGS.join(', ')}, or left out.` };
    }
    timingValue = timing as SupplementTiming;
  }

  return {
    ok: true,
    correctsUseId: corrects.value,
    values: {
      product,
      batch_number: batch.value,
      started_on: started,
      ended_on: endedOn.value,
      dose_text: dose.value,
      timing: timingValue,
      note: note.value,
      long_road_pick: pick.value,
    },
  };
}

const INTAKE_TEXT_FIELDS = [
  ['intake_before', INTAKE_NOTE_MAX],
  ['intake_during', INTAKE_NOTE_MAX],
  ['intake_after', INTAKE_NOTE_MAX],
  ['hydration_note', INTAKE_NOTE_MAX],
  ['tolerance_note', INTAKE_NOTE_MAX],
  ['body_mass_coach_note', INTAKE_COACH_NOTE_MAX],
] as const;

/**
 * The intake values to store, and the row they correct (null for a day's first row), or the reason
 * the body is refused. Pure. A first row with nothing in it is refused here; a correction may clear
 * every field.
 */
export function parseIntakeBody(
  body: unknown,
): { ok: true; correctsIntakeId: string | null; values: IntakeValues } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: 'Send the day as a JSON object.' };
  const corrects = idField(body, 'corrects_intake_id');
  if (!corrects.ok) return corrects;

  const values: IntakeValues = {
    intake_before: null,
    intake_during: null,
    intake_after: null,
    hydration_note: null,
    tolerance_note: null,
    body_mass_coach_note: null,
  };
  for (const [field, max] of INTAKE_TEXT_FIELDS) {
    const parsed = optionalText(body, field, max);
    if (!parsed.ok) return parsed;
    values[field] = parsed.value;
  }
  if (corrects.value === null && Object.values(values).every((value) => value === null)) {
    return { ok: false, error: 'Write something in at least one box before saving the day.' };
  }
  return { ok: true, correctsIntakeId: corrects.value, values };
}

/**
 * 'athlete' when the writer's account is this athlete's own, else 'staff' (plan 2.7). A scalar subquery rather than a join so the same column list works in a
 * RETURNING clause. A row whose writer account cannot be found reads 'staff': the safe side, it never claims the athlete wrote what we cannot show they wrote.
 */
const writtenByColumn = (alias: string): string =>
  `case when (select w.athlete_id from pilot.accounts w where w.organization_id = ${alias}.organization_id and w.account_id = ${alias}.created_by_account_id)
        is not distinct from ${alias}.athlete_id then 'athlete' else 'staff' end`;

const SUPPLEMENT_COLUMNS = `u.use_id, u.product, u.batch_number, u.started_on::text as started_on, u.ended_on::text as ended_on,
       u.dose_text, u.timing, u.note, u.long_road_pick, u.supersedes_use_id, u.created_at,
       ${writtenByColumn('u')} as written_by, u.created_at as written_at`;

const INTAKE_COLUMNS = `i.intake_id, i.logged_on::text as logged_on, i.intake_before, i.intake_during, i.intake_after,
       i.hydration_note, i.tolerance_note, i.body_mass_coach_note, i.supersedes_intake_id, i.created_at,
       ${writtenByColumn('i')} as written_by, i.created_at as written_at`;

type RowWithoutVersion<T> = Omit<T, 'athlete_version'>;

/**
 * For each row a staff member wrote, the athlete's own latest earlier version in its chain (plan 2.7: "See what you wrote"); null when staff wrote the first
 * row too. Rows the athlete wrote get null. One query per list, however many rows.
 */
async function withAthleteVersions<T extends { written_by: WrittenBy; created_at: Date | string }>(
  rows: Array<RowWithoutVersion<T> & { written_by: WrittenBy }>,
  spec: { table: string; id: string; supersedes: string; alias: string; columns: string; pick: (row: Record<string, unknown>) => unknown },
  organizationId: string,
  athleteId: string,
): Promise<T[]> {
  const idOf = (row: RowWithoutVersion<T>): string => (row as unknown as Record<string, string>)[spec.id];
  const staffIds = rows.filter((row) => row.written_by === 'staff').map(idOf);
  const versions = new Map<string, unknown>();
  if (staffIds.length > 0) {
    const { id, supersedes, table, alias, columns } = spec;
    const found = await query<Record<string, unknown> & { start_id: string }>(
      `with recursive chain(start_id, cur_id, depth) as (
         select ${alias}.${id}, ${alias}.${supersedes}, 1
           from ${table} ${alias}
          where ${alias}.organization_id = $1 and ${alias}.athlete_id = $2 and ${alias}.${id} = any($3::text[])
         union all
         select c.start_id, p.${supersedes}, c.depth + 1
           from chain c
           join ${table} p on p.organization_id = $1 and p.athlete_id = $2 and p.${id} = c.cur_id
       )
       select distinct on (c.start_id) c.start_id, ${columns}
         from chain c
         join ${table} ${alias} on ${alias}.organization_id = $1 and ${alias}.athlete_id = $2 and ${alias}.${id} = c.cur_id
        where ${writtenByColumn(alias)} = 'athlete'
        order by c.start_id, c.depth`,
      [organizationId, athleteId, staffIds],
    );
    for (const row of found) versions.set(row.start_id, spec.pick(row));
  }
  return rows.map((row) => ({ ...row, athlete_version: row.written_by === 'staff' ? versions.get(idOf(row)) ?? null : null }) as unknown as T);
}

const INTAKE_VERSION = (organizationId: string, athleteId: string) => (rows: Array<RowWithoutVersion<IntakeRow>>) =>
  withAthleteVersions<IntakeRow>(rows, {
    table: 'pilot.athlete_intake_logs', id: 'intake_id', supersedes: 'supersedes_intake_id', alias: 'i', columns: INTAKE_COLUMNS,
    pick: (row) => ({
      intake_id: row.intake_id, intake_before: row.intake_before, intake_during: row.intake_during, intake_after: row.intake_after,
      hydration_note: row.hydration_note, tolerance_note: row.tolerance_note, body_mass_coach_note: row.body_mass_coach_note, written_at: row.written_at,
    }),
  }, organizationId, athleteId);

/**
 * For a row that was just SAVED: the same fields the readers give, but never an error. The save has committed; a failed derived read must not come back as a 500
 * (the client would re-send it and write a second correction: the rule App Overwatch set for the dose check, withDoseChecksSoft). On failure the row comes back with
 * athlete_version null and the failure is logged with ids only (the error's name, never its message).
 */
export async function withAthleteVersionSoft<T extends { athlete_version: unknown }>(
  kind: 'intake' | 'supplement',
  organizationId: string,
  athleteId: string,
  saved: Omit<T, 'athlete_version'> & { written_by: WrittenBy },
): Promise<T> {
  try {
    const rows = kind === 'intake'
      ? await INTAKE_VERSION(organizationId, athleteId)([saved as unknown as RowWithoutVersion<IntakeRow>])
      : await SUPPLEMENT_VERSION(organizationId, athleteId)([saved as unknown as RowWithoutVersion<SupplementEntry>]);
    return rows[0] as unknown as T;
  } catch (error) {
    console.error('athlete version read failed after a save', { kind, organization_id: organizationId, athlete_id: athleteId, error: error instanceof Error ? error.name : 'unknown' });
    return { ...saved, athlete_version: null } as unknown as T;
  }
}

const SUPPLEMENT_VERSION = (organizationId: string, athleteId: string) => (rows: Array<RowWithoutVersion<SupplementEntry>>) =>
  withAthleteVersions<SupplementEntry>(rows, {
    table: 'pilot.athlete_supplement_uses', id: 'use_id', supersedes: 'supersedes_use_id', alias: 'u', columns: SUPPLEMENT_COLUMNS,
    pick: (row) => ({
      use_id: row.use_id, product: row.product, batch_number: row.batch_number, started_on: row.started_on, ended_on: row.ended_on,
      dose_text: row.dose_text, timing: row.timing, note: row.note, long_road_pick: row.long_road_pick, written_at: row.written_at,
    }),
  }, organizationId, athleteId);

/** One athlete's current supplement entries (nothing replaces them), newest start first. The caller has run the route's gate. */
export async function listSupplementEntries(
  organizationId: string,
  athleteId: string,
): Promise<{ entries: SupplementEntry[]; more: boolean }> {
  const rows = await query<RowWithoutVersion<SupplementEntry>>(
    `select ${SUPPLEMENT_COLUMNS}
       from pilot.athlete_supplement_uses u
      where u.organization_id = $1 and u.athlete_id = $2
        and not exists (
          select 1 from pilot.athlete_supplement_uses s
           where s.organization_id = u.organization_id and s.supersedes_use_id = u.use_id)
      order by u.started_on desc, u.created_at desc, u.use_id desc
      limit ${NUTRITION_LIST_LIMIT + 1}`,
    [organizationId, athleteId],
  );
  return { entries: await SUPPLEMENT_VERSION(organizationId, athleteId)(rows.slice(0, NUTRITION_LIST_LIMIT)), more: rows.length > NUTRITION_LIST_LIMIT };
}

/** One athlete's current intake row for each day (nothing replaces it), newest day first. */
export async function listIntakeDays(
  organizationId: string,
  athleteId: string,
): Promise<{ days: IntakeRow[]; more: boolean }> {
  const rows = await query<RowWithoutVersion<IntakeRow>>(
    `select ${INTAKE_COLUMNS}
       from pilot.athlete_intake_logs i
      where i.organization_id = $1 and i.athlete_id = $2
        and not exists (
          select 1 from pilot.athlete_intake_logs s
           where s.organization_id = i.organization_id and s.supersedes_intake_id = i.intake_id)
      order by i.logged_on desc, i.intake_id desc
      limit ${NUTRITION_LIST_LIMIT + 1}`,
    [organizationId, athleteId],
  );
  return { days: await INTAKE_VERSION(organizationId, athleteId)(rows.slice(0, NUTRITION_LIST_LIMIT)), more: rows.length > NUTRITION_LIST_LIMIT };
}


/** The account that wrote each of these rows, for the COACH readers' writer names only (coachWriterNames.ts); never returned to a client. */
export async function readSupplementWriterIds(organizationId: string, athleteId: string, ids: readonly string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const rows = await query<{ id: string; writer: string | null }>(
    `select use_id as id, created_by_account_id as writer from pilot.athlete_supplement_uses where organization_id = $1 and athlete_id = $2 and use_id = any($3::text[])`,
    [organizationId, athleteId, [...ids]],
  );
  return new Map(rows.map((row) => [row.id, row.writer]));
}

/** The account that wrote each of these rows, for the COACH readers' writer names only (coachWriterNames.ts); never returned to a client. */
export async function readIntakeWriterIds(organizationId: string, athleteId: string, ids: readonly string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const rows = await query<{ id: string; writer: string | null }>(
    `select intake_id as id, created_by_account_id as writer from pilot.athlete_intake_logs where organization_id = $1 and athlete_id = $2 and intake_id = any($3::text[])`,
    [organizationId, athleteId, [...ids]],
  );
  return new Map(rows.map((row) => [row.id, row.writer]));
}

function isUniqueViolation(error: unknown, index: string): boolean {
  const failure = error as { code?: string; constraint?: string } | null;
  return failure?.code === UNIQUE_VIOLATION && failure.constraint === index;
}

/** FOR SHARE conflicts with the soft delete's UPDATE: a delete under way makes this wait. */
async function assertLiveAthlete(client: PoolClient, organizationId: string, athleteId: string, notFound: () => Error) {
  const athlete = await client.query<{ deleted_at: string | null }>(
    `select deleted_at from pilot.athletes where organization_id = $1 and athlete_id = $2 for share`,
    [organizationId, athleteId],
  );
  if (!athlete.rows[0] || athlete.rows[0].deleted_at !== null) throw notFound();
}

const noSuchEntry = () => new NotFoundError('No such entry.', 'ATHLETE_SUPPLEMENT_NOT_FOUND');
const staleEntry = () =>
  new ConflictError('This entry was already corrected. Reload it and correct the newest one.', 'ATHLETE_SUPPLEMENT_STALE');
const noSuchDay = () => new NotFoundError('No such entry.', 'ATHLETE_INTAKE_NOT_FOUND');
const staleDay = () =>
  new ConflictError('This day was already corrected. Reload it and correct the newest one.', 'ATHLETE_INTAKE_STALE');
const dayAlreadyHasEntry = () =>
  new ConflictError('This day already has an entry. Correct it instead of adding a new one.', 'ATHLETE_INTAKE_DAY_EXISTS');

/**
 * Adds a supplement entry, or (corrects_use_id) corrects one of the athlete's own current entries
 * with a new row. The athlete id is the one the route bound from the sign-in.
 */
async function writeSupplementEntry(
  actor: ActorIdentity,
  athleteId: string,
  correctsUseId: string | null,
  values: SupplementValues,
  now: Date = new Date(),
): Promise<SupplementEntry> {
  const organizationId = actor.organizationId;
  const useId = randomUUID();
  const written = await withTransaction(async (client: PoolClient) => {
    await assertLiveAthlete(client, organizationId, athleteId, noSuchEntry);
    let originalStart: string | null = null;
    if (correctsUseId !== null) {
      // The target must be this athlete's own, and FOR UPDATE makes a racing correction wait.
      const target = await client.query<{ started_on: string }>(
        `select started_on::text as started_on from pilot.athlete_supplement_uses
          where organization_id = $1 and athlete_id = $2 and use_id = $3 for update`,
        [organizationId, athleteId, correctsUseId],
      );
      if (!target.rows[0]) throw noSuchEntry();
      originalStart = target.rows[0].started_on;
      const replaced = await client.query(
        `select 1 from pilot.athlete_supplement_uses where organization_id = $1 and supersedes_use_id = $2`,
        [organizationId, correctsUseId],
      );
      if (replaced.rows[0]) throw staleEntry();
    }
    // No start sent: a new entry starts today at the gym, and a correction keeps the original's start (so
    // correcting only the dose does not move it).
    const today = gymDayIso(now);
    const startedOn = values.started_on ?? originalStart ?? today;
    if (!startedOn) throw new Error('Could not read the gym day');
    if (values.ended_on !== null && values.ended_on < startedOn) {
      throw new ValidationError('ended_on must be on or after started_on.', 'ATHLETE_SUPPLEMENT_INVALID');
    }
    let saved;
    try {
      saved = await client.query<RowWithoutVersion<SupplementEntry>>(
        `insert into pilot.athlete_supplement_uses as u
           (organization_id, use_id, athlete_id, product, batch_number, started_on, ended_on, dose_text, timing,
            note, long_road_pick, supersedes_use_id, created_by_account_id, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         returning ${SUPPLEMENT_COLUMNS}`,
        [
          organizationId, useId, athleteId, values.product, values.batch_number, startedOn, values.ended_on,
          values.dose_text, values.timing, values.note, values.long_road_pick, correctsUseId, actor.accountId, now,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, 'idx_athlete_supplement_uses_successor')) throw staleEntry();
      throw error;
    }
    const row = saved.rows[0];
    if (!row) throw new Error('Athlete supplement insert returned no row');
    await writePilotAuditEvent({
      event_type: correctsUseId === null ? 'create' : 'update',
      actor_account_id: actor.accountId,
      actor_role: actor.role,
      organization_id: organizationId,
      entity_type: SUPPLEMENT_AUDIT_ENTITY,
      entity_id: useId,
      details: { athlete_id: athleteId, use_id: useId, supersedes_use_id: correctsUseId },
      shadow_mirror: false,
    }, client);
    return row;
  });
  // Saved rows carry the same fields the readers give. A COACH's correction is a staff row, so it points to the athlete's own earlier version, as the list would.
  // Read after the commit: the chain it walks is append-only, so the answer is the one the next list read gives.
  return withAthleteVersionSoft<SupplementEntry>('supplement', organizationId, athleteId, written);
}

/**
 * Saves today's first intake row, or (corrects_intake_id) corrects the current row of one of the
 * athlete's own days with a new row for the same day.
 */
async function writeIntakeRow(
  actor: ActorIdentity,
  athleteId: string,
  correctsIntakeId: string | null,
  values: IntakeValues,
  now: Date = new Date(),
): Promise<IntakeRow> {
  const organizationId = actor.organizationId;
  const intakeId = randomUUID();
  const written = await withTransaction(async (client: PoolClient) => {
    await assertLiveAthlete(client, organizationId, athleteId, noSuchDay);
    let loggedOn: string;
    if (correctsIntakeId !== null) {
      const target = await client.query<{ logged_on: string }>(
        `select logged_on::text as logged_on from pilot.athlete_intake_logs
          where organization_id = $1 and athlete_id = $2 and intake_id = $3 for update`,
        [organizationId, athleteId, correctsIntakeId],
      );
      if (!target.rows[0]) throw noSuchDay();
      const replaced = await client.query(
        `select 1 from pilot.athlete_intake_logs where organization_id = $1 and supersedes_intake_id = $2`,
        [organizationId, correctsIntakeId],
      );
      if (replaced.rows[0]) throw staleDay();
      loggedOn = target.rows[0].logged_on;
    } else {
      const today = gymDayIso(now);
      if (!today) throw new Error('Could not read the gym day');
      loggedOn = today;
    }
    let saved;
    try {
      saved = await client.query<RowWithoutVersion<IntakeRow>>(
        `insert into pilot.athlete_intake_logs as i
           (organization_id, intake_id, athlete_id, logged_on, intake_before, intake_during, intake_after,
            hydration_note, tolerance_note, body_mass_coach_note, supersedes_intake_id, created_by_account_id, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         returning ${INTAKE_COLUMNS}`,
        [
          organizationId, intakeId, athleteId, loggedOn, values.intake_before, values.intake_during,
          values.intake_after, values.hydration_note, values.tolerance_note, values.body_mass_coach_note,
          correctsIntakeId, actor.accountId, now,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error, 'idx_athlete_intake_logs_day_root')) throw dayAlreadyHasEntry();
      if (isUniqueViolation(error, 'idx_athlete_intake_logs_successor')) throw staleDay();
      throw error;
    }
    const row = saved.rows[0];
    if (!row) throw new Error('Athlete intake insert returned no row');
    await writePilotAuditEvent({
      event_type: correctsIntakeId === null ? 'create' : 'update',
      actor_account_id: actor.accountId,
      actor_role: actor.role,
      organization_id: organizationId,
      entity_type: INTAKE_AUDIT_ENTITY,
      entity_id: intakeId,
      details: { athlete_id: athleteId, intake_id: intakeId, supersedes_intake_id: correctsIntakeId },
      shadow_mirror: false,
    }, client);
    return row;
  });
  return withAthleteVersionSoft<IntakeRow>('intake', organizationId, athleteId, written);
}

/** The athlete's own save: adds an entry, or corrects one of their own current entries. */
export function saveOwnSupplementEntry(
  actor: ActorIdentity,
  athleteId: string,
  correctsUseId: string | null,
  values: SupplementValues,
  now: Date = new Date(),
): Promise<SupplementEntry> {
  return writeSupplementEntry(actor, athleteId, correctsUseId, values, now);
}

/** The athlete's own save: today's first intake row, or a correction of one of their own days. */
export function saveOwnIntakeRow(
  actor: ActorIdentity,
  athleteId: string,
  correctsIntakeId: string | null,
  values: IntakeValues,
  now: Date = new Date(),
): Promise<IntakeRow> {
  return writeIntakeRow(actor, athleteId, correctsIntakeId, values, now);
}

/**
 * A COACH's correction of one of an athlete's current supplement entries (NUTRI-1 PR 8; OD-2026-12-04-029 and
 * OD-2026-12-16-005 ruling 1: "the athlete or a coach may correct an entry, and the original is kept"). A coach
 * only CORRECTS: there is no coach path that creates a first entry (the body-mass pattern), so a missing
 * target is refused here as well as by the route. The route has already run requireRole(coach) and
 * assertActorCanAccessAthlete for this athlete; the athlete id is the one it checked. Everything else is the
 * athlete's own write: a new row pointing at the one it replaces, the original kept, no time window, a stale
 * target is a 409, an entry that is not this athlete's is a 404, one audit row by ids only (the audit's actor
 * is the coach).
 */
export function correctSupplementEntryAsCoach(
  actor: ActorIdentity,
  athleteId: string,
  correctsUseId: string | null,
  values: SupplementValues,
  now: Date = new Date(),
): Promise<SupplementEntry> {
  if (correctsUseId === null) throw new ValidationError('A coach corrects an existing entry; name it with corrects_use_id.', 'ATHLETE_SUPPLEMENT_INVALID');
  return writeSupplementEntry(actor, athleteId, correctsUseId, values, now);
}

/** A COACH's correction of the current intake row of one of an athlete's days (any day); never a first row. */
export function correctIntakeRowAsCoach(
  actor: ActorIdentity,
  athleteId: string,
  correctsIntakeId: string | null,
  values: IntakeValues,
  now: Date = new Date(),
): Promise<IntakeRow> {
  if (correctsIntakeId === null) throw new ValidationError('A coach corrects an existing day; name it with corrects_intake_id.', 'ATHLETE_INTAKE_INVALID');
  return writeIntakeRow(actor, athleteId, correctsIntakeId, values, now);
}
