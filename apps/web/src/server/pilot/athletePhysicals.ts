import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { writePilotAuditEvent } from './audit';
import { gymToday } from './competenceCohorts';
import { query, queryOne, withTransaction } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError, ValidationError } from './errors';

/**
 * Athlete physicals (Backbone P12 as SP-5;
 * pilot_slice_postgres_athlete_physicals_migration.sql says what a row is).
 * Lane BB-2, PR BB2-10b. The app stores the details, never the form image.
 *
 * "CLEARED" IS NEVER STORED. physicalReading derives it from a cleared outcome
 * that is current (before expires_on, 12 months on) and not rescinded. No record
 * reads "no physical on file", never "not cleared". A commission physical
 * records its date and signer, never a clearance (plan Q7 A).
 *
 * NOTHING HERE HOLDS A SAVE ANYWHERE.
 *
 * WHO. The route checks standing on the member (assertActorCanAccessAthlete)
 * and, for a void, the session's own role. This module records who acted and
 * writes the audit row in the same transaction, with FIELD NAMES ONLY in its
 * details, and shadow_mirror off.
 */

export const PHYSICAL_FORM_KINDS = ['usab_athlete', 'usab_masters', 'commission_annual'] as const;
export const PHYSICAL_SIGNERS = ['MD', 'DO', 'NP', 'PA'] as const;
export const EKG_RESULTS = ['passed', 'failed'] as const;
export const PHYSICAL_WRITER_ROLES = ['coach', 'organization_admin', 'admin'] as const;
export const PHYSICAL_NOTE_MAX = 500;
export const PHYSICAL_VOID_REASON_MAX = 500;

export type PhysicalFormKind = (typeof PHYSICAL_FORM_KINDS)[number];
export type PhysicalSigner = (typeof PHYSICAL_SIGNERS)[number];
export type EkgResult = (typeof EKG_RESULTS)[number];
export type PhysicalWriterRole = (typeof PHYSICAL_WRITER_ROLES)[number];
export type PhysicalVoidRole = 'organization_admin' | 'admin';

/** Who signs each form. The Handbook's "MD or DO" for the athlete form is a note for the screen, never a refusal. */
export const SIGNERS_BY_KIND: Readonly<Record<PhysicalFormKind, readonly PhysicalSigner[]>> = {
  usab_athlete: PHYSICAL_SIGNERS,
  usab_masters: ['MD', 'DO'],
  commission_annual: PHYSICAL_SIGNERS,
};
/** The outcome as each form prints it; a commission physical has none (Q7 A). */
export const OUTCOMES_BY_KIND = {
  usab_athlete: ['cleared_without_restriction', 'cleared_with_recommendation', 'not_cleared', 'not_cleared_until_evaluation'],
  usab_masters: ['fit_to_box', 'not_fit_to_box'],
  commission_annual: [],
} as const;
export type PhysicalOutcome = (typeof OUTCOMES_BY_KIND)[PhysicalFormKind][number];
export const PHYSICAL_OUTCOMES: readonly PhysicalOutcome[] = [...OUTCOMES_BY_KIND.usab_athlete, ...OUTCOMES_BY_KIND.usab_masters];
export const CLEARED_OUTCOMES: readonly PhysicalOutcome[] = ['cleared_without_restriction', 'cleared_with_recommendation', 'fit_to_box'];

export interface AthletePhysicalRow {
  physical_id: string;
  athlete_id: string;
  form_kind: PhysicalFormKind;
  exam_date: string;
  signer_credential: PhysicalSigner;
  outcome: PhysicalOutcome | null;
  eye_exam_on: string | null;
  ekg_result: EkgResult | null;
  ekg_on: string | null;
  note: string;
  rescinded_on: string | null;
  rescinded_by_account_id: string | null;
  rescinded_at: string | null;
  recorded_by_account_id: string;
  recorded_by_role: string;
  recorded_at: string;
  voided_at: string | null;
  voided_by_account_id: string | null;
  voided_by_role: string | null;
  void_reason: string | null;
  /** exam_date + 12 months: the first day the physical is no longer current. */
  expires_on: string;
  /** Masters: eye_exam_on + 5 years, the first day the eye exam is no longer current; null when not recorded. */
  eye_exam_expires_on: string | null;
}

