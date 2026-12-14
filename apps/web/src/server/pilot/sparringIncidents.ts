import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { writePilotAuditEvent } from './audit';
import { query, queryOne, withTransaction } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError, ValidationError } from './errors';

/**
 * Sparring hard incidents (Backbone P20; pilot_slice_postgres_sparring_incidents_migration.sql
 * says what a row is). Lane BB-2, PR BB2-6.
 *
 * NEVER HOLDS A SAVE. Nothing here refuses a sparring entry, and an incident's
 * notes are returned with its save; they block nothing.
 *
 * DAYS LOST are read from two dates, never stored or typed (OD-2026-12-02-005
 * item 3; IOC 2020 p.379). They are the days of whoever was hurt: only an
 * incident to the athlete counts against the segment's athlete, a partner's
 * injury is the partner's, and "both" names no one person (BB2-1 review).
 *
 * WHO. The route checks standing on the segment's athlete
 * (assertActorCanAccessAthlete) -- or, for a follow-up or report tap on a round
 * whose athlete was deleted, on the hurt partner (App Overwatch answer B on
 * #2324) -- and, for a void, the session's own role. This
 * module records who acted and writes the audit row in the same transaction,
 * with FIELD NAMES ONLY in its details -- never a note, body area or date --
 * and shadow_mirror off.
 */

export const INCIDENT_TYPES = [
  'H1_harder_than_agreed',
  'H2_knockdown_or_count',
  'H3_stopped_head_or_suspected_concussion',
  'H4_first_aid_injury',
  'H5_etiquette_breach',
  'H6_gear_failure',
] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];

export const INVOLVED_VALUES = ['athlete', 'partner', 'both'] as const;
export type Involved = (typeof INVOLVED_VALUES)[number];

/** IOC 2020 consensus statement, Table 4 (the migration's check, word for word). */
export const BODY_AREAS = [
  'head', 'neck', 'shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist', 'hand',
  'chest', 'thoracic_spine', 'lumbosacral', 'abdomen', 'hip_groin', 'thigh',
  'knee', 'lower_leg', 'ankle', 'foot', 'region_unspecified', 'multiple_regions',
] as const;
export type BodyArea = (typeof BODY_AREAS)[number];

export const SPARRING_INCIDENT_WRITER_ROLES = ['coach', 'organization_admin', 'admin'] as const;
export type SparringIncidentWriterRole = (typeof SPARRING_INCIDENT_WRITER_ROLES)[number];
export type SparringIncidentVoidRole = 'organization_admin' | 'admin';

export const INCIDENT_NOTE_MAX = 2000;
export const INCIDENT_VOID_REASON_MAX = 500;

export interface SparringIncidentRow {
  incident_id: string;
  exposure_id: string;
  athlete_id: string;
  /** Null when no partner was named, or the partner has since been deleted. */
  partner_athlete_id: string | null;
  segment_number: number;
  /** The segment's gym day sparred (session_date, else its linked activity's day), as the sparring list reads it (5B-F7). */
  sparring_day: string | null;
  incident_type: IncidentType;
  involved: Involved;
  body_area: BodyArea | null;
  coach_note: string;
  time_loss_from: string | null;
  time_loss_recorded_by_account_id: string | null;
  time_loss_recorded_at: string | null;
  fully_available_on: string | null;
  return_recorded_by_account_id: string | null;
  return_recorded_at: string | null;
  follow_up_note: string;
  follow_up_recorded_by_account_id: string | null;
  follow_up_recorded_at: string | null;
  usab_report_filed_on: string | null;
  usab_report_recorded_by_account_id: string | null;
  usab_report_recorded_at: string | null;
  recorded_by_account_id: string;
  recorded_by_role: string;
  recorded_at: string;
  voided_at: string | null;
  voided_by_account_id: string | null;
  voided_by_role: string | null;
  void_reason: string | null;
}

