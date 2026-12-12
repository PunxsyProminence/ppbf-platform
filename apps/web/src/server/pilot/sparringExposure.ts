import { randomUUID } from 'node:crypto';

import type { ContactStage } from './athleteContactCaps';
import { writePilotAuditEvent } from './audit';
import { query, queryOne, withTransaction } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError } from './errors';
import { type ContactFlagInput, flagContactWithoutClearance } from './contactClearanceGate';
import { assertSparringExposureClearOfMedicalRestriction, sparringExposureIsGated } from './medicalRestrictions';
import { flagContactDuringHold } from './trainingHolds';

// pilot.sparring_exposure and pilot.session_load are owned by
// infra/azure/pilot_slice_postgres_sparring_exposure_and_load_migration.sql,
// applied through the apply-migrations workflow like every other table.
// Nothing here issues DDL.
//
// WHAT THIS MODULE REFUSES TO DO, MATCHING THE MIGRATION'S OWN HEADER: no
// damage score, no cumulative risk index, no recommended limit, no
// clearance. getSparringExposureCounts returns raw counts and a raw sum of
// seconds -- nothing here computes or displays a derived risk figure.
//
// SESSION LOAD IS NEVER MERGED. rpe_physical and rpe_cognitive stay two
// separate numbers through this whole module. Derived load (sRPE x
// duration) is computed only where explicitly asked for
// (deriveUnvalidatedSessionLoad), is never stored, and is always labelled
// unvalidated -- see the migration header for why.
//
// LINKED OR UNLINKED. A segment either points at a pilot.activity_log row
// (activity_id) or stands alone on a gym day (session_date), per
// pilot_slice_postgres_sparring_exposure_session_date_migration.sql. Most
// athletes have no sign-in account, and activity_log rows require one, so the
// coach floor entry writes unlinked rows. Nothing here creates an
// activity_log row, so nothing here touches attendance or tenure.
//
// DELETED ATHLETES ARE NEVER READ. Every reader here filters on the athlete
// row's own deleted_at (deletedAthletes.ts, deletion scope B), and a deleted
// sparring partner reads back as null.
//
// A VOIDED SEGMENT NEVER COUNTS (lane SPAR-3 PR a, 22F-F5; plan PR #2587,
// OVERWATCH GO). A gym admin may mark a wrong segment entered in error
// (voidSparringExposure). The row stays on file, and the staff history
// (listSparringExposure) still shows it, marked; every count here leaves it
// out: getSparringExposureCounts, countHardOrOpenSparringDays (the cap count)
// and membersWithSparringOn. A void raises and retracts no flag: the clearance
// and hold flags are raised once, when a segment saves (flagSparringContact).

export type SparringType = 'hard' | 'play' | 'technical' | 'game' | 'conditioned';
export type CoachObservedIntensity = 'light' | 'moderate' | 'firm' | 'unclear';
export type CoachObservedHeadContact = 'none' | 'incidental' | 'regular' | 'frequent' | 'unclear';
export type AthletePresentation = 'normal' | 'slowed' | 'unsteady' | 'withdrawn' | 'other_concern';
export type SessionLoadRatedBy = 'athlete' | 'coach_proxy';
export type NextSessionQuality = 'better' | 'same' | 'slightly_down' | 'clearly_down' | 'not_assessed';
/** Backbone P20 (D-X01). 'unknown' = not recorded, never yes; every segment saved before the field reads it. */
export type MouthpieceWorn = 'yes' | 'no' | 'unknown';
/** Who may mark a segment entered in error: a gym admin, by the session's own role (as incidents and bouts). */
export type SparringExposureVoidRole = 'organization_admin' | 'admin';

export interface SparringExposureRow {
  organization_id: string;
  exposure_id: string;
  activity_id: string | null;
  /** Gym day (YYYY-MM-DD). Required when activity_id is null. */
  session_date: string | null;
  athlete_id: string;
  segment_number: number;
  sparring_type: SparringType;
  /** Contact-ladder stage of this segment; null = not recorded (map item 15). */
  contact_stage: ContactStage | null;
  time_under_impact_sec: number;
  round_equivalent: string | null;
  partner_athlete_id: string | null;
  headgear_worn: boolean | null;
  mouthpiece_worn: MouthpieceWorn;
  glove_oz: number | null;
  coach_observed_intensity: CoachObservedIntensity;
  coach_observed_head_contact: CoachObservedHeadContact;
  athlete_presentation: AthletePresentation | null;
  coach_note: string;
  supervising_coach_account_id: string;
  stopped_early: boolean;
  stop_rule_id: string | null;
  stop_reason: string | null;
  device_type: string | null;
  device_event_count: number | null;
  device_note: string | null;
  created_at: string;
  /** Set when a gym admin marked the segment entered in error; null = not voided. A voided segment counts nowhere. */
  voided_at: string | null;
  voided_by_account_id: string | null;
  voided_by_role: string | null;
  void_reason: string | null;
}

