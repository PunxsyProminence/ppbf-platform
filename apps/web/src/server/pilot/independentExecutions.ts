import type { PoolClient } from 'pg';

import { getStaffAuthorName } from './achievements';
import { writePilotAuditEvent } from './audit';
import type { PilotRole } from './contracts';
import { query, withTransaction } from './db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';
import { roleEquals } from './roleAlias';

/**
 * INDEPENDENT EXECUTION MARKS (lane SKILL-1, PR SKILL-1a2, CAP-F-013; plan
 * docs/current/SKILL1_PLAN.md; migration
 * pilot_slice_postgres_independent_executions_migration.sql).
 *
 * A coach of the gym marks the day an athlete first performed one of the
 * gym's drills on their own, without the coach's cue or help, with what it
 * rests on: one of the athlete's sessions, one of their training attempts, or
 * a note alone. THE COACH DECIDES. Nothing here computes, suggests or awards a
 * mark, and nothing here blocks, gates or warns.
 *
 * One live mark per athlete per drill lineage (the first time). A coach may
 * withdraw a mark made in error (Q3 B, OVERWATCH on #2491): the row is kept,
 * every read here leaves it out, and the drill can be marked again.
 *
 * Every statement is bound to the writer's organization. The table's guard
 * trigger repeats the gym, drill, evidence and writer checks, so a statement
 * that forgot one is still refused; the checks here exist to answer with a
 * plain 404 / 409 rather than a database error.
 *
 * EVIDENCE ON READ. A session can later be moved to another athlete
 * (entities.ts upsertSession sets athlete_id). A mark keeps standing -- the
 * coach saw what they saw -- but a session or attempt that is no longer this
 * athlete's is not shown as their evidence: the read returns its id as null.
 */

export const INDEPENDENT_EXECUTION_WRITER_ROLES: readonly PilotRole[] = ['coach', 'organization_admin', 'admin'];
export const EVIDENCE_KINDS = ['session', 'attempt', 'note'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
/** The recognitions cap, and the table's: a sentence, never a report. */
export const INDEPENDENT_NOTE_MAX = 140;

export interface IndependentExecutionWriter {
  organizationId: string;
  accountId: string;
  role: PilotRole;
}

/** What the athlete and a linked guardian read: no account, session, attempt or mark id. */
export interface FamilyIndependentExecution {
  drill_name: string;
  performed_on: string;
  evidence_kind: EvidenceKind;
  note: string;
  marked_by_name: string | null;
}

/** What staff of the gym read: the family shape plus the ids a coach acts on. */
export interface StaffIndependentExecution extends FamilyIndependentExecution {
  mark_id: string;
  drill_id: string;
  lineage_id: string;
  session_id: string | null;
  attempt_id: string | null;
  marked_at: string;
}

const NOT_FOUND = 'That athlete, drill, session or attempt was not found in this gym.';
const MARK_NOT_FOUND = 'That mark was not found, or it was already withdrawn.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The earliest day a mark may name: a guard against typos (and Postgres has no year 0). */
const EARLIEST_DAY = '1900-01-01';

function assertWriter(writer: IndependentExecutionWriter): void {
  // roleEquals: the one role rule, with the legacy 'admin' alias (requireRoleAlias.test.ts).
  if (!INDEPENDENT_EXECUTION_WRITER_ROLES.some((role) => roleEquals(writer.role, role))) {
    throw new ForbiddenError('Only a coach or gym admin can mark or withdraw this.');
  }
}

/**
 * The writer's seat is checked by the table's guard, in the write's own
 * statement. A seat ended since the request was signed in reaches it as a
 * refusal: answer that as a 403, not a database error.
 */
function mapGuardRefusal(error: unknown): never {
  const refusal = error as { code?: string; constraint?: string } | null;
  if (refusal?.code === '23514' && refusal.constraint === 'pilot_independent_executions_writer_of_gym') {
    throw new ForbiddenError('Only a coach or gym admin of this gym can mark or withdraw this.');
  }
  throw error;
}

function shortText(value: unknown, field: string, required: boolean): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.includes('\u0000')) throw new ValidationError(`${field} contains a character that cannot be stored.`);
  if (required && !text) throw new ValidationError(`${field} is required.`);
  // Characters as the table's char_length counts them (code points), not UTF-16 units.
  if ([...text].length > INDEPENDENT_NOTE_MAX) {
    throw new ValidationError(`${field} must be ${INDEPENDENT_NOTE_MAX} characters or fewer.`);
  }
  return text;
}

/**
 * A real calendar day, YYYY-MM-DD, from 1900. "Not after the gym's today" is
 * checked inside the write's transaction on the database's clock, the same
 * day the table's guard reads (America/New_York), so the two cannot disagree.
 */
function performedOn(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) {
    throw new ValidationError('performed_on must be a date (YYYY-MM-DD).');
  }
  if (text < EARLIEST_DAY) throw new ValidationError(`performed_on must be ${EARLIEST_DAY} or later.`);
  return text;
}

