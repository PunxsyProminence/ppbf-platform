import { isOrganizationAdminRole } from './access';
import { coachDisplayNameFor } from '@/src/shared/coachDisplayName';
import type { PilotRole } from './contracts';
import { query, queryOne } from './db';
import { storedStaffNameSql } from './staffDisplayNameRead';

/**
 * DUE-AND-DONE STATE FOR A PARENT-SUPPORT TASK.
 *
 * A task here is not a new kind of thing. It is a pilot.coach_observations row
 * with note_type = 'parent_message' -- a coach telling a guardian something --
 * that has acquired a due date. "Bring gloves Thursday" and "the medical form
 * is still outstanding" are already sayable; what was missing was any record
 * of whether they happened.
 *
 * The state lives in pilot.parent_task_state, keyed to the note. The message
 * bus gains nothing: see that migration's header for why two columns on
 * pilot.coach_observations would have been the wrong answer, and why reusing
 * the existing note_type rather than adding one removes the failure mode
 * where a new type is missed out of a reader's allow-list.
 *
 * NOT VERIFIED WORK, AND THERE IS NOWHERE TO VERIFY IT. The athlete assignment
 * tables record a completion and then a coach's verification of it
 * (assignment_completions.verification_status). That is right for technical
 * work an athlete performed and a coach watched. It is wrong for a guardian
 * bringing kit, and a coach being asked to countersign that a family did a
 * household errand is the masquerade this module exists to avoid. There is no
 * verification column and no code path that would write one.
 */

/** Who may put a due date on a message, or take one off.
 *
 *  The same people who can write the message in the first place. A guardian
 *  cannot set their own task here -- not because a guardian's own reminders
 *  are illegitimate, but because they would be a different feature with a
 *  different author and a different audience, and quietly admitting them
 *  through this door would make "who asked for this" unanswerable. */
export function canSetParentTask(role: PilotRole): boolean {
  return isOrganizationAdminRole(role) || role === 'coach';
}

export interface ParentTaskState {
  noteId: string;
  dueDate: string | null;
  completedAt: string | null;
  completedByAccountId: string | null;
}

interface ParentTaskRow {
  note_id: string;
  due_date: string | null;
  completed_at: string | null;
  completed_by_account_id: string | null;
}

function toState(row: ParentTaskRow): ParentTaskState {
  return {
    noteId: row.note_id,
    dueDate: row.due_date,
    completedAt: row.completed_at,
    completedByAccountId: row.completed_by_account_id,
  };
}

/**
 * Task state for a set of notes, as a map from note_id.
 *
 * Takes the note ids the caller has ALREADY been authorised to read rather
 * than doing its own athlete lookup. The guardian scoping belongs to whoever
 * assembled that list -- listParentMessages via guardianAthleteIds -- and a
 * second, differently-shaped authorisation here would be a second thing to
 * keep correct. Given no ids it asks the database nothing.
 */
export async function parentTaskStateForNotes(
  organizationId: string,
  noteIds: readonly string[],
): Promise<Map<string, ParentTaskState>> {
  if (noteIds.length === 0) return new Map();

  const rows = await query<ParentTaskRow>(
    `select note_id::text as note_id, due_date::text as due_date,
            completed_at::text as completed_at, completed_by_account_id
       from pilot.parent_task_state
      where organization_id = $1 and note_id = any($2::uuid[])`,
    [organizationId, noteIds],
  );

  return new Map(rows.map((row) => [row.note_id, toState(row)]));
}

/**
 * Put a due date on a parent message, or move one.
 *
 * The note must already be a 'parent_message' in this organization. That is
 * checked here rather than left to the foreign key, because the key only
 * proves the note exists: a coach observation or a guardian's barrier report
 * would satisfy it just as well, and turning one of those into a "task" would
 * put a due date on a note whose audience is not the guardian at all.
 */
