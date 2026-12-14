import { randomUUID } from 'node:crypto';

import { query, queryOne, withTransaction } from './db';
import { ValidationError } from './errors';
import { assertNoMedicalRestriction } from './medicalRestrictions';

// The training-attempts ledger (owner decision 2026-08-16): one row per
// attempt, failure-first. "Every failure -- failed reps, failed time,
// failed distance": the failed attempt is the most informative row, because
// the edge where an athlete fails IS their current capacity.
//
// made/failed is COMPUTED here from target + direction, never supplied by
// the caller: reps/distance/load/rounds/holds are at_least targets, times
// are at_most. An attempt with no target is a measurement -- it carries no
// verdict, and the schema refuses one.
//
// Safeguarding boundary: rows carry the athlete LINK only. Access rides the
// standing athlete-access checks (staff plus the athlete's own records).
// NO leaderboard, ranking, or cross-athlete comparison may be built on this
// module -- failure data describes training, never the child.
//
// BASE-06: a coach may CONFIRM, CORRECT or DISPUTE an attempt. A review is an
// additive row in pilot.training_attempt_reviews; the source attempt below is
// never rewritten. Reads come from pilot.v_training_attempts_effective, which
// carries the source fields AND the current review's effective interpretation
// (corrected values when corrected; NULL verdict when disputed). The corrected
// verdict is computed HERE by the same computeMade the source uses -- the
// client never supplies a verdict, for a record or for a correction.
//
// FAIL-1 (CAP-G-002): an attempt that was neither a clean make nor a clean miss
// may be marked PARTLY DONE when it is recorded -- which part held and which did
// not. The mark is a row in pilot.training_attempt_partials beside the attempt;
// the attempt's own made is still computed above and is never rewritten. The
// staff member decides; nothing here computes a partial verdict. The transfer
// readout counts a marked attempt as neither a make nor a miss
// (falseProgress.ts). The route allows the mark to staff only, never an athlete.

export type AttemptMetricKind = 'reps' | 'time_seconds' | 'distance_m' | 'load_kg' | 'rounds' | 'hold_seconds';
export type AttemptDirection = 'at_least' | 'at_most';
export type AttemptContextType =
  | 'session' | 'drill_assignment' | 'assessment' | 'film_study' | 'open_floor'
  | 'technical_sparring' | 'sparring_games' | 'sparring_drills' | 'open_sparring';
export type AttemptReviewState = 'confirmed' | 'corrected' | 'disputed';

export const ATTEMPT_METRIC_KINDS: readonly AttemptMetricKind[] = [
  'reps', 'time_seconds', 'distance_m', 'load_kg', 'rounds', 'hold_seconds',
];

export const ATTEMPT_REVIEW_STATES: readonly AttemptReviewState[] = ['confirmed', 'corrected', 'disputed'];

// Sparring contexts are first-class (owner decision 2026-08-16): where an
// attempt fails matters as much as that it failed. A defense that holds in
// sparring drills and breaks in open sparring is a transfer fact.
export const ATTEMPT_CONTEXT_TYPES: readonly AttemptContextType[] = [
  'session', 'drill_assignment', 'assessment', 'film_study', 'open_floor',
  'technical_sparring', 'sparring_games', 'sparring_drills', 'open_sparring',
];

// USA Boxing medical restriction (lane P22b; Overwatch Q4). The contexts a
// restricted member cannot log: open sparring, technical sparring and sparring
// games are partner contact at sparring level. 'sparring_drills' is not here:
// set drills are the nearest of these to conditioned contact, below sparring,
// so they save with the note.
export const MEDICAL_RESTRICTION_GATED_CONTEXTS: ReadonlySet<AttemptContextType> = new Set<AttemptContextType>([
  'open_sparring',
  'technical_sparring',
  'sparring_games',
]);

// A correction or a dispute must say why (mirrors the database's own
// pilot_attempt_reviews_reason_required constraint, so the service refuses
// before the row is ever sent). A confirmation needs no reason.
export const MIN_REVIEW_REASON_LENGTH = 10;

// The longest "held" / "did not hold" text (mirrors the partials table's checks).
export const MAX_PARTIAL_TEXT_LENGTH = 500;

// ATTEMPTS-1 (26E-F2): a context id must name a record of THIS athlete in THIS
// organization. Three contexts have such a record; the rest have none, so a
// non-blank id with them is refused (OVERWATCH on #2645, Q1 A). One refusal for
// every case, so it never says whether an id exists for another athlete or gym.
// Nothing about the record's status is checked: a finished assignment still
// names (Q3 A).
const CONTEXT_RECORDS: Partial<Record<AttemptContextType, string>> = {
  session: `select 1 from pilot.sessions
     where organization_id = $1 and athlete_id = $2 and session_id = $3`,
  drill_assignment: `select 1 from pilot.drill_assignments
     where organization_id = $1 and athlete_id = $2 and assignment_id = $3`,
  assessment: `select 1 from pilot.assessments
     where organization_id = $1 and athlete_id = $2 and assessment_id::text = lower($3)`,
};

