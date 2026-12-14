import type { PoolClient } from 'pg';

import { type PilotAuditEvent, writePilotAuditEvent } from './audit';
import { query, queryOne, withTransaction } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError, ValidationError } from './errors';
import { listMembershipFlagsForAthlete, type MembershipFlag } from './programMemberships';
import { storedStaffNameSql } from './staffDisplayNameRead';
import { findRegistrationBlockingHold } from './trainingHolds';
import { parseInstantAsGymTime } from '@/src/lib/gymTime';
import { coachDisplayNameFor } from '@/src/shared/coachDisplayName';

import { classCancelRefusal, coverTakenAtMs, type CancelActor, type CancelRefusal } from './schedulerCancelRule';
import { SESSION_MAX_MINUTES } from './sessionLength';

export type SchedulerRole = 'athlete' | 'parent' | 'coach' | 'organization_admin' | 'admin';

export interface SchedulerClass {
  class_id: string;
  title: string;
  start_at: string;
  end_at: string;
  location: string;
  capacity: number;
  scheduled_by_account_id: string;
  coach_account_id: string;
  covering_coach_account_id?: string;
  status: 'open' | 'full' | 'cancelled';
  created_at: string;
  updated_at: string;
  // The session plan this class runs (lane W4-5 SP-3); null = none. Only
  // createSchedulerClasses writes it; neither listSchedulerStore nor
  // getSchedulerClassById selects it (listSchedulerStore selects the id of the
  // plan's NEWEST version instead, as plan_script_id below).
  script_id?: string | null;
  // The NAME of that plan (newest version of its lineage, as the coach's class
  // screen reads it), or null for none. Read only by listSchedulerStore, which
  // feeds one route; a family reader never gets it (familyClass is an
  // allowlist) -- LISTWORDS-1 D12, an AI decision under Jason's 2026-12-11 words.
  plan_name?: string | null;
  // The id of that same newest version (BOARDCLASS-1 PR b), from the same row as
  // plan_name, so the coach board can read the plan's steps for the next class.
  // Read only by listSchedulerStore; staff only, like plan_name (familyClass is
  // an allowlist, so no family reader gets it).
  plan_script_id?: string | null;
  // The coaching request whose approval booked this class as a private session
  // (SCHED-1 22B-F1, Overwatch Q3 = A on #2597), or null for an ordinary class.
  // Only approveCoachingRequestWithSession writes it. A marked class takes no
  // register_class and no cover_class, reaches a family only for its own
  // athlete, and is left off the signed-out public wall.
  coaching_request_id?: string | null;
}

export interface SchedulerRegistration {
  registration_id: string;
  class_id: string;
  athlete_id: string;
  requested_by_role: SchedulerRole;
  requested_by_account_id: string;
  parent_reviewed: boolean;
  parent_reviewed_at?: string;
  parent_reviewer_account_id?: string;
  status: 'registered' | 'waitlisted' | 'cancelled';
  created_at: string;
  updated_at: string;
}

export interface SchedulerCoachingRequest {
  request_id: string;
  athlete_id: string;
  requested_by_role: SchedulerRole;
  requested_by_account_id: string;
  preferred_at: string;
  goals: string;
  // 'withdrawn': the family closed it (parent walk 2026-10-19 item 9).
  status: 'pending' | 'approved' | 'declined' | 'withdrawn';
  assigned_coach_account_id?: string;
  created_at: string;
  updated_at: string;
}

export interface SchedulerAttendance {
  attendance_id: string;
  class_id: string;
  athlete_id: string;
  status: 'present' | 'absent' | 'excused';
  // 'walk_in': a coach or admin running the class marked present an athlete
  // of the gym who was not registered to it (OD-2026-10-07-008 question
  // card 1 item 4). Admitted by the attendance-walk-in-method migration; the
  // other four are the base schema's.
  method: 'self' | 'parent' | 'coach_override' | 'admin_override' | 'walk_in';
  checked_in_by_role: SchedulerRole;
  checked_in_by_account_id: string;
  note: string;
  checked_in_at: string;
  updated_at: string;
}

export interface SchedulerStore {
  classes: SchedulerClass[];
  registrations: SchedulerRegistration[];
  coaching_requests: SchedulerCoachingRequest[];
  attendance: SchedulerAttendance[];
}

/* WHAT ONE SCHEDULE READ COVERS (SCHEDWIN-1). A screen may ask for less than
   the gym's whole history; it never gets more, and who sees what is decided
   afterwards, on what was read (the route's filterStateForActor and its field
   projection), exactly as for a whole read.
   - all: every row of the organization, as before. A request that names no
     limit gets this, so no screen changes by accident.
   - from: classes that end after `fromInstant` (the start of a gym day), so a
     class that began before it and has not ended stays in; every
     registration and attendance mark of those classes, so the seat count is
     the whole one; and every coaching request, as before (Overwatch Q2 = B on
     #2770: an approved request can have no class, and requests are few).
   - class: one class, its registrations, its marks, and the coaching request
     it was booked from. An id that is not this organization's reads as no
     class. */
export type SchedulerReadScope =
  | { kind: 'all' }
  | { kind: 'from'; fromInstant: string }
  | { kind: 'class'; classId: string };

/* The asking, read from the query string. No `from` and no `class_id` is the
   whole read. Anything else that is not exactly one well-formed value is a
   ValidationError (a 400 that says what is wrong), never read as everything. */
export function parseSchedulerReadScope(params: URLSearchParams): SchedulerReadScope {
  const from = params.getAll('from');
  const classIds = params.getAll('class_id');
  if (from.length > 0 && classIds.length > 0) {
    throw new ValidationError('Ask for from or class_id, not both');
  }
  if (from.length > 0) {
    const day = from.length === 1 ? from[0] : '';
    // Years before 1900 are refused: Date.UTC reads a two-digit year as 19xx,
    // so the gym-clock solve gives a wrong instant there (review on #2770).
    const fromInstant = /^(19|[2-9]\d)\d{2}-\d{2}-\d{2}$/.test(day) ? parseInstantAsGymTime(`${day}T00:00:00`) : null;
    if (from.length !== 1 || !fromInstant) {
      throw new ValidationError('from must be one gym day written YYYY-MM-DD');
    }
    return { kind: 'from', fromInstant: fromInstant.toISOString() };
  }
  if (classIds.length > 0) {
    const classId = classIds.length === 1 ? classIds[0].trim() : '';
    if (!classId) {
      throw new ValidationError('class_id must be one class id');
    }
    return { kind: 'class', classId };
  }
  return { kind: 'all' };
}

export async function listSchedulerStore(
  organizationId: string,
  scope: SchedulerReadScope = { kind: 'all' },
): Promise<SchedulerStore> {
  /* The narrowing is SQL, so rows outside the scope are never read. $2 is the
     scope's one value; a whole read passes no $2 and runs the same SQL as
     before. Registrations and marks follow the classes read, in the same
     organization. */
  const params: unknown[] = scope.kind === 'all' ? [organizationId] : [organizationId, scope.kind === 'from' ? scope.fromInstant : scope.classId];
  const classScope = scope.kind === 'from'
    ? 'and c.end_at > $2::timestamptz'
    : scope.kind === 'class' ? 'and c.class_id = $2' : '';
  const classIdsInScope = scope.kind === 'from'
    ? 'select k.class_id from pilot.scheduler_classes k where k.organization_id = $1 and k.end_at > $2::timestamptz'
    : 'select k.class_id from pilot.scheduler_classes k where k.organization_id = $1 and k.class_id = $2';
  const rowScope = scope.kind === 'all' ? '' : `and class_id in (${classIdsInScope})`;
  const requestScope = scope.kind === 'class'
    ? `and request_id in (
         select k.coaching_request_id from pilot.scheduler_classes k
          where k.organization_id = $1 and k.class_id = $2 and k.coaching_request_id is not null
       )`
    : '';
  const [classes, registrations, coachingRequests, attendance] = await Promise.all([
    query<SchedulerClass>(
      `select c.class_id, c.title, c.start_at::text, c.end_at::text, c.location, c.capacity,
              c.scheduled_by_account_id, c.coach_account_id, c.covering_coach_account_id,
              c.status, c.created_at::text, c.updated_at::text, c.coaching_request_id,
              head.name as plan_name, head.script_id as plan_script_id
       from pilot.scheduler_classes c
       left join lateral (
         select s.name, s.script_id
           from pilot.session_scripts linked
           join pilot.session_scripts s
             on s.organization_id = linked.organization_id and s.lineage_id = linked.lineage_id
          where linked.organization_id = c.organization_id and linked.script_id = c.script_id
          order by s.version desc
          limit 1
       ) head on true
       where c.organization_id = $1
         ${classScope}
       order by c.start_at asc, c.created_at desc`,
      params,
    ),
    // Scope B: a deleted athlete's registrations, coaching requests and
    // attendance are marked deleted with them, for every role this store
    // feeds -- including the admin, who is handed the whole store, and the
    // registered_count every role sees.
    query<SchedulerRegistration>(
      `select registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id,
              parent_reviewed, parent_reviewed_at::text, parent_reviewer_account_id,
              status, created_at::text, updated_at::text
       from pilot.scheduler_registrations
       where organization_id = $1
         and ${athleteNotDeletedSql('pilot.scheduler_registrations')}
         ${rowScope}
       order by created_at desc`,
      params,
    ),
    query<SchedulerCoachingRequest>(
      `select request_id, athlete_id, requested_by_role, requested_by_account_id,
              preferred_at::text, goals, status, assigned_coach_account_id,
              created_at::text, updated_at::text
       from pilot.scheduler_coaching_requests
       where organization_id = $1
         and ${athleteNotDeletedSql('pilot.scheduler_coaching_requests')}
         ${requestScope}
       order by created_at desc`,
      scope.kind === 'class' ? params : [organizationId],
    ),
    query<SchedulerAttendance>(
      `select attendance_id, class_id, athlete_id, status, method,
              checked_in_by_role, checked_in_by_account_id, note,
              checked_in_at::text, updated_at::text
       from pilot.scheduler_attendance
       where organization_id = $1
         and ${athleteNotDeletedSql('pilot.scheduler_attendance')}
         ${rowScope}
       order by checked_in_at desc`,
      params,
    ),
  ]);

  return {
    classes,
    registrations,
    coaching_requests: coachingRequests,
    attendance,
  };
}