export async function setParentTaskDueDate(params: {
  organizationId: string;
  noteId: string;
  /** The athlete the CALLER was authorised for. Required, and matched against
   *  the note -- see the lookup below for why it cannot be inferred. */
  athleteId: string;
  dueDate: string | null;
  actorAccountId: string;
  actorRole: PilotRole;
}): Promise<ParentTaskState> {
  if (!canSetParentTask(params.actorRole)) {
    throw new Error('Forbidden: role may not set a parent task');
  }

  /* THE NOTE MUST BE ABOUT THE ATHLETE THE CALLER WAS AUTHORISED FOR, and
     that is why athleteId is a parameter rather than something read off the
     note.

     The route authorises a caller-supplied athlete_id
     (assertActorCanAccessAthlete) and then hands this a caller-supplied
     note_id. Those are two different objects. Checking the note's existence
     and type but not its athlete left them unbound: a coach assigned to child
     A could put a due date on a parent_message about child B, and read B's
     completed_at back out of the returning clause below. Binding them here,
     inside the module, means no future caller has to remember to do it.

     Deliberately the SAME "not found" as a missing note. A distinct error
     would confirm that a note exists for a child this coach may not reach. */
  const note = await queryOne<{ note_type: string }>(
    `select note_type from pilot.coach_observations
      where organization_id = $1 and note_id = $2::uuid and athlete_id = $3`,
    [params.organizationId, params.noteId, params.athleteId],
  );

  if (!note) {
    throw new Error('Not found: no such note for that athlete in this organization');
  }
  if (note.note_type !== 'parent_message') {
    throw new Error('Forbidden: only a parent message can carry a task');
  }

  const row = await queryOne<ParentTaskRow>(
    `insert into pilot.parent_task_state
       (organization_id, note_id, due_date, created_by_account_id)
     values ($1, $2::uuid, $3::date, $4)
     on conflict (organization_id, note_id) do update set
       due_date = excluded.due_date,
       updated_at = now()
     returning note_id::text as note_id, due_date::text as due_date,
               completed_at::text as completed_at, completed_by_account_id`,
    [params.organizationId, params.noteId, params.dueDate, params.actorAccountId],
  );

  if (!row) {
    throw new Error('Not found: no such note in this organization');
  }

  return toState(row);
}

/**
 * Tick a task off, or put it back.
 *
 * THE CALLER AUTHORISES THE ATHLETE, NOT THIS FUNCTION. It takes the athlete
 * ids the guardian is already known to hold and refuses any note outside
 * them, so the parent route's existing guardianAthleteIds scoping is the
 * single place that decides which children this account may act for.
 *
 * Both directions are allowed and neither is privileged. A guardian who ticked
 * the wrong row must be able to untick it; a task that was closed and then
 * turns out not to have happened must be reopenable. Nothing downstream
 * depends on a completion being permanent, because nothing verifies it.
 */
export async function setParentTaskCompletion(params: {
  organizationId: string;
  noteId: string;
  completed: boolean;
  actorAccountId: string;
  athleteIdsInScope: readonly string[];
}): Promise<ParentTaskState> {
  if (params.athleteIdsInScope.length === 0) {
    throw new Error('Forbidden: no athletes in scope for this account');
  }

  const row = await queryOne<ParentTaskRow>(
    `update pilot.parent_task_state t
        set completed_at = case when $3 then now() else null end,
            completed_by_account_id = case when $3 then $4 else null end,
            updated_at = now()
       from pilot.coach_observations co
      where co.organization_id = t.organization_id
        and co.note_id = t.note_id
        and t.organization_id = $1
        and t.note_id = $2::uuid
        and co.athlete_id = any($5::text[])
     returning t.note_id::text as note_id, t.due_date::text as due_date,
               t.completed_at::text as completed_at, t.completed_by_account_id`,
    [
      params.organizationId,
      params.noteId,
      params.completed,
      params.actorAccountId,
      params.athleteIdsInScope,
    ],
  );

  /* One error for "no such task" and for "not your child". A distinct
     not-found would confirm that a task exists on a note this guardian may
     not read, which is a fact about another family. */
  if (!row) {
    throw new Error('Not found: no such task for an athlete in scope');
  }

  return toState(row);
}