// A deleted partner reads back as null (deletion scope B), as in
// sparringExposure.ts's list. `athleteId` is the segment athlete's column
// expression: the list nulls a deleted one (a partner-side row, below).
const deletedMember = (column: string) => `exists (select 1 from pilot.athletes p
                            where p.organization_id = e.organization_id and p.athlete_id = ${column}
                              and p.deleted_at is not null)`;
const selectSql = (athleteId: string, extra = '') => `
  select i.incident_id::text as incident_id, i.exposure_id, ${athleteId} as athlete_id,
         case when ${deletedMember('e.partner_athlete_id')}
              then null else e.partner_athlete_id end as partner_athlete_id,${extra}
         e.segment_number,
         coalesce(e.session_date, (select l.occurred_on from pilot.activity_log l
                                    where l.organization_id = e.organization_id and l.activity_id = e.activity_id))::text
           as sparring_day,
         i.incident_type, i.involved, i.body_area, i.coach_note,
         i.time_loss_from::text as time_loss_from, i.time_loss_recorded_by_account_id,
         i.time_loss_recorded_at::text as time_loss_recorded_at,
         i.fully_available_on::text as fully_available_on, i.return_recorded_by_account_id,
         i.return_recorded_at::text as return_recorded_at,
         i.follow_up_note, i.follow_up_recorded_by_account_id, i.follow_up_recorded_at::text as follow_up_recorded_at,
         i.usab_report_filed_on::text as usab_report_filed_on, i.usab_report_recorded_by_account_id,
         i.usab_report_recorded_at::text as usab_report_recorded_at,
         i.recorded_by_account_id, i.recorded_by_role, i.recorded_at::text as recorded_at,
         i.voided_at::text as voided_at, i.voided_by_account_id, i.voided_by_role, i.void_reason
    from pilot.sparring_incidents i
    join pilot.sparring_exposure e on e.organization_id = i.organization_id and e.exposure_id = i.exposure_id`;
const SELECT_SQL = selectSql('e.athlete_id');

// ---------------------------------------------------------------------------
// Readers

export type IocBand = '0' | '1-7' | '8-28' | 'over_28';
export type DaysLost =
  | { status: 'voided' }
  | { status: 'not_recorded' }
  | { status: 'still_out'; first_day_lost: string; days_so_far: number }
  | { status: 'returned'; days: number; ioc_band: IocBand };

function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

/** IOC 2020 time-loss bands: 0, 1-7, 8-28, more than 28 days. */
export function iocBand(days: number): IocBand {
  if (days <= 0) return '0';
  if (days <= 7) return '1-7';
  if (days <= 28) return '8-28';
  return 'over_28';
}

/**
 * Days lost, read from the two dates (IOC p.379: day 1 through the day before
 * full availability). A return with no first day lost is 0 (the database
 * allows that only for a return on the sparring day or the next). A first day
 * lost with no return is "still out", counted through today. Neither date is
 * "not recorded" -- never 0. A record marked entered in error reads "voided",
 * never as a time loss.
 */
export function readDaysLost(
  row: Pick<SparringIncidentRow, 'time_loss_from' | 'fully_available_on' | 'voided_at'>,
  today: string,
): DaysLost {
  if (row.voided_at) return { status: 'voided' };
  if (row.fully_available_on) {
    const days = row.time_loss_from ? dayNumber(row.fully_available_on) - dayNumber(row.time_loss_from) : 0;
    return { status: 'returned', days, ioc_band: iocBand(days) };
  }
  if (row.time_loss_from) {
    const daysSoFar = Math.max(0, dayNumber(today) - dayNumber(row.time_loss_from) + 1);
    return { status: 'still_out', first_day_lost: row.time_loss_from, days_so_far: daysSoFar };
  }
  return { status: 'not_recorded' };
}

/**
 * Whose days these are. Only an incident to the athlete counts against the
 * segment's athlete; a partner's injury counts against the partner; "both"
 * names no one person and a voided record nobody.
 */
