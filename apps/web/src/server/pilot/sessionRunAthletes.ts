import type { PoolClient } from 'pg';

import type { ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
import { organizationActionableRoster } from './coachAthleteRoster';
import { VOCABULARIES } from './contentImport/vocabularies';
import { query, queryOne, withTransaction } from './db';
import { ForbiddenError } from './errors';
import { gymDayOf, isGatedContactLevel, MEDICAL_RESTRICTION_REFUSAL_CODE, type MedicalRestrictionNote, medicalRestrictionNote, medicalRestrictionRefusal } from './medicalRestrictions';
import { copyTapToRegister, type RegisterResult, undoTapOnRegister } from './sessionRunClass';
import { closeRunWindows, type FinishExtra, SessionScriptRunError, type SessionScriptRunRow } from './sessionScriptRuns';
import { lockLiveAthlete, lockStaffMembership, staffNoteRoleInOrganization, staffRoleReachingAthlete, type StaffNoteRole } from './sessionStaffNotes';

// WHO WAS IN A SESSION (audit finding F-067).
//
// A run (pilot.session_script_runs) named no athlete: it carried a COUNT the
// coach typed at End Session. So a coach running a session, plain or scripted,
// could not record who was there. This module is that record:
// pilot.session_run_athletes, one row per run and athlete, owned by
// infra/azure/pilot_slice_postgres_session_run_athletes_migration.sql. Nothing
// here issues DDL.
//
// SESSION DETAIL, NOT ATTENDANCE. The attendance precedence ruling (CT-13,
// docs/current/ATTENDANCE_PRECEDENCE.md) names what counts as attendance, and a
// mark here is not one of them: pilot.attendance_reconciled does not read this
// table and nothing here feeds a report. ON A SESSION TIED TO A CLASS (D4,
// OD-2026-10-21-002) the same tap also writes that class's REGISTER, which is
// attendance, through sessionRunClass.ts; an untied session's mark stays
// session detail only (OD-2026-10-13-016). Nothing is written to the athlete's
// own tables either: not pilot.sessions, not pilot.athlete_check_ins. An
// athlete's own check-in is never touched.
//
// WHO WRITES: THE COACH DELIVERING THE RUN, WHILE IT IS LIVE, the rule every
// other write to a run holds (sessionScriptRuns.ts requireOwnLiveRun,
// roundTimers.ts lockOwnLiveRun), with the same answers: another coach's run
// reads exactly like a missing one, and a settled run is not changed. The coach
// must also be staff in this organization and reach the athlete
// (staffRoleReachingAthlete: active membership role here, then
// assertActorCanAccessAthlete; a coach's reach is the whole gym,
// OD-2026-10-11-007).
//
// WHO READS: staff of the gym, and ONLY the athletes the caller may reach. A
// delivered session used to be a gym-level record that named no athlete
// (sessionBlockLinks.ts); it now names minors. So listPresentAthletes takes the
// caller's permitted athlete ids (the gym's live athletes) as a REQUIRED argument and filters in SQL, as
// listBlocksForRun does: there is no "null means everyone". Athletes, parents,
// the board and the platform owner have no read of this module
// (OD-2026-10-10-003 items 3 and 4); no route for them imports it. One fact
// derived from these rows reaches a family elsewhere: the on-the-floor line
// (onTheFloor.ts, lane W4-3; OD-2026-11-21-006, FN-0 F1) gives a parent a yes or
// no for each of their own children, and an athlete one about themselves, and
// nothing else of a run or a mark.
//
// A MARK TAKEN BACK KEEPS ITS ROW (removed_at, removed_by_account_id); marking
// the athlete again clears them. The row holds the mark's CURRENT state, so
// every mark, take-back and re-mark writes an audit event, which is where the
// history lives. shadow_mirror is false for the reason sessionStaffNotes.ts
// gives: the mirrored shadow event would be readable by the athlete and their
// guardians, tied to them by details.athlete_id, and this is staff only.

const NOT_PERMITTED = 'This account may not record this athlete as present.';

export type RunAthleteOutcome = 'marked' | 'unmarked' | 'unchanged';

interface RunOwnership {
  delivered_by_account_id: string;
  run_state: string | null;
  class_id: string | null;
  /** The run's start, in epoch milliseconds (float8, so no text date format is parsed here). */
  started_ms: number;
}

/**
 * Mark an athlete present in the actor's own live run, or take the mark back.
 * Asking for the state the mark already has writes nothing.
 *
 * `tappedAt` is when the coach tapped, for a tap sent late (W4 item 7: a tap kept in the open page
 * while the wifi was down). Without it the tap counts as made now, exactly as before. With it:
 *   - the mark records the tap's time (marked_at, or removed_at for a take-back), so a class tie
 *     made later copies it as a tap made then;
 *   - on a tied session it goes to the register as a tap made earlier, so an Absent or Excused set
 *     there after the tap is a later register change and wins (OD-2026-10-21-004 ruling 1, "a
 *     later register change still wins"; Overwatch condition 1 on #2158).
 * A tap time is never earlier than the run's start: a count off by a network delay cannot date a
 * mark before the run existed. The order of two changes to one mark is the order they arrive, as
 * before: the page sends its kept saves one at a time, in order, and two tap times worked out from
 * two requests are each off by that request's delay, so comparing them could turn a quick
 * correction around (review of #2165).
 */
export async function setRunAthletePresent(input: {
  actor: ActorIdentity;
  runId: string;
  athleteId: string;
  present: boolean;
  tappedAt?: string;
  /** The page a kept tap was made on (W4 item 7): see writeSessionRegisterPresent's pageId. */
  pageId?: string;
  /**
   * A kept tap's request key, the same on every resend (W4 item 7, OVERWATCH 7170099938 on #2178):
   * whether an earlier send landed is decided by this key, never by the mark matching the tap, which
   * another tab or device tapping the same athlete would also give. Absent: sent once, as before.
   */
  requestKey?: string | null;
}): Promise<HereTapAnswer> {
  const { actor, runId, athleteId } = input;
  const requestKey = input.requestKey ?? null;
  // What the key is recorded with: the athlete nested, so the record is not read as activity on the
  // athlete's own session (sessionAutoClose signal 8 reads a top-level athlete_id).
  const asked = { athlete_id: athleteId, present: input.present };
  // One refusal for "not staff here", "another gym's athlete", "a deleted
  // athlete" and "no such athlete": the answer says nothing about the id.
  if (!(await staffRoleReachingAthlete(actor, athleteId))) {
    throw new ForbiddenError(NOT_PERMITTED, 'SESSION_RUN_ATHLETE_NOT_PERMITTED');
  }

  return withTransaction(async (client) => {
    // READ COMMITTED, set and not assumed: a resend that waited on the run's lock sees the first send's commit.
    await client.query('set transaction isolation level read committed');
    // The marker must still be staff here now, not only when the check above ran: an admin
    // ending the membership, or deactivating the account, in between gets no mark. Lock order,
    // one way only: account and membership, run row, athlete row, mark row (lockStaffMembership).
    const role = await lockStaffMembership(client, actor);
    if (!role) {
      throw new ForbiddenError(NOT_PERMITTED, 'SESSION_RUN_ATHLETE_NOT_PERMITTED');
    }
    // Read under a row lock, so a finish cannot land between this check and the write.
    const run = await client.query<RunOwnership>(
      `select delivered_by_account_id, run_state, class_id,
              (extract(epoch from started_at) * 1000)::float8 as started_ms
         from pilot.session_script_runs
        where organization_id = $1 and run_id = $2
          for update`,
      [actor.organizationId, runId],
    );
    const owned = run.rows[0];
    // The same codes as requireOwnLiveRun: another coach's run reads exactly like a missing one.
    if (!owned || owned.delivered_by_account_id !== actor.accountId) {
      throw new SessionScriptRunError('SESSION_RUN_NOT_FOUND', 404);
    }
    // A keyed tap's key, looked up under the run's lock and before the run must be live: a resend of a
    // tap that landed writes nothing and is answered with the first answer, even once the session has
    // ended; the same key for another athlete or the other way is refused.
    if (requestKey !== null) {
      const first = await client.query<{ same: boolean; answer: HereTapAnswer }>(
        `select details->'asked' = $4::jsonb as same, details->'answer' as answer
           from pilot.audit_events
          where organization_id = $1 and entity_type = 'session_script_run' and entity_id = $2
            and details->>'action' = 'here_tap' and details->>'request_key' = $3
          order by audit_id
          limit 1`,
        [actor.organizationId, runId, requestKey, JSON.stringify(asked)],
      );
      const landed = first.rows[0];
      if (landed) {
        if (!landed.same) throw new SessionScriptRunError('SESSION_RUN_KEY_REUSED', 409);
        return { ...landed.answer, replayed: true, live: owned.run_state === 'in_progress' };
      }
    }
    if (owned.run_state !== 'in_progress') {
      throw new SessionScriptRunError('SESSION_RUN_NOT_LIVE', 409);
    }
    // The athlete must still be live now, not only when the reach check above ran: one
    // soft-deleted in between gets no mark (the same single refusal).
    if (!(await lockLiveAthlete(client, actor.organizationId, athleteId))) {
      throw new ForbiddenError(NOT_PERMITTED, 'SESSION_RUN_ATHLETE_NOT_PERMITTED');
    }

    // Not before the run began (see above).
    const tappedAt = input.tappedAt === undefined
      ? null
      // Rounded up: a Date holds whole milliseconds, and the start may carry a fraction of one.
      : new Date(Math.max(Date.parse(input.tappedAt), Math.ceil(Number(owned.started_ms)))).toISOString();
    let outcome: RunAthleteOutcome;
    let remarked = false;
    let closedWindowIds: string[] = [];
    let pointer: { register_class_id: string | null; register_written_at: string | null } | null = null;
    if (input.present) {
      // A first mark inserts. A mark that was taken back is cleared and re-stamped. A standing
      // mark matches neither arm (the conflict's WHERE is false), returns no row, and is left alone.
      const written = await client.query<{ inserted: boolean }>(
        `insert into pilot.session_run_athletes as m
           (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role, marked_at)
         values ($1, $2, $3, $4, $5, coalesce($6::timestamptz, clock_timestamp()))
         on conflict (organization_id, run_id, athlete_id) do update
           set removed_at = null,
               removed_by_account_id = null,
               marked_by_account_id = excluded.marked_by_account_id,
               marked_by_role = excluded.marked_by_role,
               marked_at = excluded.marked_at
           where m.removed_at is not null
         returning (xmax = 0) as inserted`,
        [actor.organizationId, runId, athleteId, actor.accountId, role, tappedAt],
      );
      outcome = written.rows[0] ? 'marked' : 'unchanged';
      remarked = written.rows[0] ? !written.rows[0].inserted : false;
    } else {
      // The register mark this mark created (if any), read under the mark's lock before the
      // take-back clears it: the session no longer claims a register mark it has let go of.
      const standing = await client.query<{ register_class_id: string | null; register_written_at: string | null }>(
        `select register_class_id, register_written_at::text from pilot.session_run_athletes
          where organization_id = $1 and run_id = $2 and athlete_id = $3 and removed_at is null
            for update`,
        [actor.organizationId, runId, athleteId],
      );
      pointer = standing.rows[0] ?? null;
      const removed = await client.query(
        `update pilot.session_run_athletes
            set removed_at = greatest(coalesce($5::timestamptz, clock_timestamp()), marked_at), removed_by_account_id = $4,
                register_class_id = null, register_written_at = null
          where organization_id = $1 and run_id = $2 and athlete_id = $3 and removed_at is null`,
        [actor.organizationId, runId, athleteId, actor.accountId, tappedAt],
      );
      outcome = removed.rowCount === 1 ? 'unmarked' : 'unchanged';
      // A child marked not there can no longer be tapped in a window on this run, so the athlete's
      // open windows here close now, in this transaction (W3-WINDOWS; Overwatch 7091097843): none is
      // left open to block a window elsewhere (STALE_WINDOW). The close MUST stay after the mark's lock
      // above: a tap takes the mark, then the window (behaviourObservations.ts sessionFor, episodeFor),
      // so closing first would deadlock against a tap in flight. Closing is once (the window guard),
      // so a re-mark starts a new window.
      if (outcome === 'unmarked') {
        closedWindowIds = await closeRunWindows(client, actor.organizationId, [runId], athleteId);
      }
    }

    if (outcome !== 'unchanged') {
      await writePilotAuditEvent(
        {
          event_type: outcome === 'marked' && !remarked ? 'create' : 'update',
          actor_account_id: actor.accountId,
          actor_role: role,
          organization_id: actor.organizationId,
          entity_type: 'session_run_athlete',
          entity_id: `${runId}:${athleteId}`,
          details: {
            run_id: runId, athlete_id: athleteId, present: input.present, ...(remarked ? { remarked: true } : {}),
            // A tap sent late records when it was made (W4 item 7).
            ...(tappedAt ? { tapped_at: tappedAt } : {}),
            // Which windows this take-back ended (7111507024 Q2 A); the window table records no closer.
            ...(closedWindowIds.length > 0 ? { closed_window_ids: closedWindowIds } : {}),
          },
          shadow_mirror: false,
        },
        client,
      );
    }

    // The class register, for a tied session only, after the mark (the lock order: mark, class,
    // register). A standing mark asked again writes nothing, so a later register change wins.
    const tap = { organizationId: actor.organizationId, runId, athleteId, accountId: actor.accountId, role };
    let answer: HereTapAnswer;
    if (outcome === 'marked' && owned.class_id) {
      answer = { outcome, register: await copyTapToRegister(client, { ...tap, classId: owned.class_id }, tappedAt ?? undefined, input.pageId) };
    } else if (outcome === 'unmarked' && pointer?.register_class_id && pointer.register_written_at) {
      answer = {
        outcome,
        register: await undoTapOnRegister(client, { ...tap, classId: pointer.register_class_id }, pointer.register_written_at),
      };
    } else if (outcome === 'unmarked' && owned.class_id) {
      // Tied, but this mark created no register mark: the register stands as it is.
      answer = { outcome, register: { effect: 'unchanged' } };
    } else {
      answer = { outcome };
    }
    // A keyed tap's key and answer, recorded on the run in the same transaction as the mark, so the
    // key is recorded exactly when the tap is written. That includes a tap that changed nothing (the
    // mark already stood, from another tab or device): it is this key's own answer.
    if (requestKey !== null) {
      await writePilotAuditEvent(
        {
          event_type: 'update',
          actor_account_id: actor.accountId,
          actor_role: role,
          organization_id: actor.organizationId,
          entity_type: 'session_script_run',
          entity_id: runId,
          details: { run_id: runId, action: 'here_tap', request_key: requestKey, asked, answer },
          // Staff only, as the mark's own audit event is.
          shadow_mirror: false,
        },
        client,
      );
    }
    return answer;
  });
}

/** What a here tap answers. replayed and live are set only on a resend of a key already recorded. */
export interface HereTapAnswer {
  outcome: RunAthleteOutcome;
  register?: RegisterResult;
  /** A resend of this key's tap, which landed earlier: nothing was written by this send. */
  replayed?: true;
  /** On a replay: whether the run is still live. */
  live?: boolean;
}

export interface PresentAthlete {
  run_id: string;
  athlete_id: string;
  full_name: string;
  marked_at: string;
}

/**
 * The athletes whose mark STANDS in each of these runs, by name, for the
 * athletes the caller may reach.
 *
 * `permittedAthleteIds` is required and is the filter: the caller passes the
 * athlete ids it has established this reader may see (the gym's live athletes, for a coach and an
 * organization admin's gym), and an athlete outside that list is not returned
 * whatever the run says. An empty list returns nothing. The organization is in
 * the WHERE on both tables, so another gym's run of the same id adds no row.
 */
export async function listPresentAthletes(
  organizationId: string,
  runIds: readonly string[],
  permittedAthleteIds: readonly string[],
): Promise<PresentAthlete[]> {
  if (runIds.length === 0 || permittedAthleteIds.length === 0) return [];
  return query<PresentAthlete>(
    `select m.run_id, m.athlete_id, a.full_name, m.marked_at
       from pilot.session_run_athletes m
       join pilot.athletes a
         on a.organization_id = m.organization_id and a.athlete_id = m.athlete_id
        and a.deleted_at is null -- a live athlete at the moment of this read, not only when the ids were computed
      where m.organization_id = $1
        and m.run_id = any($2::text[])
        and m.athlete_id = any($3::text[])
        and m.removed_at is null
      order by m.run_id, a.full_name, m.athlete_id`,
    [organizationId, [...runIds], [...permittedAthleteIds]],
  );
}

/**
 * The athlete ids a staff reader may see presence for: every live athlete of
 * the reader's own organization, for a coach and for an organization admin
 * alike. Every other role gets none, so a route that forgot its role gate
 * would still return nothing. The ids are never taken from a request.
 *
 * STAFF HERE means what it means for a mark and for a note: an ACTIVE
 * membership in this organization in a staff role (staffNoteRoleInOrganization),
 * not the role the session carries. A coach whose membership was ended reads
 * nobody, exactly as they can mark nobody.
 *
 * A COACH'S REACH IS THE WHOLE GYM (OD-2026-10-11-007): assertCoachReachesAthlete
 * admits any athlete of the coach's organization who is not deleted, and that is
 * the gate a mark is written through. So the read uses the same set, which is
 * organizationActionableRoster's (this organization, deleted_at is null) -- NOT
 * coachAuthorizedRoster, which is "my athletes" (coach of record plus live
 * coverage) and would hide from a coach the athletes that same coach had just
 * marked present.
 */
export async function staffPermittedAthleteIds(actor: ActorIdentity): Promise<string[]> {
  return (await staffPermittedAthletes(actor)).map((athlete) => athlete.athlete_id);
}

/** An athlete a staff reader may mark or see, as a picker shows them: id and name, nothing else. */
export interface PermittedAthlete {
  athlete_id: string;
  full_name: string;
}

/**
 * The same set as staffPermittedAthleteIds, with names, in name order: what the live screen offers
 * a coach to mark present (F-067). It is the set the mark gate admits, so the picker neither hides
 * an athlete the coach may mark nor offers one the server would refuse (OD-2026-10-11-007). Id and
 * name only: nothing else from the athlete row leaves this function.
 */
export async function staffPermittedAthletes(actor: ActorIdentity): Promise<PermittedAthlete[]> {
  if (!(await staffNoteRoleInOrganization(actor))) {
    return [];
  }
  return (await organizationActionableRoster(actor.organizationId))
    .map(({ athlete_id, full_name }) => ({ athlete_id, full_name }))
    .sort((a, b) => a.full_name.localeCompare(b.full_name) || a.athlete_id.localeCompare(b.athlete_id));
}

/**
 * Whom the live class screen checks for a training hold or a medical restriction before anyone is
 * tapped (OPEN-1): the athletes marked here in the caller's OWN live run, and on a run tied to a class
 * those signed up for it ('registered', never waitlisted or cancelled) or Present on its register,
 * whoever wrote that mark (the athlete's own check-in and a parent's included). Ids only.
 *
 * REFUSED, NEVER EMPTY: an empty list reads as "nobody to check", so a caller with no active staff
 * membership here, another coach's run, another gym's and a missing one all answer
 * SESSION_RUN_NOT_FOUND, and a run that is over SESSION_RUN_NOT_LIVE, as a mark on it would.
 * Only live athletes of this gym: a deleted athlete's active hold stays in the holds table until it
 * is lifted or lapses, so the athletes row decides, never the hold's.
 */
export async function athletesToCheckInOwnRun(actor: ActorIdentity, runId: string): Promise<string[]> {
  const run = (await staffNoteRoleInOrganization(actor))
    ? await queryOne<Pick<RunOwnership, 'run_state' | 'class_id'>>(
      `select run_state, class_id
         from pilot.session_script_runs
        where organization_id = $1 and run_id = $2 and delivered_by_account_id = $3`,
      [actor.organizationId, runId, actor.accountId],
    )
    : null;
  if (!run) throw new SessionScriptRunError('SESSION_RUN_NOT_FOUND', 404);
  if (run.run_state !== 'in_progress') throw new SessionScriptRunError('SESSION_RUN_NOT_LIVE', 409);
  const rows = await query<{ athlete_id: string }>(
    `select a.athlete_id
       from pilot.athletes a
      where a.organization_id = $1 and a.deleted_at is null
        and (exists (select 1 from pilot.session_run_athletes m
                      where m.organization_id = a.organization_id and m.athlete_id = a.athlete_id
                        and m.run_id = $2 and m.removed_at is null)
          or exists (select 1 from pilot.scheduler_registrations r
                      where r.organization_id = a.organization_id and r.athlete_id = a.athlete_id
                        and r.class_id = $3 and r.status = 'registered')
          or exists (select 1 from pilot.scheduler_attendance p
                      where p.organization_id = a.organization_id and p.athlete_id = a.athlete_id
                        and p.class_id = $3 and p.status = 'present'))`,
    [actor.organizationId, runId, run.class_id],
  );
  return rows.map((row) => row.athlete_id);
}

// THE CONTACT LEVEL REACHED (SP-14, D-SP14; lane SP14, PR SP14-2a): what the session reached, on the
// run (contact_level_reached), and each member marked here, on their mark (contact_level); columns of
// the session-run-contact-level migration. Null is "Not set", never "none". Session detail, not
// attendance: nothing here writes pilot.activity_log, the register or any attendance table.
//
// Saved only with the finish, in its transaction (Q1 A, OVERWATCH 7399446736 on #2410): the run route
// hands what contactLevelsOnFinish builds to the run module, which may not name this table (the
// staff-only gate pins it to the idle sweep). Who writes: the finish's rule, and per member the marks'
// rule (actor still staff here, athlete still live, a standing mark on this run), in the marks' lock
// order: account, membership, run, athlete, mark. One answer, not_marked_present, for every member
// without a standing mark, so it says nothing about the id.
//
// P22 (medicalRestrictions.ts, called only), on the session's gym day (the run's start): at
// controlled_sparring or open_sparring a member a restriction blocks is not saved and is listed with
// P22's refusal words, while the rest save and the run settles (Q2 A); below sparring the level saves
// with P22's note. "Not set" is never sent: nothing written, nothing checked, no note
// (OD-2026-12-02-005 item 6). The session's own level is not a member's entry, so P22 does not gate it.
// Before the migration, the writes' savepoint rolls back and the answer says nothing was saved.

const CONTACT_LEVELS: readonly string[] = VOCABULARIES.contact_level.values;

export function isContactLevel(value: unknown): value is string {
  return typeof value === 'string' && CONTACT_LEVELS.includes(value);
}

/** The levels as the coach's screen sent them. A member left at "Not set" is not sent. */
export interface AskedContactLevels {
  /** The session's own level; null = "Not set". */
  session: string | null;
  members: readonly MemberContactLevel[];
}

export interface MemberContactLevel {
  athlete_id: string;
  contact_level: string;
}

export type ContactLevelRefusal = 'not_permitted' | 'not_marked_present' | typeof MEDICAL_RESTRICTION_REFUSAL_CODE | 'not_available';

export interface ContactLevelsAnswer {
  contact_levels: {
    /** not_saved: nothing was written (the actor is no longer staff here, or the columns are not there yet). */
    state: 'saved' | 'not_saved';
    saved: MemberContactLevel[];
    not_saved: { athlete_id: string; reason: ContactLevelRefusal; message?: string }[];
  };
  medical_restriction_notes: ({ athlete_id: string } & MedicalRestrictionNote)[];
}

/** What a missing column or table raises before the migration is applied. */
const NOT_THERE = new Set(['42703', '42P01']);
const isNotThere = (error: unknown) => NOT_THERE.has(String((error as { code?: unknown } | null)?.code));

// WHO THE LEVELS LIST SHOWED (lane FLOOR-1, 27D-F3). The class screen's levels list is who was
// marked here when that screen last read the marks; a member marked on another device after that read
// had no row, so no level and no mention. The finish now says which members its list showed
// (levels_shown). Any live member with a standing mark on the run that the list did not show refuses
// the finish, before anything is written: the run stays live, no level and no audit row is saved, and
// the request key is not recorded (the throw rolls the transaction back before the run settles). The
// screen reads the marks again and shows them. A member shown and left at "Not set" still saves as
// "Not set" (SP-14 placement A). Read under the run's row lock, which every mark and take-back also
// takes (setRunAthletePresent), so no mark can land between this read and the settle. The set is the
// one the screen's list is drawn from (staffPermittedAthletes: this gym's live athletes); an actor no
// longer staff here is shown nobody and is not checked (their finish saves no level either). A finish
// without levels_shown (the marks could not be read, or an older page) is not checked, as before.

export const PRESENT_NOT_SHOWN = 'SESSION_RUN_PRESENT_NOT_SHOWN';

/** The finish was refused: these members are marked here and the screen's levels list did not show them. */
export class PresentNotShownError extends SessionScriptRunError {
  readonly athleteIds: readonly string[];

  constructor(athleteIds: readonly string[]) {
    super(PRESENT_NOT_SHOWN, 409);
    this.name = 'PresentNotShownError';
    this.athleteIds = athleteIds;
  }
}

async function refusePresentNotShown(
  client: PoolClient,
  organizationId: string,
  runId: string,
  shown: readonly string[],
): Promise<void> {
  const { rows } = await client.query<{ athlete_id: string }>(
    `select m.athlete_id
       from pilot.session_run_athletes m
       join pilot.athletes a
         on a.organization_id = m.organization_id and a.athlete_id = m.athlete_id and a.deleted_at is null
      where m.organization_id = $1 and m.run_id = $2 and m.removed_at is null
        and not (m.athlete_id = any($3::text[]))
      order by m.athlete_id`,
    [organizationId, runId, [...shown]],
  );
  if (rows.length > 0) throw new PresentNotShownError(rows.map((row) => row.athlete_id));
}

/**
 * A finish that sent no level but said who its levels list showed: only the check above. Nothing is
 * recorded with the request key for it (asked is empty), so a kept finish from an older page still
 * matches its key, and nothing is written or stored.
 */
export function presentShownOnFinish(actor: ActorIdentity, shown: readonly string[]): FinishExtra<Record<string, never>> {
  let role: StaffNoteRole | null = null;
  return {
    asked: {},
    async lockActor(client) {
      role = await lockStaffMembership(client, actor);
    },
    async save(client, run) {
      if (role) await refusePresentNotShown(client, actor.organizationId, run.run_id, shown);
      return {};
    },
    stored: async () => ({}),
  };
}

/**
 * The levels part of End session's finish, for one request (FinishExtra, sessionScriptRuns.ts). Members
 * are taken in athlete id order, so the request key records the same ask whatever order they came in.
 * `shown`: the members the levels list showed (null: not said; see refusePresentNotShown). Not part of
 * the recorded ask, so a resend of a finish that landed still replays.
 */
export function contactLevelsOnFinish(
  actor: ActorIdentity,
  asked: AskedContactLevels,
  shown: readonly string[] | null = null,
): FinishExtra<ContactLevelsAnswer> {
  const members = [...asked.members].sort((a, b) => (a.athlete_id < b.athlete_id ? -1 : a.athlete_id > b.athlete_id ? 1 : 0));
  let role: StaffNoteRole | null = null;
  return {
    asked: { contact_level_reached: asked.session, athlete_contact_levels: members },
    async lockActor(client) {
      role = await lockStaffMembership(client, actor);
    },
    async save(client, run) {
      if (role && shown !== null) await refusePresentNotShown(client, actor.organizationId, run.run_id, shown);
      return saveContactLevels(client, actor, role, run, asked.session, members);
    },
    // A resend by someone no longer staff here is told only that, as a first send would be: no level
    // read back and no P22 words.
    stored: async (client, run) => (role ? storedContactLevels(client, actor, run, members) : notPermitted(members)),
  };
}

const notPermitted = (members: readonly MemberContactLevel[]): ContactLevelsAnswer => ({
  contact_levels: {
    state: 'not_saved',
    saved: [],
    not_saved: members.map(({ athlete_id }) => ({ athlete_id, reason: 'not_permitted' as const })),
  },
  medical_restriction_notes: [],
});

/** The gym day the session is checked on: its start's (never delivered_on, which is the day it was created). */
const sessionDay = (run: SessionScriptRunRow) => (run.started_at ? gymDayOf(run.started_at) : null);

/** P22 for one member on the session's day: the refusal at a sparring level, else the note (or none). */
type NotSavedRow = ContactLevelsAnswer['contact_levels']['not_saved'][number];
type NoteRow = ContactLevelsAnswer['medical_restriction_notes'][number];

async function p22For(
  client: PoolClient,
  organizationId: string,
  member: MemberContactLevel,
  entryDay: string | null,
): Promise<{ refusal: NotSavedRow; note?: undefined } | { refusal?: undefined; note: NoteRow | null }> {
  const note = await medicalRestrictionNote({ organizationId, athleteId: member.athlete_id, entryDay, client });
  if (note && isGatedContactLevel(member.contact_level)) {
    return { refusal: { athlete_id: member.athlete_id, reason: MEDICAL_RESTRICTION_REFUSAL_CODE, message: medicalRestrictionRefusal(note).message } };
  }
  return { note: note ? { athlete_id: member.athlete_id, ...note } : null };
}

async function saveContactLevels(
  client: PoolClient,
  actor: ActorIdentity,
  role: StaffNoteRole | null,
  run: SessionScriptRunRow,
  session: string | null,
  members: readonly MemberContactLevel[],
): Promise<ContactLevelsAnswer> {
  if (!role) return notPermitted(members);
  const { organizationId } = actor;
  const entryDay = sessionDay(run);
  const saved: MemberContactLevel[] = [];
  const notSaved: NotSavedRow[] = [];
  const notes: NoteRow[] = [];
  // The athletes, then their marks, each locked until the finish commits, in athlete id order: the
  // marks' lock order (lockLiveAthlete, then the mark) in two statements, not two per member.
  const { rows: athletes } = await client.query<{ athlete_id: string; deleted_at: string | null }>(
    `select athlete_id, deleted_at from pilot.athletes
      where organization_id = $1 and athlete_id = any($2::text[])
      order by athlete_id
        for share`,
    [organizationId, members.map((m) => m.athlete_id)],
  );
  const live = athletes.filter((a) => a.deleted_at === null).map((a) => a.athlete_id);
  const { rows: marks } = await client.query<{ athlete_id: string }>(
    `select athlete_id from pilot.session_run_athletes
      where organization_id = $1 and run_id = $2 and athlete_id = any($3::text[]) and removed_at is null
      order by athlete_id
        for update`,
    [organizationId, run.run_id, live],
  );
  const marked = new Set(marks.map((m) => m.athlete_id));
  for (const member of members) {
    if (!marked.has(member.athlete_id)) {
      notSaved.push({ athlete_id: member.athlete_id, reason: 'not_marked_present' });
      continue;
    }
    const p22 = await p22For(client, organizationId, member, entryDay);
    if (p22.refusal) {
      notSaved.push(p22.refusal);
      continue;
    }
    saved.push(member);
    if (p22.note) notes.push(p22.note);
  }

  let answer: ContactLevelsAnswer = { contact_levels: { state: 'saved', saved, not_saved: notSaved }, medical_restriction_notes: notes };
  await client.query('SAVEPOINT session_run_contact_levels');
  try {
    if (session !== null) {
      await client.query(
        `update pilot.session_script_runs set contact_level_reached = $3
          where organization_id = $1 and run_id = $2`,
        [organizationId, run.run_id, session],
      );
    }
    if (saved.length > 0) {
      await client.query(
        `update pilot.session_run_athletes as m set contact_level = v.contact_level
           from unnest($3::text[], $4::text[]) as v(athlete_id, contact_level)
          where m.organization_id = $1 and m.run_id = $2 and m.athlete_id = v.athlete_id and m.removed_at is null`,
        [organizationId, run.run_id, saved.map((m) => m.athlete_id), saved.map((m) => m.contact_level)],
      );
    }
    await client.query('RELEASE SAVEPOINT session_run_contact_levels');
  } catch (error) {
    if (!isNotThere(error)) throw error;
    await client.query('ROLLBACK TO SAVEPOINT session_run_contact_levels');
    answer = {
      contact_levels: {
        state: 'not_saved',
        saved: [],
        not_saved: members.map((member) => notSaved.find((row) => row.athlete_id === member.athlete_id)
          ?? { athlete_id: member.athlete_id, reason: 'not_available' as const }),
      },
      medical_restriction_notes: [],
    };
  }

  // The marks' history lives in audit events (header). One record of this save, which a resend of
  // the finish's key answers from (storedContactLevels): what was written, and each member not saved
  // by reason code only. Never P22's words, dates or note; the athletes nested, so it is not read as
  // activity on an athlete's own session.
  const { state, saved: written, not_saved: refused } = answer.contact_levels;
  await writePilotAuditEvent(
    {
      event_type: 'update',
      actor_account_id: actor.accountId,
      actor_role: role,
      organization_id: organizationId,
      entity_type: 'session_script_run',
      entity_id: run.run_id,
      details: {
        run_id: run.run_id,
        action: 'contact_levels',
        state,
        contact_level_reached: state === 'saved' ? session : null,
        saved: written,
        not_saved: refused.map(({ athlete_id, reason }) => ({ athlete_id, reason })),
      },
      shadow_mirror: false,
    },
    client,
  );
  return answer;
}

// THE FINISH ANSWER AFTER A RELOAD (lane FLOOR-1, 27D-F5; Q2 A on #2644). The class screen showed what
// End session answered only from the page's memory, so a reload or a return lost the members held back
// and P22's words. This reads it back from what is stored, as a resend of the finish's key does
// (storedContactLevels), for the caller's OWN most recent run only, and only when that run is settled:
// once a newer session has started, the answer is gone, as it goes from the screen at the next start.
// ONLY WHAT WAS STORED: the record keeps each member's level and, for one not saved, the reason code;
// never P22's words or notes, which a resend reads again "as P22 says them now". Read again here, a
// restriction recorded after the finish would show words the coach never saw then. So this answer
// carries the stored reasons alone (a member P22 held back is still named as not saved) and no P22
// note: never anything the finish did not say.
// Who reads: the coach who delivered the run, while staff here now (the gym list's own test); nobody
// else, whatever their role. Writes nothing.

export interface LatestFinishAnswer {
  run_id: string;
  run_state: 'completed' | 'abandoned';
  started_at: string | null;
  ended_at: string | null;
  answer: ContactLevelsAnswer;
}

export async function latestFinishAnswer(actor: ActorIdentity): Promise<LatestFinishAnswer | null> {
  if (!(await staffNoteRoleInOrganization(actor))) return null;
  return withTransaction(async (client) => {
    const { rows } = await client.query<SessionScriptRunRow>(
      `select run_id, run_state, started_at, ended_at
         from pilot.session_script_runs
        where organization_id = $1 and delivered_by_account_id = $2
        order by created_at desc, run_id desc
        limit 1`,
      [actor.organizationId, actor.accountId],
    );
    const run = rows[0];
    if (!run || (run.run_state !== 'completed' && run.run_state !== 'abandoned')) return null;
    // No record: the finish sent no level (or the session was closed for being idle). Nothing to show.
    const { rows: recorded } = await client.query(
      `select 1 from pilot.audit_events
        where organization_id = $1 and entity_type = 'session_script_run' and entity_id = $2
          and details->>'action' = 'contact_levels'
        limit 1`,
      [actor.organizationId, run.run_id],
    );
    if (recorded.length === 0) return null;
    return {
      run_id: run.run_id,
      run_state: run.run_state,
      started_at: run.started_at,
      ended_at: run.ended_at,
      answer: onlyWhatWasStored(await storedContactLevels(client, actor, run, [])),
    };
  });
}

/** The stored levels and reasons, without P22's words or notes as read again now (latestFinishAnswer). */
const onlyWhatWasStored = (answer: ContactLevelsAnswer): ContactLevelsAnswer => ({
  contact_levels: {
    ...answer.contact_levels,
    not_saved: answer.contact_levels.not_saved.map(({ athlete_id, reason }) => ({ athlete_id, reason })),
  },
  medical_restriction_notes: [],
});

/**
 * A resend of a finish whose key already landed: what that finish saved, writing nothing. It answers
 * from saveContactLevels' record of the save, in the same transaction as the finish, and the levels
 * as stored; only P22's words and notes are read again, as P22 says them now. No record means the save
 * never ran: the actor was no longer staff here.
 */
async function storedContactLevels(
  client: PoolClient,
  actor: ActorIdentity,
  run: SessionScriptRunRow,
  members: readonly MemberContactLevel[],
): Promise<ContactLevelsAnswer> {
  const { organizationId } = actor;
  const { rows: records } = await client.query<{ details: { state: ContactLevelsAnswer['contact_levels']['state']; saved: MemberContactLevel[]; not_saved: NotSavedRow[] } }>(
    `select details from pilot.audit_events
      where organization_id = $1 and entity_type = 'session_script_run' and entity_id = $2
        and details->>'action' = 'contact_levels'
      order by audit_id
      limit 1`,
    [organizationId, run.run_id],
  );
  const record = records[0]?.details;
  if (!record) return notPermitted(members);
  const answer: ContactLevelsAnswer = {
    contact_levels: { state: record.state, saved: [], not_saved: [] },
    medical_restriction_notes: [],
  };
  // Deletion scope B (deletedAthletes.ts): a member deleted since the save is left out of the answer,
  // their stored level and P22's words with them, as every reader of a row tied to them leaves it out.
  // P22's own reads do not check it, so it is checked here, before P22 is asked.
  const { rows: gone } = await client.query<{ athlete_id: string }>(
    `select athlete_id from pilot.athletes
      where organization_id = $1 and athlete_id = any($2::text[]) and deleted_at is not null`,
    [organizationId, [...record.saved, ...record.not_saved].map((m) => m.athlete_id)],
  );
  const deleted = new Set(gone.map((row) => row.athlete_id));
  const entryDay = sessionDay(run);
  const saved = record.saved.filter((m) => !deleted.has(m.athlete_id));
  if (saved.length > 0) {
    const { rows } = await client.query<MemberContactLevel>(
      `select athlete_id, contact_level from pilot.session_run_athletes
        where organization_id = $1 and run_id = $2 and athlete_id = any($3::text[]) and contact_level is not null
        order by athlete_id`,
      [organizationId, run.run_id, saved.map((m) => m.athlete_id)],
    );
    for (const row of rows) {
      answer.contact_levels.saved.push(row);
      const note = await medicalRestrictionNote({ organizationId, athleteId: row.athlete_id, entryDay, client });
      if (note) answer.medical_restriction_notes.push({ athlete_id: row.athlete_id, ...note });
    }
  }
  for (const { athlete_id, reason } of record.not_saved) {
    if (deleted.has(athlete_id)) continue;
    if (reason !== MEDICAL_RESTRICTION_REFUSAL_CODE) {
      answer.contact_levels.not_saved.push({ athlete_id, reason });
      continue;
    }
    const note = await medicalRestrictionNote({ organizationId, athleteId: athlete_id, entryDay, client });
    answer.contact_levels.not_saved.push(note ? { athlete_id, reason, message: medicalRestrictionRefusal(note).message } : { athlete_id, reason });
  }
  return answer;
}