export async function getSchedulerClassById(organizationId: string, classId: string): Promise<SchedulerClass | null> {
  return queryOne<SchedulerClass>(
    `select class_id, title, start_at::text, end_at::text, location, capacity,
            scheduled_by_account_id, coach_account_id, covering_coach_account_id,
            status, created_at::text, updated_at::text, coaching_request_id
     from pilot.scheduler_classes
     where organization_id = $1 and class_id = $2`,
    [organizationId, classId],
  );
}

/*
 * One class, or a repeat-weekly run of them (lane LW), in ONE transaction: all
 * of them or none. Each row is an ordinary class with its own id, so editing or
 * cancelling one never touches the others; nothing records that they were made
 * together.
 *
 * Retry-safe without a key table: the route derives each class_id from the
 * request key (same caller, same key, same week -> same id), so a repeated
 * submit inserts nothing ("on conflict do nothing") and is answered
 * 'already_created' -- when every class it names is already there exactly as
 * asked. A key that already made DIFFERENT classes (or only some of these) is
 * refused, and the transaction takes back anything this call inserted. Two
 * submits racing on one key: the second waits on the first's rows, then finds
 * them.
 *
 * THE PLAN (lane W4-5, SP-3). Every class of one create names the same session
 * plan, or none (the route puts one script_id on every record). A plan named
 * must be one of this gym's, checked here so the caller is told in words
 * (CLASS_PLAN_NOT_FOUND, 400); the foreign key pilot_scheduler_classes_script_fk
 * (infra/azure/pilot_slice_postgres_scheduler_class_plan_migration.sql) is the
 * backstop. A plan whose newest version is retired is refused
 * (CLASS_PLAN_RETIRED, 400; App Overwatch on #2238). The plan is part of
 * "exactly as asked": the same key with another plan, or with none, is
 * CLASS_REQUEST_KEY_REUSED. The plan is checked only for a request that has
 * made nothing yet: a repeat of one that already made its classes is answered
 * as a repeat, even if its plan was retired or removed since (reviewer M on
 * #2240).
 */
export type CreateClassesOutcome = 'created' | 'already_created';

/** The words App Overwatch approved for a retired plan (#2238, 7211257563). */
export const CLASS_PLAN_RETIRED =
  'This plan is retired. Bring it back on Session Plans to schedule a class with it.';

export const CLASS_REQUEST_KEY_REUSED =
  'Your earlier tap already scheduled classes under this request, so nothing was added this time. Check the schedule before scheduling again.';

export async function createSchedulerClasses(
  organizationId: string,
  items: readonly SchedulerClass[],
): Promise<CreateClassesOutcome> {
  const column = <K extends keyof SchedulerClass>(key: K) => items.map((item) => item[key] ?? null);
  const params = [
    organizationId,
    column('class_id'), column('title'), column('start_at'), column('end_at'), column('location'),
    column('capacity'), column('scheduled_by_account_id'), column('coach_account_id'),
    column('covering_coach_account_id'), column('status'), column('created_at'), column('updated_at'),
    column('script_id'),
  ];
  const scriptId = items[0]?.script_id ?? null;
  if (items.some((item) => (item.script_id ?? null) !== scriptId)) {
    // The route never builds this; a caller that does is wrong, not the user.
    throw new Error('createSchedulerClasses: every class of one create must name the same plan');
  }
  return withTransaction(async (client) => {
    // A REPEAT IS ANSWERED BEFORE THE PLAN IS CHECKED (reviewer M on #2240). The ids come from the
    // request key (route.ts classIdFor), so a class already here means this key already made
    // something, and the comparison at the end answers it, plan included. Checking the plan first
    // would refuse the repeat of a create whose answer was lost if its plan was retired in
    // between; the page would then drop its key, and its next press would make the classes twice.
    // Not locked: a create on the same key still in flight is waited for by the insert's conflict.
    const made = await client.query<{ count: string }>(
      `select count(*)::text as count
         from pilot.scheduler_classes
        where organization_id = $1 and class_id = any($2::text[])`,
      [organizationId, column('class_id')],
    );
    const isNew = Number(made.rows[0]?.count ?? 0) === 0;
    if (isNew && scriptId !== null) {
      // FOR KEY SHARE is the lock the foreign key's own check takes
      // (contentImport/apply.ts:88), held to commit. A DELETE takes FOR UPDATE,
      // which conflicts with it (PostgreSQL docs, "Row-Level Locks"), so the
      // plan row cannot go between this read and the insert below.
      const plan = await client.query<{ lineage_id: string }>(
        `select lineage_id from pilot.session_scripts where organization_id = $1 and script_id = $2 for key share`,
        [organizationId, scriptId],
      );
      if (plan.rows.length === 0) {
        throw new ValidationError('script_id must name a session plan of this gym', 'CLASS_PLAN_NOT_FOUND');
      }
      // A RETIRED PLAN IS NOT SCHEDULED (App Overwatch on #2238, 7211257563: "A, refuse it"; "a
      // retired script is one the gym has decided not to run", sessionScripts.ts:138-139). Asked of
      // the newest version of the plan's lineage, the one a retire writes (setSessionScriptRetired
      // writes the current version, sessionScriptAuthoring.ts), in a statement of its own after the
      // lock above. A retire holds that row FOR UPDATE (lockCurrentScript), which this FOR KEY SHARE
      // waits for, so a retire in progress is seen once it commits. Bringing the plan back on
      // Session Plans undoes it; a class already scheduled keeps its link if its plan is retired
      // later.
      const newest = await client.query<{ authoring_state: string }>(
        `select authoring_state from pilot.session_scripts
          where organization_id = $1 and lineage_id = $2
          order by version desc
          limit 1
            for key share`,
        [organizationId, plan.rows[0].lineage_id],
      );
      if (newest.rows[0]?.authoring_state === 'retired') {
        throw new ValidationError(CLASS_PLAN_RETIRED, 'CLASS_PLAN_RETIRED');
      }
    }
    const inserted = isNew ? await client.query<{ class_id: string }>(
      `insert into pilot.scheduler_classes (
         organization_id, class_id, title, start_at, end_at, location, capacity,
         scheduled_by_account_id, coach_account_id, covering_coach_account_id,
         status, created_at, updated_at, script_id
       )
       select $1::text, r.*
         from unnest($2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[], $6::text[],
                     $7::integer[], $8::text[], $9::text[], $10::text[], $11::text[],
                     $12::timestamptz[], $13::timestamptz[], $14::text[])
           as r(class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id,
                coach_account_id, covering_coach_account_id, status, created_at, updated_at, script_id)
       on conflict (organization_id, class_id) do nothing
       returning class_id`,
      params,
    ) : { rows: [] };
    if (inserted.rows.length === items.length) return 'created';
    if (inserted.rows.length === 0) {
      // The same request again only if every class is there as asked, its plan
      // included; status and cover are not compared (a class cancelled since is
      // still the one made).
      const same = await client.query<{ count: string }>(
        `select count(*)::text as count
           from pilot.scheduler_classes c
           join unnest($2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[], $6::text[],
                       $7::integer[], $8::text[], $9::text[])
             as r(class_id, title, start_at, end_at, location, capacity, coach_account_id, script_id)
             on c.class_id = r.class_id
          where c.organization_id = $1 and c.title = r.title and c.start_at = r.start_at
            and c.end_at = r.end_at and c.location = r.location and c.capacity = r.capacity
            and c.coach_account_id = r.coach_account_id
            and c.script_id is not distinct from r.script_id`,
        [...params.slice(0, 7), column('coach_account_id'), column('script_id')],
      );
      if (Number(same.rows[0]?.count ?? 0) === items.length) return 'already_created';
    }
    throw new ConflictError(CLASS_REQUEST_KEY_REUSED, 'CLASS_REQUEST_KEY_REUSED');
  });
}

/**
 * Names the class's cover coach, and writes its cover_class audit row in the
 * same transaction (#1595). The cancel rule reads that row for how long the
 * cover has been held, so a cover must not land without it: if the audit
 * insert fails, the cover is rolled back.
 */
export async function setSchedulerClassCover(
  organizationId: string,
  classId: string,
  coachAccountId: string,
  updatedAt: string,
  audit: PilotAuditEvent,
): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `update pilot.scheduler_classes
       set covering_coach_account_id = $3,
           updated_at = $4
       where organization_id = $1 and class_id = $2`,
      [organizationId, classId, coachAccountId, updatedAt],
    );
    await writePilotAuditEvent(audit, client);
  });
}

/**
 * Soft-cancels a class (#1536): the status reads 'cancelled' and nothing else
 * changes. Its registrations, attendance and history stay exactly as they
 * were. Returns false when the class was already cancelled, has started
 * (#1595, checked in the same statement on the database's clock so a cancel
 * racing the start cannot land), or is not this gym's.
 *
 * `onlyIfCoveredBy`: for a caller allowed only as the class's cover coach,
 * the update also requires that they still cover it, so a cover handed to
 * someone else between the check and the write cannot cancel (#1595).
 *
 * `evenIfStarted`: the office's cancel, which the start does not stop (Jason,
 * 2026-10-22: "then classes need to be able to be canceled"). Coaches never
 * pass it.
 */
