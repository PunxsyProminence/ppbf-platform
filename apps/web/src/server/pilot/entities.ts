import type { PoolClient, QueryResultRow } from 'pg';

import type {
  CoachRosterAthlete,
  PilotAthlete,
  PilotCoachReview,
  PilotGoal,
  PilotSession,
  PilotSessionRecord,
  SessionCloseMethod,
} from './contracts';
import { query, queryOne, withTransaction } from './db';
import { ConflictError, ForbiddenError } from './errors';
import { assertSessionClearOfMedicalRestriction } from './medicalRestrictions';
import type { PilotSessionWrite } from './validation';

export async function getAthleteById(organizationId: string, athleteId: string): Promise<PilotAthlete | null> {
  return queryOne<PilotAthlete>('select * from pilot.athletes where organization_id = $1 and athlete_id = $2', [organizationId, athleteId]);
}

/**
 * getAthleteById on the caller's transaction, with the row locked until it
 * ends: the update route compares what the form opened with this row and
 * writes under the same lock, so two saves cannot both pass the check.
 */
export async function getAthleteForUpdate(
  client: PoolClient,
  organizationId: string,
  athleteId: string,
): Promise<PilotAthlete | null> {
  const result = await client.query<PilotAthlete>(
    'select * from pilot.athletes where organization_id = $1 and athlete_id = $2 for update',
    [organizationId, athleteId],
  );
  return result.rows[0] ?? null;
}

/**
 * CT-15: pilot.athletes.emergency_contact_note is the correctly-named twin of
 * emergency_contact, added by pilot_slice_postgres_emergency_contact_note_migration.sql.
 * There is exactly one free-text field on every athlete form for this, so
 * both columns are written the SAME value on every insert and update, right
 * here, at the one place either column is ever written from application
 * code. That is what "two sources of truth" stops meaning: neither column can
 * drift from the other, because nothing writes one without the other. The
 * old column is not read by anything new -- it stays only because a required,
 * `not null` column cannot be dropped out from under existing rows in an
 * additive migration.
 */
export async function upsertAthlete(
  organizationId: string,
  payload: PilotAthlete,
  client?: PoolClient,
): Promise<void> {
  // On the caller's transaction when a client is passed (intake's promotion
  // writes the record under its athlete-login lock), else one pooled
  // statement as before.
  const run = client
    ? (text: string, values: unknown[]) => client.query(text, values)
    : query;
  await run(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, emergency_contact_note, active_flag, coach_id, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11)
     on conflict (organization_id, athlete_id) do update set
       full_name = excluded.full_name,
       dob = excluded.dob,
       weight_class = excluded.weight_class,
       gym_status = excluded.gym_status,
       emergency_contact = excluded.emergency_contact,
       emergency_contact_note = excluded.emergency_contact_note,
       active_flag = excluded.active_flag,
       coach_id = excluded.coach_id,
       updated_at = excluded.updated_at`,
    [
      organizationId,
      payload.athlete_id,
      payload.full_name,
      payload.dob,
      payload.weight_class,
      payload.gym_status,
      payload.emergency_contact,
      payload.active_flag,
      payload.coach_id,
      payload.created_at,
      payload.updated_at,
    ],
  );
}

/**
 * Create-only counterpart to upsertAthlete, for the roster-create path where
 * landing on an existing athlete_id must fail rather than overwrite it.
 *
 * The check and the write have to be the same statement: a `select` first
 * lets two concurrent creates for one athlete_id both find nothing and both
 * proceed, and the second one silently replaces the first athlete's name,
 * dob, weight class, gym status, emergency contact and coach assignment.
 * `do nothing` makes the primary key the arbiter instead. Returns false when
 * the row already existed, so the caller can report the conflict.
 */
export async function insertAthleteIfAbsent(organizationId: string, payload: PilotAthlete): Promise<boolean> {
  const inserted = await query<{ athlete_id: string }>(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, emergency_contact_note, active_flag, coach_id, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11)
     on conflict (organization_id, athlete_id) do nothing
     returning athlete_id`,
    [
      organizationId,
      payload.athlete_id,
      payload.full_name,
      payload.dob,
      payload.weight_class,
      payload.gym_status,
      payload.emergency_contact,
      payload.active_flag,
      payload.coach_id,
      payload.created_at,
      payload.updated_at,
    ],
  );

  return inserted.length > 0;
}

