// SHADOW U5 build step 3, part b: writing and reading a gap's coach-recorded start day, the first day
// the athlete did the work. Design: docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md 7.3; "Settlement"
// there gives the order of every step below. Storage: pilot_slice_postgres_progression_gap_start_day_migration.sql.
//
// STAFF ONLY. Athletes and guardians neither set nor read it, so the audit row is not mirrored into
// the SHADOW feed (shadow_mirror: false, as athleteBodyMass.ts).

import type { PoolClient } from 'pg';

import { formatGymDay, gymDayIso } from '../../lib/gymTime';
import type { ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
import { databaseNow } from './databaseClock';
import { query, queryOne, withTransaction } from './db';
import { NotFoundError, ServiceUnavailableError, ValidationError } from './errors';
import { ruleFromDetectedFrom } from './progressionSuggestions';

const ATTEMPTS = 'pilot.progression_gap_start_day_attempts';
/** When a pending attempt becomes eligible for expiry. Not a recovery deadline (7.3). */
const OVERDUE = `created_at < clock_timestamp() - interval '60 seconds'`;
/** One request's fingerprint, against the parameters fingerprintOf() gives ($1 and $2 are the gym and the request). */
const SAME_FINGERPRINT = `(account_id = $3 and athlete_id = $4 and gap_id = $5
  and day is not distinct from $6::date and expected_start_day_version = $7)`;

export interface StartDayChange {
  readonly actor: Pick<ActorIdentity, 'accountId' | 'role' | 'organizationId'>;
  readonly athleteId: string;
  readonly gapId: string;
  /** A gym day (YYYY-MM-DD), or null to clear. */
  readonly day: string | null;
  readonly requestId: string;
  readonly expectedVersion: number;
}

export interface StartDayResult {
  readonly status: 'applied' | 'already_applied' | 'version_conflict';
  readonly startDay: string | null;
  readonly version: number;
}

/** A real calendar day (2026-02-30 is not one, nor is a year 0, which PostgreSQL has no date for). */
export function isCalendarDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return false;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
}

/**
 * The evaluation day of a gap that can take a start day, or null: a Rule 7 gap raised on energy, with
 * the day the server stamped at confirm (gaps/route.ts drops a sent one). Read by the write and by the screen's read.
 */
export function startDayEvaluationDay(gap: {
  detected_from: string | null;
  detection_data: Record<string, unknown> | null;
}): string | null {
  const day = gap.detection_data?.evaluated_on;
  return ruleFromDetectedFrom(gap.detected_from) === 'load_up_wellness_down'
    && typeof gap.detection_data?.energy_recent_avg === 'number'
    && isCalendarDay(day) ? day : null;
}

/**
 * One transaction under 7.3's two limits: 2 seconds waiting for a lock, 5 seconds idle. The idle limit
 * ends the session, which pg reports as an 'error' event on the client; unheard, that is an uncaught
 * exception (videoScanSweep.ts recheckBeforeVision). Heard here, the next statement fails instead.
 */
async function settledTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const heard = () => {};
  let held: PoolClient | null = null;
  try {
    return await withTransaction(async (client) => {
      held = client;
      client.on('error', heard);
      await client.query(`set local lock_timeout = '2s'`);
      await client.query(`set local idle_in_transaction_session_timeout = '5s'`);
      return fn(client);
    });
  } finally {
    (held as PoolClient | null)?.off('error', heard);
  }
}

/** The athlete row first, in both transactions. A soft delete that got there first is seen; a later one waits. */
async function lockLiveAthlete(client: PoolClient, organizationId: string, athleteId: string): Promise<void> {
  const athlete = await client.query(
    `select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null for share`,
    [organizationId, athleteId],
  );
  if (athlete.rows.length === 0) throw new NotFoundError('Not found');
}

function fingerprintOf(change: StartDayChange): unknown[] {
  return [change.actor.organizationId, change.requestId, change.actor.accountId, change.athleteId, change.gapId,
    change.day, change.expectedVersion];
}