export function daysLostCountAgainst(row: Pick<SparringIncidentRow, 'involved' | 'voided_at'>): 'athlete' | 'partner' | null {
  if (row.voided_at) return null;
  if (row.involved === 'athlete') return 'athlete';
  if (row.involved === 'partner') return 'partner';
  return null;
}

/** On a member's list: do these days count against the member being viewed? */
export function daysLostCountForMember(row: Pick<SparringIncidentListRow, 'involved' | 'voided_at' | 'member_side'>): boolean {
  return daysLostCountAgainst(row) === row.member_side;
}

// ---------------------------------------------------------------------------
// Notes (spine.json app_notes, frozen Backbone copy read 2026-12-02; status
// REPORTED). Returned with the save; they inform and never block. Logging the
// showing in pilot.app_note_events is BB2-12.

export interface IncidentNote {
  key: 'usab_incident_report' | 'concussion_information';
  text: string;
  sources: readonly string[];
}

const USAB_INCIDENT_REPORT: IncidentNote = {
  key: 'usab_incident_report',
  text:
    'USA Boxing reports: an Incident Report is filled out for every injury in competition or practice. For an '
    + 'insurance claim, the Injury Report Form is signed by an official who saw the injury, and care must start '
    + 'within 30 days; file the claim within 30 days. Report severe injuries, prolonged unconsciousness or an upset '
    + 'family to USA Boxing immediately. The coach reports training knockouts and concussions to USA Boxing. Tap to '
    + 'record the date the report was filed.',
  sources: ['Jason 2026-10-25', 'EXT-USAB-INS-2025', 'EXT-USAB-2026'],
};

const CONCUSSION_INFORMATION: IncidentNote = {
  key: 'concussion_information',
  text:
    'Concussion information (Concussion Recognition Tool 6, from the Amsterdam 2022 consensus conference): any '
    + 'athlete with a suspected concussion is immediately removed from practice or play and does not return to any '
    + 'activity with risk of head contact, fall or collision, including sport, until assessed medically, even if the '
    + 'symptoms resolve. Do not leave them alone at first (at least 1-2 hours), do not send them home alone, and no '
    + 'driving until a health professional clears it. The tool helps recognise a suspected concussion; it does not '
    + 'diagnose. USA Boxing: knockout and concussion protective measures apply in training, and the coach reports '
    + 'training knockouts and concussions to USA Boxing. People decide what to do.',
  sources: ['Jason 2026-10-25', 'EXT-CRT6-2023', 'EXT-PATRICIOS2023', 'EXT-USAB-2026'],
};

/** H2-H4 bring the USA Boxing report note; H3 also brings concussion information. */
export function notesForIncident(type: IncidentType): IncidentNote[] {
  const notes: IncidentNote[] = [];
  if (type === 'H2_knockdown_or_count' || type === 'H3_stopped_head_or_suspected_concussion' || type === 'H4_first_aid_injury') {
    notes.push(USAB_INCIDENT_REPORT);
  }
  if (type === 'H3_stopped_head_or_suspected_concussion') notes.push(CONCUSSION_INFORMATION);
  return notes;
}

// ---------------------------------------------------------------------------
// Writes

/** The guard's refusals, as the caller's error: a fact already on file is a conflict, a bad date a validation error. */
function translate(error: unknown): unknown {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  const text = typeof message === 'string' ? message : '';
  if (code === 'P0001' && /^SPARRING_INCIDENT_(SET_ONCE|VOIDED)\b/.test(text)) return new ConflictError(text);
  if (code === 'P0001' && text.startsWith('SPARRING_INCIDENT_')) return new ValidationError(text);
  if (code === '23514' && /pilot_sparring_incidents_time_loss_check/.test(text)) {
    return new ValidationError('Unsupported dates: the return must be after the first day lost');
  }
  // A date JavaScript accepts and PostgreSQL does not (year 0000).
  if (code === '22008' || code === '22007') return new ValidationError('Unsupported date: not a real date');
  return error;
}