// Every column of pilot.goals except request_key, which is between one send and
// its retry and is no reader's business (A-013c). Named, so the full rows
// goals/list and goals/get send an athlete or a coach stay as they were.
const GOAL_COLUMNS = 'organization_id, goal_id, athlete_id, title, target_date, metric, status, created_at, updated_at, '
  + 'goal_kind, own_words, why_it_matters, set_by_role, reached_at, category, progress_percent';

export async function getGoalById(organizationId: string, goalId: string): Promise<PilotGoal | null> {
  return queryOne<PilotGoal>(`select ${GOAL_COLUMNS} from pilot.goals where organization_id = $1 and goal_id = $2`, [organizationId, goalId]);
}

// Whole-record semantics, the same as every other field here: what the payload
// says is what the row becomes. That matters more for category and
// progress_percent than for the rest, because both are nullable -- a caller
// that omits them is not leaving them alone, it is clearing them. A client
// updating one field sends the goal back entire.
/**
 * The write guard that closes the check-and-write race.
 *
 * A create route resolves the existing row, authorizes its owner (or, for a
 * new id, authorizes the caller's own athlete), and then writes -- but the
 * lookup and the write are separate statements, so between them another
 * request can insert the id or change the row's owner. The UPDATE-first upsert
 * would then rewrite the row that appeared after the authorization check
 * (the TOCTOU shape insertAthleteIfAbsent's header warns about: "the check
 * and the write have to be the same statement").
 *
 * `guard` makes the write compare against exactly what was authorized:
 *   - 'create': the caller saw no existing row. INSERT ... ON CONFLICT DO
 *     NOTHING -- if the id appeared concurrently, zero rows insert and this
 *     throws rather than falling through to an UPDATE that would overwrite it.
 *   - 'update': the caller authorized the row's current owner. The UPDATE
 *     carries that owner in its WHERE, so if ownership or existence changed
 *     concurrently, zero rows update and this throws. It never reassigns a row
 *     the caller did not authorize.
 * Either failure is a 409 the caller can retry after re-reading.
 */
export type WriteOwnerGuard =
  | { readonly mode: 'create' }
  | { readonly mode: 'update'; readonly expectedAthleteId: string };

export interface GoalCreateOptions {
  /** The request's key, when it sent one. See ONE ENTRY, ONE GOAL. */
  readonly requestKey?: string | null;
  /**
   * Runs in the SAME transaction as a goal this call wrote, after it (the
   * route's audit row), so both commit or neither does. Not run on a replay:
   * the send that wrote the goal ran it.
   */
  readonly afterWrite?: (client: PoolClient) => Promise<void>;
}

/** The goal the call left stored: the one it wrote, or the one an earlier send of its key did. */
export interface GoalWriteResult {
  readonly goalId: string;
  readonly replayed: boolean;
}

/**
 * ONE ENTRY, ONE GOAL (A-013c). A create may carry a request key: a random id
 * the caller makes for one entry and sends again on every retry of it. The key
 * names at most one goal of an athlete in a gym (pilot_goals_one_per_request_key),
 * and another send of it writes nothing and is answered with that goal's id.
 *
 * The write comes first and the lookup second, with no read before the write.
 * Two sends at once meet at the unique index: the second waits there until the
 * first ends, then writes only if the first did not commit. The lookup is a new
 * statement, so at READ COMMITTED it sees what the first one committed. That
 * level is set, not assumed: under a stricter database default the waiting send
 * would fail (40001) instead of finding the goal.
 *
 * The stored goal counts as this send only when every field the athlete enters
 * is the same; a goal changed since is refused too (409, GOAL_REQUEST_KEY_REUSED,
 * nothing written), as an injury's key is (athleteInjuries.ts). created_at and
 * updated_at are clock stamps, not entries, and are not compared.
 */