export interface SessionLoadRow {
  organization_id: string;
  load_id: string;
  activity_id: string;
  athlete_id: string;
  rpe_physical: string | null;
  rpe_cognitive: string | null;
  rpe_scale: string;
  rated_by: SessionLoadRatedBy;
  rated_at: string;
  minutes_at_rating: number | null;
  next_session_quality: NextSessionQuality | null;
  next_session_activity_id: string | null;
  note: string;
  created_at: string;
}

const EXPOSURE_FIELDS =
  'organization_id, exposure_id, activity_id, session_date::text as session_date, athlete_id, segment_number, sparring_type, contact_stage, '
  + 'time_under_impact_sec, round_equivalent, partner_athlete_id, headgear_worn, mouthpiece_worn, glove_oz, '
  + 'coach_observed_intensity, coach_observed_head_contact, athlete_presentation, coach_note, '
  + 'supervising_coach_account_id, stopped_early, stop_rule_id, stop_reason, device_type, '
  + 'device_event_count, device_note, created_at, '
  + 'voided_at::text as voided_at, voided_by_account_id, voided_by_role, void_reason';

const LOAD_FIELDS =
  'organization_id, load_id, activity_id, athlete_id, rpe_physical, rpe_cognitive, rpe_scale, '
  + 'rated_by, rated_at, minutes_at_rating, next_session_quality, next_session_activity_id, note, created_at';

export interface RecordSparringExposureInput {
  organizationId: string;
  /** At least one of activityId / sessionDate is required (pilot_sparring_exposure_session_date_or_activity). */
  activityId?: string | null;
  /** Gym day, YYYY-MM-DD. Never defaulted here: the server's UTC day is the wrong day every evening. */
  sessionDate?: string | null;
  athleteId: string;
  /**
   * Omitted = the next number for this athlete within the activity (linked)
   * or the gym day (unlinked), computed inside the insert. An entry that loses
   * a race for that number is retried, never overwritten.
   */
  segmentNumber?: number;
  sparringType: SparringType;
  /** Omitted or null = not recorded. Never guessed from sparringType. */
  contactStage?: ContactStage | null;
  timeUnderImpactSec: number;
  roundEquivalent?: number | null;
  partnerAthleteId?: string | null;
  headgearWorn?: boolean | null;
  /** Omitted = 'unknown' (not recorded). */
  mouthpieceWorn?: MouthpieceWorn;
  gloveOz?: number | null;
  coachObservedIntensity: CoachObservedIntensity;
  coachObservedHeadContact: CoachObservedHeadContact;
  athletePresentation?: AthletePresentation | null;
  coachNote?: string;
  supervisingCoachAccountId: string;
  /**
   * The recording staff member's role (lane OBS-1 PR b, 18D-F5). When given,
   * an entry that records contact raises the contact clearance and training
   * hold flags, as the adult's own contact log does. The coach Sparring
   * Exposure route always gives it; a caller that leaves it out records the
   * segment without the flags, as before.
   */
  actorRole?: string;
  stoppedEarly?: boolean;
  stopRuleId?: string | null;
  stopReason?: string | null;
  deviceType?: string | null;
  deviceEventCount?: number | null;
  deviceNote?: string | null;
  /** The request's key, when it sent one. See ONE ENTRY, ONE SEGMENT. */
  requestKey?: string | null;
}

/**
 * ONE ENTRY, ONE SEGMENT (P3, OD-2026-11-19-009 "Failed saves"; lane
 * SAVEFAIL-P3). The coach Sparring Exposure screen makes one random key for one
 * segment entry and sends it on every press of that entry, so a press after a
 * save whose answer was lost does not record the segment again as the next
 * round. The key is optional: an entry sent without one is written exactly as
 * before. With one, the key names at most one segment in the gym
 * (pilot_sparring_exposure_one_per_request_key), and another send of it is
 * answered with that segment, `replayed`, and nothing is written. It is looked
 * up before the medical restriction gate, so a segment that already saved is
 * answered as saved even if a restriction was recorded in between.
 *
 * The segment a key names counts as this send only when it is the same
 * supervising coach's, about the same athlete, with every recorded field the
 * same; anything else is refused (409, SPARRING_EXPOSURE_REQUEST_KEY_REUSED) and
 * nothing is written, so a key sent with two different entries is never taken
 * as one. The key is one entry's alone, so the screen takes that refusal as
 * that entry's earlier press having landed. Like every read here, the lookup
 * leaves out a deleted athlete's segments. This is the request key of
 * athleteInjuries.ts and medicalRestrictions.ts.
 */