/** Registers this send: its new attempt's id, or the answer an earlier send of the same request already has. */
async function registerAttempt(change: StartDayChange): Promise<{ attemptId: string } | { applied: StartDayResult }> {
  const outcome = await settledTransaction(async (client) => {
    await lockLiveAthlete(client, change.actor.organizationId, change.athleteId);
    const fingerprint = fingerprintOf(change);
    const refuseReusedRequest = async () => {
      const other = await client.query(
        `select 1 from ${ATTEMPTS} where organization_id = $1 and request_id = $2 and not ${SAME_FINGERPRINT} limit 1`,
        fingerprint,
      );
      if (other.rows.length > 0) {
        throw new ValidationError('This request id was already used for a different change.', 'START_DAY_REQUEST_REUSED');
      }
    };

    await client.query(
      `update ${ATTEMPTS} set status = 'expired'
        where organization_id = $1 and request_id = $2 and ${SAME_FINGERPRINT} and status = 'pending' and ${OVERDUE}`,
      fingerprint,
    );
    await refuseReusedRequest();
    const applied = await client.query<{ result_version: number }>(
      `select result_version from ${ATTEMPTS} where organization_id = $1 and request_id = $2 and status = 'applied'`,
      [change.actor.organizationId, change.requestId],
    );
    if (applied.rows[0]) {
      return { applied: { status: 'already_applied' as const, startDay: change.day, version: applied.rows[0].result_version } };
    }
    const inserted = await client.query<{ attempt_id: string }>(
      `insert into ${ATTEMPTS} (organization_id, request_id, account_id, athlete_id, gap_id, day, expected_start_day_version)
       values ($1, $2, $3, $4, $5, $6::date, $7) on conflict do nothing returning attempt_id`,
      fingerprint,
    );
    // Again, as its own statement: a fresh snapshot sees a row that committed while the insert waited.
    await refuseReusedRequest();
    return inserted.rows[0] ? { attemptId: inserted.rows[0].attempt_id } : null;
  });
  // An earlier attempt of this request is still open. The client reads a 5xx as no answer and sends again.
  if (!outcome) throw new ServiceUnavailableError('An earlier send of this change is still open.', 'START_DAY_ATTEMPT_OPEN');
  return outcome;
}

async function applyAttempt(change: StartDayChange, attemptId: string): Promise<StartDayResult> {
  const { actor, athleteId, gapId, day } = change;
  return settledTransaction(async (client) => {
    await lockLiveAthlete(client, actor.organizationId, athleteId);

    // Locked first, judged by a second statement: a clock read inside the locking one can predate the wait.
    await client.query(`select 1 from ${ATTEMPTS} where attempt_id = $1 for update`, [attemptId]);
    const own = await client.query(
      `select 1 from ${ATTEMPTS} where attempt_id = $1 and status = 'pending' and not ${OVERDUE}`,
      [attemptId],
    );
    if (own.rows.length === 0) throw new ServiceUnavailableError('This send took too long.', 'START_DAY_ATTEMPT_CLOSED');

    const gap = (await client.query<{
      detected_from: string | null; detection_data: Record<string, unknown> | null; start_day: string | null; version: number;
    }>(
      `select detected_from, detection_data, delivered_on::text as start_day, start_day_version as version
         from pilot.progression_gaps where organization_id = $1 and athlete_id = $2 and gap_id = $3 for update`,
      [actor.organizationId, athleteId, gapId],
    )).rows[0];
    if (!gap) throw new NotFoundError('Not found');
    if (gap.version !== change.expectedVersion) {
      await client.query(`update ${ATTEMPTS} set status = 'refused' where attempt_id = $1`, [attemptId]);
      return { status: 'version_conflict', startDay: gap.start_day, version: gap.version };
    }
    const evaluatedOn = startDayEvaluationDay(gap);
    if (!evaluatedOn) throw new ValidationError('This gap does not take a start day.', 'START_DAY_NOT_SUPPORTED');
    if (day !== null) {
      if (day > gymDayIso(await databaseNow(client))!) {
        throw new ValidationError('Pick a day that is not in the future.', 'START_DAY_IN_FUTURE');
      }
      if (day < evaluatedOn) {
        throw new ValidationError(
          `Pick a day on or after ${formatGymDay(evaluatedOn)}, when this gap was checked.`,
          'START_DAY_BEFORE_EVALUATION',
        );
      }
    }

    const version = gap.version + 1;
    // updated_at stays: on a completed gap it is the day the gap was closed (progressionSuggestions.ts getClosedGapDays).
    await client.query(
      `update pilot.progression_gaps
          set delivered_on = $4::date, start_day_version = $5, start_day_recorded_by_account_id = $6,
              start_day_recorded_by_role = $7, start_day_recorded_at = now(),
              start_day_changed = start_day_changed or (delivered_on is not null and delivered_on is distinct from $4::date)
        where organization_id = $1 and athlete_id = $2 and gap_id = $3`,
      [actor.organizationId, athleteId, gapId, day, version, actor.accountId, actor.role],
    );
    await client.query(`update ${ATTEMPTS} set status = 'applied', result_version = $2 where attempt_id = $1`, [attemptId, version]);
    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: actor.accountId,
      actor_role: actor.role,
      organization_id: actor.organizationId,
      entity_type: 'progression_gap',
      entity_id: gapId,
      details: {
        action: `start_day_${day === null ? 'clear' : gap.start_day === null ? 'set' : 'change'}`,
        old_day: gap.start_day,
        new_day: day,
        request_id: change.requestId,
        athlete_id: athleteId,
      },
      shadow_mirror: false,
    }, client);
    return { status: 'applied', startDay: day, version };
  });
}