async function goalOfRequestKey(
  client: PoolClient,
  organizationId: string,
  payload: PilotGoal,
  requestKey: string,
): Promise<string | null> {
  const found = await client.query<{ goal_id: string; same_entry: boolean }>(
    `select goal_id,
            (title = $4 and target_date is not distinct from $5::date and metric = $6 and status = $7
             and category is not distinct from $8 and progress_percent is not distinct from $9::integer) as same_entry
       from pilot.goals
      where organization_id = $1 and athlete_id = $2 and request_key = $3`,
    [
      organizationId, payload.athlete_id, requestKey, payload.title, payload.target_date,
      payload.metric, payload.status, payload.category, payload.progress_percent,
    ],
  );
  const stored = found.rows[0];
  if (!stored) return null;
  if (!stored.same_entry) {
    throw new ConflictError(
      'This save was already used for a goal that is different now. Nothing new was saved.',
      'GOAL_REQUEST_KEY_REUSED',
    );
  }
  return stored.goal_id;
}

async function createGoal(
  client: PoolClient,
  organizationId: string,
  payload: PilotGoal,
  options: GoalCreateOptions,
): Promise<GoalWriteResult> {
  await client.query('set transaction isolation level read committed');
  const requestKey = options.requestKey ?? null;
  // request_key is named only when the request sent one, so a create without a
  // key is the statement it always was. With one, the conflict target is left
  // out so that the key's index is covered as well as the primary key.
  const inserted = await client.query<{ goal_id: string }>(
    `insert into pilot.goals (organization_id, goal_id, athlete_id, title, target_date, metric, status, category, progress_percent, created_at, updated_at${requestKey === null ? '' : ', request_key'})
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11${requestKey === null ? '' : ',$12'})
     on conflict ${requestKey === null ? '(organization_id, goal_id) ' : ''}do nothing
     returning goal_id`,
    [
      organizationId,
      payload.goal_id,
      payload.athlete_id,
      payload.title,
      payload.target_date,
      payload.metric,
      payload.status,
      payload.category,
      payload.progress_percent,
      payload.created_at,
      payload.updated_at,
      ...(requestKey === null ? [] : [requestKey]),
    ],
  );
  if (inserted.rows.length > 0) {
    await options.afterWrite?.(client);
    return { goalId: payload.goal_id, replayed: false };
  }
  const earlier = requestKey === null ? null : await goalOfRequestKey(client, organizationId, payload, requestKey);
  if (earlier === null) {
    throw new ConflictError('A goal with that id already exists. Reload before creating it again.');
  }
  return { goalId: earlier, replayed: true };
}

/** `create` options are read in create mode only; an update never touches a goal's request key. */
export async function upsertGoal(
  organizationId: string,
  payload: PilotGoal,
  guard: WriteOwnerGuard,
  create: GoalCreateOptions = {},
): Promise<GoalWriteResult> {
  if (guard.mode === 'update') {
    const updated = await query<{ goal_id: string }>(
      `update pilot.goals
       set athlete_id = $3,
           title = $4,
           target_date = $5,
           metric = $6,
           status = $7,
           category = $8,
           progress_percent = $9,
           updated_at = $10
       where organization_id = $1 and goal_id = $2 and athlete_id = $11
       returning goal_id`,
      [
        organizationId,
        payload.goal_id,
        payload.athlete_id,
        payload.title,
        payload.target_date,
        payload.metric,
        payload.status,
        payload.category,
        payload.progress_percent,
        payload.updated_at,
        guard.expectedAthleteId,
      ],
    );
    if (updated.length === 0) {
      throw new ConflictError('This goal changed before the update was applied. Reload it and try again.');
    }
    return { goalId: payload.goal_id, replayed: false };
  }

  return withTransaction((client) => createGoal(client, organizationId, payload, create));
}