export async function cancelSchedulerClass(
  organizationId: string,
  classId: string,
  updatedAt: string,
  onlyIfCoveredBy?: string,
  evenIfStarted = false,
): Promise<boolean> {
  const rows = await query<{ class_id: string }>(
    `update pilot.scheduler_classes
     set status = 'cancelled',
         updated_at = $3
     where organization_id = $1 and class_id = $2 and status <> 'cancelled'
       and ($5::boolean or start_at > now())
       and ($4::text is null or covering_coach_account_id = $4::text)
     returning class_id`,
    [organizationId, classId, updatedAt, onlyIfCoveredBy ?? null, evenIfStarted],
  );
  return rows.length > 0;
}

/**
 * Undoes a cancel (lane LRC; Jason, 2026-10-22: "go with your recommendation
 * build restore class"): a cancelled class reads 'open' again, or 'full' when
 * its seats are taken -- the rule registerForClassTransactionally sets 'full'
 * by (registered, not-deleted rows against capacity). Nothing else changes, as
 * with the cancel: its registrations, attendance and cover are as they were,
 * and every reader that skips a cancelled class counts it again.
 *
 * Returns the status it now has, or null when it was not cancelled (a second
 * restore, or a restore racing one, changes nothing) or is not this gym's. The
 * status check is in the update itself, under the row lock a cancel and a
 * registration also take.
 */
export async function restoreSchedulerClass(
  organizationId: string,
  classId: string,
  updatedAt: string,
): Promise<'open' | 'full' | null> {
  const rows = await query<{ status: 'open' | 'full' }>(
    `update pilot.scheduler_classes c
     set status = case
           when (select count(*)
                   from pilot.scheduler_registrations r
                  where r.organization_id = c.organization_id and r.class_id = c.class_id
                    and r.status = 'registered'
                    and ${athleteNotDeletedSql('r')}) >= c.capacity
           then 'full' else 'open' end,
         updated_at = $3
     where c.organization_id = $1 and c.class_id = $2 and c.status = 'cancelled'
     returning c.status`,
    [organizationId, classId, updatedAt],
  );
  return rows[0]?.status ?? null;
}

/**
 * The newest cover_class audit row for each class (#1595): who it named as
 * cover and when. schedulerCancelRule reads it to tell how long the current
 * cover has been held. setSchedulerClassCover writes the row with the cover;
 * a cover from before that (audit then best-effort) may have none, and the
 * rule then falls back to the class's updated_at.
 */
export async function listLatestClassCoverAudits(
  organizationId: string,
  classIds: readonly string[],
): Promise<Map<string, { covering_coach_account_id: string | null; created_at: string }>> {
  const latest = new Map<string, { covering_coach_account_id: string | null; created_at: string }>();
  if (classIds.length === 0) return latest;
  const rows = await query<{ class_id: string; covering_coach_account_id: string | null; created_at: string }>(
    `select distinct on (entity_id)
            entity_id as class_id,
            details->>'covering_coach_account_id' as covering_coach_account_id,
            created_at::text as created_at
     from pilot.audit_events
     where organization_id = $1
       and entity_type = 'scheduler_class'
       and entity_id = any($2::text[])
       and details->>'action' = 'cover_class'
     order by entity_id, created_at desc, audit_id desc`,
    [organizationId, [...classIds]],
  );
  for (const row of rows) {
    latest.set(row.class_id, { covering_coach_account_id: row.covering_coach_account_id, created_at: row.created_at });
  }
  return latest;
}

export async function getSchedulerRegistrationById(
  organizationId: string,
  registrationId: string,
): Promise<SchedulerRegistration | null> {
  return queryOne<SchedulerRegistration>(
    `select registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id,
            parent_reviewed, parent_reviewed_at::text, parent_reviewer_account_id,
            status, created_at::text, updated_at::text
     from pilot.scheduler_registrations
     where organization_id = $1 and registration_id = $2
       -- A deleted athlete's registration is not found, as it is in every
       -- list above: parent_review_registration loaded it by id with no mark,
       -- so an admin could still mark it reviewed (OD-2026-09-29-002 item 10).
       and ${athleteNotDeletedSql('pilot.scheduler_registrations')}`,
    [organizationId, registrationId],
  );
}

export type RegisterForClassOutcome =
  | { outcome: 'class_not_found' }
  | { outcome: 'class_cancelled' }
  | { outcome: 'class_ended' }
  | { outcome: 'private_session'; sessionAthleteId: string | null }
  | { outcome: 'already_registered' }
  | { outcome: 'training_hold'; holdId: string; athleteExplanation: string; liftConditionText: string }
  | { outcome: 'registered' | 'waitlisted'; registrationId: string; membershipFlags: MembershipFlag[] };

