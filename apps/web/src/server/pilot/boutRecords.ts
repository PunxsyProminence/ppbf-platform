import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { writePilotAuditEvent } from './audit';
import { query, queryOne, withTransaction } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError, NotFoundError, ValidationError } from './errors';

/**
 * Bout records (Backbone P8; pilot_slice_postgres_bout_records_migration.sql
 * says what a row is). Lane BB-2, PR BB2-8.
 *
 * THE RESULT LIVES IN ONE PLACE (plan Q5 A): a bout linked to a competition
 * entry reads the entry's result and lesson; only an unlinked bout stores its
 * own. A result not recorded reads null -- "not recorded", never "no result".
 *
 * WHAT THE DATABASE LEAVES TO THIS MODULE (BB2-2, #2312): every time is the
 * database's clock, never the caller's; a linked bout is dated the
 * competition's day, in a competition not cancelled, under its sanctioning
 * body; a linked restriction is live, the member's, and starts on or after the
 * bout.
 *
 * NOTHING HERE HOLDS A SAVE. The third-knockout figures are shown, all of
 * them, none picked; they block nothing.
 *
 * WHO. The route checks standing on the member (assertActorCanAccessAthlete)
 * and, for a void, the session's own role. This module records who acted and
 * writes the audit row in the same transaction, with FIELD NAMES ONLY in its
 * details, and shadow_mirror off.
 */

export const BOUT_TYPES = ['competitive', 'developmental'] as const;
export const BOUT_METHODS = [
  'wp_unanimous', 'wp_split', 'rsc', 'rsc_i', 'ko', 'abd', 'dq', 'wo', 'no_show', 'dev_bout', 'other_non_usab',
] as const;
export const BOUT_RESULTS = ['won', 'lost', 'draw', 'no_decision', 'no_contest'] as const;
export const HEADGEAR_VALUES = ['yes', 'no', 'unknown'] as const;
export const GLOVE_OZ = [10, 12, 16] as const;
export const POST_BOUT_PRESENTATIONS = ['normal', 'slowed', 'unsteady', 'withdrawn', 'other_concern'] as const;
/** "Was a restriction issued?" is asked on these, whatever the result: a won KO still answers (BB2-2 review). */
export const RESTRICTION_ASKED_METHODS = ['ko', 'rsc', 'rsc_i'] as const;
export const RESTRICTION_ANSWERS = ['yes', 'no', 'unknown'] as const;
export const BOUT_WRITER_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export type BoutType = (typeof BOUT_TYPES)[number];
export type BoutMethod = (typeof BOUT_METHODS)[number];
export type BoutResult = (typeof BOUT_RESULTS)[number];
export type RestrictionAnswer = (typeof RESTRICTION_ANSWERS)[number];
export type BoutWriterRole = (typeof BOUT_WRITER_ROLES)[number];
export type BoutVoidRole = 'organization_admin' | 'admin';

export const BOUT_TEXT_MAX = 2000;
export const BOUT_VOID_REASON_MAX = 500;
export const SANCTIONING_BODY_MAX = 200;

export interface BoutRecordRow {
  bout_id: string;
  athlete_id: string;
  entry_id: string | null;
  competition_id: string | null;
  competition_name: string | null;
  competition_date: string | null;
  bout_date: string;
  sanctioning_body: string;
  bout_type: BoutType;
  scheduled_rounds: number | null;
  round_length_sec: number | null;
  rounds_completed: number;
  method: BoutMethod;
  /** A linked bout's is its entry's; null is not recorded. */
  result: BoutResult | null;
  lesson_note: string;
  result_from: 'entry' | 'bout';
  headgear: string;
  glove_oz: number | null;
  post_bout_presentation: string | null;
  coach_note: string;
  restriction_issued: RestrictionAnswer | null;
  restriction_answered_by_account_id: string | null;
  restriction_answered_at: string | null;
  restriction_id: string | null;
  restriction_linked_by_account_id: string | null;
  restriction_linked_at: string | null;
  recorded_by_account_id: string;
  recorded_by_role: string;
  recorded_at: string;
  voided_at: string | null;
  voided_by_account_id: string | null;
  voided_by_role: string | null;
  void_reason: string | null;
}