export async function getSessionById(organizationId: string, sessionId: string): Promise<PilotSessionRecord | null> {
  return queryOne<PilotSessionRecord>('select * from pilot.sessions where organization_id = $1 and session_id = $2', [organizationId, sessionId]);
}

/**
 * Who is pressing Check Out, for the close record. The routes derive it from
 * the principal's role; nothing in the request body can set it. Omitted by
 * callers that predate the session-close migration: the close is still
 * stamped, with its method left null ("not recorded").
 */
export type SessionCloser = 'athlete' | 'staff';

export interface SessionWriteOptions {
  readonly closedBy?: SessionCloser;
  /**
   * The store's one explicit way to reopen a closed session. A write that
   * sends completed_flag false to a closed row -- a note share, edit or
   * withdrawal from a page that still shows the session open, or a check-in
   * retry -- keeps it closed with its close record unless this is true
   * (SESSNOTE-1, 28B-F4; Overwatch ruling A on #2656: no route passes it
   * for now, because no screen offers a reopen).
   */
  readonly reopen?: boolean;
  /**
   * Runs in the SAME transaction as the session write, after it (the route's
   * audit row), so both commit or neither does (28C-F8). The medical gate
   * reads first, on its own pooled connection, before the transaction takes
   * one: a gate read inside it would hold two connections per write and could
   * starve the pool. Omitted, the write autocommits as before.
   */
  readonly afterWrite?: (client: PoolClient) => Promise<void>;
}

/**
 * The session write guard adds one fact to the owner guard: whether the
 * caller is the writer of the session's note (sessionNotes.ts
 * isSessionNoteWriter). It is REQUIRED on every update so no caller can
 * forget to answer it; a route that does not know is a type error.
 */
export type SessionWriteGuard =
  | { readonly mode: 'create' }
  | { readonly mode: 'update'; readonly expectedAthleteId: string; readonly noteWriter: boolean };

export const SESSION_NOTE_NOT_WRITER_MESSAGE =
  'Forbidden: only the athlete whose session this is may change its note or move the session.';

export async function upsertSession(
  organizationId: string,
  payload: PilotSessionWrite,
  guard: SessionWriteGuard,
  options: SessionWriteOptions = {},
): Promise<void> {
  await assertSessionClearOfMedicalRestriction({
    organizationId,
    sessionId: payload.session_id,
    athleteId: payload.athlete_id,
    date: payload.date,
    sessionType: payload.session_type,
    update: guard.mode === 'update',
  });
  const { afterWrite } = options;
  if (!afterWrite) {
    await writeSessionRow(organizationId, payload, guard, options);
    return;
  }
  await withTransaction(async (client) => {
    await writeSessionRow(organizationId, payload, guard, options, client);
    await afterWrite(client);
  });
}