/**
 * WHAT THE GYM POSTED TO ONE ATHLETE'S FAMILY, AND WHETHER IT WAS DONE (#1542,
 * FC-01; audit F-041).
 *
 * The coach's own read of the family page: every 'parent_message' note for
 * this athlete, newest first, with the author's name, when it was posted, its
 * due date if it has one, and whether the family marked it done and when.
 * Before this the coach could post and then see nothing of it.
 *
 * STAFF ONLY, AND THE CALLER HAS ALREADY BEEN CLEARED FOR THE ATHLETE
 * (coach/family-notes/route.ts: assertActorCanAccessAthlete, the whole gym and
 * no other). The query is still scoped by organization, so a second gym's
 * athlete with the same id reads nothing here.
 *
 * WHICH GUARDIAN TICKED IT IS NOT RETURNED. parent_task_state keeps one state
 * per note, shared by the family; completed_by_account_id names the guardian
 * who pressed Done, and that stays the family's (FC-01 Q2 default A). The
 * parent read never returns it either.
 *
 * The author's name is the login-derived one the athlete and family screens
 * already show for a coach (achievements.ts deriveCoachDisplayName), since
 * pilot.accounts has no name column. Its "Your coach" fallback means the
 * reader's coach; read by staff it would mean the reader, so it is said here
 * as "A coach".
 *
 * THE SAME NOTES THE FAMILY SEES. The author join is an inner join, as in
 * listParentMessages: a note whose author's account was removed (its
 * coach_account_id set null by the purge) drops off the family's page, and
 * listing it here under "On the family's page" would tell the coach the family
 * still sees it (#1542 review).
 *
 * Times go out as ISO-8601 in UTC, which every browser parses; Postgres's own
 * text form ('2026-10-12 22:40:00+00') is not one Safari promises to read.
 */
export interface FamilyNoteForStaff {
  note_id: string;
  note_text: string;
  posted_at: string;
  posted_by_name: string;
  task: { due_date: string | null; completed_at: string | null } | null;
}

interface FamilyNoteRow {
  note_id: string;
  note_text: string;
  posted_at: string;
  /** Read for the name helper only; never returned. */
  author_account_id: string;
  author_login: string | null;
  /** The name the gym typed for the author here (Q1 part B), or null. */
  author_display_name: string | null;
  author_role: string | null;
  has_task: boolean;
  due_date: string | null;
  completed_at: string | null;
}

// The role is the one recorded when the note was written
// (coach_observations.author_role), never the account's role today: a coach
// who later becomes an admin did not post as one (#1544 review). A note from
// before that column has no role, and is said by name alone rather than with
// a role invented for it.
export function staffFacingAuthorName(
  login: string | null,
  role: string | null,
  // Required: the reader's staff_display_name (storedStaffNameSql), or null.
  storedName: string | null,
  // The author's own id, so a stored copy of it is not read as a name.
  accountId: string | undefined,
): string {
  const coachName = coachDisplayNameFor(storedName, login, accountId);
  const bareName = coachName === 'Your coach' ? null : coachName.replace(/^Coach /, '');
  if (role === 'coach') return bareName ? coachName : 'A coach';
  if (role === 'organization_admin' || role === 'admin') return bareName ? `Admin ${bareName}` : 'An administrator';
  return bareName ?? 'A staff member';
}

export async function listFamilyNotesForStaff(
  organizationId: string,
  athleteId: string,
): Promise<FamilyNoteForStaff[]> {
  const rows = await query<FamilyNoteRow>(
    `select co.note_id::text as note_id, co.note_text,
            to_char(co.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as posted_at,
            a.account_id as author_account_id,
            a.login_email as author_login,
            ${storedStaffNameSql('co.organization_id', 'co.coach_account_id')} as author_display_name,
            co.author_role,
            (t.note_id is not null) as has_task,
            t.due_date::text as due_date,
            to_char(t.completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as completed_at
       from pilot.coach_observations co
       join pilot.accounts a on a.account_id = co.coach_account_id
       left join pilot.parent_task_state t
         on t.organization_id = co.organization_id and t.note_id = co.note_id
      where co.organization_id = $1
        and co.athlete_id = $2
        and co.note_type = 'parent_message'
      order by co.created_at desc, co.note_id`,
    [organizationId, athleteId],
  );
  return rows.map((row) => ({
    note_id: row.note_id,
    note_text: row.note_text,
    posted_at: row.posted_at,
    posted_by_name: staffFacingAuthorName(row.author_login, row.author_role, row.author_display_name, row.author_account_id),
    task: row.has_task ? { due_date: row.due_date, completed_at: row.completed_at } : null,
  }));
}