// Times in UTC to the microsecond, so they sort as text (the reading's tie-break).
const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const SELECT_SQL = `
  select p.physical_id::text as physical_id, p.athlete_id, p.form_kind, p.exam_date::text as exam_date,
         p.signer_credential, p.outcome, p.eye_exam_on::text as eye_exam_on, p.ekg_result, p.ekg_on::text as ekg_on,
         p.note, p.rescinded_on::text as rescinded_on, p.rescinded_by_account_id,
         to_char(p.rescinded_at at time zone 'UTC', ${ISO_UTC}) as rescinded_at,
         p.recorded_by_account_id, p.recorded_by_role, to_char(p.recorded_at at time zone 'UTC', ${ISO_UTC}) as recorded_at,
         to_char(p.voided_at at time zone 'UTC', ${ISO_UTC}) as voided_at, p.voided_by_account_id, p.voided_by_role, p.void_reason,
         (p.exam_date + interval '12 months')::date::text as expires_on,
         (p.eye_exam_on + interval '5 years')::date::text as eye_exam_expires_on
    from pilot.athlete_physicals p`;

// ---------------------------------------------------------------------------
// Writes

/** The guard's refusals, as the caller's error; any other refusal stays a plain error (a server error). */
function translate(error: unknown): unknown {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  const text = typeof message === 'string' ? message : '';
  if (code === 'P0001' && /^ATHLETE_PHYSICAL_(SET_ONCE|VOIDED)\b/.test(text)) return new ConflictError(text);
  if (code === 'P0001' && text.startsWith('ATHLETE_PHYSICAL_')) return new ValidationError(text);
  if (code === '22008' || code === '22007') return new ValidationError('Unsupported date: not a real date');
  return error;
}

async function selectOne(client: PoolClient, organizationId: string, physicalId: string): Promise<AthletePhysicalRow | null> {
  const result = await client.query<AthletePhysicalRow>(`${SELECT_SQL} where p.organization_id = $1 and p.physical_id = $2::uuid`, [organizationId, physicalId]);
  return result.rows[0] ?? null;
}

async function audit(
  client: PoolClient,
  input: { organizationId: string; actorAccountId: string; actorRole: PhysicalWriterRole; physicalId: string; athleteId: string;
    eventType: 'create' | 'update'; action: string; fields: readonly string[] },
): Promise<void> {
  await writePilotAuditEvent(
    {
      event_type: input.eventType,
      actor_account_id: input.actorAccountId,
      actor_role: input.actorRole,
      organization_id: input.organizationId,
      entity_type: 'athlete_physical',
      entity_id: input.physicalId,
      details: { athlete_id: input.athleteId, action: input.action, fields: [...input.fields] },
      shadow_mirror: false,
    },
    client,
  );
}

export interface RecordPhysicalInput {
  organizationId: string;
  athleteId: string;
  formKind: PhysicalFormKind;
  examDate: string;
  signerCredential: PhysicalSigner;
  /** Required on a USA Boxing form, absent on a commission physical. */
  outcome: PhysicalOutcome | null;
  /** Masters only, like the EKG; the EKG result and its date come together. */
  eyeExamOn: string | null;
  ekgResult: EkgResult | null;
  ekgOn: string | null;
  note: string;
  actorAccountId: string;
  actorRole: PhysicalWriterRole;
}

/** What each form allows, in words; the migration's checks and guard stand behind it. */
function checkRecord(input: RecordPhysicalInput, today: string): void {
  if (!SIGNERS_BY_KIND[input.formKind].includes(input.signerCredential)) {
    throw new ValidationError('Unsupported signer_credential: the Masters form is signed by an MD or DO');
  }
  const outcomes: readonly string[] = OUTCOMES_BY_KIND[input.formKind];
  const form = input.formKind === 'usab_masters' ? 'the Masters form' : 'the athlete form';
  if (input.formKind === 'commission_annual') {
    if (input.outcome) throw new ValidationError('Unsupported outcome: a commission physical records its date and signer, no outcome');
  } else if (!input.outcome) {
    throw new ValidationError(`Missing outcome: ${form} prints ${outcomes.join(', ')}`);
  } else if (!outcomes.includes(input.outcome)) {
    throw new ValidationError(`Unsupported outcome: ${form} prints ${outcomes.join(', ')}`);
  }
  if (input.formKind !== 'usab_masters' && (input.eyeExamOn || input.ekgResult || input.ekgOn)) {
    throw new ValidationError('Unsupported eye_exam_on, ekg_result, ekg_on: recorded on the Masters form only');
  }
  if (!input.ekgResult !== !input.ekgOn) {
    throw new ValidationError('Unsupported ekg_result, ekg_on: the EKG result is recorded with its date');
  }
  for (const [field, day] of [['exam_date', input.examDate], ['eye_exam_on', input.eyeExamOn], ['ekg_on', input.ekgOn]] as const) {
    if (day && day > today) throw new ValidationError(`Unsupported ${field}: cannot be after today`);
  }
  if (input.note.length > PHYSICAL_NOTE_MAX) throw new ValidationError(`Unsupported note: longer than ${PHYSICAL_NOTE_MAX} characters`);
}