/** upsertSession's write, after the medical gate; on `client` when given. */
async function writeSessionRow(
  organizationId: string,
  payload: PilotSessionWrite,
  guard: SessionWriteGuard,
  options: SessionWriteOptions,
  client?: PoolClient,
): Promise<void> {
  const run = async <T extends QueryResultRow>(text: string, params: unknown[]): Promise<T[]> => (
    client ? (await client.query<T>(text, params)).rows : query<T>(text, params)
  );
  const closeMethod: SessionCloseMethod | null = options.closedBy === 'athlete'
    ? 'athlete_check_out'
    : options.closedBy === 'staff'
      ? 'staff_check_out'
      : null;
  if (guard.mode === 'update') {
    // Writer-only note edits (OD-2026-10-06-025 ruling 4) are enforced in
    // the UPDATE's own WHERE, not by a read beforehand: a caller who is not
    // the writer ($13 false) matches the row only while the text they sent
    // (if they sent one: $20 false is no note, nothing to change) equals the
    // stored text (spaces, tabs and line breaks at the ends ignored,
    // the same set the JS trim below removes: the validator
    // trims, older rows may not be) AND the session stays with its athlete
    // ($3 = $10). The second half is the review finding that moving a session
    // moves the note: the new owner would become its "writer". For a
    // non-writer the SET keeps the stored bytes of the note untouched, so the
    // statement itself cannot change the words for anyone else, whatever
    // happened between the route's lookup and this write. Staff writes that
    // leave the text alone still update the other columns.
    const updated = await run<{ session_id: string }>(
      `update pilot.sessions
       set athlete_id = $3,
           date = $4,
           -- A write that leaves a closed row closed without closing it
           -- itself (a note share from a page that still shows it open)
           -- replays the page's stale effort; the check-out's answer stays
           -- (SESSNOTE-1: a note never changes the session). A write that
           -- sends completed_flag true (check-out, a staff correction) sets
           -- them as before.
           -- $21: the athlete is ending a row that is ALREADY closed (closed by
           -- the app, or ended on another device; ATHEND-1, 35A-F1). A blank
           -- never replaces an answer already stored there; a new answer
           -- does. The effort keeps its own stored method with it: one is
           -- never paired with the other's. Staff writes ($21 false) set
           -- every value as sent, so a correction that clears still clears.
           rpe = case when not $8::boolean and completed_flag and not $19::boolean then rpe
             when $21::boolean and $8::boolean and completed_flag and $5::numeric is null then rpe
             else $5 end,
           rpe_method = case when not $8::boolean and completed_flag and not $19::boolean then rpe_method
             when $21::boolean and $8::boolean and completed_flag and $5::numeric is null then rpe_method
             else $6 end,
           -- $20 says whether the caller sent a note at all (ENDTRAIN-1,
           -- 31A-F3). Absent leaves the stored note exactly as it is, for
           -- every caller: check-out sends none, so it can no longer write
           -- back a note its page last knew over a withdrawal made elsewhere
           -- (OD-2026-09-25-001).
           notes = case when $13::boolean and $20::boolean then $7 else notes end,
           -- A closed row stays closed unless the caller asked to reopen it
           -- ($19, SessionWriteOptions.reopen): a note write sends false
           -- because the page thinks the session is open, and must not
           -- change whether it is (SESSNOTE-1, 28B-F4).
           completed_flag = ($8::boolean or (completed_flag and not $19::boolean)),
           updated_at = $9,
           -- $11 says whether the caller sent duration_minutes at all. A
           -- writer that omits it (note publication, older client) keeps the
           -- stored minutes; only check-out sets or clears them.
           duration_minutes = case when $11::boolean and not ($21::boolean and $8::boolean and completed_flag and $12::integer is null) then $12::integer else duration_minutes end,
           -- $15 the same for session_type (self-report measures migration).
           session_type = case when $15::boolean and not ($21::boolean and $8::boolean and completed_flag and $16::text is null) then $16::text else session_type end,
           -- $17 the same for enjoyment (athlete-metrics migration).
           enjoyment = case when $17::boolean and not ($21::boolean and $8::boolean and completed_flag and $18::integer is null) then $18::integer else enjoyment end,
           -- The close record (session-close migration). Every column on the
           -- right of these CASEs is the row BEFORE this write, so
           -- "not completed_flag" is "was open". The one write that closes an
           -- open session stamps the SERVER clock and the caller's method; a
           -- later write that keeps it closed (a staff edit of the notes)
           -- leaves both alone, so the check-out time cannot drift; a write
           -- that reopens it clears all four, because the row describes its
           -- current state. Nothing here reads the client's updated_at.
           -- "Stays closed" below is the new completed_flag above: a closed
           -- row that is not reopened keeps all four untouched.
           checked_out_at = case
             when $8::boolean and not completed_flag then now()
             when not ($8::boolean or (completed_flag and not $19::boolean)) then null
             else checked_out_at end,
           close_method = case
             when $8::boolean and not completed_flag then $14::text
             when not ($8::boolean or (completed_flag and not $19::boolean)) then null
             else close_method end,
           last_activity_at = case when ($8::boolean or (completed_flag and not $19::boolean)) then last_activity_at else null end,
           inactivity_minutes = case when ($8::boolean or (completed_flag and not $19::boolean)) then inactivity_minutes else null end
       where organization_id = $1 and session_id = $2 and athlete_id = $10
         and ($13::boolean or ((not $20::boolean or btrim(notes, ' ' || chr(9) || chr(13) || chr(10)) = $7) and $3 = $10))
       returning session_id`,
      [
        organizationId,
        payload.session_id,
        payload.athlete_id,
        payload.date,
        payload.rpe,
        payload.rpe_method,
        payload.notes ?? null,
        payload.completed_flag,
        payload.updated_at,
        guard.expectedAthleteId,
        payload.duration_minutes !== undefined,
        payload.duration_minutes ?? null,
        guard.noteWriter,
        closeMethod,
        payload.session_type !== undefined,
        payload.session_type ?? null,
        payload.enjoyment !== undefined,
        payload.enjoyment ?? null,
        options.reopen === true,
        payload.notes !== undefined,
        options.closedBy === 'athlete',
      ],
    );
    if (updated.length === 0) {
      // Zero rows is one of two things, and the caller is told which: the
      // row moved (409, retry after re-reading) or the caller tried to change
      // or move a note that is not theirs (403). The follow-up read only
      // picks the message; the refusal itself already happened in the UPDATE.
      if (!guard.noteWriter) {
        const storedSql = 'select notes from pilot.sessions where organization_id = $1 and session_id = $2 and athlete_id = $3';
        const storedParams = [organizationId, payload.session_id, guard.expectedAthleteId];
        const stored = client
          ? (await client.query<{ notes: string }>(storedSql, storedParams)).rows[0] ?? null
          : await queryOne<{ notes: string }>(storedSql, storedParams);
        // A caller who sent no note did not try to change it: only the move
        // half can be theirs (matches the WHERE's `not $20` above).
        const noteChanged = payload.notes !== undefined && stored !== null && stored.notes.trim() !== payload.notes;
        if (stored && (noteChanged || payload.athlete_id !== guard.expectedAthleteId)) {
          throw new ForbiddenError(SESSION_NOTE_NOT_WRITER_MESSAGE, 'SESSION_NOTE_WRITER_ONLY');
        }
      }
      throw new ConflictError('This session changed before the update was applied. Reload it and try again.');
    }
    return;
  }

  // A new row has nowhere to keep "unchanged" from: only the update route
  // accepts an absent note (validateSessionPayload's notesOptional).
  if (payload.notes === undefined) {
    throw new Error('Missing required fields: notes');
  }

  // A row CREATED already completed (a staff-entered past session, the
  // seeder) gets no close record: the write happening now is not when that
  // session ended, and its created_at is the caller's stamp too. NULL is the
  // honest value, exactly as for every pre-migration row.
  const inserted = await run<{ session_id: string }>(
    `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes, completed_flag, created_at, updated_at, duration_minutes, session_type, enjoyment)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     on conflict (organization_id, session_id) do nothing
     returning session_id`,
    [
      organizationId,
      payload.session_id,
      payload.athlete_id,
      payload.date,
      payload.rpe,
      payload.rpe_method,
      payload.notes,
      payload.completed_flag,
      payload.created_at,
      payload.updated_at,
      payload.duration_minutes ?? null,
      payload.session_type ?? null,
      payload.enjoyment ?? null,
    ],
  );
  if (inserted.length === 0) {
    throw new ConflictError('A session with that id already exists. Reload before creating it again.');
  }
}