// Registration must not be a check-then-insert sequence: an unlocked
// lookup/count/insert races under concurrent requests, letting two
// simultaneous registrations for the same athlete/class both pass the "not
// already registered" check, and letting registrations near a capacity limit
// all read the same pre-insert count and all be marked 'registered' instead
// of waitlisting the ones over capacity. Locking the class row with `for
// update` first serializes every concurrent attempt against that class --
// regardless of which athlete -- so both races close. A partial unique index on
// (organization_id, class_id, athlete_id) where status <> 'cancelled' backs
// this up at the database level independent of this function.
export async function registerForClassTransactionally(
  organizationId: string,
  classId: string,
  athleteId: string,
  registration: Omit<SchedulerRegistration, 'status'>,
): Promise<RegisterForClassOutcome> {
  return withTransaction(async (client) => {
    // `ended` on the database's clock, read under the lock, as cancelSchedulerClass
    // reads the start (SCHED-1, 20A-F2).
    const classResult = await client.query<{
      capacity: number; status: string; ended: boolean; coaching_request_id: string | null; session_athlete_id: string | null;
    }>(
      `select capacity, status, end_at <= now() as ended, coaching_request_id,
              (select request.athlete_id from pilot.scheduler_coaching_requests request
                where request.organization_id = c.organization_id
                  and request.request_id = c.coaching_request_id) as session_athlete_id
       from pilot.scheduler_classes c
       where c.organization_id = $1 and c.class_id = $2
       for update of c`,
      [organizationId, classId],
    );
    const classRow = classResult.rows[0];
    if (!classRow) {
      return { outcome: 'class_not_found' };
    }
    // Read under the same row lock cancelSchedulerClass takes, so a
    // registration racing a cancel either lands first or is refused (#1536).
    if (classRow.status === 'cancelled') {
      return { outcome: 'class_cancelled' };
    }
    // A private session booked by approving a coaching request takes no other
    // booking (SCHED-1 22B-F1, Overwatch Q3 = A): its one registration was made
    // by the approval. Nobody can be waitlisted on it, so a cancel promotes nobody.
    // sessionAthleteId lets the route answer a family that cannot read the
    // session as it answers an unknown class.
    if (classRow.coaching_request_id) {
      return { outcome: 'private_session', sessionAthleteId: classRow.session_athlete_id };
    }

    // #82 STOP: an active 'all_training' hold refuses the registration
    // before the duplicate/capacity checks, so a held athlete hears the
    // hold's own explanation consistently rather than a mix of conflict
    // messages. Checked inside this transaction (same client), and a
    // missing table (pre-migration window) degrades to the pre-#82
    // behavior via the 42P01 guard in findRegistrationBlockingHold.
    const blockingHold = await findRegistrationBlockingHold(organizationId, athleteId, client);
    if (blockingHold) {
      return {
        outcome: 'training_hold',
        holdId: blockingHold.hold_id,
        athleteExplanation: blockingHold.athlete_explanation,
        liftConditionText: blockingHold.lift_condition_text,
      };
    }

    // A class that has ended takes no registration (SCHED-1, 20A-F2). After the
    // hold check, so a held athlete's attempt is recorded exactly as before; a
    // class still running can be registered for, as before.
    if (classRow.ended) {
      return { outcome: 'class_ended' };
    }

    const existing = await client.query<{ registration_id: string }>(
      `select registration_id
       from pilot.scheduler_registrations
       where organization_id = $1 and class_id = $2 and athlete_id = $3 and status <> 'cancelled'
       limit 1`,
      [organizationId, classId, athleteId],
    );
    if (existing.rows.length > 0) {
      return { outcome: 'already_registered' };
    }

    const countResult = await client.query<{ count: string }>(
      `select count(*)::text as count
       from pilot.scheduler_registrations
       where organization_id = $1 and class_id = $2 and status = 'registered'
         -- A deleted athlete holds no seat: the count the page shows skips
         -- them, and this one has to agree with it (scope B).
         and ${athleteNotDeletedSql('pilot.scheduler_registrations')}`,
      [organizationId, classId],
    );
    const registeredCount = Number.parseInt(countResult.rows[0]?.count ?? '0', 10);
    const status: SchedulerRegistration['status'] = registeredCount >= classRow.capacity ? 'waitlisted' : 'registered';

    await client.query(
      `insert into pilot.scheduler_registrations (
         organization_id, registration_id, class_id, athlete_id,
         requested_by_role, requested_by_account_id,
         parent_reviewed, parent_reviewed_at, parent_reviewer_account_id,
         status, created_at, updated_at
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        organizationId,
        registration.registration_id,
        classId,
        athleteId,
        registration.requested_by_role,
        registration.requested_by_account_id,
        registration.parent_reviewed,
        registration.parent_reviewed_at ?? null,
        registration.parent_reviewer_account_id ?? null,
        status,
        registration.created_at,
        registration.updated_at,
      ],
    );

    if (status === 'registered' && registeredCount + 1 >= classRow.capacity && classRow.status !== 'full') {
      await client.query(
        `update pilot.scheduler_classes set status = 'full', updated_at = $3 where organization_id = $1 and class_id = $2`,
        [organizationId, classId, registration.updated_at],
      );
    }

    // Non-blocking membership flag (capability-network audit finding): a
    // lapsed/ended program membership never refuses the registration --
    // only a training hold does that (#82 STOP above). It rides along on a
    // successful registration so a coach/admin sees it and can follow up
    // with the family; the owner's product-policy call on whether it
    // should ever hard-block is deliberately still open.
    const membershipFlags = await listMembershipFlagsForAthlete(organizationId, athleteId, client);

    return { outcome: status, registrationId: registration.registration_id, membershipFlags };
  });
}

export async function markSchedulerRegistrationReviewed(
  organizationId: string,
  registrationId: string,
  reviewerAccountId: string,
  reviewedAt: string,
): Promise<void> {
  await query(
    `update pilot.scheduler_registrations
     set parent_reviewed = true,
         parent_reviewed_at = $3,
         parent_reviewer_account_id = $4,
         updated_at = $3
     where organization_id = $1 and registration_id = $2`,
    [organizationId, registrationId, reviewedAt, reviewerAccountId],
  );
}

export type CancelRegistrationOutcome =
  | { outcome: 'not_found' }
  | { outcome: 'class_cancelled' }
  | { outcome: 'class_started' }
  | { outcome: 'already_cancelled' }
  | { outcome: 'already_marked' }
  | {
    outcome: 'cancelled';
    classId: string;
    athleteId: string;
    previousStatus: 'registered' | 'waitlisted';
    /** The waitlisted registration given the freed seat, if any. */
    promoted: { registrationId: string; athleteId: string } | null;
  };

/**
 * A family cancels a registration before its class starts (SCHED-1, 22A-F1).
 * Who may is the route's job. Under the class row lock register_class and
 * cancel_class take, so a cancel serializes with every registration, seat count
 * and class cancel on that class. The start is read on the database's clock, as
 * cancelSchedulerClass reads it. Nothing is deleted: the row reads 'cancelled'.
 *
 * THE FREED SEAT (Overwatch GO on SCHED-1 PR a, Q2 = A). When a 'registered'
 * seat is given up, the earliest waitlisted registration of a live athlete who
 * is under no active all-training hold (the hold register_class refuses on) is
 * promoted to 'registered'. Only status and updated_at change: its parent-review
 * fields stay exactly as they were. Then the class reads 'full' or 'open' by
 * the same count restoreSchedulerClass and register use.
 */
export async function cancelSchedulerRegistration(
  organizationId: string,
  registrationId: string,
  updatedAt: string,
): Promise<CancelRegistrationOutcome> {
  return withTransaction(async (client) => {
    // The class first, then the registration: the order register_class locks in.
    const located = await client.query<{ class_id: string }>(
      `select class_id from pilot.scheduler_registrations
        where organization_id = $1 and registration_id = $2
          and ${athleteNotDeletedSql('pilot.scheduler_registrations')}`,
      [organizationId, registrationId],
    );
    const classId = located.rows[0]?.class_id;
    if (!classId) return { outcome: 'not_found' };

    const classResult = await client.query<{ status: string; capacity: number; started: boolean }>(
      `select status, capacity, start_at <= now() as started
         from pilot.scheduler_classes
        where organization_id = $1 and class_id = $2
        for update`,
      [organizationId, classId],
    );
    const classRow = classResult.rows[0];
    if (!classRow) return { outcome: 'not_found' };
    if (classRow.status === 'cancelled') return { outcome: 'class_cancelled' };
    if (classRow.started) return { outcome: 'class_started' };

    const current = await client.query<{ status: string; athlete_id: string }>(
      `select status, athlete_id from pilot.scheduler_registrations
        where organization_id = $1 and registration_id = $2
        for update`,
      [organizationId, registrationId],
    );
    const row = current.rows[0];
    if (!row) return { outcome: 'not_found' };
    if (row.status !== 'registered' && row.status !== 'waitlisted') return { outcome: 'already_cancelled' };
    // A booking the class register already holds a mark for (the family's own
    // same-day "I'm here", or a coach's mark) is not cancelled: every mark stays
    // backed by a registration, the rule attendance_checkin keeps for family
    // marks (route.ts, "Attendance is only recordable for a registered
    // athlete"). Nothing is deleted. (SCHED-1 review of PR a.)
    const marked = await client.query(
      `select 1 from pilot.scheduler_attendance
        where organization_id = $1 and class_id = $2 and athlete_id = $3
        limit 1`,
      [organizationId, classId, row.athlete_id],
    );
    if (marked.rows.length > 0) return { outcome: 'already_marked' };
    const previousStatus = row.status;

    await client.query(
      `update pilot.scheduler_registrations
          set status = 'cancelled', updated_at = $3
        where organization_id = $1 and registration_id = $2`,
      [organizationId, registrationId, updatedAt],
    );

    let promoted: { registrationId: string; athleteId: string } | null = null;
    if (previousStatus === 'registered') {
      const countResult = await client.query<{ count: string }>(
        `select count(*)::text as count
           from pilot.scheduler_registrations
          where organization_id = $1 and class_id = $2 and status = 'registered'
            and ${athleteNotDeletedSql('pilot.scheduler_registrations')}`,
        [organizationId, classId],
      );
      const registeredCount = Number.parseInt(countResult.rows[0]?.count ?? '0', 10);
      if (registeredCount < classRow.capacity) {
        promoted = (await promoteFromWaitlist(client, organizationId, classId, 1, updatedAt))[0] ?? null;
      }

      await setClassOpenOrFull(client, organizationId, classId, classRow.capacity, updatedAt);
    }

    return { outcome: 'cancelled', classId, athleteId: row.athlete_id, previousStatus, promoted };
  });
}

/*
 * THE FREED-SEAT RULE (Overwatch GO on SCHED-1 PR a, Q2 = A), shared by a
 * cancelled registration (one seat) and a class whose capacity was raised
 * (CLASSEDIT-1 Q3 = A, as many seats as were added). The earliest waitlisted
 * registrations of live athletes under no active all-training hold move to
 * 'registered', up to `seats`; only status and updated_at change. The caller
 * holds the class row lock.
 */
async function promoteFromWaitlist(
  client: PoolClient,
  organizationId: string,
  classId: string,
  seats: number,
  updatedAt: string,
): Promise<Array<{ registrationId: string; athleteId: string }>> {
  const promoted: Array<{ registrationId: string; athleteId: string }> = [];
  if (seats <= 0) return promoted;
  const waiting = await client.query<{ registration_id: string; athlete_id: string }>(
    `select registration_id, athlete_id
       from pilot.scheduler_registrations
      where organization_id = $1 and class_id = $2 and status = 'waitlisted'
        and ${athleteNotDeletedSql('pilot.scheduler_registrations')}
      order by created_at asc, registration_id asc
      for update`,
    [organizationId, classId],
  );
  for (const candidate of waiting.rows) {
    if (promoted.length >= seats) break;
    if (await findRegistrationBlockingHold(organizationId, candidate.athlete_id, client)) continue;
    await client.query(
      `update pilot.scheduler_registrations
          set status = 'registered', updated_at = $3
        where organization_id = $1 and registration_id = $2`,
      [organizationId, candidate.registration_id, updatedAt],
    );
    promoted.push({ registrationId: candidate.registration_id, athleteId: candidate.athlete_id });
  }
  return promoted;
}

/** 'full' when the registered (live) count reaches capacity, else 'open'; written only if it differs. */
async function setClassOpenOrFull(
  client: PoolClient,
  organizationId: string,
  classId: string,
  capacity: number,
  updatedAt: string,
): Promise<void> {
  await client.query(
    `update pilot.scheduler_classes c
        set status = next.status, updated_at = $3
       from (select case
               when (select count(*)
                       from pilot.scheduler_registrations r
                      where r.organization_id = $1 and r.class_id = $2
                        and r.status = 'registered'
                        and ${athleteNotDeletedSql('r')}) >= $4::integer
               then 'full' else 'open' end as status) next
      where c.organization_id = $1 and c.class_id = $2 and c.status <> next.status`,
    [organizationId, classId, updatedAt, capacity],
  );
}

/*
 * EDITING A CLASS (CLASSEDIT-1, 12B-F11; App Overwatch's rulings in the wave 3
 * brief and its GO on #2724). Title, start, end, place, capacity and coach
 * change on this one class; its registrations, attendance, cover, linked plan
 * and any session tied to it stay. The other classes of a weekly set are rows
 * of their own and are not touched.
 *
 * One transaction under the class row lock register, cancel and
 * cancel_registration take (FOR UPDATE, class first). The decision reads the
 * row, the database clock, whether attendance was taken, whether a session is
 * tied, and the registered count after taking that lock. So a registration
 * racing a capacity cut is counted, and of two edits at once the second
 * compares its form with the first's committed values and is refused as
 * changed. A session tie locks the class first (lockSchedulerClass), so it is
 * seen too. A staff register mark does NOT take the class lock
 * (bulkUpsertSchedulerAttendance is one statement), so a mark committing in
 * the same instant as an edit can land beside it; the edit then stands, and the
 * mark and the registrations are untouched, as with cancel_class.
 */
export interface ClassEditFields {
  title: string;
  /** ISO instants. */
  start_at: string;
  end_at: string;
  location: string;
  capacity: number;
  coach_account_id: string;
}

export type ClassEditRefusal =
  | CancelRefusal
  | 'ended'
  | 'private_session_office'
  | 'coach_office_only'
  | 'changed'
  | 'private_session_fields'
  | 'attendance_taken'
  | 'session_tied'
  | 'capacity_below'
  | 'time_passed'
  | 'session_too_long';

type ClassEditField = keyof ClassEditFields;
const CLASS_EDIT_FIELDS: readonly ClassEditField[] = ['title', 'start_at', 'end_at', 'location', 'capacity', 'coach_account_id'];

function sameField(field: ClassEditField, a: ClassEditFields, b: ClassEditFields): boolean {
  if (field === 'start_at' || field === 'end_at') return Date.parse(a[field]) === Date.parse(b[field]);
  return a[field] === b[field];
}

export function changedClassFields(from: ClassEditFields, to: ClassEditFields): ClassEditField[] {
  return CLASS_EDIT_FIELDS.filter((field) => !sameField(field, from, to));
}

export interface ClassEditFacts {
  /** The class as stored now, read under the lock. */
  current: ClassEditFields;
  status: SchedulerClass['status'];
  scheduledByAccountId: string;
  coveringCoachAccountId: string | null;
  updatedAt: string;
  isPrivateSession: boolean;
  ended: boolean;
  nowMs: number;
  coverTakenMs: number;
  attendanceTaken: boolean;
  sessionTied: boolean;
  registered: number;
}

/**
 * Whether this edit is refused, and why; null when it may be written. Pure.
 * Who may: the cancel rule, reused (App Overwatch, GO on #2724, Q1): the
 * class's own coach or scheduler, its cover once the cover is an hour old, and
 * the office; after the start, the office only. A coach, cover included, never
 * changes who coaches it. A private session is the office's alone (Q2 = A:
 * start, end and place only).
 */
export function classEditRefusal(
  actor: CancelActor,
  facts: ClassEditFacts,
  opened: ClassEditFields,
  next: ClassEditFields,
): ClassEditRefusal | null {
  if (facts.status === 'cancelled') return 'cancelled';
  if (facts.ended) return 'ended';
  const who = classCancelRefusal(
    actor,
    {
      status: facts.status,
      start_at: facts.current.start_at,
      updated_at: facts.updatedAt,
      coach_account_id: facts.current.coach_account_id,
      scheduled_by_account_id: facts.scheduledByAccountId,
      covering_coach_account_id: facts.coveringCoachAccountId ?? undefined,
    },
    facts.coverTakenMs,
    facts.nowMs,
  );
  if (who) return who;
  if (facts.isPrivateSession && !actor.isOffice) return 'private_session_office';
  // 36-F5 (App Overwatch on #2738): a class that already holds every value sent is unchanged,
  // before the stale-form check, so pressing Save again after a lost reply is never told its
  // own change was "changed by someone else". Nothing is written.
  if (changedClassFields(facts.current, next).length === 0) return null;
  // A stale form first (reviewer 1): a coach whose class the office handed on
  // since the form opened is shown the new values, not told they cannot re-coach it.
  if (changedClassFields(opened, facts.current).length > 0) return 'changed';
  if (!actor.isOffice && next.coach_account_id !== facts.current.coach_account_id) return 'coach_office_only';
  const changed = changedClassFields(facts.current, next);
  if (facts.isPrivateSession && changed.some((field) => field === 'title' || field === 'capacity' || field === 'coach_account_id')) {
    return 'private_session_fields';
  }
  // 36-F4 (App Overwatch on #2738): a class moved to a time already over could never be moved
  // back (it would read ended). An edit that moves the start or end must end after now, by the
  // database clock read under the lock. An edit that leaves the times alone is judged as before.
  if ((changed.includes('start_at') || changed.includes('end_at')) && Date.parse(next.end_at) <= facts.nowMs) {
    return 'time_passed';
  }
  // PR d item 1 (App Overwatch on #2756): a start moved to a time already gone would make the
  // class read started, and its coach could no longer edit or cancel it. When the edit changes
  // the start, the new start must still be to come, by the same database clock. An edit that
  // leaves the start alone is judged as now, so a class under way can still change place or places.
  if (changed.includes('start_at') && Date.parse(next.start_at) <= facts.nowMs) return 'time_passed';
  // PR d item 3: booking refuses a private session longer than SESSION_MAX_MINUTES; so does an edit.
  if (
    facts.isPrivateSession &&
    (changed.includes('start_at') || changed.includes('end_at')) &&
    Date.parse(next.end_at) - Date.parse(next.start_at) > SESSION_MAX_MINUTES * 60_000
  ) {
    return 'session_too_long';
  }
  if (facts.attendanceTaken) return 'attendance_taken';
  if (facts.sessionTied && (changed.includes('start_at') || changed.includes('end_at'))) return 'session_tied';
  if (changed.includes('capacity') && next.capacity < facts.registered) return 'capacity_below';
  return null;
}

export type EditClassOutcome =
  | { outcome: 'not_found' }
  | { outcome: 'refused'; refusal: Exclude<ClassEditRefusal, 'changed' | 'capacity_below'> }
  | { outcome: 'refused'; refusal: 'capacity_below'; registered: number }
  | { outcome: 'refused'; refusal: 'changed'; current: ClassEditFields }
  | { outcome: 'unchanged'; status: SchedulerClass['status'] }
  | {
    outcome: 'edited';
    status: SchedulerClass['status'];
    before: Partial<ClassEditFields>;
    after: Partial<ClassEditFields>;
    movedUp: Array<{ registrationId: string; athleteId: string }>;
  };

export async function editSchedulerClass(params: {
  organizationId: string;
  classId: string;
  actor: CancelActor;
  /** The newest cover_class audit row for this class, read before the lock (coverTakenAtMs). */
  coverAudit: { covering_coach_account_id: string | null; created_at: string } | null;
  /** The values the form was opened on. */
  opened: ClassEditFields;
  next: ClassEditFields;
  updatedAt: string;
  /** Builds the one audit row, written in this transaction. */
  audit: (change: {
    before: Partial<ClassEditFields>;
    after: Partial<ClassEditFields>;
    movedUp: Array<{ registrationId: string; athleteId: string }>;
  }) => PilotAuditEvent;
}): Promise<EditClassOutcome> {
  const { organizationId, classId } = params;
  return withTransaction(async (client) => {
    const locked = await client.query<{
      title: string; start_ms: number; end_ms: number; location: string; capacity: number;
      coach_account_id: string; scheduled_by_account_id: string; covering_coach_account_id: string | null;
      status: SchedulerClass['status']; updated_at: string; coaching_request_id: string | null;
      ended: boolean; now_ms: number; updated_ms: number;
    }>(
      `select title, (extract(epoch from start_at) * 1000)::float8 as start_ms,
              (extract(epoch from end_at) * 1000)::float8 as end_ms, location, capacity,
              coach_account_id, scheduled_by_account_id, covering_coach_account_id, status,
              updated_at::text, coaching_request_id, end_at <= now() as ended,
              (extract(epoch from now()) * 1000)::float8 as now_ms,
              (extract(epoch from updated_at) * 1000)::float8 as updated_ms
         from pilot.scheduler_classes
        where organization_id = $1 and class_id = $2
        for update`,
      [organizationId, classId],
    );
    const row = locked.rows[0];
    if (!row) return { outcome: 'not_found' };
    const current: ClassEditFields = {
      title: row.title,
      start_at: new Date(Number(row.start_ms)).toISOString(),
      end_at: new Date(Number(row.end_ms)).toISOString(),
      location: row.location,
      capacity: Number(row.capacity),
      coach_account_id: row.coach_account_id,
    };
    const counts = await client.query<{ attendance_taken: boolean; session_tied: boolean; registered: string }>(
      `select exists (select 1 from pilot.scheduler_attendance a
                       where a.organization_id = $1 and a.class_id = $2) as attendance_taken,
              exists (select 1 from pilot.session_script_runs s
                       where s.organization_id = $1 and s.class_id = $2) as session_tied,
              (select count(*) from pilot.scheduler_registrations r
                where r.organization_id = $1 and r.class_id = $2 and r.status = 'registered'
                  and ${athleteNotDeletedSql('r')})::text as registered`,
      [organizationId, classId],
    );
    const facts: ClassEditFacts = {
      current,
      status: row.status,
      scheduledByAccountId: row.scheduled_by_account_id,
      coveringCoachAccountId: row.covering_coach_account_id,
      updatedAt: row.updated_at,
      isPrivateSession: Boolean(row.coaching_request_id),
      ended: row.ended,
      nowMs: Number(row.now_ms),
      coverTakenMs: coverTakenAtMs(
        { covering_coach_account_id: row.covering_coach_account_id ?? undefined, updated_at: row.updated_at },
        params.coverAudit,
      ),
      attendanceTaken: Boolean(counts.rows[0]?.attendance_taken),
      sessionTied: Boolean(counts.rows[0]?.session_tied),
      registered: Number.parseInt(counts.rows[0]?.registered ?? '0', 10),
    };

    const refusal = classEditRefusal(params.actor, facts, params.opened, params.next);
    if (refusal === 'changed') return { outcome: 'refused', refusal, current };
    if (refusal === 'capacity_below') return { outcome: 'refused', refusal, registered: facts.registered };
    if (refusal) return { outcome: 'refused', refusal };

    const changed = changedClassFields(current, params.next);
    if (changed.length === 0) return { outcome: 'unchanged', status: row.status };

    const next = params.next;
    // Never earlier than the row's own updated_at (reviewer 1): a cover committed
    // while this edit waited on the lock may be later than the caller's clock, and
    // coverTakenAtMs relies on updated_at never moving backwards.
    const stamp = new Date(Math.max(Date.parse(params.updatedAt), Math.ceil(Number(row.updated_ms)))).toISOString();
    await client.query(
      `update pilot.scheduler_classes
          set title = $3, start_at = $4::timestamptz, end_at = $5::timestamptz, location = $6,
              capacity = $7, coach_account_id = $8, updated_at = $9::timestamptz
        where organization_id = $1 and class_id = $2`,
      [organizationId, classId, next.title, next.start_at, next.end_at, next.location, next.capacity,
        next.coach_account_id, stamp],
    );
    // A raised capacity seats the waitlist first (Q3 = A), then the class reads open or full by the count.
    // Only a raise seats anyone: another edit leaves the waitlist exactly as it was.
    const movedUp = next.capacity > current.capacity
      ? await promoteFromWaitlist(client, organizationId, classId, next.capacity - facts.registered, stamp)
      : [];
    await setClassOpenOrFull(client, organizationId, classId, next.capacity, stamp);
    // The same count setClassOpenOrFull just wrote by, under the same lock.
    const status: SchedulerClass['status'] = facts.registered + movedUp.length >= next.capacity ? 'full' : 'open';

    const before: Partial<ClassEditFields> = {};
    const after: Partial<ClassEditFields> = {};
    for (const field of changed) {
      (before as Record<string, unknown>)[field] = current[field];
      (after as Record<string, unknown>)[field] = next[field];
    }
    // In the edit's own transaction: if the audit row cannot be written, the edit is taken back.
    await writePilotAuditEvent(params.audit({ before, after, movedUp }), client);
    return { outcome: 'edited', status, before, after, movedUp };
  });
}

export async function createSchedulerCoachingRequest(organizationId: string, item: SchedulerCoachingRequest): Promise<void> {
  await query(
    `insert into pilot.scheduler_coaching_requests (
       organization_id, request_id, athlete_id,
       requested_by_role, requested_by_account_id,
       preferred_at, goals, status, assigned_coach_account_id,
       created_at, updated_at
     ) values (
       $1,$2,$3,
       $4,$5,
       $6,$7,$8,$9,
       $10,$11
     )`,
    [
      organizationId,
      item.request_id,
      item.athlete_id,
      item.requested_by_role,
      item.requested_by_account_id,
      item.preferred_at,
      item.goals,
      item.status,
      item.assigned_coach_account_id ?? null,
      item.created_at,
      item.updated_at,
    ],
  );
}

export async function getSchedulerCoachingRequestById(
  organizationId: string,
  requestId: string,
): Promise<SchedulerCoachingRequest | null> {
  return queryOne<SchedulerCoachingRequest>(
    `select request_id, athlete_id, requested_by_role, requested_by_account_id,
            preferred_at::text, goals, status, assigned_coach_account_id,
            created_at::text, updated_at::text
     from pilot.scheduler_coaching_requests
     where organization_id = $1 and request_id = $2
       -- Same rule as getSchedulerRegistrationById: review_coaching_request
       -- loaded a deleted athlete's pending request by id, so an admin could
       -- still decline it (OD-2026-09-29-002 item 10).
       and ${athleteNotDeletedSql('pilot.scheduler_coaching_requests')}`,
    [organizationId, requestId],
  );
}

/**
 * The name a family reads for the coach who took a coaching request (SCHED-1
 * 20A-F1; OD-2026-10-06-025 ruling 2, "Show coach name, hide ID"): never the
 * account id or the login, only the name built from them, as familyGoals.ts and
 * athleteCoachMessages.ts build it. The name the gym typed counts only while the
 * account is an active staff member of THIS organization (storedStaffNameSql);
 * otherwise the name built from the login of a coach of this organization, or
 * "Your coach" when that names nobody.
 */
export async function listCoachDisplayNames(
  organizationId: string,
  accountIds: readonly string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const wanted = [...new Set(accountIds)];
  if (wanted.length === 0) return names;
  const rows = await query<{ account_id: string; login_email: string | null; staff_display_name: string | null }>(
    `select a.account_id, a.login_email,
            ${storedStaffNameSql('$1', 'a.account_id')} as staff_display_name
       from pilot.accounts a
      where a.account_id = any($2::text[])
        -- The organization review_coaching_request checks the coach against
        -- (assertActiveCoachAccount): a login from another gym names nobody here.
        and a.organization_id = $1`,
    [organizationId, wanted],
  );
  const found = new Map(rows.map((row) => [row.account_id, row]));
  for (const accountId of wanted) {
    const row = found.get(accountId);
    names.set(accountId, coachDisplayNameFor(row?.staff_display_name, row?.login_email));
  }
  return names;
}

// The resolution half of the coaching-request workflow: pending -> approved
// (with the assigned coach recorded) or pending -> declined. The CAS on
// 'pending' means two admins racing the same request serialize -- the loser
// matches no row and applies nothing, instead of silently overwriting the
// committed decision or re-resolving a settled request. Returns false on
// that miss, and on a cross-organization request_id, which must look the
// same.
export async function resolveSchedulerCoachingRequest(params: {
  organizationId: string;
  requestId: string;
  status: 'approved' | 'declined';
  assignedCoachAccountId: string | null;
  resolvedAt: string;
}): Promise<boolean> {
  const rows = await query<{ request_id: string }>(
    `update pilot.scheduler_coaching_requests
     set status = $3,
         assigned_coach_account_id = $4,
         updated_at = $5
     where organization_id = $1 and request_id = $2 and status = 'pending'
     returning request_id`,
    [params.organizationId, params.requestId, params.status, params.assignedCoachAccountId, params.resolvedAt],
  );

  return rows.length > 0;
}

export type ApproveCoachingRequestOutcome =
  | { outcome: 'not_pending' }
  | { outcome: 'start_passed' }
  | { outcome: 'training_hold'; holdId: string; athleteExplanation: string; liftConditionText: string }
  | { outcome: 'approved'; classId: string; registrationId: string; membershipFlags: MembershipFlag[] };

/**
 * APPROVAL BOOKS THE SESSION (SCHED-1 22B-F1; Overwatch GO on PR c: Jason's
 * Q1 "A: Book a session", Q2 = A). In one transaction: the request row is
 * locked and must still be pending (so a withdraw or a second admin racing it
 * either lands first or finds it resolved, and no class is left behind); an
 * active all-training hold refuses it with nothing written, as register_class
 * refuses a held athlete; a start that has passed on the database's clock is
 * refused; then a one-seat class run by the assigned coach is created, the
 * athlete is registered to it (the only seat, so the class reads full), and
 * the request is approved. The registration is the admin's booking: the
 * caller passes the parent-review fields any staff booking gets.
 */
export async function approveCoachingRequestWithSession(params: {
  organizationId: string;
  requestId: string;
  assignedCoachAccountId: string;
  session: Pick<SchedulerClass, 'class_id' | 'title' | 'start_at' | 'end_at' | 'location' | 'scheduled_by_account_id'>;
  registration: Omit<SchedulerRegistration, 'status' | 'class_id' | 'athlete_id'>;
  resolvedAt: string;
  // The approval's audit row, naming the class: written on this transaction,
  // so the approval and the session never land without it (as
  // setSchedulerClassCover's cover row does).
  audit: PilotAuditEvent;
}): Promise<ApproveCoachingRequestOutcome> {
  const { organizationId, requestId, session, registration, resolvedAt } = params;
  return withTransaction(async (client) => {
    const request = await client.query<{ athlete_id: string }>(
      `select athlete_id
         from pilot.scheduler_coaching_requests
        where organization_id = $1 and request_id = $2 and status = 'pending'
          and ${athleteNotDeletedSql('pilot.scheduler_coaching_requests')}
        for update`,
      [organizationId, requestId],
    );
    const athleteId = request.rows[0]?.athlete_id;
    if (!athleteId) return { outcome: 'not_pending' };

    const blockingHold = await findRegistrationBlockingHold(organizationId, athleteId, client);
    if (blockingHold) {
      return {
        outcome: 'training_hold',
        holdId: blockingHold.hold_id,
        athleteExplanation: blockingHold.athlete_explanation,
        liftConditionText: blockingHold.lift_condition_text,
      };
    }

    const future = await client.query<{ ahead: boolean }>(`select $1::timestamptz > now() as ahead`, [session.start_at]);
    if (!future.rows[0]?.ahead) return { outcome: 'start_passed' };

    await client.query(
      `insert into pilot.scheduler_classes (
         organization_id, class_id, title, start_at, end_at, location, capacity,
         scheduled_by_account_id, coach_account_id, status, created_at, updated_at, coaching_request_id
       ) values ($1, $2, $3, $4, $5, $6, 1, $7, $8, 'full', $9, $9, $10)`,
      [
        organizationId, session.class_id, session.title, session.start_at, session.end_at, session.location,
        session.scheduled_by_account_id, params.assignedCoachAccountId, resolvedAt, requestId,
      ],
    );
    await client.query(
      `insert into pilot.scheduler_registrations (
         organization_id, registration_id, class_id, athlete_id,
         requested_by_role, requested_by_account_id,
         parent_reviewed, parent_reviewed_at, parent_reviewer_account_id,
         status, created_at, updated_at
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'registered', $10, $10)`,
      [
        organizationId, registration.registration_id, session.class_id, athleteId,
        registration.requested_by_role, registration.requested_by_account_id,
        registration.parent_reviewed, registration.parent_reviewed_at ?? null,
        registration.parent_reviewer_account_id ?? null, resolvedAt,
      ],
    );
    await client.query(
      `update pilot.scheduler_coaching_requests
          set status = 'approved', assigned_coach_account_id = $3, updated_at = $4
        where organization_id = $1 and request_id = $2 and status = 'pending'`,
      [organizationId, requestId, params.assignedCoachAccountId, resolvedAt],
    );
    await writePilotAuditEvent(params.audit, client);

    // Non-blocking, as on any registration (registerForClassTransactionally).
    const membershipFlags = await listMembershipFlagsForAthlete(organizationId, athleteId, client);
    return { outcome: 'approved', classId: session.class_id, registrationId: registration.registration_id, membershipFlags };
  });
}

/* The family's half (Jason 2026-10-19, Q4 "A: Family can withdraw (Rec.)"):
   pending -> withdrawn, on the same CAS as the admin's resolution above, so a
   withdraw racing an approval cannot undo the committed decision. Who may
   call it is the route's job. Exported for the real-Postgres test. */
export const COACHING_REQUEST_WITHDRAW_SQL = `update pilot.scheduler_coaching_requests
     set status = 'withdrawn',
         updated_at = $3
     where organization_id = $1 and request_id = $2 and status = 'pending'
     returning request_id`;

export async function withdrawSchedulerCoachingRequest(params: {
  organizationId: string;
  requestId: string;
  withdrawnAt: string;
}): Promise<boolean> {
  const rows = await query<{ request_id: string }>(
    COACHING_REQUEST_WITHDRAW_SQL,
    [params.organizationId, params.requestId, params.withdrawnAt],
  );
  return rows.length > 0;
}

// One record is the one-element case of the batch: the same atomic
// ON CONFLICT upsert, so a double-tapped check-in button (two concurrent
// requests for the same class/athlete) resolves as last-writer-wins instead
// of the loser's 23505 unique-violation surfacing as an unexplained 500 --
// which is exactly what the previous select-then-write body here did, the
// same race the bulk function's own comment warned about.
export async function upsertSchedulerAttendance(
  organizationId: string,
  item: SchedulerAttendance,
  options: { keepExistingNote?: boolean } = {},
): Promise<void> {
  await bulkUpsertSchedulerAttendance(organizationId, [item], {
    keepExistingNoteFor: options.keepExistingNote ? [item.athlete_id] : [],
  });
}

/**
 * The newest class check-in activity for one athlete at or after a moment, as
 * a scalar subquery another statement embeds: session auto-close's signal 6
 * (sessionAutoClose.ts). The scheduler owns pilot.scheduler_attendance (CT-13),
 * so the read lives here rather than in that module. It is a timestamp, not a
 * participation figure: nothing is counted or summed, and no other attendance
 * source is touched, so pilot.attendance_reconciled (one row per athlete-day,
 * no time of day) cannot answer it.
 *
 * The three arguments are SQL expressions from the caller's own statement
 * (column references such as `s.athlete_id`), never request input.
 */
export function latestClassCheckInAtSql(organizationIdSql: string, athleteIdSql: string, sinceSql: string): string {
  return `(select max(greatest(a.checked_in_at, a.updated_at))
             from pilot.scheduler_attendance a
            where a.organization_id = ${organizationIdSql} and a.athlete_id = ${athleteIdSql}
              and greatest(a.checked_in_at, a.updated_at) >= ${sinceSql})`;
}

/** Athlete ids with a live ('registered') registration for one class. */
export async function listRegisteredAthleteIdsForClass(organizationId: string, classId: string): Promise<string[]> {
  const rows = await query<{ athlete_id: string }>(
    `select athlete_id
     from pilot.scheduler_registrations
     where organization_id = $1 and class_id = $2 and status = 'registered'
       -- A deleted athlete is on no class roster (scope B), so they cannot
       -- be marked present in one either.
       and ${athleteNotDeletedSql('pilot.scheduler_registrations')}`,
    [organizationId, classId],
  );
  return rows.map((row) => row.athlete_id);
}

// Marks a whole roster in one call -- a coach standing in front of a class
// should not have to make one round trip per athlete. A single set-based
// upsert rather than a select-then-write loop per athlete: the loop was both
// slow (2 round trips x roster size) and race-prone (a concurrent writer
// could insert between the existence check and the insert, tripping the
// table's own unique constraint). The database's ON CONFLICT handles the
// existence check atomically, so there is nothing left to race.
//
// attendance_id is deliberately absent from the SET clause: Postgres upsert
// semantics leave any column not listed there untouched on a conflict, so an
// existing row keeps its original id and only a genuinely new row gets the
// one this call generated.
// keepExistingNoteFor: athletes whose stored note this write must not
// replace. The coach running a class marks every athlete on it
// (OD-2026-10-07-008 ruling 4) but reads the note only for athletes they
// reach (Overwatch option B), so their mark cannot be allowed to overwrite --
// and erase, unseen -- a note the athlete's own coach wrote. A new row still
// gets the item's note, which the route sets to ''.
export const ATTENDANCE_UPSERT_SQL = `insert into pilot.scheduler_attendance (
       organization_id, attendance_id, class_id, athlete_id,
       status, method,
       checked_in_by_role, checked_in_by_account_id,
       note, checked_in_at, updated_at
     )
     select
       $1::text,
       unnest($2::text[]),
       unnest($3::text[]),
       unnest($4::text[]),
       unnest($5::text[]),
       unnest($6::text[]),
       unnest($7::text[]),
       unnest($8::text[]),
       unnest($9::text[]),
       unnest($10::timestamptz[]),
       unnest($11::timestamptz[])
     on conflict (organization_id, class_id, athlete_id) do update
     set status = excluded.status,
         method = excluded.method,
         checked_in_by_role = excluded.checked_in_by_role,
         checked_in_by_account_id = excluded.checked_in_by_account_id,
         note = case
           when excluded.athlete_id = any($12::text[]) then pilot.scheduler_attendance.note
           else excluded.note
         end,
         checked_in_at = excluded.checked_in_at,
         updated_at = excluded.updated_at`;

/*
 * A FAMILY CHECK-IN NEVER CHANGES A STAFF MARK (Jason 2026-10-12, issue #1524:
 * "A self check-in never replaces a coach or admin mark").
 *
 * ATTENDANCE_UPSERT_SQL above replaces whatever row is there. That is right
 * for the register, and it is how an athlete's "Present" on 2026-10-12 landed
 * on top of the coach's mark for a class on 2026-10-05 (audit F-046). An
 * athlete's or parent's write goes through this statement instead: it may
 * insert, and it may update a row that a family wrote ('self' or 'parent'),
 * but the update's WHERE leaves a coach's, an admin's or a walk-in mark
 * exactly as it was. The condition is inside the one statement, so a coach
 * marking the register at the same moment cannot be overwritten in a race.
 *
 * Returns whether a row was written: false means a staff mark already stood
 * and nothing changed.
 */
export const FAMILY_ATTENDANCE_UPSERT_SQL = `insert into pilot.scheduler_attendance (
       organization_id, attendance_id, class_id, athlete_id,
       status, method,
       checked_in_by_role, checked_in_by_account_id,
       note, checked_in_at, updated_at
     )
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz)
     on conflict (organization_id, class_id, athlete_id) do update
     set status = excluded.status,
         method = excluded.method,
         checked_in_by_role = excluded.checked_in_by_role,
         checked_in_by_account_id = excluded.checked_in_by_account_id,
         note = excluded.note,
         checked_in_at = excluded.checked_in_at,
         updated_at = excluded.updated_at
     where pilot.scheduler_attendance.method in ('self', 'parent')
        -- A parent's mark from before the parent-method migration is stored as
        -- 'coach_override' with checked_in_by_role 'parent'
        -- (pilot_slice_postgres_attendance_parent_method_migration.sql): it is
        -- the family's own mark, not a staff one. Staff writes always record a
        -- staff role, so this never opens a coach's or admin's mark.
        or pilot.scheduler_attendance.checked_in_by_role in ('athlete', 'parent')
     returning attendance_id`;

export async function upsertFamilySchedulerAttendance(
  organizationId: string,
  item: SchedulerAttendance,
): Promise<boolean> {
  const rows = await query<{ attendance_id: string }>(FAMILY_ATTENDANCE_UPSERT_SQL, [
    organizationId,
    item.attendance_id,
    item.class_id,
    item.athlete_id,
    item.status,
    item.method,
    item.checked_in_by_role,
    item.checked_in_by_account_id,
    item.note,
    item.checked_in_at,
    item.updated_at,
  ]);
  return rows.length > 0;
}

export function attendanceUpsertParams(
  organizationId: string,
  items: SchedulerAttendance[],
  keepExistingNoteFor: readonly string[] = [],
): unknown[] {
  return [
    organizationId,
    items.map((item) => item.attendance_id),
    items.map((item) => item.class_id),
    items.map((item) => item.athlete_id),
    items.map((item) => item.status),
    items.map((item) => item.method),
    items.map((item) => item.checked_in_by_role),
    items.map((item) => item.checked_in_by_account_id),
    items.map((item) => item.note),
    items.map((item) => item.checked_in_at),
    items.map((item) => item.updated_at),
    [...keepExistingNoteFor],
  ];
}

export async function bulkUpsertSchedulerAttendance(
  organizationId: string,
  items: SchedulerAttendance[],
  options: { keepExistingNoteFor?: readonly string[] } = {},
): Promise<void> {
  if (items.length === 0) return;

  await query(ATTENDANCE_UPSERT_SQL, attendanceUpsertParams(organizationId, items, options.keepExistingNoteFor));
}

/*
 * A LIVE SESSION TIED TO A CLASS WRITES ITS REGISTER (D4, OD-2026-10-21-002;
 * details OD-2026-10-21-004). sessionRunClass.ts decides when; these are the
 * statements, here because this file is the one writer of
 * pilot.scheduler_attendance (CT-13, attendancePrecedence.test.ts). Each runs on
 * the caller's transaction, after the caller has locked, in this order: staff
 * membership, run, athlete, session mark, class (lockSchedulerClass), then the
 * register row here. The mark written is an ordinary register mark: the same
 * columns and methods a coach's register tap writes, so every reader of the
 * register (the per-day view, summaries, the TV count, the family view) treats
 * it exactly as one.
 */

/** The class row, share-locked until the caller commits: a cancel or a cover change waits for it. */
export async function lockSchedulerClass(
  client: PoolClient,
  organizationId: string,
  classId: string,
): Promise<SchedulerClass | null> {
  const { rows } = await client.query<SchedulerClass>(
    `select class_id, title, start_at::text, end_at::text, location, capacity,
            scheduled_by_account_id, coach_account_id, covering_coach_account_id,
            status, created_at::text, updated_at::text
       from pilot.scheduler_classes
      where organization_id = $1 and class_id = $2
        for share`,
    [organizationId, classId],
  );
  return rows[0] ?? null;
}

/** Whether the athlete holds a live ('registered') sign-up for the class: a walk-in otherwise. */
export async function isRegisteredForClass(
  client: PoolClient,
  organizationId: string,
  classId: string,
  athleteId: string,
): Promise<boolean> {
  const { rows } = await client.query(
    `select 1 from pilot.scheduler_registrations
      where organization_id = $1 and class_id = $2 and athlete_id = $3 and status = 'registered'
        and ${athleteNotDeletedSql('pilot.scheduler_registrations')}`,
    [organizationId, classId, athleteId],
  );
  return rows.length > 0;
}

export type SessionRegisterWrite =
  | { effect: 'created'; updated_at: string }
  | { effect: 'already_present' }
  | { effect: 'flipped'; previous_status: 'absent' | 'excused' }
  | { effect: 'register_newer'; status: 'absent' | 'excused' };

/**
 * Make the athlete Present on the class register for a "here" tap.
 *   no mark            insert Present ('created'; the caller records updated_at for undo)
 *   Present (anyone's) nothing ('already_present'); a family's own Present stands as theirs
 *   Absent or Excused  Present, and the previous status is returned to tell the coach
 *                      (ruling 1, "A: Here wins (Rec.)"); the note is kept, never erased unseen
 * The insert does nothing on a conflict and the row is then read under a lock, so a register
 * mark landing at the same moment is waited for and then answered by its committed status.
 */
export async function writeSessionRegisterPresent(
  client: PoolClient,
  organizationId: string,
  mark: Pick<SchedulerAttendance, 'class_id' | 'athlete_id' | 'method' | 'checked_in_by_role' | 'checked_in_by_account_id'>,
  now: string,
  // A tap made EARLIER (copied when a session is tied mid-way, or kept in the open page and sent
  // late): an Absent or Excused set on the register after it is a later register change, and it
  // wins ('register_newer').
  tappedAt?: string,
  // The tapping run. An Absent that run's own no-shows tap wrote, untouched since (on that tap's
  // class, still Absent, and still at that tap's time: every register write sets updated_at), is never a later register
  // change: the page sends its
  // kept saves one at a time in tap order, so a here tap landing after it was tapped after it, and
  // here wins (OD-2026-10-21-004 ruling 1). Two times worked out from two requests are each off by
  // their request's delay and are not compared (review of #2165; round 13 of #2178). Only from the
  // same page (pageId, recorded with the no-shows tap): each tab keeps its own queue, so a here tap
  // from the coach's other tab or device has no place in this page's order, and an Absent set after
  // it still wins (condition 1; #2182 round 12, reviewer A). Without a page id, never. Known limit
  // (saveQueue.ts, "a send given up on"): a here tap the page gave up on after 30 seconds while the
  // server still worked on it can be written after a newer no-shows tap of the same page, and then
  // flips that tap's Absent (#2182 round 13, reviewer A; it needs a server stall over 30 seconds).
  runId?: string,
  pageId?: string,
): Promise<SessionRegisterWrite> {
  const params = [organizationId, mark.class_id, mark.athlete_id, mark.method, mark.checked_in_by_role, mark.checked_in_by_account_id, now];
  let previous: SchedulerAttendance['status'] | undefined;
  let newer = false;
  // Twice at most: a mark removed between the two statements is inserted on the second pass.
  for (let attempt = 0; attempt < 2 && !previous; attempt += 1) {
    const inserted = await client.query<{ updated_at: string }>(
      `insert into pilot.scheduler_attendance (
         organization_id, attendance_id, class_id, athlete_id, status, method,
         checked_in_by_role, checked_in_by_account_id, note, checked_in_at, updated_at
       ) values ($1, gen_random_uuid()::text, $2, $3, 'present', $4, $5, $6, '', $7::timestamptz, $7::timestamptz)
       on conflict (organization_id, class_id, athlete_id) do nothing
       returning updated_at::text`,
      params,
    );
    if (inserted.rows[0]) return { effect: 'created', updated_at: inserted.rows[0].updated_at };
    const { rows } = await client.query<{ status: SchedulerAttendance['status']; newer: boolean }>(
      `select a.status,
              ($4::timestamptz is not null and a.updated_at > $4::timestamptz
               and not exists (
                 select 1 from pilot.audit_events e
                  where e.organization_id = a.organization_id and e.entity_type = 'session_script_run'
                    and e.entity_id = $5 and e.details->>'action' = 'mark_no_shows'
                    and e.details->>'class_id' = a.class_id
                    and e.details->>'page_id' = $6
                    and e.details->'marked_athlete_ids' ? a.athlete_id
                    and (e.details->>'marked_at')::timestamptz = a.updated_at
                    and a.status = 'absent')) as newer
         from pilot.scheduler_attendance a
        where a.organization_id = $1 and a.class_id = $2 and a.athlete_id = $3
          for update`,
      [...params.slice(0, 3), tappedAt ?? null, runId ?? null, pageId ?? null],
    );
    previous = rows[0]?.status;
    newer = rows[0]?.newer === true;
  }
  // Inserted by nobody and found by nobody, twice: never answer "Present" for a mark not there.
  if (!previous) throw new Error('SESSION_REGISTER_WRITE_RACE');
  if (previous === 'present') return { effect: 'already_present' };
  if (newer) return { effect: 'register_newer', status: previous };
  await client.query(
    `update pilot.scheduler_attendance
        set status = 'present', method = $4, checked_in_by_role = $5, checked_in_by_account_id = $6,
            checked_in_at = $7::timestamptz, updated_at = $7::timestamptz
      where organization_id = $1 and class_id = $2 and athlete_id = $3`,
    params,
  );
  return { effect: 'flipped', previous_status: previous };
}

/**
 * Take back the register mark a tap CREATED, only if nobody has changed it since (ruling 2,
 * "A: Undo if untouched (Rec.)"): still Present, still this coach's, updated_at still the one the
 * tap wrote. Any later write (a re-mark, a status change, another marker) moves updated_at or the
 * marker, and the mark then stays. Returns whether it was removed.
 */
export async function undoSessionRegisterPresent(
  client: PoolClient,
  organizationId: string,
  mark: { class_id: string; athlete_id: string; written_at: string; account_id: string },
): Promise<boolean> {
  const { rows } = await client.query(
    `delete from pilot.scheduler_attendance
      where organization_id = $1 and class_id = $2 and athlete_id = $3
        and updated_at = $4::timestamptz and status = 'present' and checked_in_by_account_id = $5
        and method in ('coach_override', 'admin_override', 'walk_in')
      returning attendance_id`,
    [organizationId, mark.class_id, mark.athlete_id, mark.written_at, mark.account_id],
  );
  return rows.length > 0;
}

/*
 * The End Session no-shows offer on a tied session (OD-2026-10-21-004 ruling 3, "A: Offer it
 * (Rec.)"): ONE TAP by the coach marks Absent every athlete signed up for the class who has no
 * register mark at all. Never automatic: only that tap calls this. An athlete with any mark
 * (Present, Absent, Excused, a family's own check-in) is left as they are, and so is anyone in
 * `exceptAthleteIds` (marked here on the session). Only athletes in `namedAthleteIds` are marked:
 * the set the coach's screen showed when they tapped, so a resent tap never reaches an athlete who
 * signed up or lost a mark later (W4 item 7, OVERWATCH 7160191377). A mark landing at the same
 * moment wins: the insert does nothing on a conflict. Returns the athletes it marked.
 */
export async function markClassNoShowsAbsent(
  client: PoolClient,
  organizationId: string,
  mark: Pick<SchedulerAttendance, 'class_id' | 'method' | 'checked_in_by_role' | 'checked_in_by_account_id'>,
  exceptAthleteIds: readonly string[],
  namedAthleteIds: readonly string[],
  now: string,
): Promise<string[]> {
  const { rows } = await client.query<{ athlete_id: string }>(
    `insert into pilot.scheduler_attendance (
       organization_id, attendance_id, class_id, athlete_id, status, method,
       checked_in_by_role, checked_in_by_account_id, note, checked_in_at, updated_at
     )
     select $1, gen_random_uuid()::text, $2, signed_up.athlete_id, 'absent', $3, $4, $5, '', $6::timestamptz, $6::timestamptz
       from (select distinct r.athlete_id
               from pilot.scheduler_registrations r
              where r.organization_id = $1 and r.class_id = $2 and r.status = 'registered'
                and ${athleteNotDeletedSql('r')}
                and r.athlete_id <> all($7::text[])
                and r.athlete_id = any($8::text[])) signed_up
     on conflict (organization_id, class_id, athlete_id) do nothing
     returning athlete_id`,
    [
      organizationId, mark.class_id, mark.method, mark.checked_in_by_role, mark.checked_in_by_account_id, now,
      [...exceptAthleteIds], [...namedAthleteIds],
    ],
  );
  return rows.map((row) => row.athlete_id).sort();
}

/** Who the no-shows tap would mark now: signed up, no register mark, not excepted. Sorted. */
export async function listClassNoShows(organizationId: string, classId: string, exceptAthleteIds: readonly string[]): Promise<string[]> {
  const rows = await query<{ athlete_id: string }>(
    `select distinct r.athlete_id
       from pilot.scheduler_registrations r
      where r.organization_id = $1 and r.class_id = $2 and r.status = 'registered'
        and ${athleteNotDeletedSql('r')}
        and r.athlete_id <> all($3::text[])
        and not exists (
          select 1 from pilot.scheduler_attendance a
           where a.organization_id = r.organization_id and a.class_id = r.class_id and a.athlete_id = r.athlete_id
        )`,
    [organizationId, classId, [...exceptAthleteIds]],
  );
  return rows.map((row) => row.athlete_id).sort();
}