export const MAX_CONTEXT_ID_LENGTH = 200;

export const CONTEXT_ID_REFUSAL =
  'That context id is not a session, drill assignment or assessment of this athlete.';

/** Times are better lower; everything else is better higher. The default
 * direction per metric -- callers may override for unusual protocols (e.g.
 * a pacing drill where slower is the target). */
export const DEFAULT_DIRECTION: Record<AttemptMetricKind, AttemptDirection> = {
  reps: 'at_least',
  time_seconds: 'at_most',
  distance_m: 'at_least',
  load_kg: 'at_least',
  rounds: 'at_least',
  hold_seconds: 'at_least',
};

export interface TrainingAttemptRow {
  organization_id: string;
  attempt_id: string;
  athlete_id: string;
  athlete_name: string;
  context_type: AttemptContextType;
  context_id: string | null;
  metric_kind: AttemptMetricKind;
  direction: AttemptDirection;
  target_value: string | null;
  achieved_value: string;
  made: boolean | null;
  note: string;
  attempted_at: string;
  // Who recorded the source attempt, as a role -- never the account id -- so a
  // surface can say "recorded by athlete" vs "by coach".
  recorded_by_role: string | null;
  // The CURRENT coach review (newest), null when the attempt is unreviewed.
  current_review_id: string | null;
  review_state: AttemptReviewState | null;
  corrected_target_value: string | null;
  corrected_achieved_value: string | null;
  corrected_made: boolean | null;
  review_reason: string | null;
  // The reviewer's account id is deliberately NOT on this shared projection:
  // an athlete reads their own attempts through this DTO, and an internal
  // staff account id must not cross to them. Reviewer provenance lives on the
  // coach-only review history (listReviews / AttemptReviewRow).
  reviewed_at: string | null;
  // The one interpretation downstream reads: source unless corrected; NULL
  // (abstention) while the current disposition is disputed.
  effective_target_value: string | null;
  effective_achieved_value: string | null;
  effective_made: boolean | null;
  // FAIL-1: the partly-done mark, both null when the attempt is unmarked. The
  // marker's account id is not on this projection, as with the reviewer's.
  partial_held: string | null;
  partial_did_not_hold: string | null;
}

export interface AttemptReviewRow {
  organization_id: string;
  review_id: string;
  attempt_id: string;
  review_state: AttemptReviewState;
  corrected_target_value: string | null;
  corrected_achieved_value: string | null;
  corrected_made: boolean | null;
  reason: string;
  reviewed_by_account_id: string;
  reviewed_at: string;
}

// Reads come from the effective view, which already joins the athlete, the
// recorder's role and the current review, and computes the effective values.
const FIELDS = `v.organization_id, v.attempt_id, v.athlete_id, v.athlete_name,
  v.context_type, v.context_id, v.metric_kind, v.direction,
  v.target_value::text as target_value, v.achieved_value::text as achieved_value,
  v.made, v.note, v.attempted_at, v.recorded_by_role,
  v.current_review_id, v.review_state,
  v.corrected_target_value::text as corrected_target_value,
  v.corrected_achieved_value::text as corrected_achieved_value,
  v.corrected_made, v.review_reason, v.reviewed_at,
  v.effective_target_value::text as effective_target_value,
  v.effective_achieved_value::text as effective_achieved_value,
  v.effective_made,
  p.held as partial_held, p.did_not_hold as partial_did_not_hold`;

const FROM = `from pilot.v_training_attempts_effective v
  left join pilot.training_attempt_partials p
    on p.organization_id = v.organization_id and p.attempt_id = v.attempt_id`;

export function isAttemptMetricKind(value: unknown): value is AttemptMetricKind {
  return typeof value === 'string' && (ATTEMPT_METRIC_KINDS as readonly string[]).includes(value);
}

export function isAttemptContextType(value: unknown): value is AttemptContextType {
  return typeof value === 'string' && (ATTEMPT_CONTEXT_TYPES as readonly string[]).includes(value);
}

export function isAttemptReviewState(value: unknown): value is AttemptReviewState {
  return typeof value === 'string' && (ATTEMPT_REVIEW_STATES as readonly string[]).includes(value);
}