// An entry deleted by hand clears entry_id (the foreign key); the bout then
// reads its own result, null: "not recorded" (BB2-2).
const SELECT_SQL = `
  select b.bout_id::text as bout_id, b.athlete_id, b.entry_id, e.competition_id, c.competition_name,
         c.competition_date::text as competition_date, b.bout_date::text as bout_date, b.sanctioning_body,
         b.bout_type, b.scheduled_rounds, b.round_length_sec, b.rounds_completed, b.method,
         case when b.entry_id is null then b.result else e.result end as result,
         case when b.entry_id is null then b.lesson_note else coalesce(e.lesson_note, '') end as lesson_note,
         case when b.entry_id is null then 'bout' else 'entry' end as result_from,
         b.headgear, b.glove_oz, b.post_bout_presentation, b.coach_note,
         b.restriction_issued, b.restriction_answered_by_account_id, b.restriction_answered_at::text as restriction_answered_at,
         b.restriction_id::text as restriction_id, b.restriction_linked_by_account_id,
         b.restriction_linked_at::text as restriction_linked_at,
         b.recorded_by_account_id, b.recorded_by_role, b.recorded_at::text as recorded_at,
         b.voided_at::text as voided_at, b.voided_by_account_id, b.voided_by_role, b.void_reason
    from pilot.bout_records b
    left join pilot.external_competition_entries e on e.organization_id = b.organization_id and e.entry_id = b.entry_id
    left join pilot.external_competitions c on c.organization_id = e.organization_id and c.competition_id = e.competition_id`;

// ---------------------------------------------------------------------------
// Third knockout (research 2026-12-02 item 10, OBSERVED: USA Boxing's own
// documents give three periods; plan #2309: show every figure with its source).

export const THIRD_KNOCKOUT_FIGURES = [
  { text: 'No boxing or sparring for at least 1 year from the third knockout, for three knockouts in 12 months.', source: 'USA Boxing National Rule Book 2026, Rule 5.4(3)' },
  { text: 'At least 540 days, for three losses of consciousness in 365 days.', source: 'USA Boxing National Rule Book 2026, Rule 5.4(4)e' },
  { text: '12 months without a loss of consciousness, 18 months with one.', source: 'USA Boxing National Rule Book 2026, Appendix G, Restriction Notification' },
  { text: 'No boxing or sparring for 18 months, for any three head-blow knockouts in 365 days.', source: 'USA Boxing Medical Handbook for Ringside Physicians (May 2026), 7.3' },
] as const;