/** Records a physical and its audit row in one transaction. */
export async function recordPhysical(input: RecordPhysicalInput): Promise<AthletePhysicalRow> {
  checkRecord(input, gymToday());
  return withTransaction(async (client) => {
    const physicalId = randomUUID();
    try {
      await client.query(
        `insert into pilot.athlete_physicals (organization_id, physical_id, athlete_id, form_kind, exam_date, signer_credential,
           outcome, eye_exam_on, ekg_result, ekg_on, note, recorded_by_account_id, recorded_by_role)
         values ($1, $2::uuid, $3, $4, $5::date, $6, $7, $8::date, $9, $10::date, $11, $12, $13)`,
        [input.organizationId, physicalId, input.athleteId, input.formKind, input.examDate, input.signerCredential,
          input.outcome, input.eyeExamOn, input.ekgResult, input.ekgOn, input.note, input.actorAccountId, input.actorRole],
      );
    } catch (error) {
      throw translate(error);
    }
    const row = await selectOne(client, input.organizationId, physicalId);
    if (!row) throw new Error('Unable to record the physical.');
    const fields = ['form_kind', 'exam_date', 'signer_credential'];
    for (const [field, value] of [['outcome', input.outcome], ['eye_exam_on', input.eyeExamOn], ['ekg_result', input.ekgResult],
      ['ekg_on', input.ekgOn], ['note', input.note]] as const) {
      if (value) fields.push(field);
    }
    await audit(client, { ...input, physicalId, eventType: 'create', action: 'record', fields });
    return row;
  });
}

type Actor = { organizationId: string; physicalId: string; actorAccountId: string; actorRole: PhysicalWriterRole };

/**
 * The guarded UPDATE: its "not yet on file" conditions are ON the UPDATE, so a
 * stale page cannot overwrite a fact; when nothing matches, the caller learns
 * why. `check` runs first, in the same transaction. Null when the row is gone.
 */
async function guardedUpdate(input: Actor & {
  sets: string;
  guards: string;
  params: unknown[];
  action: string;
  fields: string[];
  check?: (row: AthletePhysicalRow) => void;
  onFile: (row: AthletePhysicalRow) => string;
}): Promise<AthletePhysicalRow | null> {
  return withTransaction(async (client) => {
    const before = await selectOne(client, input.organizationId, input.physicalId);
    if (!before) return null;
    if (input.check && !before.voided_at) input.check(before);
    let matched;
    try {
      matched = await client.query(
        `update pilot.athlete_physicals set ${input.sets}
          where organization_id = $1 and physical_id = $2::uuid and voided_at is null and ${input.guards}
          returning physical_id`,
        [input.organizationId, input.physicalId, input.actorAccountId, ...input.params],
      );
    } catch (error) {
      throw translate(error);
    }
    const row = await selectOne(client, input.organizationId, input.physicalId);
    if (!row) return null;
    if (!matched.rowCount) {
      throw new ConflictError(row.voided_at ? 'This physical is marked entered in error and takes nothing more.' : input.onFile(row));
    }
    await audit(client, { ...input, athleteId: row.athlete_id, eventType: 'update' });
    return row;
  });
}