/** The verdict, from the two stored facts. Exported so tests pin the
 * directionality: a 92s attempt at a 90s at_most target is a MISS. */
export function computeMade(
  targetValue: number | null,
  achievedValue: number,
  direction: AttemptDirection,
): boolean | null {
  if (targetValue === null) return null;
  return direction === 'at_least' ? achievedValue >= targetValue : achievedValue <= targetValue;
}

export const ATTEMPT_ID_INVALID = 'attempt_id must be a UUID.';
export const ATTEMPT_ID_REUSED = 'That attempt id was already used for a different attempt.';
const ATTEMPT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isAttemptId(value: unknown): value is string {
  return typeof value === 'string' && ATTEMPT_ID_PATTERN.test(value);
}

interface StoredAttemptForReplay {
  athlete_id: string;
  recorded_by_account_id: string;
  context_type: string;
  context_id: string | null;
  metric_kind: string;
  target_value: string | null;
  achieved_value: string;
  note: string;
  partial_held: string | null;
  partial_did_not_hold: string | null;
}

export async function recordAttempt(input: {
  organizationId: string;
  athleteId: string;
  contextType?: AttemptContextType;
  contextId?: string | null;
  metricKind: AttemptMetricKind;
  direction?: AttemptDirection;
  targetValue: number | null;
  achievedValue: number;
  note?: string;
  // FAIL-1: set only when the attempt was partly done. Both parts are required.
  partial?: { held: string; didNotHold: string } | null;
  recordedByAccountId: string;
  // ATTEMPTLINK-1 (R2 B-F9): the screen makes this once per press of save and
  // sends it again on a retry. The same id with the same athlete, author and
  // values returns the stored attempt; anything different is refused.
  attemptId?: string;
}): Promise<TrainingAttemptRow | null> {
  if (input.attemptId !== undefined && !isAttemptId(input.attemptId)) {
    throw new ValidationError(ATTEMPT_ID_INVALID);
  }
  let partial: { held: string; didNotHold: string } | null = null;
  if (input.partial) {
    const held = input.partial.held.trim();
    const didNotHold = input.partial.didNotHold.trim();
    if (!held || !didNotHold) {
      throw new ValidationError('A partly-done attempt needs what held and what did not hold.');
    }
    if (held.length > MAX_PARTIAL_TEXT_LENGTH || didNotHold.length > MAX_PARTIAL_TEXT_LENGTH) {
      throw new ValidationError(`What held and what did not hold are each at most ${MAX_PARTIAL_TEXT_LENGTH} characters.`);
    }
    partial = { held, didNotHold };
  }

  // The athlete lookup doubles as the tenancy check: an id from another
  // organization reads as "no such athlete" and the caller answers with a
  // hidden not-found.
  const athlete = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.athletes
     where organization_id = $1 and athlete_id = $2`,
    [input.organizationId, input.athleteId],
  );
  if (!athlete) return null;

  const contextType = input.contextType ?? 'open_floor';

  // P22b: refused on today's gym day (an attempt is stamped when recorded).
  // The route has already checked role and standing on the athlete.
  if (MEDICAL_RESTRICTION_GATED_CONTEXTS.has(contextType)) {
    await assertNoMedicalRestriction({ organizationId: input.organizationId, athleteId: input.athleteId });
  }

  // ATTEMPTS-1: checked after the medical check (whose refusal keeps coming
  // first) and before anything is written. A blank id is no id.
  const contextId = input.contextId?.trim() ? input.contextId.trim() : null;
  if (contextId !== null) {
    const recordSql = CONTEXT_RECORDS[contextType];
    if (!recordSql || contextId.length > MAX_CONTEXT_ID_LENGTH) {
      throw new ValidationError(CONTEXT_ID_REFUSAL);
    }
    const record = await queryOne(recordSql, [input.organizationId, input.athleteId, contextId]);
    if (!record) throw new ValidationError(CONTEXT_ID_REFUSAL);
  }

  const direction = input.direction ?? DEFAULT_DIRECTION[input.metricKind];
  const made = computeMade(input.targetValue, input.achievedValue, direction);
  const attemptId = input.attemptId ?? randomUUID();

  const insertAttemptSql = `insert into pilot.training_attempts
       (organization_id, attempt_id, athlete_id, context_type, context_id,
        metric_kind, direction, target_value, achieved_value, made, note, recorded_by_account_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (organization_id, attempt_id) do nothing
     returning attempt_id`;
  const insertAttemptParams = [
    input.organizationId,
    attemptId,
    input.athleteId,
    contextType,
    contextId,
    input.metricKind,
    direction,
    input.targetValue,
    input.achievedValue,
    made,
    input.note ?? '',
    input.recordedByAccountId,
  ];

  let inserted = true;
  if (partial) {
    // The attempt and its mark commit together or not at all.
    const mark = partial;
    await withTransaction(async (client) => {
      const written = await client.query(insertAttemptSql, insertAttemptParams);
      if (!written.rows || written.rows.length === 0) {
        inserted = false;
        return;
      }
      await client.query(
        `insert into pilot.training_attempt_partials
           (organization_id, attempt_id, held, did_not_hold, marked_by_account_id)
         values ($1, $2, $3, $4, $5)`,
        [input.organizationId, attemptId, mark.held, mark.didNotHold, input.recordedByAccountId],
      );
    });
  } else {
    inserted = (await queryOne(insertAttemptSql, insertAttemptParams)) !== null;
  }

  if (!inserted) {
    // The id was already used in this organization. It is the same attempt
    // only if athlete, author and every value match; the answer is one generic
    // refusal otherwise, naming nothing from the stored row.
    const stored = await queryOne<StoredAttemptForReplay>(
      `select t.athlete_id, t.recorded_by_account_id, t.context_type, t.context_id,
              t.metric_kind, t.target_value::text as target_value,
              t.achieved_value::text as achieved_value, t.note,
              p.held as partial_held, p.did_not_hold as partial_did_not_hold
         from pilot.training_attempts t
         left join pilot.training_attempt_partials p
           on p.organization_id = t.organization_id and p.attempt_id = t.attempt_id
        where t.organization_id = $1 and t.attempt_id = $2`,
      [input.organizationId, attemptId],
    );
    const sameNumber = (a: string | null | undefined, b: number | null) =>
      (a === null || a === undefined ? null : Number(a)) === b;
    const same = !!stored
      && stored.athlete_id === input.athleteId
      && stored.recorded_by_account_id === input.recordedByAccountId
      && stored.context_type === contextType
      && (stored.context_id ?? null) === contextId
      && stored.metric_kind === input.metricKind
      && sameNumber(stored.target_value, input.targetValue)
      && sameNumber(stored.achieved_value, input.achievedValue)
      && stored.note === (input.note ?? '')
      && (stored.partial_held ?? null) === (partial?.held ?? null)
      && (stored.partial_did_not_hold ?? null) === (partial?.didNotHold ?? null);
    if (!same) throw new ValidationError(ATTEMPT_ID_REUSED);
  }

  return queryOne<TrainingAttemptRow>(
    `select ${FIELDS} ${FROM}
     where v.organization_id = $1 and v.attempt_id = $2`,
    [input.organizationId, attemptId],
  );
}

/** Newest first for one athlete, optionally one metric. */
export async function listAttempts(
  organizationId: string,
  athleteId: string,
  filter: { metricKind?: AttemptMetricKind; limit?: number } = {},
): Promise<TrainingAttemptRow[]> {
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  return query<TrainingAttemptRow>(
    `select ${FIELDS} ${FROM}
     where v.organization_id = $1 and v.athlete_id = $2
       and ($3::text is null or v.metric_kind = $3)
     order by v.attempted_at desc
     limit ${limit}`,
    [organizationId, athleteId, filter.metricKind ?? null],
  );
}

export interface AttemptCursor {
  /** `attempted_at` of the last row the reader already has (ISO, millisecond precision). */
  attemptedAt: string;
  attemptId: string;
}

/** The newest-first page size the logs ask for, and the most one read may return. */
export const ATTEMPT_PAGE_DEFAULT = 50;
export const ATTEMPT_PAGE_MAX = 200;

/**
 * One page of an athlete's attempts, newest first, for the logs' "Show older"
 * (CAPS-1). A keyset cursor, not an offset, so an attempt saved while the
 * reader pages never shifts a row onto the wrong page. The order and the cursor
 * compare `attempted_at` cut to milliseconds, the precision a JSON date can
 * carry back, with `attempt_id` breaking ties; an exact-microsecond compare
 * would skip or repeat rows that share a millisecond. Reads one extra row to
 * say whether older attempts remain. `listAttempts` is unchanged for its other
 * callers.
 */
export async function listAttemptsPage(
  organizationId: string,
  athleteId: string,
  filter: { metricKind?: AttemptMetricKind; limit?: number; before?: AttemptCursor } = {},
): Promise<{ items: TrainingAttemptRow[]; hasMore: boolean }> {
  const limit = Math.min(Math.max(filter.limit ?? ATTEMPT_PAGE_DEFAULT, 1), ATTEMPT_PAGE_MAX);
  const rows = await query<TrainingAttemptRow>(
    `select ${FIELDS} ${FROM}
     where v.organization_id = $1 and v.athlete_id = $2
       and ($3::text is null or v.metric_kind = $3)
       and ($4::timestamptz is null
            or (date_trunc('milliseconds', v.attempted_at), v.attempt_id) < ($4::timestamptz, $5::text))
     order by date_trunc('milliseconds', v.attempted_at) desc, v.attempt_id desc
     limit ${limit + 1}`,
    [
      organizationId,
      athleteId,
      filter.metricKind ?? null,
      filter.before?.attemptedAt ?? null,
      filter.before?.attemptId ?? null,
    ],
  );
  return { items: rows.slice(0, limit), hasMore: rows.length > limit };
}

/** The source attempt's own facts a review needs: which athlete it belongs to
 * (for the caller's access check) and its stored direction (for the corrected
 * verdict). Org-scoped, so an attempt in another organization reads as null --
 * a hidden not-found, never an existence leak. */
export async function getAttemptForReview(
  organizationId: string,
  attemptId: string,
): Promise<{ athlete_id: string; direction: AttemptDirection } | null> {
  return queryOne<{ athlete_id: string; direction: AttemptDirection }>(
    `select athlete_id, direction from pilot.training_attempts
     where organization_id = $1 and attempt_id = $2`,
    [organizationId, attemptId],
  );
}

/**
 * Record one coach review of an existing attempt. Additive: this INSERTs a new
 * pilot.training_attempt_reviews row and never touches the source attempt. The
 * corrected verdict is computed here from the corrected values and the
 * attempt's OWN stored direction -- the caller does not supply it. Returns null
 * when the attempt does not exist in this organization (hidden not-found).
 */
export async function recordReview(input: {
  organizationId: string;
  attemptId: string;
  reviewState: AttemptReviewState;
  correctedTargetValue?: number | null;
  correctedAchievedValue?: number | null;
  reason?: string;
  reviewedByAccountId: string;
}): Promise<AttemptReviewRow | null> {
  const attempt = await getAttemptForReview(input.organizationId, input.attemptId);
  if (!attempt) return null;

  let correctedTarget: number | null = null;
  let correctedAchieved: number | null = null;
  let correctedMade: boolean | null = null;

  if (input.reviewState === 'corrected') {
    // A corrected review states what actually happened; the verdict is ours.
    correctedTarget = input.correctedTargetValue ?? null;
    correctedAchieved = input.correctedAchievedValue ?? null;
    if (correctedAchieved === null) {
      throw new Error('A corrected review needs the achieved value.');
    }
    correctedMade = computeMade(correctedTarget, correctedAchieved, attempt.direction);
  }

  const reason = (input.reason ?? '').trim();
  if (input.reviewState !== 'confirmed' && reason.length < MIN_REVIEW_REASON_LENGTH) {
    throw new Error(`A ${input.reviewState} review needs a reason of at least ${MIN_REVIEW_REASON_LENGTH} characters.`);
  }

  const reviewId = randomUUID();
  await queryOne(
    `insert into pilot.training_attempt_reviews
       (organization_id, review_id, attempt_id, review_state,
        corrected_target_value, corrected_achieved_value, corrected_made,
        reason, reviewed_by_account_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning review_id`,
    [
      input.organizationId,
      reviewId,
      input.attemptId,
      input.reviewState,
      correctedTarget,
      correctedAchieved,
      correctedMade,
      input.reviewState === 'confirmed' ? '' : reason,
      input.reviewedByAccountId,
    ],
  );

  return queryOne<AttemptReviewRow>(
    `select organization_id, review_id, attempt_id, review_state,
       corrected_target_value::text as corrected_target_value,
       corrected_achieved_value::text as corrected_achieved_value,
       corrected_made, reason, reviewed_by_account_id, reviewed_at
     from pilot.training_attempt_reviews
     where organization_id = $1 and review_id = $2`,
    [input.organizationId, reviewId],
  );
}

/** Every review of one attempt, newest first -- the disagreement history that
 * BASE-06 keeps visible. Org- and attempt-scoped. */
export async function listReviews(
  organizationId: string,
  attemptId: string,
): Promise<AttemptReviewRow[]> {
  return query<AttemptReviewRow>(
    `select organization_id, review_id, attempt_id, review_state,
       corrected_target_value::text as corrected_target_value,
       corrected_achieved_value::text as corrected_achieved_value,
       corrected_made, reason, reviewed_by_account_id, reviewed_at
     from pilot.training_attempt_reviews
     where organization_id = $1 and attempt_id = $2
     order by reviewed_at desc, review_id desc`,
    [organizationId, attemptId],
  );
}