async function auditMark(
  client: PoolClient,
  writer: IndependentExecutionWriter,
  markId: string,
  details: Record<string, unknown>,
  eventType: 'create' | 'update',
): Promise<void> {
  await writePilotAuditEvent({
    event_type: eventType,
    actor_account_id: writer.accountId,
    actor_role: writer.role,
    organization_id: writer.organizationId,
    entity_type: 'independent_execution',
    entity_id: markId,
    details,
  }, client);
}

export async function markIndependentExecution(
  writer: IndependentExecutionWriter,
  input: {
    athleteId: string;
    drillId: unknown;
    performedOn: unknown;
    evidenceKind: unknown;
    sessionId?: unknown;
    attemptId?: unknown;
    note?: unknown;
  },
): Promise<StaffIndependentExecution> {
  assertWriter(writer);
  const kind = input.evidenceKind as EvidenceKind;
  if (!EVIDENCE_KINDS.includes(kind)) throw new ValidationError('evidence_kind must be session, attempt or note.');
  const drillId = shortText(input.drillId, 'drill_id', true);
  const day = performedOn(input.performedOn);
  const note = shortText(input.note, 'note', kind === 'note');
  const sessionId = kind === 'session' ? shortText(input.sessionId, 'session_id', true) : null;
  const attemptId = kind === 'attempt' ? shortText(input.attemptId, 'attempt_id', true) : null;
  const org = writer.organizationId;

  const markId = await withTransaction(async (client) => {
    const today = await client.query<{ day: string }>(
      `select to_char((now() at time zone 'America/New_York')::date, 'YYYY-MM-DD') as day`,
    );
    if (day > today.rows[0].day) throw new ValidationError('performed_on cannot be in the future.');

    // One read answers every "not this gym's, not this athlete's" with one 404.
    const found = await client.query<{ lineage_id: string }>(
      `select d.lineage_id
         from pilot.drills d
         join pilot.athletes a on a.organization_id = d.organization_id
          and a.athlete_id = $3 and a.deleted_at is null
        where d.organization_id = $1 and d.drill_id = $2
          and ($4::text is null or exists (select 1 from pilot.sessions s
                where s.organization_id = $1 and s.session_id = $4 and s.athlete_id = $3))
          and ($5::text is null or exists (select 1 from pilot.training_attempts t
                where t.organization_id = $1 and t.attempt_id = $5 and t.athlete_id = $3))`,
      [org, drillId, input.athleteId, sessionId, attemptId],
    );
    const lineageId = found.rows[0]?.lineage_id;
    if (!lineageId) throw new NotFoundError(NOT_FOUND);

    // Serialize marks of one athlete's drill so the 409 below is the answer, not a unique violation.
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`independent_execution:${org}:${input.athleteId}:${lineageId}`]);
    const held = await client.query<{ performed_on: string }>(
      `select to_char(performed_on, 'YYYY-MM-DD') as performed_on from pilot.independent_executions
        where organization_id = $1 and athlete_id = $2 and lineage_id = $3 and withdrawn_at is null`,
      [org, input.athleteId, lineageId],
    );
    if (held.rows[0]) {
      throw new ConflictError(`This drill is already marked as done on their own on ${held.rows[0].performed_on}.`,
        'INDEPENDENT_EXECUTION_ALREADY_MARKED');
    }

    const inserted = await client.query<{ mark_id: string }>(
      `insert into pilot.independent_executions (organization_id, athlete_id, lineage_id, drill_id, performed_on,
         evidence_kind, session_id, attempt_id, note, marked_by_account_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning mark_id::text as mark_id`,
      [org, input.athleteId, lineageId, drillId, day, kind, sessionId, attemptId, note, writer.accountId],
    );
    const id = inserted.rows[0].mark_id;
    await auditMark(client, writer, id, { athlete_id: input.athleteId, lineage_id: lineageId, drill_id: drillId,
      performed_on: day, evidence_kind: kind }, 'create');
    return id;
  }).catch(mapGuardRefusal);

  const [mark] = (await readMarks(org, input.athleteId, 'staff', markId)) as StaffIndependentExecution[];
  if (!mark) throw new NotFoundError(MARK_NOT_FOUND);
  return mark;
}