/** A physician rescinded a clearance: once, on a live cleared outcome, not before the exam, not after the gym's today. */
export async function rescindPhysical(input: Actor & { rescindedOn: string }): Promise<AthletePhysicalRow | null> {
  return guardedUpdate({
    ...input,
    sets: 'rescinded_on = $4::date, rescinded_by_account_id = $3, rescinded_at = clock_timestamp()',
    guards: 'rescinded_on is null',
    params: [input.rescindedOn],
    action: 'rescind',
    fields: ['rescinded_on'],
    check: (row) => {
      if (row.rescinded_on) return; // the guarded UPDATE says it is on file
      if (row.form_kind === 'commission_annual') {
        throw new ValidationError('Unsupported action: a commission physical records no clearance to rescind');
      }
      if (!row.outcome || !CLEARED_OUTCOMES.includes(row.outcome)) {
        const printed = row.outcome === 'not_fit_to_box' ? 'not fit to box' : 'not cleared';
        throw new ValidationError(`Unsupported action: only a clearance is rescinded, and this physical is on file as ${printed}`);
      }
      if (input.rescindedOn < row.exam_date) {
        throw new ValidationError(`Unsupported rescinded_on: before the exam on ${row.exam_date}`);
      }
      if (input.rescindedOn > gymToday()) throw new ValidationError('Unsupported rescinded_on: cannot be after today');
    },
    onFile: (row) => `A rescission is already on file for this physical: ${row.rescinded_on}.`,
  });
}

/** Marks a record entered in error. The route admits only a gym admin, by the session's own role. */
export async function voidPhysical(input: Actor & { reason: string; actorRole: PhysicalVoidRole }): Promise<AthletePhysicalRow | null> {
  return guardedUpdate({
    ...input,
    sets: 'voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = $4, void_reason = $5',
    guards: 'true',
    params: [input.actorRole, input.reason],
    action: 'void',
    fields: ['voided_at', 'void_reason'],
    onFile: () => 'This physical is already marked entered in error.',
  });
}

// ---------------------------------------------------------------------------
// Readers. A deleted member's physicals are never returned (deletion scope B).

/** One member's physicals, newest exam first, voided ones included (staff history). */
export async function listPhysicals(organizationId: string, athleteId: string): Promise<AthletePhysicalRow[]> {
  return query<AthletePhysicalRow>(
    `${SELECT_SQL} where p.organization_id = $1 and p.athlete_id = $2 and ${athleteNotDeletedSql('p')}
      order by p.exam_date desc, p.recorded_at desc, p.physical_id desc`,
    [organizationId, athleteId],
  );
}

/**
 * listPhysicals for a save path (P14 notes, BB2-12): 'not_applied' while the
 * athlete-physicals migration is not (42P01 table, 42703 column), so a save
 * keeps working before the release. Any other failure throws.
 */
export async function listPhysicalsIfApplied(organizationId: string, athleteId: string): Promise<AthletePhysicalRow[] | 'not_applied'> {
  try {
    return await listPhysicals(organizationId, athleteId);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === '42P01' || code === '42703') return 'not_applied';
    throw error;
  }
}

export async function getPhysicalById(organizationId: string, physicalId: string): Promise<AthletePhysicalRow | null> {
  return queryOne<AthletePhysicalRow>(
    `${SELECT_SQL} where p.organization_id = $1 and p.physical_id = $2::uuid and ${athleteNotDeletedSql('p')}`,
    [organizationId, physicalId],
  );
}

// ---------------------------------------------------------------------------
// The reading: one per kind. P14's "no current physical" note reads it too.

export type UsabPhysicalStatus = 'none' | 'expired' | 'rescinded' | 'cleared' | 'not_cleared';

export interface UsabPhysicalReading {
  /** none = "no physical on file", never "not cleared". */
  status: UsabPhysicalStatus;
  /** today < expires_on; false for none. Cleared is status 'cleared' only. */
  current: boolean;
  physical_id: string | null;
  exam_date: string | null;
  outcome: PhysicalOutcome | null;
  expires_on: string | null;
  rescinded_on: string | null;
}

/** The Masters form's extras, each from the live Masters row with the latest of it; null when none has it. */
export interface MastersPhysicalReading extends UsabPhysicalReading {
  eye_exam_on: string | null;
  eye_exam_expires_on: string | null;
  eye_exam_current: boolean;
  ekg_result: EkgResult | null;
  ekg_on: string | null;
}