export async function getCoachReviewById(organizationId: string, reviewId: string): Promise<PilotCoachReview | null> {
  return queryOne<PilotCoachReview>('select * from pilot.coach_reviews where organization_id = $1 and review_id = $2', [organizationId, reviewId]);
}

export async function getSessionAthleteId(organizationId: string, sessionId: string): Promise<string | null> {
  const row = await queryOne<{ athlete_id: string }>('select athlete_id from pilot.sessions where organization_id = $1 and session_id = $2', [organizationId, sessionId]);
  return row?.athlete_id ?? null;
}

/**
 * A coach_review is owned by the athlete of its session. The write guard mirrors
 * the session/goal owner guard (#624): 'create' inserts and refuses to touch an
 * existing id; 'update' compare-and-sets on the STORED session_id the caller
 * already authorized, so a review repointed to a different athlete between the
 * caller's read and this write fails closed instead of being silently rewritten.
 */
export type CoachReviewWriteGuard =
  | { readonly mode: 'create' }
  | { readonly mode: 'update'; readonly expectedSessionId: string };

export async function upsertCoachReview(
  organizationId: string,
  payload: PilotCoachReview,
  guard: CoachReviewWriteGuard,
): Promise<void> {
  if (guard.mode === 'update') {
    const updated = await query<{ review_id: string }>(
      `update pilot.coach_reviews
       set session_id = $3,
           coach_id = $4,
           decision = $5,
           notes = $6,
           approved_flag = $7,
           updated_at = $8
       where organization_id = $1 and review_id = $2 and session_id = $9
       returning review_id`,
      [
        organizationId,
        payload.review_id,
        payload.session_id,
        payload.coach_id,
        payload.decision,
        payload.notes,
        payload.approved_flag,
        payload.updated_at,
        guard.expectedSessionId,
      ],
    );
    if (updated.length === 0) {
      throw new ConflictError('This coach review changed before the update was applied. Reload it and try again.');
    }
    return;
  }

  const inserted = await query<{ review_id: string }>(
    `insert into pilot.coach_reviews (organization_id, review_id, session_id, coach_id, decision, notes, approved_flag, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (organization_id, review_id) do nothing
     returning review_id`,
    [
      organizationId,
      payload.review_id,
      payload.session_id,
      payload.coach_id,
      payload.decision,
      payload.notes,
      payload.approved_flag,
      payload.created_at,
      payload.updated_at,
    ],
  );
  if (inserted.length === 0) {
    throw new ConflictError('A coach review with that id already exists. Reload before creating it again.');
  }
}