async function selectOne(client: PoolClient, organizationId: string, incidentId: string): Promise<SparringIncidentRow | null> {
  const result = await client.query<SparringIncidentRow>(
    `${SELECT_SQL} where i.organization_id = $1 and i.incident_id = $2::uuid`,
    [organizationId, incidentId],
  );
  return result.rows[0] ?? null;
}

async function audit(
  client: PoolClient,
  input: { organizationId: string; actorAccountId: string; actorRole: SparringIncidentWriterRole; incidentId: string; athleteId: string;
    eventType: 'create' | 'update'; action: 'record' | 'follow_up' | 'usab_report' | 'void'; fields: readonly string[] },
): Promise<void> {
  await writePilotAuditEvent(
    {
      event_type: input.eventType,
      actor_account_id: input.actorAccountId,
      actor_role: input.actorRole,
      organization_id: input.organizationId,
      entity_type: 'sparring_incident',
      entity_id: input.incidentId,
      details: { athlete_id: input.athleteId, action: input.action, fields: [...input.fields] },
      shadow_mirror: false,
    },
    client,
  );
}

export interface RecordSparringIncidentInput {
  organizationId: string;
  exposureId: string;
  incidentType: IncidentType;
  involved: Involved;
  bodyArea: BodyArea | null;
  coachNote: string;
  actorAccountId: string;
  actorRole: SparringIncidentWriterRole;
}

/** Records an incident and its audit row in one transaction. */
export async function recordSparringIncident(input: RecordSparringIncidentInput): Promise<SparringIncidentRow> {
  return withTransaction(async (client) => {
    const incidentId = randomUUID();
    try {
      await client.query(
        `insert into pilot.sparring_incidents (organization_id, incident_id, exposure_id, incident_type, involved,
           body_area, coach_note, recorded_by_account_id, recorded_by_role)
         values ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9)`,
        [input.organizationId, incidentId, input.exposureId, input.incidentType, input.involved, input.bodyArea,
          input.coachNote, input.actorAccountId, input.actorRole],
      );
    } catch (error) {
      throw translate(error);
    }
    const row = await selectOne(client, input.organizationId, incidentId);
    if (!row) throw new Error('Unable to record sparring incident.');
    const fields = ['incident_type', 'involved'];
    if (input.bodyArea) fields.push('body_area');
    if (input.coachNote) fields.push('coach_note');
    await audit(client, { ...input, incidentId, athleteId: row.athlete_id, eventType: 'create', action: 'record', fields });
    return row;
  });
}

/**
 * The guarded, set-once UPDATE. Each fact's "not yet on file" condition is ON
 * the UPDATE, so a stale page cannot overwrite one; when nothing matches, the
 * caller learns why. Null when the incident does not exist.
 */
async function guardedUpdate(input: {
  organizationId: string;
  incidentId: string;
  sets: string[];
  guards: string[];
  params: unknown[];
  action: 'follow_up' | 'usab_report' | 'void';
  fields: string[];
  actorAccountId: string;
  actorRole: SparringIncidentWriterRole;
  onFile: (row: SparringIncidentRow) => string;
  /**
   * The member the write is for, whose standing the route checked: held live
   * (a share lock, so a deletion waits) until the write commits, and named in
   * the audit row. A deleted one makes the write a null (the route's 404).
   */
  member?: string;
}): Promise<SparringIncidentRow | null> {
  return withTransaction(async (client) => {
    if (input.member) {
      const live = await client.query(
        `select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null for share`,
        [input.organizationId, input.member],
      );
      if (!live.rowCount) return null;
    }
    let matched;
    try {
      matched = await client.query(
        `update pilot.sparring_incidents set ${input.sets.join(', ')}
          where organization_id = $1 and incident_id = $2::uuid and ${input.guards.join(' and ')}
          returning incident_id`,
        [input.organizationId, input.incidentId, ...input.params],
      );
    } catch (error) {
      throw translate(error);
    }
    const row = await selectOne(client, input.organizationId, input.incidentId);
    if (!row) return null;
    if (!matched.rowCount) {
      throw new ConflictError(row.voided_at ? 'This incident is marked entered in error and takes nothing more.' : input.onFile(row));
    }
    await audit(client, { ...input, athleteId: input.member ?? row.athlete_id, eventType: 'update' });
    return row;
  });
}