export interface CommissionPhysicalReading {
  /** Never a clearance (Q7 A). */
  status: 'recorded' | 'expired' | 'none';
  current: boolean;
  physical_id: string | null;
  exam_date: string | null;
  expires_on: string | null;
}

export interface PhysicalReading {
  usab_athlete: UsabPhysicalReading;
  usab_masters: MastersPhysicalReading;
  commission_annual: CommissionPhysicalReading;
}

/**
 * What the reading needs of a row. recorded_at must be the fixed-width UTC
 * text SELECT_SQL produces, so that it sorts as text.
 */
export type PhysicalReadingRow = Pick<AthletePhysicalRow,
  'physical_id' | 'form_kind' | 'exam_date' | 'outcome' | 'rescinded_on' | 'recorded_at' | 'voided_at' | 'expires_on'
  | 'eye_exam_on' | 'eye_exam_expires_on' | 'ekg_result' | 'ekg_on'>;

/**
 * The latest live (not voided) row of a kind: by `by` when given (rows
 * without it skipped), then exam_date, recorded_at and physical_id.
 */
function latestLive(rows: readonly PhysicalReadingRow[], kind: PhysicalFormKind, by?: 'eye_exam_on' | 'ekg_on'): PhysicalReadingRow | null {
  const key = (row: PhysicalReadingRow) => [by ? row[by] ?? '' : '', row.exam_date, row.recorded_at, row.physical_id];
  let latest: PhysicalReadingRow | null = null;
  for (const row of rows) {
    if (row.form_kind !== kind || row.voided_at || (by && !row[by])) continue;
    if (!latest) {
      latest = row;
      continue;
    }
    const [mine, theirs] = [key(row), key(latest)];
    const at = mine.findIndex((value, index) => value !== theirs[index]);
    if (at >= 0 && mine[at] > theirs[at]) latest = row;
  }
  return latest;
}

/**
 * The reading per kind on the gym's `today` (YYYY-MM-DD). On a USA Boxing form
 * the latest live record decides: expired (today on or after expires_on), else
 * rescinded (a cleared outcome a physician rescinded), else cleared or
 * not_cleared as printed. A commission physical is recorded, expired or none,
 * never a clearance.
 */
export function physicalReading(rows: readonly PhysicalReadingRow[], today: string): PhysicalReading {
  const usab = (kind: 'usab_athlete' | 'usab_masters'): UsabPhysicalReading => {
    const row = latestLive(rows, kind);
    if (!row) {
      return { status: 'none', current: false, physical_id: null, exam_date: null, outcome: null, expires_on: null, rescinded_on: null };
    }
    const current = today < row.expires_on;
    const clearedOutcome = row.outcome !== null && CLEARED_OUTCOMES.includes(row.outcome);
    let status: UsabPhysicalStatus;
    if (!current) status = 'expired';
    else if (clearedOutcome && row.rescinded_on) status = 'rescinded';
    else status = clearedOutcome ? 'cleared' : 'not_cleared';
    return {
      status, current, physical_id: row.physical_id, exam_date: row.exam_date, outcome: row.outcome,
      expires_on: row.expires_on, rescinded_on: row.rescinded_on,
    };
  };
  const eye = latestLive(rows, 'usab_masters', 'eye_exam_on');
  const ekg = latestLive(rows, 'usab_masters', 'ekg_on');
  const commission = latestLive(rows, 'commission_annual');
  const commissionCurrent = commission !== null && today < commission.expires_on;
  return {
    usab_athlete: usab('usab_athlete'),
    usab_masters: {
      ...usab('usab_masters'),
      eye_exam_on: eye?.eye_exam_on ?? null,
      eye_exam_expires_on: eye?.eye_exam_expires_on ?? null,
      eye_exam_current: !!eye?.eye_exam_expires_on && today < eye.eye_exam_expires_on,
      ekg_result: ekg?.ekg_result ?? null,
      ekg_on: ekg?.ekg_on ?? null,
    },
    commission_annual: commission
      ? { status: commissionCurrent ? 'recorded' : 'expired', current: commissionCurrent, physical_id: commission.physical_id,
        exam_date: commission.exam_date, expires_on: commission.expires_on }
      : { status: 'none', current: false, physical_id: null, exam_date: null, expires_on: null },
  };
}