// List functions for frontend data fetching
//
// `page` is opt-in and defaults to undefined -- unbounded, exactly today's
// behavior -- because several callers (coach/intelligence, readiness-board,
// progression/suggestions, analytics/performance) compute across the WHOLE
// roster; a silent default cap there would not slow them down, it would
// make them wrong by quietly dropping athletes past the cut. Only the
// roster-browsing route (athletes/list's org-admin branch) passes one.
//
// DELETED ATHLETES ARE NOT RETURNED (audit finding ADMIN-01; deletion scope
// B). This is the admin roster: the list every admin picker is built from,
// and every read and write a picked athlete then meets is refused for a
// deleted one (assertAthleteBelongsToOrganization). When this filter was
// added the function had exactly one caller left outside tests, the
// athletes/list admin branch; the aggregate callers named above had already
// moved to their own reads, and nothing in the deletion or purge code reads
// through here (those read deleted_at on purpose and say so). An admin
// surface that needs archived rows asks for them by name, not through the
// roster.
export async function getAthletesByOrganization(
  organizationId: string,
  page?: { limit: number; offset?: number },
): Promise<PilotAthlete[]> {
  if (!page) {
    return query<PilotAthlete>(
      `select * from pilot.athletes
       where organization_id = $1 and deleted_at is null
       order by created_at desc`,
      [organizationId]
    );
  }
  return query<PilotAthlete>(
    `select * from pilot.athletes
     where organization_id = $1 and deleted_at is null
     order by created_at desc limit $2 offset $3`,
    [organizationId, page.limit, page.offset ?? 0]
  );
}