export interface IncidentFollowUpInput {
  organizationId: string;
  incidentId: string;
  /** See guardedUpdate. */
  member?: string;
  /** Each set once. The first day lost and a later return may come in one write. */
  timeLossFrom?: string;
  fullyAvailableOn?: string;
  followUpNote?: string;
  actorAccountId: string;
  actorRole: SparringIncidentWriterRole;
}

export async function recordIncidentFollowUp(input: IncidentFollowUpInput): Promise<SparringIncidentRow | null> {
  const params: unknown[] = [input.actorAccountId];
  const param = (value: unknown) => {
    params.push(value);
    return `$${params.length + 2}`;
  };
  const sets: string[] = [];
  const guards = ['voided_at is null'];
  const fields: string[] = [];
  if (input.timeLossFrom) {
    sets.push(`time_loss_from = ${param(input.timeLossFrom)}::date, time_loss_recorded_by_account_id = $3,
               time_loss_recorded_at = clock_timestamp()`);
    guards.push('time_loss_from is null');
    fields.push('time_loss_from');
  }
  if (input.fullyAvailableOn) {
    sets.push(`fully_available_on = ${param(input.fullyAvailableOn)}::date, return_recorded_by_account_id = $3,
               return_recorded_at = clock_timestamp()`);
    guards.push('fully_available_on is null');
    fields.push('fully_available_on');
  }
  if (input.followUpNote) {
    sets.push(`follow_up_note = ${param(input.followUpNote)}, follow_up_recorded_by_account_id = $3,
               follow_up_recorded_at = clock_timestamp()`);
    guards.push(`follow_up_note = ''`);
    fields.push('follow_up_note');
  }
  if (!sets.length) throw new ValidationError('Missing follow-up: send time_loss_from, fully_available_on or follow_up_note');
  return guardedUpdate({
    ...input,
    sets,
    guards,
    params,
    action: 'follow_up',
    fields,
    onFile: (row) => {
      const onFile = fields.filter((field) => (field === 'follow_up_note' ? row.follow_up_note !== '' : row[field as 'time_loss_from' | 'fully_available_on'] !== null));
      return `Already on file for this incident: ${onFile.join(', ')}.`;
    },
  });
}

/**
 * The one tap on the USA Boxing report note: the date the report was filed.
 * Set once. No date = the gym's today, read from the database's clock, the
 * clock the guard checks it against.
 */
export async function recordUsabReport(input: {
  organizationId: string;
  incidentId: string;
  /** See guardedUpdate. */
  member?: string;
  filedOn: string | null;
  actorAccountId: string;
  actorRole: SparringIncidentWriterRole;
}): Promise<SparringIncidentRow | null> {
  return guardedUpdate({
    ...input,
    sets: [`usab_report_filed_on = coalesce($4::date, (clock_timestamp() at time zone 'America/New_York')::date),
            usab_report_recorded_by_account_id = $3, usab_report_recorded_at = clock_timestamp()`],
    guards: ['voided_at is null', 'usab_report_filed_on is null'],
    params: [input.actorAccountId, input.filedOn],
    action: 'usab_report',
    fields: ['usab_report_filed_on'],
    onFile: () => 'A USA Boxing report date is already on file for this incident.',
  });
}

