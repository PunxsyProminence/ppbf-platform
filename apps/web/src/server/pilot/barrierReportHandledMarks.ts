import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { assertActorCanAccessAthlete, type ActorIdentity } from './access';
import { getStaffDisplayName } from './achievements';
import { writePilotAuditEvent } from './audit';
import { queryOne, withTransaction } from './db';
import { ForbiddenError, NotFoundError } from './errors';
import { BARRIER_NOTE_TYPES } from './intake';
import { lockLiveAthlete, lockStaffMembership, staffNoteRoleInOrganization, type StaffNoteRole } from './sessionStaffNotes';

/**
 * A FAMILY BARRIER REPORT'S "HANDLED" MARK (lane COACHNEED-1, PR c; review
 * finding 23B-F5; table pilot.barrier_report_handled_marks, whose migration
 * header quotes the rulings). Shaped on reachedOutMarks.ts and
 * stoppedComing.ts. The undo and history rules were approved on #2629
 * (OVERWATCH: GO, comment 7630899003):
 *   1. one mark for the report, gym-wide, not per coach;
 *   2. any current reader of the report may take a mark back, anyone's;
 *   3. marking again after a take-back is a new row; ended marks are kept;
 *   4. each mark and take-back writes an audit row in the same transaction;
 *   5. an account's delete clears its id only (the table's foreign keys);
 *   6. marks go only with their report, athlete or gym (the table's guard);
 *   7. staff name only; families see nothing new.
 *
 * WHO MAY MARK (OVERWATCH: GO on #2677, the permission line approved): the
 * people who read the report today (the route's DECISION_LOOP_ROLES and
 * assertActorCanAccessAthlete for the report's athlete), and, inside the
 * transaction, an active staff membership in this gym (lockStaffMembership:
 * the account active and not deleted). The database alone accepts any account
 * as marker (#2629 reviewers); this is where that is closed. No family or
 * athlete role reaches it.
 *
 * WHAT LEAVES: the marker's staff name at this gym (getStaffDisplayName, null
 * when they cannot be named, never a stand-in) and the role it was made in, as
 * a coach or the gym office; the time. Never an account id.
 *
 * Only the barrier-reports route imports this module, and only this module and
 * intake.ts (the inbox's order) name the table
 * (barrierReportHandledMarksWriters.convention.test.ts).
 */

export type BarrierHandledOutcome = 'marked' | 'already_handled' | 'taken_back' | 'not_handled';

/** The role a mark was made in, as the panel words it: a coach, or the gym office. */
export type BarrierHandledByRole = 'coach' | 'office';

export interface BarrierHandled {
  /** The marker's staff name at this gym; null when they cannot be named. */
  readonly by_name: string | null;
  /** The role the mark was made in: 'office' for organization_admin and admin. */
  readonly by_role: BarrierHandledByRole;
  /** When it was marked handled (ISO). */
  readonly at: string;
}

/** A current mark as intake.ts's inbox read returns it, server-side only. */
export interface CurrentHandledMark {
  readonly handled_at: string;
  readonly handled_by_account_id: string | null;
  readonly handled_by_role: StaffNoteRole;
}

const NOT_STAFF_TO_MARK = 'Forbidden: only a coach or the gym admin of this gym marks a family barrier report handled';
const REPORT_NOT_FOUND = 'Report not found.';

/** The marks the inbox shows, named: one name lookup per distinct marker. */
export async function describeHandledMarks(
  organizationId: string,
  marks: ReadonlyArray<CurrentHandledMark | null>,
): Promise<Array<BarrierHandled | null>> {
  const names = new Map<string, string | null>();
  const out: Array<BarrierHandled | null> = [];
  for (const mark of marks) {
    if (!mark) {
      out.push(null);
      continue;
    }
    let byName: string | null = null;
    if (mark.handled_by_account_id !== null) {
      if (!names.has(mark.handled_by_account_id)) {
        names.set(mark.handled_by_account_id, await getStaffDisplayName(organizationId, mark.handled_by_account_id));
      }
      byName = names.get(mark.handled_by_account_id) ?? null;
    }
    const parsed = new Date(mark.handled_at);
    out.push({
      by_name: byName,
      by_role: mark.handled_by_role === 'coach' ? 'coach' : 'office',
      at: Number.isNaN(parsed.getTime()) ? mark.handled_at : parsed.toISOString(),
    });
  }
  return out;
}

interface Writer {
  client: PoolClient;
  actor: ActorIdentity;
  role: StaffNoteRole;
  noteId: string;
  athleteId: string;
}

async function audit(w: Writer, eventType: 'create' | 'update', markId: string, details: Record<string, unknown>) {
  await writePilotAuditEvent({
    event_type: eventType,
    actor_account_id: w.actor.accountId,
    actor_role: w.role,
    organization_id: w.actor.organizationId,
    entity_type: 'barrier_report_handled_mark',
    entity_id: markId,
    details: { athlete_id: w.athleteId, note_id: w.noteId, ...details },
    shadow_mirror: false,
  }, w.client);
}