/**
 * The roster a coach reads: every live athlete of their own gym, dob and
 * emergency_contact included.
 *
 * Until issue #1480 PR C the two fields were blanked for athletes the coach
 * was not coach of record for and held no live coverage grant on. Since
 * OD-2026-10-11-007 ("lets make it coaches to whole gym") the per-athlete gate,
 * assertActorCanAccessAthlete, admits every coach of the athlete's gym, so
 * athletes/get already handed both fields to any of them; a roster that still
 * blanked them hid nothing and only disagreed with the gate. (The emergency
 * contacts a PARENT reads stay relationship-only, OD-2026-10-13-006; staff
 * see everything.)
 *
 * The coach's account is still taken, and unused for scoping, so the call
 * sites read the same.
 *
 * CT-15: the `emergency_contact` this returns is the free-text NOTE, not the
 * authoritative record -- pilot.emergency_contacts (structured: name,
 * relationship, phone, email, is_primary), read separately through
 * /api/pilot/intake/domain-get, is. No page in apps/web/app/coach currently
 * renders this field, so nothing today shows a coach an unlabeled note as if
 * it were the verified contact -- but a future coach surface that does
 * `athlete.emergency_contact` and prints it as "the emergency contact" would
 * repeat the exact mistake CT-15 fixed on /admin/athletes and /admin/people.
 * Read this field's real shape, and reach for pilot.emergency_contacts, before
 * building one.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept so the call sites read the same (doc above)
export async function getAthletesForCoach(organizationId: string, _coachId: string): Promise<CoachRosterAthlete[]> {
  return query<CoachRosterAthlete>(
    `select athlete_id,
            full_name,
            weight_class,
            gym_status,
            active_flag,
            coach_id,
            created_at,
            updated_at,
            dob,
            emergency_contact
     from pilot.athletes
     where organization_id = $1
       and deleted_at is null
     order by created_at desc`,
    [organizationId],
  );
}

// page is opt-in, same reasoning as getAthletesByOrganization above:
// undefined preserves today's unbounded behavior exactly.
export async function getGoalsByAthlete(
  organizationId: string,
  athleteId: string,
  page?: { limit: number; offset?: number; smartOnly?: boolean },
): Promise<PilotGoal[]> {
  if (!page) {
    return query<PilotGoal>(
      `select ${GOAL_COLUMNS} from pilot.goals where organization_id = $1 and athlete_id = $2 order by created_at desc`,
      [organizationId, athleteId]
    );
  }
  // smartOnly: a family's list (lane N8-05) leaves own-words rows out in SQL,
  // so the page limit counts only the rows it returns.
  const kind = page.smartOnly ? " and goal_kind <> 'own_words'" : '';
  return query<PilotGoal>(
    `select ${GOAL_COLUMNS} from pilot.goals where organization_id = $1 and athlete_id = $2${kind} order by created_at desc limit $3 offset $4`,
    [organizationId, athleteId, page.limit, page.offset ?? 0]
  );
}

export async function getSessionsByAthlete(
  organizationId: string,
  athleteId: string,
  page?: { limit: number; offset?: number },
): Promise<PilotSession[]> {
  if (!page) {
    return query<PilotSession>(
      'select * from pilot.sessions where organization_id = $1 and athlete_id = $2 order by date desc',
      [organizationId, athleteId]
    );
  }
  return query<PilotSession>(
    'select * from pilot.sessions where organization_id = $1 and athlete_id = $2 order by date desc limit $3 offset $4',
    [organizationId, athleteId, page.limit, page.offset ?? 0]
  );
}

export async function getCoachReviewsBySession(
  organizationId: string,
  sessionId: string
): Promise<PilotCoachReview[]> {
  return query<PilotCoachReview>(
    'select * from pilot.coach_reviews where organization_id = $1 and session_id = $2 order by created_at desc',
    [organizationId, sessionId]
  );
}