/** Marks a record entered in error. The route admits only a gym admin, by the session's own role. */
export async function voidSparringIncident(input: {
  organizationId: string;
  incidentId: string;
  reason: string;
  actorAccountId: string;
  actorRole: SparringIncidentVoidRole;
}): Promise<SparringIncidentRow | null> {
  return guardedUpdate({
    ...input,
    sets: ['voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = $4, void_reason = $5'],
    guards: ['voided_at is null'],
    params: [input.actorAccountId, input.actorRole, input.reason],
    action: 'void',
    fields: ['voided_at', 'void_reason'],
    onFile: () => 'This incident is already marked entered in error.',
  });
}

// The readers never return a deleted member's id (deletion scope B): the
// list and getSparringIncidentForPartnerWrite null it, getSparringIncidentById
// skips a deleted athlete's incidents. The writes' own re-read (selectOne)
// does not filter: a write that matched always gets its row and its audit.

/**
 * A list row: which side of the segment the member being viewed was on. On a
 * partner-side row, a deleted segment athlete reads null.
 */
export interface SparringIncidentListRow extends Omit<SparringIncidentRow, 'athlete_id'> {
  athlete_id: string | null;
  member_side: 'athlete' | 'partner';
}

/**
 * One member's incidents, newest first, voided ones included (staff history):
 * every incident on their own segments, and those on a segment where they were
 * the partner and were hurt (involved partner or both; OVERWATCH on #2309,
 * 2026-12-02: an injury belongs on the injured member's record).
 */
export async function listSparringIncidents(organizationId: string, athleteId: string): Promise<SparringIncidentListRow[]> {
  return query<SparringIncidentListRow>(
    `${selectSql(`case when ${deletedMember('e.athlete_id')} then null else e.athlete_id end`,
      `
         case when e.athlete_id = $2 then 'athlete' else 'partner' end as member_side,`)}
      where i.organization_id = $1
        and ((e.athlete_id = $2 and ${athleteNotDeletedSql('e')})
          or (e.partner_athlete_id = $2 and i.involved in ('partner', 'both')
              and ${athleteNotDeletedSql('e', 'partner_athlete_id')}))
      order by i.recorded_at desc`,
    [organizationId, athleteId],
  );
}

export async function getSparringIncidentById(organizationId: string, incidentId: string): Promise<SparringIncidentRow | null> {
  return queryOne<SparringIncidentRow>(
    `${SELECT_SQL} where i.organization_id = $1 and i.incident_id = $2::uuid and ${athleteNotDeletedSql('e')}`,
    [organizationId, incidentId],
  );
}

export type SparringIncidentForWrite = Omit<SparringIncidentRow, 'athlete_id'> & {
  /** Null when the segment's athlete is deleted (deletion scope B). */
  athlete_id: string | null;
  athlete_deleted: boolean;
};

/**
 * For the follow-up and the report tap (App Overwatch answer B on #2324): the
 * row even when the segment's athlete is deleted, saying so, with that id
 * nulled. The route then needs standing on the partner, who must be the hurt
 * side.
 */
export async function getSparringIncidentForPartnerWrite(
  organizationId: string,
  incidentId: string,
): Promise<SparringIncidentForWrite | null> {
  return queryOne<SparringIncidentForWrite>(
    `${selectSql(`case when ${deletedMember('e.athlete_id')} then null else e.athlete_id end`,
      `\n         ${deletedMember('e.athlete_id')} as athlete_deleted,`)}
      where i.organization_id = $1 and i.incident_id = $2::uuid`,
    [organizationId, incidentId],
  );
}

/**
 * The athlete a segment belongs to, in this gym; null when there is no such
 * segment. A segment marked entered in error (SPAR-3) reads as no segment, so
 * no new incident is recorded on it; incidents recorded before the void keep
 * their own record and their own void.
 */
export async function sparringSegmentAthlete(organizationId: string, exposureId: string): Promise<string | null> {
  const row = await queryOne<{ athlete_id: string }>(
    'select athlete_id from pilot.sparring_exposure where organization_id = $1 and exposure_id = $2 and voided_at is null',
    [organizationId, exposureId],
  );
  return row?.athlete_id ?? null;
}