export type RecordedSparringExposure = SparringExposureRow & { replayed?: true };
const REQUEST_KEY_INDEX = 'pilot_sparring_exposure_one_per_request_key';

async function exposureOfRequestKey(
  input: RecordSparringExposureInput,
  requestKey: string,
): Promise<RecordedSparringExposure | null> {
  // Every field the insert writes is compared, NULL to NULL included; the
  // segment number only when the entry named one.
  const row = await queryOne<SparringExposureRow & { same_entry: boolean }>(
    `select ${EXPOSURE_FIELDS},
            (e.athlete_id = $3 and e.supervising_coach_account_id = $4
             and e.activity_id is not distinct from $5 and e.session_date is not distinct from $6::date
             and e.sparring_type = $7 and e.contact_stage is not distinct from $8
             and e.time_under_impact_sec = $9 and e.round_equivalent is not distinct from $10::numeric(4,2)
             and e.partner_athlete_id is not distinct from $11 and e.headgear_worn is not distinct from $12::boolean
             and e.glove_oz is not distinct from $13::integer and e.coach_observed_intensity = $14
             and e.coach_observed_head_contact = $15 and e.athlete_presentation is not distinct from $16
             and e.coach_note = $17 and e.stopped_early = $18::boolean
             and e.stop_rule_id is not distinct from $19 and e.stop_reason is not distinct from $20
             and e.device_type is not distinct from $21 and e.device_event_count is not distinct from $22::integer
             and e.device_note is not distinct from $23 and e.mouthpiece_worn = $24
             and ($25::integer is null or e.segment_number = $25::integer)) as same_entry
       from pilot.sparring_exposure e
      where e.organization_id = $1 and e.request_key = $2
        and ${athleteNotDeletedSql('e')}`,
    [
      input.organizationId, requestKey, input.athleteId, input.supervisingCoachAccountId,
      input.activityId ?? null, input.sessionDate ?? null, input.sparringType, input.contactStage ?? null,
      input.timeUnderImpactSec, input.roundEquivalent ?? null, input.partnerAthleteId ?? null,
      input.headgearWorn ?? null, input.gloveOz ?? null, input.coachObservedIntensity,
      input.coachObservedHeadContact, input.athletePresentation ?? null, input.coachNote ?? '',
      input.stoppedEarly ?? false, input.stopRuleId ?? null, input.stopReason ?? null,
      input.deviceType ?? null, input.deviceEventCount ?? null, input.deviceNote ?? null,
      input.mouthpieceWorn ?? 'unknown', input.segmentNumber ?? null,
    ],
  );
  if (!row) return null;
  const { same_entry: sameEntry, ...exposure } = row;
  if (!sameEntry) {
    throw new ConflictError(
      'This request was already used to record a different sparring segment.',
      'SPARRING_EXPOSURE_REQUEST_KEY_REUSED',
    );
  }
  return { ...exposure, replayed: true };
}

/**
 * One segment (round, exchange, or coach-defined unit) of sparring
 * exposure. stopped_early without a stop_reason is rejected by
 * pilot_sparring_exposure_stop -- silence is not a record.
 */
export async function recordSparringExposure(input: RecordSparringExposureInput): Promise<RecordedSparringExposure> {
  const requestKey = input.requestKey ?? null;
  if (requestKey !== null) {
    const earlier = await exposureOfRequestKey(input, requestKey);
    if (earlier) return earlier;
  }
  // USA Boxing medical restriction (lane P22b; medicalRestrictions.ts says
  // what is refused, for the member and the partner). The route has already
  // checked role and standing. The day is read only when the gate could
  // refuse (a blank or sparring stage, or 'hard').
  if (sparringExposureIsGated(input)) {
    await assertSparringExposureClearOfMedicalRestriction({
      organizationId: input.organizationId,
      athleteId: input.athleteId,
      contactStage: input.contactStage ?? null,
      sparringType: input.sparringType,
      partnerAthleteId: input.partnerAthleteId ?? null,
      entryDay: await sparringExposureDay(input),
    });
  }
  await flagSparringContact(input);
  const auto = input.segmentNumber === undefined;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await insertSparringExposure({ ...input, requestKey });
    } catch (error) {
      // Two sends of one key at once: the one that lost the race, on the key's
      // index or first on the segment number both read, is answered with the
      // segment the other recorded.
      const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
      const keyTaken = code === '23505' && constraint === REQUEST_KEY_INDEX;
      const segmentTaken = error instanceof Error && error.message === 'SPARRING_EXPOSURE_SEGMENT_DUPLICATE';
      if (requestKey !== null && (keyTaken || segmentTaken)) {
        const landed = await exposureOfRequestKey(input, requestKey);
        if (landed) return landed;
      }
      const retry = auto && attempt < AUTO_SEGMENT_ATTEMPTS && segmentTaken;
      if (!retry) throw error;
    }
  }
}