/**
 * Marks (`handled` true) or takes back (false) on the caller's transaction. The current mark row
 * is locked first, so a second staff member at once waits and reads the first's result. Each write
 * is audited on the same client; a failed audit write throws and the caller's transaction rolls the
 * mark back with it.
 */
export async function setBarrierReportHandled(client: PoolClient, input: {
  actor: ActorIdentity;
  role: StaffNoteRole;
  noteId: string;
  athleteId: string;
  handled: boolean;
}): Promise<BarrierHandledOutcome> {
  const w: Writer = { client, actor: input.actor, role: input.role, noteId: input.noteId, athleteId: input.athleteId };
  const locked = await client.query<{ mark_id: string }>(
    `select mark_id::text as mark_id
       from pilot.barrier_report_handled_marks
      where organization_id = $1 and note_id = $2::uuid and cleared_at is null
        for update`,
    [input.actor.organizationId, input.noteId],
  );
  const current = locked.rows[0] ?? null;

  if (!input.handled) {
    if (!current) return 'not_handled';
    const ended = await client.query(
      `update pilot.barrier_report_handled_marks
          set cleared_at = clock_timestamp(), cleared_by_account_id = $3, cleared_kind = 'taken_back'
        where organization_id = $1 and mark_id = $2::uuid and cleared_at is null`,
      [input.actor.organizationId, current.mark_id, input.actor.accountId],
    );
    if (ended.rowCount !== 1) return 'not_handled';
    await audit(w, 'update', current.mark_id, { action: 'clear', cleared_kind: 'taken_back' });
    return 'taken_back';
  }

  if (current) return 'already_handled';
  const markId = randomUUID();
  const inserted = await client.query(
    `insert into pilot.barrier_report_handled_marks
       (organization_id, mark_id, note_id, athlete_id, marked_by_account_id, marked_by_role)
     values ($1, $2::uuid, $3::uuid, $4, $5, $6)
     on conflict (organization_id, note_id) where cleared_at is null do nothing`,
    [input.actor.organizationId, markId, input.noteId, input.athleteId, input.actor.accountId, input.role],
  );
  if (inserted.rowCount !== 1) return 'already_handled';
  await audit(w, 'create', markId, {});
  return 'marked';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Marks one family barrier report of this gym handled, or takes the mark back, for a caller who
 * reads that report today and holds an active staff membership here. A note id that is not a
 * barrier report of this gym, or whose athlete the caller may not read, is 404 with the same words,
 * so the answer says nothing about whether such a report exists.
 */
export async function markBarrierReportHandled(
  actor: ActorIdentity,
  noteId: string,
  handled: boolean,
): Promise<BarrierHandledOutcome> {
  if (!(await staffNoteRoleInOrganization(actor))) throw new ForbiddenError(NOT_STAFF_TO_MARK);
  if (!UUID.test(noteId)) throw new NotFoundError(REPORT_NOT_FOUND);

  const report = await queryOne<{ athlete_id: string }>(
    `select athlete_id
       from pilot.coach_observations
      where organization_id = $1 and note_id = $2::uuid and note_type = any($3::text[])`,
    [actor.organizationId, noteId, [...BARRIER_NOTE_TYPES]],
  );
  if (!report) throw new NotFoundError(REPORT_NOT_FOUND);
  try {
    await assertActorCanAccessAthlete(actor, report.athlete_id);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Forbidden')) throw new NotFoundError(REPORT_NOT_FOUND);
    throw error;
  }

  return withTransaction(async (client) => {
    // The staff member first, account row then membership (lockStaffMembership's order), then the
    // athlete row (still live: a soft delete between the first check and here stops the write, as
    // on every staff note write), then the report row: a report deleted meanwhile is 404, and its
    // delete waits for this to commit.
    const role = await lockStaffMembership(client, actor);
    if (!role) throw new ForbiddenError(NOT_STAFF_TO_MARK);
    if (!(await lockLiveAthlete(client, actor.organizationId, report.athlete_id))) throw new NotFoundError(REPORT_NOT_FOUND);
    const still = await client.query<{ athlete_id: string }>(
      `select athlete_id
         from pilot.coach_observations
        where organization_id = $1 and note_id = $2::uuid and note_type = any($3::text[])
          for share`,
      [actor.organizationId, noteId, [...BARRIER_NOTE_TYPES]],
    );
    if (!still.rows[0] || still.rows[0].athlete_id !== report.athlete_id) throw new NotFoundError(REPORT_NOT_FOUND);
    return setBarrierReportHandled(client, { actor, role, noteId, athleteId: report.athlete_id, handled });
  });
}