export interface ThirdKnockout {
  /**
   * third: this bout is a KO loss, and the 365 days ending on it hold three or
   * more KO losses. not_known: otherwise, when counting the KO bouts whose
   * result is not known would make three.
   */
  status: 'third' | 'not_known';
  ko_losses: number;
  ko_result_not_recorded: number;
  from: string;
  to: string;
  figures: typeof THIRD_KNOCKOUT_FIGURES;
  counted_from: string;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * A KO bout's result as the reading counts it. Won: the other boxer was knocked
 * out. Lost: the member was. Anything else (not recorded, a draw, no decision,
 * no contest) cannot say who was knocked out, so it is not known -- never a win.
 */
function koOutcome(result: BoutResult | null): 'won' | 'lost' | 'not_known' {
  return result === 'won' || result === 'lost' ? result : 'not_known';
}

/**
 * On a live KO bout the member lost, or whose result is not known: the
 * member's live KO bouts in the 365 days ending on its date, every bout of
 * that day included whatever its order. Null when there is nothing to show.
 */
export function readThirdKnockout(
  bout: Pick<BoutRecordRow, 'method' | 'result' | 'voided_at' | 'bout_date'>,
  bouts: readonly Pick<BoutRecordRow, 'method' | 'result' | 'voided_at' | 'bout_date'>[],
): ThirdKnockout | null {
  if (bout.voided_at || bout.method !== 'ko' || koOutcome(bout.result) === 'won') return null;
  const from = addDays(bout.bout_date, -364);
  const window = bouts.filter((b) => !b.voided_at && b.method === 'ko' && b.bout_date >= from && b.bout_date <= bout.bout_date);
  const koLosses = window.filter((b) => koOutcome(b.result) === 'lost').length;
  const notRecorded = window.filter((b) => koOutcome(b.result) === 'not_known').length;
  if (koLosses + notRecorded < 3) return null;
  return {
    status: koLosses >= 3 && bout.result === 'lost' ? 'third' : 'not_known',
    ko_losses: koLosses,
    ko_result_not_recorded: notRecorded,
    from,
    to: bout.bout_date,
    figures: THIRD_KNOCKOUT_FIGURES,
    counted_from: 'Counted from bout records only, every bout of the same day included. Training knockouts are on medical restrictions and sparring incidents.',
  };
}

// ---------------------------------------------------------------------------
// Writes

// The checks a caller can reach, in words. Any other refusal stays a plain
// error: the caller sees a server error, not the schema's names.
const CONSTRAINT_WORDS: Readonly<Record<string, string>> = {
  pilot_bout_records_sanctioning_body_check: `Unsupported sanctioning_body: 1 to ${SANCTIONING_BODY_MAX} characters`,
  pilot_bout_records_linked_result_check: "Unsupported result: a bout linked to a competition entry reads the entry's result",
  pilot_bout_records_loss_lesson_check: 'Missing lesson_note: a loss cannot be recorded without its lesson',
  pilot_bout_records_dev_bout_check: 'Unsupported method: a Dev Bout is developmental, unlinked, with the result no decision',
  pilot_bout_records_restriction_asked_check: 'Unsupported restriction_issued: asked on a KO, RSC or RSC-I bout only',
  pilot_bout_records_rounds_completed_check: 'Unsupported rounds_completed: 0 to 15, and not more than the rounds scheduled',
};

/** The database's refusals, as the caller's error. */
function translate(error: unknown): unknown {
  const { code, message, constraint } = (error ?? {}) as { code?: unknown; message?: unknown; constraint?: unknown };
  const text = typeof message === 'string' ? message : '';
  if (code === 'P0001' && /^BOUT_RECORD_(SET_ONCE|VOIDED)\b/.test(text)) return new ConflictError(text);
  if (code === 'P0001' && text.startsWith('BOUT_RECORD_')) return new ValidationError(text);
  if (code === '23505' && constraint === 'idx_bout_records_one_live_bout_per_entry') {
    return new ConflictError('This competition entry already has a recorded bout. Record another bout of the same competition unlinked.');
  }
  const words = typeof constraint === 'string' && code === '23514' ? CONSTRAINT_WORDS[constraint] : undefined;
  if (words) return new ValidationError(words);
  if (code === '22008' || code === '22007') return new ValidationError('Unsupported date: not a real date');
  return error;
}

async function selectOne(client: PoolClient, organizationId: string, boutId: string): Promise<BoutRecordRow | null> {
  const result = await client.query<BoutRecordRow>(`${SELECT_SQL} where b.organization_id = $1 and b.bout_id = $2::uuid`, [organizationId, boutId]);
  return result.rows[0] ?? null;
}

async function audit(
  client: PoolClient,
  input: { organizationId: string; actorAccountId: string; actorRole: BoutWriterRole; boutId: string; athleteId: string;
    eventType: 'create' | 'update'; action: string; fields: readonly string[] },
): Promise<void> {
  await writePilotAuditEvent(
    {
      event_type: input.eventType,
      actor_account_id: input.actorAccountId,
      actor_role: input.actorRole,
      organization_id: input.organizationId,
      entity_type: 'bout_record',
      entity_id: input.boutId,
      details: { athlete_id: input.athleteId, action: input.action, fields: [...input.fields] },
      shadow_mirror: false,
    },
    client,
  );
}

export interface RecordBoutInput {
  organizationId: string;
  athleteId: string;
  entryId: string | null;
  /** Unlinked: required. Linked: the competition's day when not given, and refused when it differs. */
  boutDate: string | null;
  /** Unlinked: required. Linked: the competition's when it has one, and refused when it differs. */
  sanctioningBody: string | null;
  boutType: BoutType;
  scheduledRounds: number | null;
  roundLengthSec: number | null;
  roundsCompleted: number;
  method: BoutMethod;
  /** Unlinked only; a linked bout reads its entry's. */
  result: BoutResult | null;
  lessonNote: string;
  headgear: string;
  gloveOz: number | null;
  postBoutPresentation: string | null;
  coachNote: string;
  restrictionIssued: RestrictionAnswer | null;
  actorAccountId: string;
  actorRole: BoutWriterRole;
}

/** The linked entry's day and body, checked under a share lock on the entry and the competition. */
async function linkedEntry(client: PoolClient, input: RecordBoutInput): Promise<{ boutDate: string; sanctioningBody: string }> {
  const entry = (await client.query<{ athlete_id: string; status: string; competition_date: string; competition_status: string;
    sanctioning_body: string }>(
    `select e.athlete_id, e.status, c.competition_date::text as competition_date, c.status as competition_status, c.sanctioning_body
       from pilot.external_competition_entries e
       join pilot.external_competitions c on c.organization_id = e.organization_id and c.competition_id = e.competition_id
      where e.organization_id = $1 and e.entry_id = $2
        for share of e, c`,
    [input.organizationId, input.entryId],
  )).rows[0];
  if (!entry) throw new NotFoundError('Not found: no such competition entry');
  if (entry.athlete_id !== input.athleteId) throw new ValidationError('Unsupported entry_id: the competition entry is for another member');
  if (entry.status !== 'entered') throw new ValidationError('Unsupported entry_id: the competition entry was withdrawn');
  if (entry.competition_status === 'cancelled') throw new ValidationError('Unsupported entry_id: the competition was cancelled');
  if (input.boutDate && input.boutDate !== entry.competition_date) {
    throw new ValidationError(`Unsupported bout_date: a bout linked to this entry is dated the competition's day, ${entry.competition_date}. Record a bout on another day unlinked.`);
  }
  const body = entry.sanctioning_body.trim();
  if (body && input.sanctioningBody && input.sanctioningBody !== body) {
    throw new ValidationError(`Unsupported sanctioning_body: the competition's is ${body}`);
  }
  if (body.length > SANCTIONING_BODY_MAX) {
    throw new ValidationError(`Unsupported entry_id: the competition's sanctioning body is longer than ${SANCTIONING_BODY_MAX} characters; correct it on the competition first`);
  }
  const sanctioningBody = body || input.sanctioningBody;
  if (!sanctioningBody) throw new ValidationError('Missing sanctioning_body: the competition has none on file');
  return { boutDate: entry.competition_date, sanctioningBody };
}

/** Records a bout and its audit row in one transaction. */
export async function recordBout(input: RecordBoutInput): Promise<BoutRecordRow> {
  return withTransaction(async (client) => {
    const linked = input.entryId ? await linkedEntry(client, input) : null;
    const boutDate = linked?.boutDate ?? input.boutDate;
    const sanctioningBody = linked?.sanctioningBody ?? input.sanctioningBody;
    if (!boutDate) throw new ValidationError('Missing bout_date');
    if (!sanctioningBody) throw new ValidationError('Missing sanctioning_body');
    const boutId = randomUUID();
    try {
      await client.query(
        `insert into pilot.bout_records (organization_id, bout_id, athlete_id, entry_id, bout_date, sanctioning_body, bout_type,
           scheduled_rounds, round_length_sec, rounds_completed, method, result, lesson_note, headgear, glove_oz,
           post_bout_presentation, coach_note, restriction_issued, recorded_by_account_id, recorded_by_role)
         values ($1, $2::uuid, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
        [input.organizationId, boutId, input.athleteId, input.entryId, boutDate, sanctioningBody, input.boutType,
          input.scheduledRounds, input.roundLengthSec, input.roundsCompleted, input.method, input.result, input.lessonNote,
          input.headgear, input.gloveOz, input.postBoutPresentation, input.coachNote, input.restrictionIssued,
          input.actorAccountId, input.actorRole],
      );
    } catch (error) {
      throw translate(error);
    }
    const row = await selectOne(client, input.organizationId, boutId);
    if (!row) throw new Error('Unable to record the bout.');
    const fields = ['bout_date', 'sanctioning_body', 'bout_type', 'rounds_completed', 'method'];
    for (const [field, value] of [['entry_id', input.entryId], ['scheduled_rounds', input.scheduledRounds],
      ['round_length_sec', input.roundLengthSec], ['result', input.result], ['lesson_note', input.lessonNote],
      ['glove_oz', input.gloveOz], ['post_bout_presentation', input.postBoutPresentation], ['coach_note', input.coachNote],
      ['restriction_issued', input.restrictionIssued]] as const) {
      if (value !== null && value !== '') fields.push(field);
    }
    await audit(client, { ...input, boutId, eventType: 'create', action: 'record', fields });
    return row;
  });
}

/**
 * The guarded UPDATE: its "not yet on file" conditions are ON the UPDATE, so a
 * stale page cannot overwrite a fact; when nothing matches, the caller learns
 * why. `check` runs first, in the same transaction. Null when the bout is gone.
 */
async function guardedUpdate(input: {
  organizationId: string;
  boutId: string;
  sets: string;
  guards: string;
  params: unknown[];
  action: string;
  fields: string[];
  actorAccountId: string;
  actorRole: BoutWriterRole;
  check?: (client: PoolClient, bout: BoutRecordRow) => Promise<void>;
  onFile: (row: BoutRecordRow) => string;
}): Promise<BoutRecordRow | null> {
  return withTransaction(async (client) => {
    const before = await selectOne(client, input.organizationId, input.boutId);
    if (!before) return null;
    if (input.check && !before.voided_at) await input.check(client, before);
    let matched;
    try {
      matched = await client.query(
        `update pilot.bout_records set ${input.sets}
          where organization_id = $1 and bout_id = $2::uuid and voided_at is null and ${input.guards}
          returning bout_id`,
        [input.organizationId, input.boutId, input.actorAccountId, ...input.params],
      );
    } catch (error) {
      throw translate(error);
    }
    const row = await selectOne(client, input.organizationId, input.boutId);
    if (!row) return null;
    if (!matched.rowCount) {
      throw new ConflictError(row.voided_at ? 'This bout is marked entered in error and takes nothing more.' : input.onFile(row));
    }
    await audit(client, { ...input, athleteId: row.athlete_id, eventType: 'update' });
    return row;
  });
}

type Actor = { organizationId: string; boutId: string; actorAccountId: string; actorRole: BoutWriterRole };

/** "Was a restriction issued?" from unknown to yes or no, once, with who and when. */
export async function answerBoutRestriction(input: Actor & { answer: 'yes' | 'no' }): Promise<BoutRecordRow | null> {
  return guardedUpdate({
    ...input,
    sets: 'restriction_issued = $4, restriction_answered_by_account_id = $3, restriction_answered_at = clock_timestamp()',
    guards: `restriction_issued = 'unknown'`,
    params: [input.answer],
    action: 'answer_restriction',
    fields: ['restriction_issued'],
    check: async (_client, bout) => {
      if (bout.restriction_issued === null) {
        throw new ValidationError('Unsupported restriction_issued: asked on a KO, RSC or RSC-I bout only');
      }
    },
    onFile: (row) => `Whether a restriction was issued is already on file: ${row.restriction_issued}.`,
  });
}

/** Links the P22 restriction an outside body issued: live, the member's, starting on or after the bout. Once. */
export async function linkBoutRestriction(input: Actor & { restrictionId: string }): Promise<BoutRecordRow | null> {
  return guardedUpdate({
    ...input,
    sets: 'restriction_id = $4::uuid, restriction_linked_by_account_id = $3, restriction_linked_at = clock_timestamp()',
    guards: `restriction_id is null and (restriction_issued is null or restriction_issued = 'yes')`,
    params: [input.restrictionId],
    action: 'link_restriction',
    fields: ['restriction_id'],
    check: async (client, bout) => {
      const restriction = (await client.query<{ athlete_id: string; start_date: string; voided_at: string | null }>(
        `select athlete_id, start_date::text as start_date, voided_at::text as voided_at from pilot.medical_restrictions
          where organization_id = $1 and restriction_id = $2::uuid for share`,
        [input.organizationId, input.restrictionId],
      )).rows[0];
      if (!restriction || restriction.athlete_id !== bout.athlete_id) throw new NotFoundError('Not found: no such medical restriction for this member');
      if (restriction.voided_at) throw new ValidationError('Unsupported restriction_id: that restriction is marked entered in error');
      if (restriction.start_date < bout.bout_date) {
        throw new ValidationError(`Unsupported restriction_id: it starts ${restriction.start_date}, before the bout on ${bout.bout_date}`);
      }
    },
    onFile: (row) => {
      if (row.restriction_id) return 'A restriction is already linked to this bout.';
      return row.restriction_issued === 'no'
        ? 'This bout is on file as no restriction issued.'
        : 'Answer whether a restriction was issued (yes) before linking one.';
    },
  });
}

/** Marks a record entered in error. The route admits only a gym admin, by the session's own role. */
export async function voidBout(input: Actor & { reason: string; actorRole: BoutVoidRole }): Promise<BoutRecordRow | null> {
  return guardedUpdate({
    ...input,
    sets: 'voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = $4, void_reason = $5',
    guards: 'true',
    params: [input.actorRole, input.reason],
    action: 'void',
    fields: ['voided_at', 'void_reason'],
    onFile: () => 'This bout is already marked entered in error.',
  });
}

// ---------------------------------------------------------------------------
// Readers. A deleted member's bouts are never returned (deletion scope B).

/** One member's bouts, newest first, voided ones included (staff history). */
export async function listBouts(organizationId: string, athleteId: string): Promise<BoutRecordRow[]> {
  return query<BoutRecordRow>(
    `${SELECT_SQL} where b.organization_id = $1 and b.athlete_id = $2 and ${athleteNotDeletedSql('b')}
      order by b.bout_date desc, b.recorded_at desc`,
    [organizationId, athleteId],
  );
}

export async function getBoutById(organizationId: string, boutId: string): Promise<BoutRecordRow | null> {
  return queryOne<BoutRecordRow>(
    `${SELECT_SQL} where b.organization_id = $1 and b.bout_id = $2::uuid and ${athleteNotDeletedSql('b')}`,
    [organizationId, boutId],
  );
}