/** Withdraws a live mark made in error. Final: the row is kept and no read shows it again. */
export async function withdrawIndependentExecution(
  writer: IndependentExecutionWriter,
  input: { athleteId: string; markId: unknown; reason: unknown },
): Promise<void> {
  assertWriter(writer);
  const markId = typeof input.markId === 'string' ? input.markId.trim().toLowerCase() : '';
  const reason = shortText(input.reason, 'reason', true);
  if (!UUID.test(markId)) throw new NotFoundError(MARK_NOT_FOUND);
  await withTransaction(async (client) => {
    const updated = await client.query<{ lineage_id: string }>(
      `update pilot.independent_executions m
          set withdrawn_at = now(), withdrawn_by_account_id = $4, withdrawn_reason = $5
        where m.organization_id = $1 and m.athlete_id = $2 and m.mark_id = $3::uuid and m.withdrawn_at is null
          and exists (select 1 from pilot.athletes a
                       where a.organization_id = $1 and a.athlete_id = $2 and a.deleted_at is null)
        returning m.lineage_id`,
      [writer.organizationId, input.athleteId, markId, writer.accountId, reason],
    );
    if (!updated.rows[0]) throw new NotFoundError(MARK_NOT_FOUND);
    await auditMark(client, writer, markId, { athlete_id: input.athleteId, lineage_id: updated.rows[0].lineage_id,
      withdrawn: true, reason }, 'update');
  }).catch(mapGuardRefusal);
}

interface MarkRow {
  mark_id: string;
  drill_id: string;
  lineage_id: string;
  drill_name: string;
  performed_on: string;
  evidence_kind: EvidenceKind;
  session_id: string | null;
  attempt_id: string | null;
  note: string;
  marked_by_account_id: string | null;
  marked_by_role: string | null;
  marked_at: string;
}

/**
 * One athlete's live marks, oldest first. The caller has already established
 * that the reader may open this athlete's record (assertActorCanAccessAthlete).
 * 'family' is what the athlete and a linked guardian get: no ids at all.
 */
export async function listIndependentExecutions(
  organizationId: string,
  athleteId: string,
  audience: 'staff',
): Promise<StaffIndependentExecution[]>;
export async function listIndependentExecutions(
  organizationId: string,
  athleteId: string,
  audience: 'family',
): Promise<FamilyIndependentExecution[]>;
export async function listIndependentExecutions(
  organizationId: string,
  athleteId: string,
  audience: 'staff' | 'family',
): Promise<StaffIndependentExecution[] | FamilyIndependentExecution[]> {
  return readMarks(organizationId, athleteId, audience);
}

/** The athlete's live marks, or the one named by markId. */
async function readMarks(
  organizationId: string,
  athleteId: string,
  audience: 'staff' | 'family',
  markId?: string,
): Promise<StaffIndependentExecution[] | FamilyIndependentExecution[]> {
  const rows = await query<MarkRow>(
    `select m.mark_id::text as mark_id, m.drill_id, m.lineage_id, d.name as drill_name,
            to_char(m.performed_on, 'YYYY-MM-DD') as performed_on, m.evidence_kind,
            s.session_id, t.attempt_id, m.note, m.marked_by_account_id, m.marked_at,
            -- The role the mark was made in, from its create event (written in the
            -- mark's own transaction): an admin is not signed "Coach" (F-058).
            (select ae.actor_role from pilot.audit_events ae
              where ae.organization_id = m.organization_id and ae.entity_type = 'independent_execution'
                and ae.entity_id = m.mark_id::text and ae.event_type = 'create'
              order by ae.audit_id limit 1) as marked_by_role
       from pilot.independent_executions m
       join pilot.drills d on d.organization_id = m.organization_id and d.drill_id = m.drill_id
       -- Evidence counts only while it is still this athlete's (a session can be moved).
       left join pilot.sessions s on s.organization_id = m.organization_id and s.session_id = m.session_id
        and s.athlete_id = m.athlete_id
       left join pilot.training_attempts t on t.organization_id = m.organization_id and t.attempt_id = m.attempt_id
        and t.athlete_id = m.athlete_id
      where m.organization_id = $1 and m.athlete_id = $2 and m.withdrawn_at is null
        and ($3::uuid is null or m.mark_id = $3::uuid)
      order by m.performed_on, m.marked_at, m.mark_id`,
    [organizationId, athleteId, markId ?? null],
  );
  // Signed as staff notes are (getStaffAuthorName): "Coach <name>" for a coach,
  // the name without that title for a gym admin -- or when the role is unknown.
  const names = new Map<string, Promise<string>>();
  const nameOf = (accountId: string | null, role: string | null): Promise<string | null> => {
    if (!accountId) return Promise.resolve(null);
    const key = `${accountId}\u0000${role ?? ''}`;
    if (!names.has(key)) names.set(key, getStaffAuthorName(organizationId, accountId, role ?? 'unknown'));
    return names.get(key) as Promise<string>;
  };
  return Promise.all(rows.map(async (row) => {
    const family: FamilyIndependentExecution = {
      drill_name: row.drill_name,
      performed_on: row.performed_on,
      evidence_kind: row.evidence_kind,
      note: row.note,
      marked_by_name: await nameOf(row.marked_by_account_id, row.marked_by_role),
    };
    if (audience === 'family') return family;
    return {
      ...family,
      mark_id: row.mark_id,
      drill_id: row.drill_id,
      lineage_id: row.lineage_id,
      session_id: row.session_id,
      attempt_id: row.attempt_id,
      marked_at: new Date(row.marked_at).toISOString(),
    };
  })) as Promise<StaffIndependentExecution[] | FamilyIndependentExecution[]>;
}