/** Sets, changes or clears one gap's start day, at most once per request. The caller has checked role, account and athlete access. */
export async function recordGapStartDay(change: StartDayChange): Promise<StartDayResult> {
  // Athlete access is not gap ownership: gym, athlete and gap must be one row.
  const owned = await queryOne(
    `select 1 as owned from pilot.progression_gaps where organization_id = $1 and athlete_id = $2 and gap_id = $3`,
    [change.actor.organizationId, change.athleteId, change.gapId],
  );
  if (!owned) throw new NotFoundError('Not found');

  const registered = await registerAttempt(change);
  if ('applied' in registered) return registered.applied;
  try {
    return await applyAttempt(change, registered.attemptId);
  } catch (error) {
    // Best effort, and only while still pending: what this misses, the next read's expiry pass closes.
    await settledTransaction((client) => client.query(
      `update ${ATTEMPTS} set status = case when ${OVERDUE} then 'expired' else 'refused' end
        where attempt_id = $1 and status = 'pending'`,
      [registered.attemptId],
    )).catch(() => undefined);
    throw error;
  }
}

export interface GapStartDay {
  gap_id: string;
  evaluation_day: string;
  start_day: string | null;
  start_day_version: number;
  start_day_changed: boolean;
  can_record_start_day: true;
  change_pending: boolean;
}

/** Closes an athlete's overdue attempts, 100 a pass, skipping any a writer holds. */
async function expireOverdueAttempts(organizationId: string, athleteId: string): Promise<void> {
  await settledTransaction((client) => client.query(
    `update ${ATTEMPTS} set status = 'expired' where attempt_id in (
       select attempt_id from ${ATTEMPTS}
        where organization_id = $1 and athlete_id = $2 and status = 'pending' and ${OVERDUE}
        order by created_at limit 100 for update skip locked)`,
    [organizationId, athleteId],
  ));
}

/**
 * The start day of each of an athlete's gaps that can take one. The day and the pending state come from
 * one statement, after the expiry pass has committed, so a read sees either the open attempt or its result.
 */
export async function readGapStartDays(organizationId: string, athleteId: string): Promise<GapStartDay[]> {
  await expireOverdueAttempts(organizationId, athleteId).catch(() => undefined);
  const rows = await query<{
    gap_id: string; detected_from: string | null; detection_data: Record<string, unknown> | null;
    start_day: string | null; start_day_version: number; start_day_changed: boolean; change_pending: boolean;
  }>(
    `select g.gap_id, g.detected_from, g.detection_data, g.delivered_on::text as start_day, g.start_day_version, g.start_day_changed,
            exists (select 1 from ${ATTEMPTS} t where t.organization_id = g.organization_id and t.athlete_id = g.athlete_id
                       and t.gap_id = g.gap_id and t.status = 'pending') as change_pending
       from pilot.progression_gaps g
       join pilot.athletes a on a.organization_id = g.organization_id and a.athlete_id = g.athlete_id and a.deleted_at is null
      where g.organization_id = $1 and g.athlete_id = $2`,
    [organizationId, athleteId],
  );
  return rows.flatMap(({ detected_from, detection_data, ...row }) => {
    const evaluationDay = startDayEvaluationDay({ detected_from, detection_data });
    return evaluationDay === null ? [] : [{
      ...row,
      start_day: row.change_pending ? null : row.start_day,
      evaluation_day: evaluationDay,
      can_record_start_day: true as const,
    }];
  });
}