/**
 * The same clearance and hold flags as the adult's own contact log (lane
 * OBS-1 PR b, 18D-F5; Jason "A: Same flags"; Overwatch Q1-Q3 A on #2574).
 * Flags only: nothing here refuses, and the route's answer does not change.
 * Runs after the replay check (a replayed entry raises nothing) and after the
 * restriction refusal (a refused entry saves nothing), and before the insert,
 * as on the adult's path: a failure while flagging fails the save rather than
 * storing contact nobody was told about. Contact is any stage but 'none', a
 * blank stage included (Q2 A). One session is the linked activity, else the
 * athlete's gym day (Q3 A), under a context of its own so the coach's entries
 * and the adult's own log never share one; the segments of one session raise
 * one near miss of each kind. An entry with neither is refused by the insert,
 * so it raises nothing.
 */
async function flagSparringContact(input: RecordSparringExposureInput): Promise<void> {
  if (input.actorRole === undefined) return;
  const contextId = input.activityId
    ? `sparring_exposure:activity:${input.activityId}`
    : input.sessionDate
      ? `sparring_exposure:day:${input.sessionDate}`
      : null;
  if (contextId === null) return;
  const contact: ContactFlagInput = {
    organizationId: input.organizationId,
    athleteId: input.athleteId,
    sparringEntry: {
      sparringType: input.sparringType,
      contactStage: input.contactStage ?? null,
      sessionDay: await sparringExposureDay(input),
    },
    actorAccountId: input.supervisingCoachAccountId,
    actorRole: input.actorRole,
    contextId,
    observedAt: new Date().toISOString(),
  };
  await flagContactWithoutClearance(contact);
  await flagContactDuringHold(contact);
}

/**
 * The gym day an entry is for: session_date, else the linked activity's
 * occurred_on (the same "day sparred" countHardOrOpenSparringDays and
 * listSparringExposure use). null when neither is known -- the medical
 * restriction gate then checks today, and the insert's own constraint refuses
 * an entry with no day. This file is grandfathered for reading
 * pilot.activity_log (attendancePrecedence.test.ts), which is why the read
 * lives here and not in medicalRestrictions.ts.
 */
