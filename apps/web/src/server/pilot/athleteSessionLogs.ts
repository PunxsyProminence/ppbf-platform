import type { PoolClient } from 'pg';

import type { ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
import { query, withTransaction } from './db';
import { NotFoundError } from './errors';

/**
 * The athlete's own after-training log, pilot.athlete_session_logs (lane NUTRI-1, PR 4;
 * docs/current/NUTRI1_PLAN.md sections 3, 4.2 and 5; the table is #2822's migration).
 *
 * WHAT IT HOLDS. One row per session: session_quality 1-5 (higher is better, how well the
 * technique held up in the athlete's own judgement) and two short texts in their own words,
 * first_technical_failure and next_training_adjustment, at most 300 characters each. Every field
 * is optional. ABSENT STAYS ABSENT: a field the athlete did not give is stored as NULL and goes out
 * as null, and a blank text is stored as NULL too. Nothing here computes a band, target, average,
 * warning or any derived text (D-PK74-4: the numbers never become clearance rules or readiness
 * thresholds), and nothing reads this module for a baseline, hold, limit or prompt
 * (athleteSessionLogsNoReaderYet.test.ts, MAY_IMPORT_THE_MODULE).
 *
 * WHO. The two routes that import this module run the gate before calling it:
 *   - app/api/pilot/athlete/session-log: the athlete role, bound to the athlete id on the
 *     athlete's own sign-in (never an id from the request), through assertActorCanAccessAthlete.
 *   - app/api/pilot/coach/athlete-session-logs: requireRole(coach, organization_admin, admin) and
 *     assertActorCanAccessAthlete, before any read (the gate of coach/athlete-check-in).
 * No parent, family, board, platform-owner or SHADOW path reads it (the owner's question 2 in the
 * plan is open, so the protective default holds).
 *
 * THE SESSION MUST BE THAT ATHLETE'S (App Overwatch on #2822: the staff-notes pattern; pilot.sessions
 * is not altered). The table's keys pin the session and the athlete to the gym separately. That the
 * session belongs to the athlete is checked here, inside the write transaction, with the session row
 * share-locked so it cannot move to another athlete until the write commits. A session that is not
 * the athlete's is refused exactly as a session that does not exist.
 *
 * A MOVED SESSION. A session can be moved to another athlete (entities.ts writeSessionRow). Every
 * reader here shows a log only while sessions.athlete_id still equals the log's athlete_id, so the
 * first athlete's words never show under the second, as session_staff_notes and
 * independent_executions do. The one-log-per-session key would then refuse the new owner's log while
 * the old one stands. A refusal would itself tell the new owner that someone else's words sit on
 * their session, so it is not refused: inside the same transaction the hidden log of the earlier
 * athlete is deleted and the new owner's log is written, and the answer is the same as for any first
 * save. The deleted log could not be read by anyone while the session stayed moved; deleting it is
 * the same outcome the keys already give when the new owner is purged (#2822's pairing note). Its
 * removal is recorded in the audit log by ids only: an admin reading the audit log can see that
 * the earlier athlete's log on that session was removed, never its words. Whether to delete it or
 * to re-key the table so both logs stand is asked of App Overwatch on this PR (plan section 3 says
 * one row per athlete per session; #2822's key gives one per session).
 *
 * The athlete's deleted_at check and the FOR SHARE locks below cover the race with a soft delete or
 * a move that lands between the route's gate and this write; the route gate refuses a deleted
 * athlete before this module runs.
 *
 * AUDIT. Each save writes one audit row on entity 'athlete_session_log' in the same transaction,
 * with the session and athlete ids only (the words stay in the table, as for staff notes and the
 * check-in), shadow_mirror: false, so nothing reaches the SHADOW event feed.
 */

export const SESSION_LOG_TEXT_MAX = 300;
export const SESSION_LOG_LIST_LIMIT = 100;

const AUDIT_ENTITY = 'athlete_session_log';

export interface SessionLogValues {
  session_quality: number | null;
  first_technical_failure: string | null;
  next_training_adjustment: string | null;
}

export interface SessionLog extends SessionLogValues {
  session_id: string;
  /** The session's own date (YYYY-MM-DD). */
  session_date: string;
  /** A Date from pg; an ISO string once serialised. */
  created_at: Date | string;
  updated_at: Date | string;
}

export interface SessionLogList {
  logs: SessionLog[];
  /** True when older logs exist beyond the newest SESSION_LOG_LIST_LIMIT shown. */
  more: boolean;
}

const TEXT_FIELDS = ['first_technical_failure', 'next_training_adjustment'] as const;

/** Characters as Postgres char_length counts them (code points, not UTF-16 units). */
function characterCount(text: string): number {
  return [...text].length;
}

/**
 * The session id and values to store, or the reason the body is refused. Pure. A field that is
 * missing or null is not reported (NULL). A text is trimmed; blank is allowed and stored as NULL.
 * Any athlete_id or organization_id in the body is ignored: the route binds those.
 */
export function parseSessionLogBody(
  body: unknown,
): { ok: true; sessionId: string; values: SessionLogValues } | { ok: false; error: string } {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Send the log as a JSON object.' };
  }
  const input = body as Record<string, unknown>;

  const sessionId = typeof input.session_id === 'string' ? input.session_id.trim() : '';
  if (!sessionId) return { ok: false, error: 'session_id is required.' };
  // Postgres text cannot hold U+0000; refused here so it is a 400, not a 500.
  if (sessionId.includes('\u0000')) return { ok: false, error: 'session_id is not a session id.' };

  const quality = input.session_quality;
  let sessionQuality: number | null = null;
  if (quality !== undefined && quality !== null) {
    if (typeof quality !== 'number' || !Number.isInteger(quality) || quality < 1 || quality > 5) {
      return { ok: false, error: 'session_quality must be a whole number from 1 to 5, or left out.' };
    }
    sessionQuality = quality;
  }

  const texts: Record<(typeof TEXT_FIELDS)[number], string | null> = {
    first_technical_failure: null,
    next_training_adjustment: null,
  };
  for (const field of TEXT_FIELDS) {
    const value = input[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') return { ok: false, error: `${field} must be text, or left out.` };
    if (value.includes('\u0000')) return { ok: false, error: `${field} must not contain a null character.` };
    const trimmed = value.trim();
    if (characterCount(trimmed) > SESSION_LOG_TEXT_MAX) {
      return { ok: false, error: `${field} must be ${SESSION_LOG_TEXT_MAX} characters or fewer.` };
    }
    texts[field] = trimmed === '' ? null : trimmed;
  }

  return { ok: true, sessionId, values: { session_quality: sessionQuality, ...texts } };
}

const LOG_COLUMNS = `l.session_id, s.date::text as session_date, l.session_quality, l.first_technical_failure,
       l.next_training_adjustment, l.created_at, l.updated_at`;

/**
 * One athlete's logs, newest session first, only those whose session is still that athlete's.
 * The caller has already run the route's gate for this athlete.
 */
export async function listSessionLogs(organizationId: string, athleteId: string): Promise<SessionLogList> {
  const rows = await query<SessionLog>(
    `select ${LOG_COLUMNS}
       from pilot.athlete_session_logs l
       join pilot.sessions s
         on s.organization_id = l.organization_id
        and s.session_id = l.session_id
        and s.athlete_id = l.athlete_id
      where l.organization_id = $1 and l.athlete_id = $2
      order by s.date desc, l.session_id desc
      limit ${SESSION_LOG_LIST_LIMIT + 1}`,
    [organizationId, athleteId],
  );
  return { logs: rows.slice(0, SESSION_LOG_LIST_LIMIT), more: rows.length > SESSION_LOG_LIST_LIMIT };
}

function noSuchSession(): NotFoundError {
  return new NotFoundError('No such session.', 'ATHLETE_SESSION_LOG_SESSION_NOT_FOUND');
}

/**
 * Saves the athlete's own log for one of their own sessions: the whole log is what was sent (a
 * field left out is stored as not reported). The athlete id is the one the route bound from the
 * sign-in. Refused as not found when the athlete record is no longer live or the session is not
 * theirs.
 */
export async function saveOwnSessionLog(
  actor: ActorIdentity,
  athleteId: string,
  sessionId: string,
  values: SessionLogValues,
  now: Date = new Date(),
): Promise<SessionLog> {
  const organizationId = actor.organizationId;
  return withTransaction(async (client: PoolClient) => {
    // FOR SHARE conflicts with the soft delete's UPDATE: a delete under way makes this wait.
    const athlete = await client.query<{ deleted_at: string | null }>(
      `select deleted_at from pilot.athletes where organization_id = $1 and athlete_id = $2 for share`,
      [organizationId, athleteId],
    );
    if (!athlete.rows[0] || athlete.rows[0].deleted_at !== null) throw noSuchSession();

    // The pairing check. FOR SHARE holds the session on this athlete until the write commits.
    const session = await client.query<{ session_date: string }>(
      `select date::text as session_date from pilot.sessions
        where organization_id = $1 and session_id = $2 and athlete_id = $3
          for share`,
      [organizationId, sessionId, athleteId],
    );
    if (!session.rows[0]) throw noSuchSession();

    const existing = await client.query<{ athlete_id: string }>(
      `select athlete_id from pilot.athlete_session_logs
        where organization_id = $1 and session_id = $2
          for update`,
      [organizationId, sessionId],
    );
    const earlier = existing.rows[0];
    if (earlier && earlier.athlete_id !== athleteId) {
      // The hidden log of the athlete this session belonged to before it moved (see the header).
      await client.query(
        `delete from pilot.athlete_session_logs
          where organization_id = $1 and session_id = $2 and athlete_id = $3`,
        [organizationId, sessionId, earlier.athlete_id],
      );
      await writePilotAuditEvent({
        // The audit vocabulary has no 'delete'; a staff note's removal is recorded as 'update' too.
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: organizationId,
        entity_type: AUDIT_ENTITY,
        entity_id: sessionId,
        details: { session_id: sessionId, athlete_id: earlier.athlete_id, removed: true, reason: 'session_moved_to_another_athlete' },
        shadow_mirror: false,
      }, client);
    }

    const saved = await client.query<Omit<SessionLog, 'session_date'>>(
      `insert into pilot.athlete_session_logs as l
         (organization_id, session_id, athlete_id, session_quality, first_technical_failure,
          next_training_adjustment, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $7)
       on conflict (organization_id, session_id) do update
         set session_quality = excluded.session_quality,
             first_technical_failure = excluded.first_technical_failure,
             next_training_adjustment = excluded.next_training_adjustment,
             updated_at = excluded.updated_at
         where l.athlete_id = excluded.athlete_id
       returning l.session_id, l.session_quality, l.first_technical_failure, l.next_training_adjustment,
                 l.created_at, l.updated_at`,
      [
        organizationId, sessionId, athleteId, values.session_quality, values.first_technical_failure,
        values.next_training_adjustment, now,
      ],
    );
    const row = saved.rows[0];
    if (!row) throw new Error('Athlete session log upsert returned no row');

    await writePilotAuditEvent({
      event_type: earlier && earlier.athlete_id === athleteId ? 'update' : 'create',
      actor_account_id: actor.accountId,
      actor_role: actor.role,
      organization_id: organizationId,
      entity_type: AUDIT_ENTITY,
      entity_id: sessionId,
      details: { session_id: sessionId, athlete_id: athleteId },
      shadow_mirror: false,
    }, client);

    return { ...row, session_date: session.rows[0].session_date };
  });
}