export async function sparringExposureDay(
  input: Pick<RecordSparringExposureInput, 'organizationId' | 'activityId' | 'sessionDate'>,
): Promise<string | null> {
  if (input.sessionDate) return input.sessionDate;
  if (!input.activityId) return null;
  const linked = await queryOne<{ occurred_on: string }>(
    `select occurred_on::text as occurred_on from pilot.activity_log
      where organization_id = $1 and activity_id = $2`,
    [input.organizationId, input.activityId],
  );
  // A stored date that is not a calendar day ('infinity') reads as unknown,
  // so the gate checks today instead of failing the save.
  const day = linked?.occurred_on ?? null;
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

// Both unique keys on segment_number: the original one for linked rows, the
// partial one for unlinked rows (session-date migration).
const SEGMENT_DUPLICATE_CONSTRAINTS: ReadonlySet<string> = new Set([
  'pilot_sparring_exposure_segment_uq',
  'pilot_sparring_exposure_session_segment_uq',
]);

// An auto-numbered entry only races another entry for the same athlete on the
// same day, so a handful of attempts covers any realistic tablet collision.
const AUTO_SEGMENT_ATTEMPTS = 5;

async function insertSparringExposure(input: RecordSparringExposureInput): Promise<SparringExposureRow> {
  const exposureId = randomUUID();
  const requestKey = input.requestKey ?? null;

  try {
    // $5 null = the next segment number within the same key the unique
    // constraints use: the activity when linked, the gym day when not.
    const row = await queryOne<SparringExposureRow>(
      `insert into pilot.sparring_exposure
         (organization_id, exposure_id, activity_id, athlete_id, segment_number, sparring_type,
          time_under_impact_sec, round_equivalent, partner_athlete_id, headgear_worn, glove_oz,
          coach_observed_intensity, coach_observed_head_contact, athlete_presentation, coach_note,
          supervising_coach_account_id, stopped_early, stop_rule_id, stop_reason, device_type,
          device_event_count, device_note, session_date, contact_stage, mouthpiece_worn${requestKey === null ? '' : ', request_key'})
       values ($1,$2,$3,$4,
               coalesce($5::integer, (
                 select coalesce(max(prior.segment_number), 0) + 1
                 from pilot.sparring_exposure prior
                 where prior.organization_id = $1
                   and prior.athlete_id = $4
                   and (($3::text is not null and prior.activity_id = $3)
                     or ($3::text is null and prior.activity_id is null and prior.session_date = $23::date)))),
               $6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::date,$24,$25${requestKey === null ? '' : ',$26'})
       returning ${EXPOSURE_FIELDS}`,
      [
        input.organizationId,
        exposureId,
        input.activityId ?? null,
        input.athleteId,
        input.segmentNumber ?? null,
        input.sparringType,
        input.timeUnderImpactSec,
        input.roundEquivalent ?? null,
        input.partnerAthleteId ?? null,
        input.headgearWorn ?? null,
        input.gloveOz ?? null,
        input.coachObservedIntensity,
        input.coachObservedHeadContact,
        input.athletePresentation ?? null,
        input.coachNote ?? '',
        input.supervisingCoachAccountId,
        input.stoppedEarly ?? false,
        input.stopRuleId ?? null,
        input.stopReason ?? null,
        input.deviceType ?? null,
        input.deviceEventCount ?? null,
        input.deviceNote ?? null,
        input.sessionDate ?? null,
        input.contactStage ?? null,
        input.mouthpieceWorn ?? 'unknown',
        ...(requestKey === null ? [] : [requestKey]),
      ],
    );
    if (!row) {
      throw new Error('Unable to record sparring exposure.');
    }
    return row;
  } catch (error) {
    const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
    if (code === '23505' && typeof constraint === 'string' && SEGMENT_DUPLICATE_CONSTRAINTS.has(constraint)) {
      throw new Error('SPARRING_EXPOSURE_SEGMENT_DUPLICATE');
    }
    if (code === '23514' && constraint === 'pilot_sparring_exposure_stop') {
      throw new Error('SPARRING_EXPOSURE_STOP_REASON_REQUIRED');
    }
    if (code === '23514' && constraint === 'pilot_sparring_exposure_session_date_or_activity') {
      throw new Error('SPARRING_EXPOSURE_SESSION_DATE_REQUIRED');
    }
    throw error;
  }
}

/**
 * The athlete a segment is about, when the segment is in this gym and that
 * athlete is not deleted; otherwise null. The void route reads it to check the
 * caller's standing on that athlete before anything is written, and answers a
 * null as one 404, so another gym's id, a deleted athlete's segment and no
 * segment at all read the same.
 */
export async function sparringExposureAthlete(organizationId: string, exposureId: string): Promise<string | null> {
  const row = await queryOne<{ athlete_id: string }>(
    `select e.athlete_id from pilot.sparring_exposure e
      where e.organization_id = $1 and e.exposure_id = $2
        and ${athleteNotDeletedSql('e')}`,
    [organizationId, exposureId],
  );
  return row?.athlete_id ?? null;
}

export interface VoidSparringExposureInput {
  organizationId: string;
  exposureId: string;
  /** Required, trimmed, 1 to 500 characters (pilot_sparring_exposure_void_check). */
  reason: string;
  actorAccountId: string;
  actorRole: SparringExposureVoidRole;
}

/**
 * Marks a segment entered in error (lane SPAR-3 PR a, 22F-F5; the void
 * sparringIncidents.ts and boutRecords.ts already have). The route admits only
 * a gym admin, by the session's own role, and has checked standing on the
 * segment's athlete. One transaction: the athlete is held live (a share lock,
 * so a deletion waits) until the write commits; a guarded UPDATE that matches
 * only a segment not yet voided; one audit row naming the athlete and the
 * fields written. The row is kept: the database guard
 * (pilot_sparring_exposure_void_guard) lets the void change nothing else, and
 * nothing more after it. From then on the segment counts nowhere (this
 * module's header). Raises and retracts no flag.
 *
 * Null when the segment is not in this gym or its athlete is deleted (the
 * route's 404). Already voided: ConflictError (409), nothing written.
 */
export async function voidSparringExposure(input: VoidSparringExposureInput): Promise<SparringExposureRow | null> {
  return withTransaction(async (client) => {
    const live = await client.query<{ athlete_id: string }>(
      `select a.athlete_id from pilot.sparring_exposure e
         join pilot.athletes a on a.organization_id = e.organization_id and a.athlete_id = e.athlete_id
        where e.organization_id = $1 and e.exposure_id = $2 and a.deleted_at is null
        for share of a`,
      [input.organizationId, input.exposureId],
    );
    const athleteId = live.rows[0]?.athlete_id;
    if (!athleteId) return null;
    const updated = await client.query<SparringExposureRow>(
      `update pilot.sparring_exposure
          set voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = $4, void_reason = $5
        where organization_id = $1 and exposure_id = $2 and voided_at is null
        returning ${EXPOSURE_FIELDS}`,
      [input.organizationId, input.exposureId, input.actorAccountId, input.actorRole, input.reason],
    );
    const row = updated.rows[0];
    if (!row) {
      throw new ConflictError(
        'This sparring segment is already marked entered in error.',
        'SPARRING_EXPOSURE_ALREADY_VOIDED',
      );
    }
    await writePilotAuditEvent(
      {
        event_type: 'update',
        actor_account_id: input.actorAccountId,
        actor_role: input.actorRole,
        organization_id: input.organizationId,
        entity_type: 'sparring_exposure',
        entity_id: input.exposureId,
        details: { athlete_id: athleteId, action: 'void', fields: ['voided_at', 'void_reason'] },
        shadow_mirror: false,
      },
      client,
    );
    return row;
  });
}

export interface SparringExposureListRow extends SparringExposureRow {
  /** The gym day sparred: session_date, else the linked activity's occurred_on. */
  sparring_day: string;
}

// Read shape. Two differences from the stored row:
//   * sparring_day -- window filters and ordering use the day the sparring
//     happened, never created_at, so an entry typed up days later still
//     belongs to the day sparred.
//   * a partner who has since been deleted is returned as null: deletion
//     scope B reaches every row that names the athlete, not only rows they own.
const LIST_FIELDS = EXPOSURE_FIELDS.replace(
  'partner_athlete_id,',
  'case when partner_deleted then null else partner_athlete_id end as partner_athlete_id,',
) + ', sparring_day::text as sparring_day';

export async function listSparringExposure(
  organizationId: string,
  filter: { athleteId?: string; activityId?: string; sinceDay?: string; untilDay?: string; limit?: number } = {},
): Promise<SparringExposureListRow[]> {
  return query<SparringExposureListRow>(
    `select ${LIST_FIELDS}
     from (
       select e.*,
              coalesce(e.session_date, linked.occurred_on) as sparring_day,
              exists (
                select 1 from pilot.athletes partner
                 where partner.organization_id = e.organization_id
                   and partner.athlete_id = e.partner_athlete_id
                   and partner.deleted_at is not null) as partner_deleted
       from pilot.sparring_exposure e
       left join pilot.activity_log linked
         on linked.organization_id = e.organization_id and linked.activity_id = e.activity_id
       where e.organization_id = $1
         and ($2::text is null or e.athlete_id = $2)
         and ($3::text is null or e.activity_id = $3)
         and ${athleteNotDeletedSql('e')}
     ) exposure
     where ($4::date is null or sparring_day >= $4::date)
       and ($5::date is null or sparring_day <= $5::date)
     order by sparring_day desc, created_at desc, segment_number desc
     ${filter.limit ? 'limit $6' : ''}`,
    [
      organizationId,
      filter.athleteId ?? null,
      filter.activityId ?? null,
      filter.sinceDay ?? null,
      filter.untilDay ?? null,
      ...(filter.limit ? [filter.limit] : []),
    ],
  );
}

export interface ActiveStopRule {
  universal_rule_id: string;
  ordinal: number;
  condition_text: string;
  rule_kind: string;
}

/**
 * The gym's current stored-once stop rules (pilot.universal_stop_rules, active
 * and not superseded), so a coach recording an early stop can name the rule
 * that fired. The list the coach picks from and the check the write path runs
 * are this one query, so the two cannot disagree.
 */
export async function listActiveUniversalStopRules(organizationId: string): Promise<ActiveStopRule[]> {
  return query<ActiveStopRule>(
    `select universal_rule_id, ordinal, condition_text, rule_kind
     from pilot.universal_stop_rules
     where organization_id = $1 and active and superseded_at is null
     order by ordinal asc`,
    [organizationId],
  );
}

export interface SparringExposureCounts {
  total_segments: number;
  total_time_under_impact_sec: number;
  segments_by_type: Record<SparringType, number>;
}

/**
 * Raw counts and a raw sum of seconds only -- no score, no index, no
 * limit. See this module's own header and the migration's comment on
 * pilot.sparring_exposure: no validated safe sparring dose exists for any
 * population this platform serves, so nothing here may be read as a
 * recommendation.
 */
export async function getSparringExposureCounts(
  organizationId: string,
  athleteId: string,
  /** Gym day (YYYY-MM-DD), inclusive; compared against the day sparred. */
  sinceDay?: string,
): Promise<SparringExposureCounts> {
  const segments = await listSparringExposure(organizationId, { athleteId, sinceDay });
  const segmentsByType: Record<SparringType, number> = {
    hard: 0, play: 0, technical: 0, game: 0, conditioned: 0,
  };
  let totalTimeUnderImpactSec = 0;
  // The list keeps voided segments for the staff history; the counts never do.
  const counted = segments.filter((segment) => !segment.voided_at);
  for (const segment of counted) {
    segmentsByType[segment.sparring_type] += 1;
    totalTimeUnderImpactSec += segment.time_under_impact_sec;
  }
  return {
    total_segments: counted.length,
    total_time_under_impact_sec: totalTimeUnderImpactSec,
    segments_by_type: segmentsByType,
  };
}

/**
 * How many gym DAYS, in the 7 gym days ending on `endDay` (inclusive), this
 * athlete has at least one hard or open sparring segment: sparring_type
 * 'hard' OR contact_stage 'open_sparring'. Sessions = gym days (overwatch,
 * 2026-10-04): several hard rounds on one day are one session.
 *
 * A raw count for comparing against a COACH-SET cap
 * (athleteContactCaps.ts). It is not a score and carries no limit of its own.
 * Days are the day sparred (session_date, else the linked activity's
 * occurred_on); deleted athletes and voided segments count nothing.
 */
export async function countHardOrOpenSparringDays(
  organizationId: string,
  athleteId: string,
  /** Gym day, YYYY-MM-DD. */
  endDay: string,
): Promise<number> {
  const row = await queryOne<{ days: number }>(
    `select count(distinct coalesce(e.session_date, linked.occurred_on))::int as days
     from pilot.sparring_exposure e
     left join pilot.activity_log linked
       on linked.organization_id = e.organization_id and linked.activity_id = e.activity_id
     where e.organization_id = $1
       and e.athlete_id = $2
       and (e.sparring_type = 'hard' or e.contact_stage = 'open_sparring')
       and coalesce(e.session_date, linked.occurred_on) between ($3::date - 6) and $3::date
       and e.voided_at is null
       and ${athleteNotDeletedSql('e')}`,
    [organizationId, athleteId, endDay],
  );
  return row?.days ?? 0;
}

/**
 * 18D-F6: a hard or open day D counts in every 7-gym-day window ending D to
 * D+6, so a backdated one can put a LATER window over the cap. For each end
 * day from `fromDay` to `toDay` (inclusive; the caller keeps toDay at most
 * fromDay + 6 and today), the same count as countHardOrOpenSparringDays;
 * returns the highest count and the window it ends (the earliest on a tie).
 * A raw count, as there.
 */
export async function worstHardOrOpenWeekThrough(
  organizationId: string,
  athleteId: string,
  /** Gym day, YYYY-MM-DD. */
  fromDay: string,
  /** Gym day, YYYY-MM-DD, not before fromDay. */
  toDay: string,
): Promise<{ days: number; endDay: string }> {
  const row = await queryOne<{ days: number; end_day: string }>(
    `with hard_days as (
       select distinct coalesce(e.session_date, linked.occurred_on) as day
       from pilot.sparring_exposure e
       left join pilot.activity_log linked
         on linked.organization_id = e.organization_id and linked.activity_id = e.activity_id
       where e.organization_id = $1
         and e.athlete_id = $2
         and (e.sparring_type = 'hard' or e.contact_stage = 'open_sparring')
         and coalesce(e.session_date, linked.occurred_on) between ($3::date - 6) and $4::date
         and e.voided_at is null
         and ${athleteNotDeletedSql('e')}
     )
     select (select count(*) from hard_days h where h.day between (ends.end_day - 6) and ends.end_day)::int as days,
            ends.end_day::text as end_day
     from (select generate_series($3::date, $4::date, interval '1 day')::date as end_day) ends
     order by days desc, ends.end_day asc
     limit 1`,
    [organizationId, athleteId, fromDay, toDay],
  );
  return row ? { days: row.days, endDay: row.end_day } : { days: 0, endDay: fromDay };
}

/**
 * Which of these members have a sparring segment on `day`, the day sparred
 * (session_date, else the linked activity's occurred_on, as
 * countHardOrOpenSparringDays reads it). A segment at any stage counts. SP-14's
 * notes on a session's finish (appNotes.ts sessionRunNotes) are for a member
 * with none that day, since every segment save already shows them. An
 * existence read: nothing is counted. A voided segment is no sparring that day.
 */
export async function membersWithSparringOn(
  organizationId: string,
  athleteIds: readonly string[],
  /** Gym day, YYYY-MM-DD. */
  day: string,
): Promise<Set<string>> {
  if (!athleteIds.length) return new Set();
  const rows = await query<{ athlete_id: string }>(
    `select distinct e.athlete_id
     from pilot.sparring_exposure e
     left join pilot.activity_log linked
       on linked.organization_id = e.organization_id and linked.activity_id = e.activity_id
     where e.organization_id = $1
       and e.athlete_id = any($2::text[])
       and coalesce(e.session_date, linked.occurred_on) = $3::date
       and e.voided_at is null
       and ${athleteNotDeletedSql('e')}`,
    [organizationId, [...athleteIds], day],
  );
  return new Set(rows.map((row) => row.athlete_id));
}

export interface RecordSessionLoadInput {
  organizationId: string;
  activityId: string;
  athleteId: string;
  rpePhysical?: number | null;
  rpeCognitive?: number | null;
  rpeScale?: string;
  ratedBy: SessionLoadRatedBy;
  minutesAtRating?: number | null;
  nextSessionQuality?: NextSessionQuality | null;
  nextSessionActivityId?: string | null;
  note?: string;
}

/**
 * One rating of one session by one rater. Both the athlete and a
 * coach_proxy can independently rate the same activity -- the unique
 * constraint is (organization_id, activity_id, athlete_id, rated_by), not
 * a bare (activity_id, athlete_id).
 */
export async function recordSessionLoad(input: RecordSessionLoadInput): Promise<SessionLoadRow> {
  const loadId = randomUUID();

  try {
    const row = await queryOne<SessionLoadRow>(
      `insert into pilot.session_load
         (organization_id, load_id, activity_id, athlete_id, rpe_physical, rpe_cognitive, rpe_scale,
          rated_by, minutes_at_rating, next_session_quality, next_session_activity_id, note)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       returning ${LOAD_FIELDS}`,
      [
        input.organizationId,
        loadId,
        input.activityId,
        input.athleteId,
        input.rpePhysical ?? null,
        input.rpeCognitive ?? null,
        input.rpeScale ?? 'CR10',
        input.ratedBy,
        input.minutesAtRating ?? null,
        input.nextSessionQuality ?? null,
        input.nextSessionActivityId ?? null,
        input.note ?? '',
      ],
    );
    if (!row) {
      throw new Error('Unable to record session load.');
    }
    return row;
  } catch (error) {
    const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
    if (code === '23505' && constraint === 'pilot_session_load_rated_by_uq') {
      throw new Error('SESSION_LOAD_ALREADY_RATED');
    }
    throw error;
  }
}

export async function listSessionLoad(
  organizationId: string,
  filter: { athleteId?: string; activityId?: string; ratedBy?: SessionLoadRatedBy } = {},
): Promise<SessionLoadRow[]> {
  return query<SessionLoadRow>(
    `select ${LOAD_FIELDS}
     from pilot.session_load
     where organization_id = $1
       and ($2::text is null or athlete_id = $2)
       and ($3::text is null or activity_id = $3)
       and ($4::text is null or rated_by = $4)
       and ${athleteNotDeletedSql('pilot.session_load')}
     order by rated_at desc`,
    [organizationId, filter.athleteId ?? null, filter.activityId ?? null, filter.ratedBy ?? null],
  );
}

/**
 * sRPE x duration, computed on demand and never stored -- the migration's
 * own header explains why: boxing sRPE has never been validated, and a
 * stored column would freeze an unvalidated formula and invite it being
 * read as calibrated. Returns null when either rating is missing rather
 * than guessing. Every caller MUST label this "unvalidated" wherever it is
 * displayed -- that label is this function's whole reason to exist as a
 * function instead of a raw multiplication inline.
 */
export function deriveUnvalidatedSessionLoad(
  row: Pick<SessionLoadRow, 'rpe_physical' | 'minutes_at_rating'>,
  fallbackDurationMinutes: number,
): { unvalidated_physical_load: number | null } {
  if (row.rpe_physical === null) {
    return { unvalidated_physical_load: null };
  }
  const minutes = row.minutes_at_rating ?? fallbackDurationMinutes;
  return { unvalidated_physical_load: Number(row.rpe_physical) * minutes };
}
