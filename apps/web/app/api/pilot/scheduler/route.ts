import { createHash, randomUUID } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';

import {
  actorRunsClass,
  assertActiveCoachAccount,
  assertActorCanAccessAthlete,
  assertActorCanMarkClassAthlete,
  assertAthleteBelongsToOrganization,
  isOrganizationAdminRole,
  requireRole,
} from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { gymDayIso, parseInstantAsGymTime } from '@/src/lib/gymTime';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { query, sanitizedSqlState } from '@/src/server/pilot/db';
import { isMinor } from '@/src/lib/minorAge';
import { ForbiddenError, ValidationError } from '@/src/server/pilot/errors';
import { guardianAthleteIds } from '@/src/server/pilot/guardianAccess';
import { getSafetyGateDefinition, recordSafetyGateEvaluation } from '@/src/server/pilot/safetyGateMatrix';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  approveCoachingRequestWithSession,
  bulkUpsertSchedulerAttendance,
  cancelSchedulerClass,
  cancelSchedulerRegistration,
  createSchedulerClasses,
  createSchedulerCoachingRequest,
  editSchedulerClass,
  getSchedulerClassById,
  getSchedulerCoachingRequestById,
  getSchedulerRegistrationById,
  listCoachDisplayNames,
  listLatestClassCoverAudits,
  listRegisteredAthleteIdsForClass,
  listSchedulerStore,
  markSchedulerRegistrationReviewed,
  registerForClassTransactionally,
  resolveSchedulerCoachingRequest,
  restoreSchedulerClass,
  setSchedulerClassCover,
  type ClassEditFields,
  type ClassEditRefusal,
  type SchedulerAttendance,
  type SchedulerClass,
  type SchedulerCoachingRequest,
  type SchedulerRegistration,
  type SchedulerRole,
  type SchedulerStore,
  upsertFamilySchedulerAttendance,
  upsertSchedulerAttendance,
  withdrawSchedulerCoachingRequest,
} from '@/src/server/pilot/schedulerDb';
import {
  CANCEL_REFUSAL_MESSAGES,
  classCancelRefusal,
  coverTakenAtMs,
  type CancelActor,
} from '@/src/server/pilot/schedulerCancelRule';
import { parseSchedulerReadScope } from '@/src/server/pilot/schedulerReadScope';
import { SESSION_MAX_MINUTES } from '@/src/server/pilot/sessionLength';
import {
  readStaffHoldWarning,
  readStaffHoldWarnings,
  type StaffHoldWarning,
} from '@/src/server/pilot/trainingHolds';
import { readCheckInRestrictions } from '@/src/server/pilot/checkInRestrictionRead';
import { weeklyClassDates, type WeeklyRepeat } from '@/src/shared/weeklyClassDates';

export const runtime = 'nodejs';

type SchedulerAction =
  | 'create_class'
  | 'cover_class'
  | 'cancel_class'
  | 'restore_class'
  | 'edit_class'
  | 'register_class'
  | 'cancel_registration'
  | 'parent_review_registration'
  | 'request_coaching'
  | 'review_coaching_request'
  | 'withdraw_coaching_request'
  | 'attendance_checkin'
  | 'bulk_attendance_checkin';

// A lost audit row is a gap an operator can close by re-dispatching, not a
// reason to tell the admin their (already-committed) resolution failed --
// same doctrine as the compliance console's auditComplianceEvent and
// training-holds' auditHoldEvent.
async function auditSchedulerEvent(event: Parameters<typeof writePilotAuditEvent>[0]): Promise<void> {
  try {
    await writePilotAuditEvent(event);
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    const code = sanitizedSqlState(rawCode);
    console.error({
      event: 'scheduler-audit-write-failed',
      action: event.details && typeof event.details === 'object' ? (event.details as { action?: unknown }).action : undefined,
      ...(code ? { code } : {}),
    });
  }
}

type SchedulerActorRole = SchedulerRole | 'platform_owner' | 'volunteer' | 'staff';

interface SchedulerActor {
  accountId: string;
  role: SchedulerActorRole;
  organizationId: string;
  athleteId: string | null;
}

// Input the caller can fix is a ValidationError (400, carrying its own
// status), not a bare Error: jsonError maps only a few message prefixes to
// 400, and "start_at must be a valid date string" matched none of them, so a
// mistyped date on the schedule screen answered 500 with the field name
// replaced by "Internal server error" (audit s3).
function toIso(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ValidationError(`${field} must be a non-empty string`);
  }

  // A time typed on the schedule screen carries no zone and means the gym's
  // clock; `new Date(value)` would read it in the server's zone instead.
  const d = parseInstantAsGymTime(value);
  if (!d) {
    throw new ValidationError(`${field} must be a valid date string`);
  }

  return d.toISOString();
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ValidationError(`${field} must be a non-empty string`);
  }
  return value.trim();
}


/* The words for a class field left empty or unreadable on Create class or
   Edit class (CLASSEDIT-1 PR d, 37-F1, App Overwatch's words on #2756). The
   same for both; other actions keep their own messages. */
const CLASS_FIELD_WORDS = {
  title: 'Give the class a title.',
  start_at: 'Pick a start time.',
  end_at: 'Pick an end time.',
  location: 'Say where the class is.',
  capacity: 'Places must be a whole number from 1 to 200.',
  coach_account_id: 'Pick a coach.',
} as const;

function classFieldText(value: unknown, field: 'title' | 'location' | 'coach_account_id'): string {
  if (typeof value !== 'string' || !value.trim()) throw new ValidationError(CLASS_FIELD_WORDS[field]);
  return value.trim();
}

function classFieldTime(value: unknown, field: 'start_at' | 'end_at'): string {
  if (typeof value !== 'string' || !value.trim()) throw new ValidationError(CLASS_FIELD_WORDS[field]);
  const d = parseInstantAsGymTime(value);
  if (!d) throw new ValidationError(CLASS_FIELD_WORDS[field]);
  return d.toISOString();
}

function classFieldPlaces(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 200) {
    throw new ValidationError(CLASS_FIELD_WORDS.capacity);
  }
  return value;
}

function requiredInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value) || !Number.isInteger(value)) {
    throw new ValidationError(`${field} must be an integer`);
  }
  return value;
}

/* REPEAT WEEKLY (lane LW): `repeat_weeks` (the first class counts as week 1)
   or `repeat_until` (a gym date, inclusive), not both. Neither is one class. */
function readRepeat(weeks: unknown, until: unknown): WeeklyRepeat {
  if (weeks !== undefined && until !== undefined) {
    throw new ValidationError('Send repeat_weeks or repeat_until, not both');
  }
  if (until !== undefined) {
    if (typeof until !== 'string') throw new ValidationError('repeat_until must be a date');
    return { until };
  }
  return { weeks: weeks === undefined ? 1 : requiredInt(weeks, 'repeat_weeks') };
}

const REQUEST_KEY = /^[A-Za-z0-9_-]{8,128}$/;

function readRequestKey(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ValidationError('request_key is required to repeat a class');
    return null;
  }
  if (typeof value !== 'string' || !REQUEST_KEY.test(value)) {
    throw new ValidationError('request_key must be 8 to 128 letters, digits, - or _');
  }
  return value;
}

/* A repeated submit must not double-create (lane LW). With a request key each
   class id is derived from the gym, the caller, the key and the week, so the
   same submit names the same rows and createSchedulerClasses inserts nothing
   the second time. Without one (a single class from an older caller) the id is
   random, as before. Shaped as a version-5 UUID, as shadowConversations'
   messageIdForKey is, so isUuid (versions 1-5) accepts it. */
function classIdFor(actor: SchedulerActor, requestKey: string | null, week: number): string {
  if (!requestKey) return randomUUID();
  const hex = createHash('sha256')
    .update(JSON.stringify(['scheduler_class', actor.organizationId, actor.accountId, requestKey, week]))
    .digest('hex');
  const variant = (8 + (Number.parseInt(hex[16], 16) % 4)).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/* #82 STOP, shared by register_class and by an approval that books a session
   (SCHED-1 22B-F1, Q2 = A). Why it answers this way and why the gate
   evaluation is best-effort: register_class's comment at its call. */
async function trainingHoldRefusal(
  actor: SchedulerActor,
  actorRole: SchedulerRole,
  athleteId: string,
  contextId: string,
  hold: { holdId: string; athleteExplanation: string; liftConditionText: string },
  now: string,
  reason: string,
): Promise<NextResponse> {
  // pilot.safety_gates ships in this same PR, so the whole table --
  // not just the training_hold row -- may not exist yet either;
  // guard the table-missing case the same way trainingHolds.ts does
  // elsewhere, so a fully pre-migration deploy still returns the 403.
  let gate = null;
  try {
    gate = await getSafetyGateDefinition(actor.organizationId, 'training_hold');
  } catch (error) {
    if ((error as { code?: unknown }).code !== '42P01') {
      throw error;
    }
  }
  if (gate) {
    await recordSafetyGateEvaluation({
      organizationId: actor.organizationId,
      gateKey: 'training_hold',
      athleteId,
      outcome: 'blocked',
      reason,
      evaluatedByAccountId: actor.accountId,
      evaluatedByRole: actorRole,
      contextId,
      metadata: { hold_id: hold.holdId },
      evaluatedAt: now,
    });
  }
  return NextResponse.json(
    {
      error: 'Training hold: registration is paused for this athlete',
      athlete_explanation: hold.athleteExplanation,
      lift_condition: hold.liftConditionText,
    },
    { status: 403 },
  );
}

type AttendanceStatus = SchedulerAttendance['status'];

function attendanceStatus(value: unknown, field: string): AttendanceStatus {
  if (value !== 'present' && value !== 'absent' && value !== 'excused') {
    throw new ValidationError(`${field} must be present, absent, or excused`);
  }
  return value;
}

function normalizeRole(role: SchedulerActorRole): SchedulerRole {
  if (role === 'admin') return 'admin';
  if (role === 'organization_admin') return 'organization_admin';
  if (role === 'athlete' || role === 'coach' || role === 'parent') return role;
  throw new Error('Forbidden: role not allowed for scheduler');
}

/* WHO MAY WITHDRAW A COACHING REQUEST (Jason 2026-10-19, Q4 "A: Family can
   withdraw (Rec.)"; Overwatch: "guardian for their child; athlete for their
   own request; pending only; audited"). A guardian of the athlete, for any
   pending request for that child; an athlete, only for one they made
   themselves -- a request a guardian made for them is the guardian's to
   close. Staff answer a request (review_coaching_request), they do not
   withdraw it. Reach to the athlete is checked separately
   (assertCanActOnAthlete); this is the rule on top of it. */
function canWithdrawCoachingRequest(
  actor: SchedulerActor,
  row: Pick<SchedulerCoachingRequest, 'status' | 'requested_by_account_id'>,
): boolean {
  if (row.status !== 'pending') return false;
  if (actor.role === 'parent') return true;
  if (actor.role === 'athlete') return row.requested_by_account_id === actor.accountId;
  return false;
}

function canManageAll(actor: SchedulerActor): boolean {
  return actor.role === 'admin' || isOrganizationAdminRole(actor.role as SchedulerActorRole);
}

// A parent has been able to check in their own linked child since
// attendance_checkin shipped (assertCanActOnAthlete permits it), but this
// resolution only ever considered "is this the athlete themself" or "can
// this actor manage the whole org" -- a parent fell into the `else` branch
// and was recorded as `coach_override`, misattributing who actually made the
// call. `checked_in_by_role` was always correct ('parent'); only `method`
// lied. See infra/azure/pilot_slice_postgres_attendance_parent_method_migration.sql
// for why a migration was needed to store this honestly.
function resolveAttendanceMethod(actor: SchedulerActor, isSelf: boolean): SchedulerAttendance['method'] {
  if (isSelf) return 'self';
  if (actor.role === 'parent') return 'parent';
  return canManageAll(actor) ? 'admin_override' : 'coach_override';
}

// A coach writes attendance only into a class they own (teach, scheduled, or
// cover) -- the same ownership test the attendance-summary READ route already
// enforces. Without this, a coach could overwrite another coach's attendance
// attestations in a class they cannot even view: write access without read
// access, on a safeguarding record about minors. Athlete/parent paths are
// governed by assertCanActOnAthlete instead, and admin manages all.
function assertCoachOwnsClass(actor: SchedulerActor, classItem: SchedulerClass): void {
  if (actor.role !== 'coach') return;
  if (actorRunsClass(actor, classItem)) {
    return;
  }
  throw new Error('Forbidden: only the coach, cover or scheduler of this class can mark its register');
}

/* ONE REGISTER MARK, FOR A COACH OR ADMIN (OD-2026-10-07-008 question card 1
   item 4, "Whole class plus walk-ins").

   Before this, a coach marking a class they run still had to be the assigned
   or covering coach of EACH athlete (assertCanActOnAthlete ->
   assertCoachAssignedToAthlete), so the coach standing in front of the class
   could not take the register for half of it. The ruling makes the class the
   unit of reach: the coach who teaches, scheduled, or is covering it marks
   every athlete registered to it, and may mark an athlete of the gym who
   walked in without registering as PRESENT. That walk-in is stored with
   method 'walk_in' so a roster read can tell "signed up and came" from
   "turned up" -- a registration is not invented for them, and absent/excused
   stay registered-only, because nobody is absent from a class they were
   never on.

   assertActorCanMarkClassAthlete (access.ts) decides reach; this wraps it
   with the status rule and the registered-set read. Athlete self-marks and
   parent marks do not come through here. */
/* WHAT THE REGISTER DOES NOT HAND OVER (adversarial review of W3).

   The register lets the coach running a class mark athletes registered to
   it. Since issue #1480 (OD-2026-10-11-007, "lets make it coaches to whole
   gym", which replaced OD-2026-10-07-008 ruling 4's "Everything else stays
   assigned-coach only") a coach reaches every live athlete of their own gym,
   so for a coach "beyond reach" now means an athlete who is not live in the
   gym (deleted, or another gym's). A register mark must not carry two things
   to an athlete beyond reach:
   - the hold's reason, explanation and lift condition, which the
     training-holds route refuses for such an athlete. The coach is still
     told the athlete is held and at what scope (OD-2026-10-06-024 ruling 1),
     which is what they need on the floor.
   - the note. They cannot read it (Overwatch option B), so their mark keeps
     the stored note instead of overwriting it unseen, and a note from them
     about such an athlete is refused.
   Only a coach is narrowed; an organization admin reaches the whole gym. */
async function athletesBeyondReach(actor: SchedulerActor, athleteIds: readonly string[]): Promise<Set<string>> {
  if (actor.role !== 'coach') return new Set();
  const reach = new Set(await getCoachAthleteIds(actor));
  return new Set(athleteIds.filter((id) => !reach.has(id)));
}

function assertNoNoteBeyondReach(beyondReach: ReadonlySet<string>, athleteId: string, note: string): void {
  if (note && beyondReach.has(athleteId)) {
    throw new Error('Forbidden: an attendance note is only for an athlete of your own gym');
  }
}

function holdWarningWithinReach<T extends StaffHoldWarning>(warning: T, beyondReach: boolean) {
  if (!beyondReach) return warning;
  return { ...warning, reason_category: '', athlete_explanation: '', lift_condition_text: '', details_withheld: true as const };
}

async function resolveRegisterMark(
  actor: SchedulerActor,
  classItem: SchedulerClass,
  athleteId: string,
  status: AttendanceStatus,
  registeredIds: ReadonlySet<string>,
): Promise<SchedulerAttendance['method']> {
  // The helper decides ownership before anything else, so a coach who does
  // not run the class learns nothing about who is registered to it from the
  // shape of the refusal. It is the ONE place the rule lives; this function
  // adds only the status rule for a walk-in.
  const reach = await assertActorCanMarkClassAthlete(actor as never, classItem, athleteId, registeredIds);
  if (reach === 'walk_in' && status !== 'present') {
    throw new Error(
      `Missing registration: athlete ${athleteId} is not registered for this class; a walk-in can only be marked present`,
    );
  }
  return reach === 'walk_in' ? 'walk_in' : resolveAttendanceMethod(actor, false);
}

async function getParentAthleteIds(actor: SchedulerActor): Promise<string[]> {
  if (actor.role !== 'parent') {
    return [];
  }

  return guardianAthleteIds(actor.organizationId, actor.accountId);
}

// The athletes a coach reaches, fed into filterStateForActor the way
// getParentAthleteIds feeds the parent branch. Since issue #1480
// (OD-2026-10-11-007) that is every live athlete of the coach's own gym -- the
// set assertActorCanAccessAthlete admits -- not "my athletes" (coach of record
// plus coverage). Coaching requests are athlete-linked with no class_id, so
// class ownership cannot scope them -- athlete-reachability is the dimension
// that can.
async function getCoachAthleteIds(actor: SchedulerActor): Promise<string[]> {
  if (actor.role !== 'coach') {
    return [];
  }

  const roster = await organizationActionableRoster(actor.organizationId);
  return roster.map((athlete) => athlete.athlete_id);
}

async function assertCanActOnAthlete(actor: SchedulerActor, athleteId: string): Promise<void> {
  if (actor.role === 'athlete') {
    if (!actor.athleteId || actor.athleteId !== athleteId) {
      throw new Error('Forbidden: athlete cannot act on other athlete records');
    }
    // The id match says whose record it is, not that it is still there. A
    // session that outlived the athlete's deletion carries the same id, and
    // this arm admitted it on the match alone -- registering for a class and
    // requesting 1:1 coaching as a deleted athlete. (Check-in was already
    // refused further down, as "not registered": the registration list drops
    // a deleted athlete.) Same live-row rule as assertActorCanAccessAthlete's
    // athlete arm (OD-2026-09-29-002 item 10).
    await assertAthleteBelongsToOrganization(actor.organizationId, athleteId);
    return;
  }

  if (actor.role === 'parent') {
    await assertActorCanAccessAthlete(actor as never, athleteId);
    return;
  }

  if (actor.role === 'coach') {
    await assertActorCanAccessAthlete(actor as never, athleteId);
    return;
  }

  if (canManageAll(actor)) {
    // An admin manages every athlete in their gym, but only athletes that are
    // in it: this arm read no row at all, so an admin could register a
    // deleted athlete for a class or file a coaching request for them by id
    // (OD-2026-09-29-002 item 10). Same live-row rule as the admin arm of
    // assertActorCanAccessAthlete.
    await assertAthleteBelongsToOrganization(actor.organizationId, athleteId);
    return;
  }

  throw new Error('Forbidden: role not allowed');
}

function classRegistrationCount(store: SchedulerStore, classId: string): number {
  return store.registrations.filter((entry) => entry.class_id === classId && entry.status === 'registered').length;
}

/* The rows come from the reader's filtered store; the COUNT comes from the
   whole organization's store. They are different questions. Which
   registrations a reader may SEE is filterStateForActor's call (a parent sees
   their own children's, a coach their reachable athletes'), but how many
   seats are taken is one fact about the class, the same for everyone.
   Counting the filtered rows told a parent "Seats: 0/20" on a full class --
   they registered and were waitlisted without being told why -- and told a
   coach covering a class only the athletes on their own roster.

   WHAT THIS DISCLOSES. Every reader -- parent, athlete, and a coach for
   classes they do not own -- now learns the organization-wide number of
   'registered' rows on every class. That IS something the row filter
   withholds: how many other families' athletes are signed up. It is one
   integer per class and names no athlete, guardian or account; it is
   organization-scoped (listSchedulerStore reads only this organization's
   rows) and uses the same status = 'registered' rule the capacity check in
   registerForClassTransactionally waitlists on. Before this, a family learned
   only "at capacity", from the class row's status turning 'full', which
   familyClass passes through. Whether families should see the count or only
   Open/Full is an owner question, not settled here. */
function decorateClasses(
  classes: SchedulerClass[],
  fullStore: SchedulerStore,
): Array<SchedulerClass & { registered_count: number }> {
  return classes.map((item) => ({
    ...item,
    registered_count: classRegistrationCount(fullStore, item.class_id),
  }));
}

/*
 * WHICH FIELDS OF A SCHEDULER ROW A FAMILY READER MAY SEE.
 *
 * filterStateForActor below answers which ROWS a reader gets, and answers it
 * well -- a parent's registrations, coaching requests and attendance are all
 * scoped to their own linked children. It has never answered which FIELDS,
 * and the rows it hands a family carry two things that were never theirs.
 *
 * ACCOUNT IDENTIFIERS, on every collection. classes carries
 * scheduled_by_account_id, coach_account_id and covering_coach_account_id --
 * and classes is the ONE collection deliberately not row-filtered (bar
 * another family's private session, familyClasses), because a family browses
 * the whole catalogue to register against it. So every class
 * in the organization arrived at a family carrying three staff identifiers.
 * registrations adds requested_by_account_id and parent_reviewer_account_id;
 * coaching_requests adds requested_by_account_id and
 * assigned_coach_account_id; attendance adds checked_in_by_account_id.
 *
 * An account_id is not an opaque handle on this platform:
 * staffProvisioning.ts:316 resolves it as `existing?.account_id ||
 * accountIdHint || loginEmail`, and the admin invite route supplies the hint
 * only when an admin typed one. So an account_id IS a staff member's login
 * email unless somebody chose otherwise -- and app/schedule/page.tsx printed
 * it under "Coach:" on the class list, to whoever was signed in. The guardian
 * projection drops pilot.parents.account_id and the emergency-contact
 * projection drops `email` on exactly this ground.
 *
 * THE ATTENDANCE NOTE. pilot.scheduler_attendance.note is free text a coach
 * typed about a child; privacyTiers.ts registers it at tier `organization`
 * with that description in as many words, and names
 * attendanceReporting.ts#getClassAttendanceRoster as its enforcer -- a
 * function behind the coach/admin-only attendance-summary route. This route
 * is a second reader that entry does not name, and it shipped the column to
 * the family. Its sibling column on the other attendance table
 * (pilot.attendance.notes) has been staff-only on every one of ITS readers
 * since attendanceColumnsForReader landed.
 *
 * THE RULE, stated so it is reviewable in one sentence: no *_account_id and
 * no staff free-text note reaches a family reader. Everything else stays.
 *
 * WHAT DELIBERATELY STAYS, so each absence is a decision:
 *   checked_in_by_role, requested_by_role  A role names no person, and a
 *                       parent who checked their own child in needs to see
 *                       that it was a parent who did it.
 *   coaching_requests.goals  Free text, but the REQUESTER writes it, and a
 *                       parent can be the requester (requested_by_role
 *                       carries 'parent'). Withholding a family's own words
 *                       from them would be inventing a rule, not applying
 *                       one. The case where a coach wrote it is real and
 *                       unresolved; flagged rather than guessed at.
 *   the class catalogue itself  Not filtered here. A family browses it to
 *                       register against it; narrowing it is a product
 *                       decision, not a privacy one. Two narrowings are
 *                       made: a cancelled class that has ended (lane LC, in
 *                       familyView), and another family's private session
 *                       (SCHED-1 22B-F1, Q3 = A, in familyClasses).
 */
function isFamilyReader(actor: SchedulerActor): boolean {
  return actor.role === 'parent' || actor.role === 'athlete';
}

type FamilyClass = Omit<
  SchedulerClass,
  'scheduled_by_account_id' | 'coach_account_id' | 'covering_coach_account_id'
> & { registered_count: number };

// restore_class's refusals (lane LRC). PROPOSED copy for the owner.
const RESTORE_REFUSAL_MESSAGES = {
  not_office: 'Only the office can restore a cancelled class.',
  not_cancelled: 'This class is not cancelled, so there is nothing to restore.',
} as const;

/* edit_class's refusals (CLASSEDIT-1, 12B-F11). PROPOSED copy for the owner.
   Who may edit is the cancel rule (App Overwatch, GO on #2724, Q1). */
const EDIT_REFUSAL_MESSAGES: Record<Exclude<ClassEditRefusal, 'capacity_below'>, string> = {
  cancelled: 'This class was cancelled.',
  ended: 'This class has ended, so it can no longer be changed.',
  started: 'This class has already started, so only the office can change it now.',
  not_class_coach: "Only this class's coach, its cover coach or the office can change it.",
  cover_too_recent: 'A cover taken in the last hour cannot change this class. Its coach or the office can.',
  private_session_office: 'Only the office can change a private session.',
  coach_office_only: 'Only the office can change who coaches a class.',
  changed: 'This class was changed by someone else. Here it is now.',
  private_session_fields: 'A private session keeps its title, capacity and coach. Only its start, end and place can change.',
  attendance_taken: 'Attendance has been taken for this class, so it can no longer be changed.',
  session_tied: 'A session is tied to this class, so its start and end cannot change.',
  // 36-F4, App Overwatch's words on #2738.
  time_passed: 'That time has already passed. Pick a later one.',
  // PR d item 3: the limit booking holds a private session to.
  session_too_long: `A private session can be at most ${SESSION_MAX_MINUTES} minutes long.`,
};

const EDIT_FORBIDDEN: ReadonlySet<ClassEditRefusal> = new Set<ClassEditRefusal>([
  'not_class_coach', 'cover_too_recent', 'private_session_office', 'coach_office_only',
]);

function capacityBelowMessage(registered: number): string {
  return registered === 1
    ? '1 athlete is registered. Capacity cannot be lower than that.'
    : `${registered} athletes are registered. Capacity cannot be lower than that.`;
}

/* The six fields of a class an edit sends, twice: as changed, and as the form
   was opened on them (`opened`), each checked as create checks them. */
function readClassEditFields(source: unknown, prefix: string, asNew: boolean): ClassEditFields {
  const value = (source && typeof source === 'object' ? source : {}) as Record<string, unknown>;
  if (asNew) {
    // What the person typed (37-F1): the same words as Create class.
    const typed: ClassEditFields = {
      title: classFieldText(value.title, 'title'),
      start_at: classFieldTime(value.start_at, 'start_at'),
      end_at: classFieldTime(value.end_at, 'end_at'),
      location: classFieldText(value.location, 'location'),
      capacity: classFieldPlaces(value.capacity),
      coach_account_id: classFieldText(value.coach_account_id, 'coach_account_id'),
    };
    if (Date.parse(typed.end_at) <= Date.parse(typed.start_at)) {
      throw new ValidationError('The class must end after it starts.');
    }
    return typed;
  }
  const field = (name: string) => (prefix ? `${prefix}.${name}` : name);
  const fields: ClassEditFields = {
    title: requiredString(value.title, field('title')),
    start_at: toIso(value.start_at, field('start_at')),
    end_at: toIso(value.end_at, field('end_at')),
    location: requiredString(value.location, field('location')),
    capacity: requiredInt(value.capacity, field('capacity')),
    coach_account_id: requiredString(value.coach_account_id, field('coach_account_id')),
  };
  return fields;
}

function cancelActor(actor: SchedulerActor): CancelActor {
  return { accountId: actor.accountId, isOffice: canManageAll(actor), isCoach: actor.role === 'coach' };
}

/* Whether this staff member may cancel each class now (#1536, #1595): the
   same rule cancel_class enforces (schedulerCancelRule), sent so the screen
   offers the button only where the server would accept it. Never sent to a
   family (familyClass names its fields). The cover audit is read only for
   classes this coach covers and does not otherwise run. */
async function cancellableClassIds(actor: SchedulerActor, classes: SchedulerClass[]): Promise<Set<string>> {
  const who = cancelActor(actor);
  const coverOnly = who.isOffice
    ? []
    : classes.filter((item) => item.covering_coach_account_id === actor.accountId
      && item.coach_account_id !== actor.accountId
      && item.scheduled_by_account_id !== actor.accountId);
  const audits = await listLatestClassCoverAudits(actor.organizationId, coverOnly.map((item) => item.class_id));
  const nowMs = Date.now();
  const allowed = new Set<string>();
  for (const item of classes) {
    const coverMs = coverTakenAtMs(item, audits.get(item.class_id) ?? null);
    if (classCancelRefusal(who, item, coverMs, nowMs) === null) allowed.add(item.class_id);
  }
  return allowed;
}

/* Built by naming what stays rather than by deleting what goes -- an
   allowlist, for the reason intake.ts's waiver projection gives: a column a
   later migration adds must not reach a family by default. Rest-destructuring
   would make every future field family-visible on the day it is added. */
function familyClass(item: SchedulerClass & { registered_count: number }): FamilyClass {
  return {
    class_id: item.class_id,
    title: item.title,
    start_at: item.start_at,
    end_at: item.end_at,
    location: item.location,
    capacity: item.capacity,
    status: item.status,
    created_at: item.created_at,
    updated_at: item.updated_at,
    registered_count: item.registered_count,
    // Set only on the family's own private session (familyClasses), so the
    // page offers it no Register; the id is of a request this reader can read.
    coaching_request_id: item.coaching_request_id ?? null,
  };
}

/* SCHED-1 22B-F1 (Overwatch Q3 = A, (b)): a private session reaches a family
   only for its own athlete -- the one whose coaching request it was booked by,
   among the requests this reader can already read. Staff see every class. */
function familyClasses(classes: SchedulerClass[], ownRequests: SchedulerCoachingRequest[]): SchedulerClass[] {
  const own = new Set(ownRequests.map((row) => row.request_id));
  return classes.filter((item) => !item.coaching_request_id || own.has(item.coaching_request_id));
}

type FamilyRegistration = Omit<
  SchedulerRegistration,
  'requested_by_account_id' | 'parent_reviewer_account_id'
> & {
  /** Whether cancel_registration would accept it from this reader now (SCHED-1, 22A-F1). */
  can_cancel: boolean;
};

/* WHO MAY CANCEL A CLASS REGISTRATION (SCHED-1 22A-F1; Overwatch GO on PR a,
   Q1 = A). The family, with the reach register_class gives it: an athlete their
   own registration, a guardian a linked child's (assertCanActOnAthlete). Staff
   get no cancel. Only a registered or waitlisted row, only before its class
   starts, and never on a cancelled class. A family reader's store is already
   scoped to its own athletes (filterStateForActor), so this reads only the row
   and its class. cancel_registration enforces the same, on the database clock. */
function canCancelRegistration(
  row: Pick<SchedulerRegistration, 'status' | 'class_id'>,
  classItem: Pick<SchedulerClass, 'status' | 'start_at'> | undefined,
  nowMs: number,
  marked: boolean,
): boolean {
  if (row.status !== 'registered' && row.status !== 'waitlisted') return false;
  // A booking with a mark on the class register stays (cancelSchedulerRegistration).
  if (marked) return false;
  if (!classItem || classItem.status === 'cancelled') return false;
  const startsMs = parseInstantAsGymTime(classItem.start_at)?.getTime();
  return startsMs !== undefined && startsMs > nowMs;
}

function familyRegistration(
  row: SchedulerRegistration,
  classItem: Pick<SchedulerClass, 'status' | 'start_at'> | undefined,
  nowMs: number,
  marked: boolean,
): FamilyRegistration {
  return {
    can_cancel: canCancelRegistration(row, classItem, nowMs, marked),
    registration_id: row.registration_id,
    class_id: row.class_id,
    athlete_id: row.athlete_id,
    requested_by_role: row.requested_by_role,
    parent_reviewed: row.parent_reviewed,
    parent_reviewed_at: row.parent_reviewed_at,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

type FamilyCoachingRequest = Omit<
  SchedulerCoachingRequest,
  'requested_by_account_id' | 'assigned_coach_account_id'
> & {
  /** Whether withdraw_coaching_request would accept it from this reader. */
  can_withdraw: boolean;
  /** The coach who took an approved request, as a display name only, never the
      id or login (SCHED-1 20A-F1; OD-2026-10-06-025 ruling 2). Null otherwise. */
  assigned_coach_name: string | null;
};

function familyCoachingRequest(
  row: SchedulerCoachingRequest,
  actor: SchedulerActor,
  coachNames: ReadonlyMap<string, string>,
): FamilyCoachingRequest {
  return {
    can_withdraw: canWithdrawCoachingRequest(actor, row),
    assigned_coach_name: row.status === 'approved' && row.assigned_coach_account_id
      ? coachNames.get(row.assigned_coach_account_id) ?? null
      : null,
    request_id: row.request_id,
    athlete_id: row.athlete_id,
    requested_by_role: row.requested_by_role,
    preferred_at: row.preferred_at,
    goals: row.goals,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

type FamilyAttendance = Omit<SchedulerAttendance, 'checked_in_by_account_id' | 'note'>;

function familyAttendance(row: SchedulerAttendance): FamilyAttendance {
  return {
    attendance_id: row.attendance_id,
    class_id: row.class_id,
    athlete_id: row.athlete_id,
    status: row.status,
    method: row.method,
    checked_in_by_role: row.checked_in_by_role,
    checked_in_at: row.checked_in_at,
    updated_at: row.updated_at,
  };
}

/* A register row for an athlete the coach running the class does not
   otherwise reach: who, which class, what status -- nothing a coach or a
   family wrote, and no family account identifier (an account_id can be a
   login email). */
function registerOnlyRegistration(row: SchedulerRegistration): SchedulerRegistration {
  // undefined, so JSON drops the field rather than sending an empty one.
  return { ...row, requested_by_account_id: '', parent_reviewer_account_id: undefined };
}

function registerOnlyAttendance(row: SchedulerAttendance): SchedulerAttendance {
  return { ...row, note: '', checked_in_by_account_id: '' };
}

/* A CANCELLED CLASS, AS A FAMILY READS IT (lane LC; Jason, 2026-10-22: "then
   classes need to be able to be canceled"). For a parent or an athlete:
   - a cancelled class that has ended is not sent, nor are its registrations,
     so it drops off their /schedule lists. A cancelled class still to come,
     or still running, is sent and reads as cancelled, as before.
   - no attendance mark on a cancelled class is sent, so the parent
     Attendance tab and its counts, and the athlete's records, stop counting
     it.
   Nothing is deleted: every row stays, and staff (the branches above) still
   read them all, under "Past and cancelled". */
function familyView(store: SchedulerStore, nowMs: number): SchedulerStore {
  const cancelled = store.classes.filter((item) => item.status === 'cancelled');
  const cancelledIds = new Set(cancelled.map((item) => item.class_id));
  const endedIds = new Set(cancelled
    .filter((item) => (parseInstantAsGymTime(item.end_at)?.getTime() ?? Number.POSITIVE_INFINITY) <= nowMs)
    .map((item) => item.class_id));
  return {
    classes: store.classes.filter((item) => !endedIds.has(item.class_id)),
    registrations: store.registrations.filter((row) => !endedIds.has(row.class_id)),
    coaching_requests: store.coaching_requests,
    attendance: store.attendance.filter((row) => !cancelledIds.has(row.class_id)),
  };
}

function filterStateForActor(
  actor: SchedulerActor,
  store: SchedulerStore,
  parentAthleteIds: string[],
  coachAthleteIds: string[],
): SchedulerStore {
  const classes = store.classes;

  if (canManageAll(actor)) {
    return { ...store, classes };
  }

  if (actor.role === 'coach') {
    const coachOwnedClassIds = new Set(
      store.classes
        .filter((item) => actorRunsClass(actor, item))
        .map((item) => item.class_id),
    );

    const coachReachableAthleteIds = new Set(coachAthleteIds);

    return {
      classes,
      /* THE CLASS REGISTER, AND WHAT STAYS WITH THE ATHLETE'S OWN COACH.

         History: ownership alone used to be the whole filter, and cover_class
         lets any coach make themselves covering coach with one POST, so one
         POST bought every registration and attendance row -- notes included --
         for any class. The fix scoped both collections to reachable athletes.

         OD-2026-10-07-008 ruling 4 then made the class the unit of reach for
         the register: the coach, cover or scheduler marks every athlete
         registered to it, and cannot take a register they cannot see. Overwatch
         option B (2026-10-09) settled how much of it they see: on a class they
         run, every registration and every attendance STATUS (names-and-status,
         OD-2026-10-07-011 ruling 1). What a coach wrote about a child -- the
         attendance note -- and the family's account identifiers stay with
         athletes the reader reaches (CL-A2, #1266): since issue #1480, every
         live athlete of the coach's own gym. A self-granted cover is now
         visible as an audit row (cover_class, route-survey B6). */
      registrations: store.registrations
        .filter((row) => coachOwnedClassIds.has(row.class_id))
        .map((row) => (coachReachableAthleteIds.has(row.athlete_id) ? row : registerOnlyRegistration(row))),
      // Coaching requests carry an athlete_id and no class_id, so they are
      // scoped by athlete-reachability -- the same dimension the parent and
      // athlete branches use -- not by class ownership. For a coach that is
      // the live athletes of their own gym (issue #1480); a deleted athlete's
      // request, or a row naming no live athlete, is not handed over.
      coaching_requests: store.coaching_requests.filter((row) => coachReachableAthleteIds.has(row.athlete_id)),
      attendance: store.attendance
        .filter((row) => coachOwnedClassIds.has(row.class_id))
        .map((row) => (coachReachableAthleteIds.has(row.athlete_id) ? row : registerOnlyAttendance(row))),
    };
  }

  const family = familyView(store, Date.now());

  if (actor.role === 'parent') {
    const allowed = new Set(parentAthleteIds);
    const coachingRequests = family.coaching_requests.filter((row) => allowed.has(row.athlete_id));
    return {
      classes: familyClasses(family.classes, coachingRequests),
      registrations: family.registrations.filter((row) => allowed.has(row.athlete_id)),
      coaching_requests: coachingRequests,
      attendance: family.attendance.filter((row) => allowed.has(row.athlete_id)),
    };
  }

  if (actor.role === 'athlete') {
    if (!actor.athleteId) {
      return { classes: familyClasses(family.classes, []), registrations: [], coaching_requests: [], attendance: [] };
    }
    const coachingRequests = family.coaching_requests.filter((row) => row.athlete_id === actor.athleteId);
    return {
      classes: familyClasses(family.classes, coachingRequests),
      registrations: family.registrations.filter((row) => row.athlete_id === actor.athleteId),
      coaching_requests: coachingRequests,
      attendance: family.attendance.filter((row) => row.athlete_id === actor.athleteId),
    };
  }

  return { classes, registrations: [], coaching_requests: [], attendance: [] };
}

/**
 * Which of these athletes are adults, by date of birth read here and never
 * returned (the same pattern as athleteTrackStart.ts). Same organization and
 * the same athletes the caller's registrations already name; an athlete not
 * found, or with no usable date of birth, is NOT in the set (treated as a
 * minor, OD-2026-10-04-010). A failed read answers the same way, so the
 * parent-review line stays.
 */
async function adultAthleteIds(organizationId: string, athleteIds: string[]): Promise<Set<string>> {
  const adults = new Set<string>();
  if (athleteIds.length === 0) return adults;
  try {
    const rows = await query<{ athlete_id: string; dob: string | null }>(
      `select athlete_id, to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes
        where organization_id = $1 and athlete_id = any($2::text[]) and deleted_at is null`,
      [organizationId, athleteIds],
    );
    const now = new Date();
    for (const row of rows) if (!isMinor(row.dob, now)) adults.add(row.athlete_id);
  } catch {
    // Unknown counts as a minor: nothing is hidden on a failed read.
  }
  return adults;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    const role = principal.role;
    if (role === 'board') {
      throw new Error('Forbidden: Board role is aggregate-only');
    }
    const actor: SchedulerActor = {
      accountId: principal.accountId,
      role,
      organizationId: principal.organizationId,
      athleteId: principal.athleteId,
    };

    normalizeRole(actor.role);
    /* Who this read is for, said where the route-gate convention can see it.
       Until issue #1480 PR B2 the coach branch reached athleteIdsForCoach,
       which the convention counts as a gate; a coach's reach is now the gym's
       live roster, so the roles are named here. The specific refusals above
       (board, normalizeRole) still answer first. */
    requireRole(principal, ['athlete', 'parent', 'coach', 'organization_admin', 'admin']);

    /* What this read covers (SCHEDWIN-1): the whole history unless the screen
       asks for less; a bad ask is a 400 here, before anything is read. The
       store is narrowed in SQL; every role filter and projection below runs on
       it unchanged, so a narrowed answer is a subset of the whole one. The seat
       count stays whole too: a class read comes with all of its registrations. */
    const scope = parseSchedulerReadScope(request.nextUrl.searchParams);
    const store = await listSchedulerStore(actor.organizationId, scope);
    const [parentAthleteIds, coachAthleteIds] = await Promise.all([
      getParentAthleteIds(actor),
      getCoachAthleteIds(actor),
    ]);
    const filtered = filterStateForActor(actor, store, parentAthleteIds, coachAthleteIds);
    const classes = decorateClasses(filtered.classes, store);

    // The field projection runs AFTER filterStateForActor, not inside it,
    // because the coach branch reads coach_account_id and
    // covering_coach_account_id to work out which classes it owns. Narrowing
    // earlier would have taken the coach's own ownership test away from it.
    const family = isFamilyReader(actor);
    const cancellable = family ? new Set<string>() : await cancellableClassIds(actor, classes);
    // parent_review_applies: false only for an adult's own registration, where
    // a parent's review has no meaning. viewer_is_adult: an athlete reading
    // their own schedule. Booleans only; no date of birth leaves the server.
    const adults = await adultAthleteIds(actor.organizationId, [
      ...new Set([...filtered.registrations.map((row) => row.athlete_id), ...(actor.role === 'athlete' && actor.athleteId ? [actor.athleteId] : [])]),
    ]);
    const classById = new Map(filtered.classes.map((item) => [item.class_id, item]));
    const readAtMs = Date.now();
    // Read only for a family, and only for the approved requests it can already see.
    // A failed read leaves the name unknown (null) rather than failing the schedule.
    const coachNames = family
      ? await listCoachDisplayNames(actor.organizationId, filtered.coaching_requests.flatMap((row) => (
        row.status === 'approved' && row.assigned_coach_account_id ? [row.assigned_coach_account_id] : []
      ))).catch((error: unknown) => {
        console.error('scheduler GET: coach names could not be read', { errorClass: error instanceof Error ? error.name : typeof error });
        return new Map<string, string>();
      })
      : new Map<string, string>();
    const markedKeys = new Set(filtered.attendance.map((row) => `${row.class_id}\u0000${row.athlete_id}`));
    const registrations = (family
      ? filtered.registrations.map((row) => familyRegistration(
        row,
        classById.get(row.class_id),
        readAtMs,
        markedKeys.has(`${row.class_id}\u0000${row.athlete_id}`),
      ))
      : filtered.registrations).map((row) => ({
      ...row,
      parent_review_applies: !adults.has(row.athlete_id),
    }));

    return NextResponse.json({
      ok: true,
      role: actor.role,
      athlete_id: actor.athleteId,
      viewer_is_adult: actor.role === 'athlete' && actor.athleteId ? adults.has(actor.athleteId) : false,
      classes: family ? classes.map(familyClass) : classes.map((item) => ({ ...item, can_cancel: cancellable.has(item.class_id) })),
      registrations,
      coaching_requests: family
        ? filtered.coaching_requests.map((row) => familyCoachingRequest(row, actor, coachNames))
        : filtered.coaching_requests,
      attendance: family ? filtered.attendance.map(familyAttendance) : filtered.attendance,
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    const role = principal.role;
    if (role === 'board') {
      throw new Error('Forbidden: Board role is aggregate-only');
    }
    const actor: SchedulerActor = {
      accountId: principal.accountId,
      role,
      organizationId: principal.organizationId,
      athleteId: principal.athleteId,
    };
    const actorRole = normalizeRole(actor.role);

    const body = (await request.json()) as {
      action?: SchedulerAction;
      class_id?: string;
      athlete_id?: string;
      title?: string;
      start_at?: string;
      end_at?: string;
      location?: string;
      capacity?: number;
      length_minutes?: number;
      preferred_at?: string;
      goals?: string;
      registration_id?: string;
      request_id?: string;
      decision?: string;
      assigned_coach_account_id?: string;
      /** create_class: the coach who runs it (lane L31 P6). */
      coach_account_id?: string;
      /** create_class, repeat weekly (lane LW): one of these two, with request_key. */
      repeat_weeks?: number;
      repeat_until?: string;
      request_key?: string;
      /** create_class: the session plan this class runs (lane W4-5, SP-3), or none. */
      script_id?: string;
      /** edit_class: the class's six fields as the form was opened on them (CLASSEDIT-1). */
      opened?: Partial<Record<keyof ClassEditFields, unknown>>;
      status?: 'present' | 'absent' | 'excused';
      note?: string;
      entries?: Array<{
        athlete_id?: string;
        status?: 'present' | 'absent' | 'excused';
        note?: string;
      }>;
    };

    const action = body.action;
    if (!action) throw new Error('Missing action');

    if (action === 'create_class') {
      if (!(actor.role === 'coach' || canManageAll(actor))) {
        throw new Error('Forbidden: only coach/admin can schedule classes');
      }

      // 37-F1: the class field words, the same as Edit class.
      const title = classFieldText(body.title, 'title');
      const startAt = classFieldTime(body.start_at, 'start_at');
      const endAt = classFieldTime(body.end_at, 'end_at');
      const location = classFieldText(body.location, 'location');
      const capacity = classFieldPlaces(body.capacity);

      // WHO RUNS IT (lane L31 P6, Overwatch Q4). An admin is not a coach, and a
      // class an admin scheduled used to name the admin as its coach until a
      // coach pressed Cover. The admin now names the class coach, one of the
      // gym's active coaches (the set review_coaching_request accepts). A
      // coach schedules the classes they run themselves.
      const namedCoach = typeof body.coach_account_id === 'string' ? body.coach_account_id.trim() : '';
      let coachAccountId = actor.accountId;
      if (canManageAll(actor)) {
        if (!namedCoach) throw new ValidationError(CLASS_FIELD_WORDS.coach_account_id);
        await assertActiveCoachAccount(actor.organizationId, namedCoach, 'coach_account_id');
        coachAccountId = namedCoach;
      } else if (namedCoach && namedCoach !== actor.accountId) {
        throw new Error('Forbidden: a coach schedules the classes they run themselves');
      }

      // A class that ends before it starts, repeated, is twelve of them.
      if (Date.parse(endAt) <= Date.parse(startAt)) {
        throw new ValidationError('The class must end after it starts.');
      }

      // THE PLAN IT RUNS (lane W4-5, SP-3), or none. Whoever may schedule this
      // class may link any plan of the gym: a coach or organization admin already
      // reads every plan of the gym by id (app/api/pilot/session-scripts/route.ts,
      // the GET), so a link reveals nothing new. An older version of a plan may be
      // linked: SP-4 is to start the newest version of its lineage (W4-5 plan,
      // finding 9). A RETIRED plan is not (App Overwatch on #2238, 7211257563:
      // "A, refuse it"). Another gym's plan or an unknown id (CLASS_PLAN_NOT_FOUND)
      // and a retired plan (CLASS_PLAN_RETIRED) are refused by
      // createSchedulerClasses.
      const rawScriptId: unknown = body.script_id;
      let scriptId: string | null = null;
      if (rawScriptId !== undefined && rawScriptId !== null) {
        if (typeof rawScriptId !== 'string') throw new ValidationError('script_id must be text');
        scriptId = rawScriptId.trim() || null;
      }

      // REPEAT WEEKLY (lane LW): the same weekday and gym time each week, every
      // class ordinary and independent, all created or none.
      const repeating = body.repeat_weeks !== undefined || body.repeat_until !== undefined;
      const requestKey = readRequestKey(body.request_key, repeating);
      const plan = weeklyClassDates(
        { start: new Date(startAt), end: new Date(endAt) },
        readRepeat(body.repeat_weeks, body.repeat_until),
      );
      if (!plan.ok) throw new ValidationError(plan.error);

      const now = new Date().toISOString();
      const classRecords: SchedulerClass[] = plan.classes.map((times, week) => ({
        class_id: classIdFor(actor, requestKey, week),
        title,
        start_at: times.start.toISOString(),
        end_at: times.end.toISOString(),
        location,
        capacity,
        scheduled_by_account_id: actor.accountId,
        coach_account_id: coachAccountId,
        status: 'open',
        created_at: now,
        updated_at: now,
        // Every class of a repeat runs the same plan.
        script_id: scriptId,
      }));

      const outcome = await createSchedulerClasses(actor.organizationId, classRecords);

      return NextResponse.json({
        ok: true,
        class_id: classRecords[0].class_id,
        class_ids: classRecords.map((item) => item.class_id),
        // A retry of a submit that already landed: nothing new was made.
        already_created: outcome === 'already_created',
      });
    }

    if (action === 'cover_class') {
      if (!(actor.role === 'coach' || canManageAll(actor))) {
        throw new Error('Forbidden: only coach/admin can cover classes');
      }
      const classId = requiredString(body.class_id, 'class_id');
      const existingClass = await getSchedulerClassById(actor.organizationId, classId);
      if (!existingClass) {
        throw new Error('Missing class record');
      }
      // Covering hands a coach the class register (its registrations and
      // attendance); a cancelled class has no register to take (#1536 review).
      if (existingClass.status === 'cancelled') {
        throw new ValidationError('This class was cancelled.');
      }
      // A private session keeps the coach the office approved (SCHED-1 22B-F1,
      // Overwatch Q3 = A, (c)): covering it would hand another coach a 1:1 with
      // a minor that no admin chose.
      if (existingClass.coaching_request_id) {
        return NextResponse.json({ error: 'A private session keeps the coach the office assigned.' }, { status: 409 });
      }
      // Route-survey B6: any coach can name themselves covering coach with
      // one POST, and covering a class is what hands them its whole register
      // (resolveRegisterMark). No approval step by ruling; the audit row is
      // what makes a self-grant visible, so it records who held cover before.
      // It is written in the cover's own transaction, not best-effort: the
      // cancel rule reads it for how long the cover has been held (#1595).
      await setSchedulerClassCover(actor.organizationId, classId, actor.accountId, new Date().toISOString(), {
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: actor.organizationId,
        entity_type: 'scheduler_class',
        entity_id: classId,
        details: {
          action: 'cover_class',
          class_id: classId,
          previous_covering_coach_account_id: existingClass.covering_coach_account_id ?? null,
          covering_coach_account_id: actor.accountId,
        },
        shadow_mirror: false,
      });

      return NextResponse.json({ ok: true, class_id: classId });
    }

    if (action === 'cancel_class') {
      // #1536, #1595 (Jason's rulings on #1550): the class's own coach, its
      // cover coach once the cover is an hour old, or the office. Before the
      // start, any of them; after it, the office only (Jason, 2026-10-22:
      // "then classes need to be able to be canceled"). A soft cancel:
      // registrations, attendance and history are kept, families read the
      // class as cancelled, and its marks stop counting in the class-mark
      // readers (lane LC). The per-day view, pilot.attendance_reconciled,
      // still counts them until a view migration.
      if (!(actor.role === 'coach' || canManageAll(actor))) {
        throw new ForbiddenError(CANCEL_REFUSAL_MESSAGES.not_class_coach);
      }
      const classId = requiredString(body.class_id, 'class_id');
      const classItem = await getSchedulerClassById(actor.organizationId, classId);
      if (!classItem) {
        throw new Error('Missing class record');
      }
      const audits = await listLatestClassCoverAudits(actor.organizationId, [classId]);
      const refusal = classCancelRefusal(
        cancelActor(actor),
        classItem,
        coverTakenAtMs(classItem, audits.get(classId) ?? null),
        Date.now(),
      );
      if (refusal === 'not_class_coach' || refusal === 'cover_too_recent') {
        throw new ForbiddenError(CANCEL_REFUSAL_MESSAGES[refusal]);
      }
      if (refusal) {
        throw new ValidationError(CANCEL_REFUSAL_MESSAGES[refusal]);
      }

      // Allowed only as the cover coach: the update re-checks the cover.
      const office = canManageAll(actor);
      const coverOnly = !office
        && classItem.coach_account_id !== actor.accountId
        && classItem.scheduled_by_account_id !== actor.accountId;
      // For the audit row: whether this cancel came after the start.
      const start = parseInstantAsGymTime(classItem.start_at);
      const afterStart = !start || start.getTime() <= Date.now();
      const cancelled = await cancelSchedulerClass(
        actor.organizationId,
        classId,
        new Date().toISOString(),
        coverOnly ? actor.accountId : undefined,
        office,
      );
      if (!cancelled) {
        // Lost a race (#1595): to another cancel, to the class's start, or
        // to another coach taking the cover. The office's cancel is not
        // stopped by the start, so only the first can refuse it.
        const now = await getSchedulerClassById(actor.organizationId, classId);
        if (now?.status === 'cancelled') throw new ValidationError(CANCEL_REFUSAL_MESSAGES.cancelled);
        if (!now) throw new Error('Missing class record');
        if (coverOnly && now?.covering_coach_account_id !== actor.accountId) {
          throw new ForbiddenError(CANCEL_REFUSAL_MESSAGES.not_class_coach);
        }
        throw new ValidationError(CANCEL_REFUSAL_MESSAGES.started);
      }

      await auditSchedulerEvent({
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: actor.organizationId,
        entity_type: 'scheduler_class',
        entity_id: classId,
        details: {
          action: 'cancel_class',
          class_id: classId,
          previous_status: classItem.status,
          after_start: afterStart,
        },
        shadow_mirror: false,
      });

      return NextResponse.json({ ok: true, class_id: classId, status: 'cancelled' });
    }

    if (action === 'restore_class') {
      // Lane LRC (Jason, 2026-10-22: "go with your recommendation build
      // restore class"): the undo for a cancel, for the office only, before or
      // after the start. The class reads open (or full) again, and everything
      // a cancel stopped counting counts again, because every reader skips a
      // class by its status. Nothing else is changed. Audited like a cancel.
      if (!canManageAll(actor)) {
        throw new ForbiddenError(RESTORE_REFUSAL_MESSAGES.not_office);
      }
      const classId = requiredString(body.class_id, 'class_id');
      const classItem = await getSchedulerClassById(actor.organizationId, classId);
      if (!classItem) {
        throw new Error('Missing class record');
      }
      if (classItem.status !== 'cancelled') {
        throw new ValidationError(RESTORE_REFUSAL_MESSAGES.not_cancelled);
      }
      const start = parseInstantAsGymTime(classItem.start_at);
      const afterStart = !start || start.getTime() <= Date.now();
      const restored = await restoreSchedulerClass(actor.organizationId, classId, new Date().toISOString());
      if (!restored) {
        // Lost a race to another restore: the update found it not cancelled.
        throw new ValidationError(RESTORE_REFUSAL_MESSAGES.not_cancelled);
      }

      await auditSchedulerEvent({
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: actor.organizationId,
        entity_type: 'scheduler_class',
        entity_id: classId,
        details: {
          action: 'restore_class',
          class_id: classId,
          previous_status: classItem.status,
          status: restored,
          after_start: afterStart,
        },
        shadow_mirror: false,
      });

      return NextResponse.json({ ok: true, class_id: classId, status: restored });
    }

    if (action === 'edit_class') {
      // CLASSEDIT-1 (12B-F11). The roles that may create a class may edit it,
      // with the same organization check (App Overwatch's ruling, wave 3 brief);
      // which classes, by the cancel rule (GO on #2724, Q1), decided in
      // editSchedulerClass under the class row lock. Registrations, attendance,
      // cover, the linked plan and any session tied to it stay. No email or
      // message is sent.
      if (!(actor.role === 'coach' || canManageAll(actor))) {
        throw new ForbiddenError(EDIT_REFUSAL_MESSAGES.not_class_coach);
      }
      const classId = requiredString(body.class_id, 'class_id');
      const next = readClassEditFields(body, '', true);
      const opened = readClassEditFields(body.opened, 'opened', false);
      const classItem = await getSchedulerClassById(actor.organizationId, classId);
      if (!classItem) {
        throw new Error('Missing class record');
      }
      // A new coach is one of the gym's active coaches, the create check. Only
      // the office may name one; a coach's attempt is refused under the lock.
      // Checked against both the row read here and the form, so a coach named
      // again after another edit changed it is checked too (reviewer 2 nit).
      if (canManageAll(actor) && (next.coach_account_id !== classItem.coach_account_id
        || next.coach_account_id !== opened.coach_account_id)) {
        await assertActiveCoachAccount(actor.organizationId, next.coach_account_id, 'coach_account_id');
      }
      const audits = await listLatestClassCoverAudits(actor.organizationId, [classId]);
      const result = await editSchedulerClass({
        organizationId: actor.organizationId,
        classId,
        actor: cancelActor(actor),
        coverAudit: audits.get(classId) ?? null,
        opened,
        next,
        updatedAt: new Date().toISOString(),
        audit: ({ before, after, movedUp }) => ({
          event_type: 'update',
          actor_account_id: actor.accountId,
          actor_role: actor.role,
          organization_id: actor.organizationId,
          entity_type: 'scheduler_class',
          entity_id: classId,
          details: {
            action: 'edit_class',
            class_id: classId,
            before,
            after,
            moved_up: movedUp.map((row) => ({ registration_id: row.registrationId, athlete_id: row.athleteId })),
          },
          shadow_mirror: false,
        }),
      });
      if (result.outcome === 'not_found') {
        throw new Error('Missing class record');
      }
      if (result.outcome === 'refused') {
        if (result.refusal === 'changed') {
          return NextResponse.json(
            { error: EDIT_REFUSAL_MESSAGES.changed, code: 'CLASS_CHANGED', class_id: classId, current: result.current },
            { status: 409 },
          );
        }
        if (result.refusal === 'capacity_below') {
          throw new ValidationError(capacityBelowMessage(result.registered), 'CLASS_CAPACITY_BELOW_REGISTERED');
        }
        if (EDIT_FORBIDDEN.has(result.refusal)) {
          throw new ForbiddenError(EDIT_REFUSAL_MESSAGES[result.refusal]);
        }
        throw new ValidationError(EDIT_REFUSAL_MESSAGES[result.refusal]);
      }
      if (result.outcome === 'unchanged') {
        return NextResponse.json({ ok: true, class_id: classId, changed: false, status: result.status, moved_up: 0 });
      }
      // moved_up: how many waitlisted athletes a raised capacity seated (Q3 = A).
      return NextResponse.json({
        ok: true,
        class_id: classId,
        changed: true,
        status: result.status,
        moved_up: result.movedUp.length,
      });
    }

    if (action === 'register_class') {
      const classId = requiredString(body.class_id, 'class_id');

      let athleteId = body.athlete_id?.trim() || '';
      if (actor.role === 'athlete') {
        athleteId = actor.athleteId ?? '';
      }
      if (!athleteId) throw new Error('Missing athlete_id');

      await assertCanActOnAthlete(actor, athleteId);

      const now = new Date().toISOString();

      // registerForClassTransactionally locks the class row and does the
      // already-registered/capacity check and the insert inside one
      // transaction, closing a race where two concurrent requests could
      // previously both pass the checks before either committed (duplicate
      // registrations, or overbooking past capacity).
      const result = await registerForClassTransactionally(actor.organizationId, classId, athleteId, {
        registration_id: randomUUID(),
        class_id: classId,
        athlete_id: athleteId,
        requested_by_role: actorRole,
        requested_by_account_id: actor.accountId,
        // true means "a parent has reviewed this registration" (see
        // markSchedulerRegistrationReviewed). Only a parent registering their
        // own child satisfies that at insert time; an athlete self-registering
        // is exactly the case the review step exists for.
        parent_reviewed: actor.role === 'parent',
        parent_reviewed_at: actor.role === 'parent' ? now : undefined,
        parent_reviewer_account_id: actor.role === 'parent' ? actor.accountId : undefined,
        created_at: now,
        updated_at: now,
      });

      if (result.outcome === 'class_not_found') {
        throw new Error('Missing class record');
      }
      if (result.outcome === 'class_cancelled') {
        return NextResponse.json({ error: 'This class was cancelled.' }, { status: 409 });
      }
      // SCHED-1 (20A-F2): checked under the class row lock, on the database clock.
      if (result.outcome === 'class_ended') {
        return NextResponse.json({ error: 'This class has ended.' }, { status: 409 });
      }
      // SCHED-1 22B-F1 (Overwatch Q3 = A, (a)): read under the class row lock.
      // A family answers the words only for its own athlete's session; for
      // another family's, which it cannot read (b), it hears an unknown class.
      if (result.outcome === 'private_session') {
        const familyReads = actor.role === 'athlete'
          ? Boolean(actor.athleteId) && result.sessionAthleteId === actor.athleteId
          : actor.role !== 'parent' || (await getParentAthleteIds(actor)).includes(result.sessionAthleteId ?? '');
        if (!familyReads) throw new Error('Missing class record');
        return NextResponse.json({ error: 'This is a private session. It takes no other bookings.' }, { status: 409 });
      }
      // A duplicate registration is a caller-visible conflict, not a server
      // fault: thrown here it would carry no jsonError prefix and be masked
      // as a 500, leaving the parent no way to tell they are already signed up.
      if (result.outcome === 'already_registered') {
        return NextResponse.json(
          { error: 'Athlete already registered for this class' },
          { status: 409 },
        );
      }

      // #82 STOP: registration refused by an active all-training hold. 403
      // with the hold's own words -- the explanation was written FOR the
      // athlete, and the lift condition is the teaching moment. The blocked
      // attempt is recorded as a gate evaluation (append-only fact), so
      // "how often is this child trying to come back" is answerable later.
      //
      // Same FK constraint contactClearanceGate.ts already documents:
      // pilot.safety_gate_evaluations references (organization_id,
      // gate_key) in pilot.safety_gates, and that gate row's own migration
      // is a separate operator dispatch from the training-holds migration
      // -- an org can have holds placeable before it has the gate row.
      // Recording is therefore best-effort, gated on the row existing,
      // exactly like contactClearanceGate's pattern: the refusal itself,
      // and the explanation written for the athlete, must never depend on
      // whether the evaluations table can accept the write.
      if (result.outcome === 'training_hold') {
        return trainingHoldRefusal(actor, actorRole, athleteId, classId, result, now, 'Class registration refused: active all-training hold');
      }

      // Non-blocking membership flag (capability-network audit finding):
      // registration itself is never refused for a lapsed/ended membership
      // -- only an all-training hold does that, above -- but the coach/admin
      // who just registered this athlete should see it. An athlete/parent
      // registering themself sees it too; that mirrors the training-hold
      // explanation, which is also written to be readable by the family, not
      // hidden from them.
      return NextResponse.json({
        ok: true,
        class_id: classId,
        athlete_id: athleteId,
        status: result.outcome,
        membership_flags: result.membershipFlags,
      });
    }

    if (action === 'cancel_registration') {
      // Who may: canCancelRegistration's comment. Staff never had a cancel and
      // this adds none; they are refused before any row is read, with the same
      // answer as an unknown id (Overwatch GO, Q1 = A: "a refusal returns the
      // same hiddenNotFound as an unknown id").
      if (actor.role !== 'athlete' && actor.role !== 'parent') {
        return hiddenNotFound();
      }
      const registrationId = requiredString(body.registration_id, 'registration_id');

      // A missing id and another family's id answer with the same 404, as
      // parent_review_registration does: a refusal never confirms an id is
      // real. Only a refusal is folded in; a failed lookup stays a fault.
      const registration = await getSchedulerRegistrationById(actor.organizationId, registrationId);
      if (!registration) {
        return hiddenNotFound();
      }
      try {
        await assertCanActOnAthlete(actor, registration.athlete_id);
      } catch (error) {
        const refused = error instanceof ForbiddenError
          || (error instanceof Error && error.message.startsWith('Forbidden'));
        if (refused) return hiddenNotFound();
        throw error;
      }

      const now = new Date().toISOString();
      const result = await cancelSchedulerRegistration(actor.organizationId, registrationId, now);
      if (result.outcome === 'not_found') {
        return hiddenNotFound();
      }
      if (result.outcome === 'class_cancelled') {
        return NextResponse.json({ error: 'This class was cancelled.' }, { status: 409 });
      }
      if (result.outcome === 'class_started') {
        return NextResponse.json({ error: 'This class has already started.' }, { status: 409 });
      }
      if (result.outcome === 'already_cancelled') {
        return NextResponse.json({ error: 'This registration is already cancelled.' }, { status: 409 });
      }
      if (result.outcome === 'already_marked') {
        return NextResponse.json(
          { error: 'This class register already has a mark for this booking, so it cannot be cancelled. Ask your coach.' },
          { status: 409 },
        );
      }

      await auditSchedulerEvent({
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: actor.organizationId,
        entity_type: 'scheduler_registration',
        entity_id: registrationId,
        details: {
          action: 'class_registration_cancelled',
          athlete_id: result.athleteId,
          class_id: result.classId,
          previous_status: result.previousStatus,
          // The waitlisted registration the freed seat went to (Q2 = A).
          ...(result.promoted
            ? { promoted_registration_id: result.promoted.registrationId, promoted_athlete_id: result.promoted.athleteId }
            : {}),
        },
        shadow_mirror: false,
      });

      return NextResponse.json({ ok: true, registration_id: registrationId, status: 'cancelled' });
    }

    if (action === 'parent_review_registration') {
      if (!(actor.role === 'parent' || canManageAll(actor))) {
        throw new Error('Forbidden: only parent/admin can review registrations');
      }

      const registrationId = requiredString(body.registration_id, 'registration_id');

      // A missing id and another family's id answer with the same 404. They
      // used to answer 400 and 403, which let a guardian tell a real
      // registration id from a made-up one. Only the access refusal is
      // folded in: a database fault still surfaces as a fault rather than
      // being dressed up as "not found".
      const registration = await getSchedulerRegistrationById(actor.organizationId, registrationId);
      if (!registration) {
        return hiddenNotFound();
      }

      if (actor.role === 'parent') {
        try {
          await assertActorCanAccessAthlete(actor as never, registration.athlete_id);
        } catch (error) {
          if (error instanceof Error && error.message.startsWith('Forbidden')) {
            return hiddenNotFound();
          }
          throw error;
        }
      }

      await markSchedulerRegistrationReviewed(
        actor.organizationId,
        registrationId,
        actor.accountId,
        new Date().toISOString(),
      );

      return NextResponse.json({ ok: true, registration_id: registrationId });
    }

    if (action === 'request_coaching') {
      let athleteId = body.athlete_id?.trim() || '';
      if (actor.role === 'athlete') {
        athleteId = actor.athleteId ?? '';
      }
      if (!athleteId) throw new Error('Missing athlete_id');

      await assertCanActOnAthlete(actor, athleteId);

      const preferredAt = toIso(body.preferred_at, 'preferred_at');
      const goals = requiredString(body.goals, 'goals');
      const now = new Date().toISOString();

      const coachingRequest: SchedulerCoachingRequest = {
        request_id: randomUUID(),
        athlete_id: athleteId,
        requested_by_role: actorRole,
        requested_by_account_id: actor.accountId,
        preferred_at: preferredAt,
        goals,
        status: 'pending',
        created_at: now,
        updated_at: now,
      };

      await createSchedulerCoachingRequest(actor.organizationId, coachingRequest);

      return NextResponse.json({ ok: true, request_id: coachingRequest.request_id });
    }

    if (action === 'review_coaching_request') {
      // Owner policy (2026-08-14): resolving a 1:1 coaching request is
      // org-admin-only. Coaches may not approve, decline, self-assign, or
      // claim -- so this deliberately does NOT reuse the wider
      // coach-inclusive management checks the class actions carry. A
      // request creates a private adult-to-minor coaching arrangement, and
      // that call sits with the organization, not the coach who would
      // benefit from it.
      if (!canManageAll(actor)) {
        throw new Error('Forbidden: only an organization admin can resolve coaching requests');
      }

      const requestId = typeof body.request_id === 'string' ? body.request_id.trim() : '';
      if (!requestId) {
        throw new Error('Missing request_id');
      }
      const decision = body.decision;
      if (decision !== 'approve' && decision !== 'decline') {
        throw new Error('Unsupported decision: expected "approve" or "decline"');
      }

      const coachingRequest = await getSchedulerCoachingRequestById(actor.organizationId, requestId);
      if (!coachingRequest) {
        throw new Error('Missing coaching request record');
      }
      if (coachingRequest.status !== 'pending') {
        throw new Error('Unsupported: coaching request was already resolved');
      }

      let assignedCoachAccountId: string | null = null;
      // SCHED-1 22B-F1 (Overwatch GO on #2597, Q1 = A): an approval books a
      // private session -- a start, a length (default 60 minutes) and a
      // location the admin names. Read before anything is checked or written.
      let session: { startAt: string; endAt: string; location: string } | null = null;
      if (decision === 'approve') {
        const named = typeof body.assigned_coach_account_id === 'string' ? body.assigned_coach_account_id.trim() : '';
        if (!named) {
          throw new Error('Missing assigned_coach_account_id: an approval must name the coach to assign');
        }
        // The family's preferred time unless the admin names another (the
        // form fills it in; an API caller may leave it out).
        const startAt = body.start_at === undefined ? coachingRequest.preferred_at : toIso(body.start_at, 'start_at');
        const lengthMinutes = body.length_minutes === undefined ? 60 : requiredInt(body.length_minutes, 'length_minutes');
        if (lengthMinutes < 1 || lengthMinutes > SESSION_MAX_MINUTES) {
          throw new ValidationError(`length_minutes must be between 1 and ${SESSION_MAX_MINUTES}`);
        }
        session = {
          startAt,
          endAt: new Date(Date.parse(startAt) + lengthMinutes * 60_000).toISOString(),
          location: requiredString(body.location, 'location'),
        };
        assignedCoachAccountId = named;
        await assertActiveCoachAccount(actor.organizationId, assignedCoachAccountId, 'assigned_coach_account_id');

        // The assignment rides the coach<->athlete access model: the named
        // coach must reach the athlete through assertActorCanAccessAthlete,
        // asked as that coach. Since issue #1480 (OD-2026-10-11-007; applied
        // to 1:1 booking by Overwatch, #1480 Q2) a coach reaches every live
        // athlete of their own gym, so any active coach of the gym may be
        // named. The admin still chooses and approves. This workflow validates
        // rather than grants, and the permanent coach_id is never changed by
        // an approval.
        try {
          await assertActorCanAccessAthlete(
            { accountId: assignedCoachAccountId, role: 'coach', organizationId: actor.organizationId, athleteId: null },
            coachingRequest.athlete_id,
          );
        } catch {
          throw new Error(
            'Forbidden: the selected coach cannot reach this athlete. '
            + 'Choose an active coach of this gym.',
          );
        }
      }

      const resolvedAt = new Date().toISOString();
      if (decision === 'approve' && session && assignedCoachAccountId) {
        const classId = randomUUID();
        const registrationId = randomUUID();
        // One transaction: the request row is locked on 'pending', the hold
        // and the start are checked, then the class, the registration and the
        // approval are written together or not at all.
        const outcome = await approveCoachingRequestWithSession({
          organizationId: actor.organizationId,
          requestId,
          assignedCoachAccountId,
          session: {
            class_id: classId,
            title: 'Private session',
            start_at: session.startAt,
            end_at: session.endAt,
            location: session.location,
            scheduled_by_account_id: actor.accountId,
          },
          // A staff booking, so not parent-reviewed: register_class's rule
          // (reviewed only when a parent books).
          registration: {
            registration_id: registrationId,
            requested_by_role: actorRole,
            requested_by_account_id: actor.accountId,
            parent_reviewed: false,
            created_at: resolvedAt,
            updated_at: resolvedAt,
          },
          resolvedAt,
          // Resolving who may coach a minor 1:1 is a safeguarding-relevant
          // decision; its row names the session it booked.
          audit: {
            event_type: 'update',
            actor_account_id: actor.accountId,
            actor_role: actor.role,
            organization_id: actor.organizationId,
            entity_type: 'scheduler_coaching_request',
            entity_id: requestId,
            details: {
              action: 'coaching_request_approved',
              athlete_id: coachingRequest.athlete_id,
              assigned_coach_account_id: assignedCoachAccountId,
              class_id: classId,
              registration_id: registrationId,
            },
            shadow_mirror: false,
          },
        });
        if (outcome.outcome === 'not_pending') {
          throw new Error('Unsupported: coaching request was already resolved');
        }
        if (outcome.outcome === 'start_passed') {
          return NextResponse.json({ error: 'That start time has already passed. Choose a later time.' }, { status: 409 });
        }
        // Q2 = A: a hold refuses the approval with the hold's words, the same
        // refusal register_class gives; the request stays pending.
        if (outcome.outcome === 'training_hold') {
          return trainingHoldRefusal(
            actor, actorRole, coachingRequest.athlete_id, requestId, outcome, resolvedAt,
            'Coaching request approval refused: active all-training hold',
          );
        }
        return NextResponse.json({
          ok: true,
          request_id: requestId,
          status: 'approved',
          assigned_coach_account_id: assignedCoachAccountId,
          class_id: outcome.classId,
          membership_flags: outcome.membershipFlags,
        });
      }

      // Only a decline reaches here: an approval returned above.
      const applied = await resolveSchedulerCoachingRequest({
        organizationId: actor.organizationId,
        requestId,
        status: decision === 'approve' ? 'approved' : 'declined',
        assignedCoachAccountId,
        resolvedAt,
      });
      // The CAS re-checks 'pending', so two admins racing the same request
      // serialize -- the loser is told it was already resolved rather than
      // silently overwriting the committed decision.
      if (!applied) {
        throw new Error('Unsupported: coaching request was already resolved');
      }

      // Resolving who may coach a minor 1:1 is a safeguarding-relevant
      // decision; it carries the same attribution the coverage grants do.
      await auditSchedulerEvent({
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: actor.organizationId,
        entity_type: 'scheduler_coaching_request',
        entity_id: requestId,
        details: {
          action: decision === 'approve' ? 'coaching_request_approved' : 'coaching_request_declined',
          athlete_id: coachingRequest.athlete_id,
          ...(assignedCoachAccountId ? { assigned_coach_account_id: assignedCoachAccountId } : {}),
        },
        shadow_mirror: false,
      });

      return NextResponse.json({
        ok: true,
        request_id: requestId,
        status: decision === 'approve' ? 'approved' : 'declined',
        ...(assignedCoachAccountId ? { assigned_coach_account_id: assignedCoachAccountId } : {}),
      });
    }

    if (action === 'withdraw_coaching_request') {
      if (actor.role !== 'parent' && actor.role !== 'athlete') {
        throw new Error('Forbidden: only the family can withdraw a coaching request; staff answer it');
      }
      const requestId = typeof body.request_id === 'string' ? body.request_id.trim() : '';
      if (!requestId) {
        throw new Error('Missing request_id');
      }
      const coachingRequest = await getSchedulerCoachingRequestById(actor.organizationId, requestId);
      if (!coachingRequest) {
        throw new Error('Missing coaching request record');
      }
      // Reach first, and a reader who cannot see the athlete is told the same
      // as for an id that does not exist: a refusal here must not confirm
      // that another family's request id is real (C2 review). Only a refusal
      // is translated: a failed lookup underneath stays a 500 and is logged
      // as one (Codex review of #1790).
      try {
        await assertCanActOnAthlete(actor, coachingRequest.athlete_id);
      } catch (error) {
        const refused = error instanceof ForbiddenError
          || (error instanceof Error && error.message.startsWith('Forbidden'));
        if (refused) throw new Error('Missing coaching request record');
        throw error;
      }
      if (actor.role === 'athlete' && coachingRequest.requested_by_account_id !== actor.accountId) {
        throw new Error('Forbidden: an athlete can withdraw only a request they made');
      }
      if (coachingRequest.status !== 'pending') {
        throw new Error('Unsupported: coaching request was already resolved');
      }

      const applied = await withdrawSchedulerCoachingRequest({
        organizationId: actor.organizationId,
        requestId,
        withdrawnAt: new Date().toISOString(),
      });
      // Same CAS as the admin's resolution: lost to an approval or decline
      // committed in between, it says so instead of overwriting it.
      if (!applied) {
        throw new Error('Unsupported: coaching request was already resolved');
      }

      await auditSchedulerEvent({
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: actor.organizationId,
        entity_type: 'scheduler_coaching_request',
        entity_id: requestId,
        details: {
          action: 'coaching_request_withdrawn',
          athlete_id: coachingRequest.athlete_id,
        },
        shadow_mirror: false,
      });

      return NextResponse.json({ ok: true, request_id: requestId, status: 'withdrawn' });
    }

    if (action === 'attendance_checkin') {
      const classId = requiredString(body.class_id, 'class_id');
      const status = attendanceStatus(body.status, 'status');

      let athleteId = body.athlete_id?.trim() || '';
      if (actor.role === 'athlete') {
        athleteId = actor.athleteId ?? '';
      }
      if (!athleteId) {
        throw new Error('Missing athlete_id');
      }

      const isSelf = actor.role === 'athlete';
      // An athlete's own check-in or a parent's on their child (Jason
      // 2026-10-12, issue #1524: "Self check-in, same day only"). Staff -- the
      // coach running the class and the organization admin -- keep the
      // register exactly as before.
      const isFamily = !(actor.role === 'coach' || canManageAll(actor));

      const classItem = await getSchedulerClassById(actor.organizationId, classId);
      if (!classItem) {
        throw new Error('Missing class record');
      }

      const registeredIds = new Set(await listRegisteredAthleteIdsForClass(actor.organizationId, classId));

      let method: SchedulerAttendance['method'];
      if (!isFamily) {
        // The class register: whole class plus walk-ins (resolveRegisterMark).
        method = await resolveRegisterMark(actor, classItem, athleteId, status, registeredIds);
      } else {
        // An athlete's own mark or a parent's mark on their child. Attendance
        // is only recordable for a registered athlete here: an unregistered
        // mark would count in the org summary while appearing on no class
        // roster -- a number no drill-down could explain or correct -- and it
        // is also what let an athlete self-mark 'present' in every class in
        // the gym.
        await assertCanActOnAthlete(actor, athleteId);
        if (!registeredIds.has(athleteId)) {
          throw new Error('Missing registration: athlete is not registered for this class');
        }
        // After who-may-act and the registration, so a refused caller learns
        // nothing new from these two (#1524).
        if (status !== 'present') {
          throw new ValidationError('A family check-in can only say you are here. Absent and Excused are for your coach.');
        }
        // The class's day and today, both as the gym's day (gymTime.ts), never
        // UTC's: an evening class is still today after 8 pm Eastern.
        if (gymDayIso(classItem.start_at) !== gymDayIso(new Date())) {
          throw new ValidationError('Check-in is open on the day of the class only.');
        }
        method = resolveAttendanceMethod(actor, isSelf);
      }
      // After who-may-act, like the family checks above (#1536): nobody marks
      // a register for a class that did not run.
      if (classItem.status === 'cancelled') {
        throw new ValidationError('This class was cancelled.');
      }

      const beyondReach = await athletesBeyondReach(actor, [athleteId]);
      // A family check-in says "I'm here" and nothing else (#1524); the note
      // is the coach's field (privacyTiers.ts), so one sent anyway is dropped.
      const note = !isFamily && typeof body.note === 'string' ? body.note.trim() : '';
      assertNoNoteBeyondReach(beyondReach, athleteId, note);
      // 18A-F5 (CLASSEDIT-1 PR c): a staff mark that sends no note keeps the stored one; the screen
      // sends a note only when the coach changed it, and note: '' erases on purpose. A new row gets ''.
      const noteSent = !isFamily && typeof body.note === 'string';

      const now = new Date().toISOString();

      const attendanceRecord: SchedulerAttendance = {
        attendance_id: randomUUID(),
        class_id: classId,
        athlete_id: athleteId,
        status,
        method,
        checked_in_by_role: actorRole,
        checked_in_by_account_id: actor.accountId,
        note,
        checked_in_at: now,
        updated_at: now,
      };

      // A family write cannot change a coach's or admin's mark
      // (FAMILY_ATTENDANCE_UPSERT_SQL); `recorded: false` says the staff mark
      // stood and nothing changed.
      let recorded = true;
      if (isFamily) {
        recorded = await upsertFamilySchedulerAttendance(actor.organizationId, attendanceRecord);
      } else {
        await upsertSchedulerAttendance(actor.organizationId, attendanceRecord, {
          keepExistingNote: beyondReach.has(athleteId) || !noteSent,
        });
      }

      // OD-2026-10-06-024 ruling 1 ("Warn only, both places"): an active
      // training hold does NOT stop a check-in -- a held athlete may still
      // come in -- but the coach or admin marking them is told. Staff roles
      // only (readStaffHoldWarning returns nothing for an athlete's own
      // check-in or a parent's), read after the mark is stored and never able
      // to fail it. The key is absent when the athlete is not held.
      const [holdRead, restrictionRead] = await Promise.all([
        readStaffHoldWarning(actor.role, actor.organizationId, athleteId),
        readCheckInRestrictions(actor.role, actor.organizationId, [athleteId], beyondReach),
      ]);
      const holdWarning = holdRead && holdRead !== 'unreadable'
        ? holdWarningWithinReach(holdRead, beyondReach.has(athleteId))
        : holdRead;
      // Absent for a role that does not see it and when none is in force.
      const restrictionNote = restrictionRead === 'unreadable' ? restrictionRead : restrictionRead?.get(athleteId);
      return NextResponse.json({
        ok: true,
        class_id: classId,
        athlete_id: athleteId,
        // The screen says "marked as a walk-in" from this, not from guessing.
        method,
        recorded,
        ...(holdWarning ? { hold_warning: holdWarning } : {}),
        ...(restrictionNote ? { restriction_note: restrictionNote } : {}),
      });
    }

    if (action === 'bulk_attendance_checkin') {
      // A coach marking a whole class at once, rather than one athlete per
      // request. Only coach/admin may use this action -- an athlete or
      // parent's self/child-scoped check-in stays on attendance_checkin,
      // where assertCanActOnAthlete already enforces they can only ever
      // touch their own record.
      if (!(actor.role === 'coach' || canManageAll(actor))) {
        throw new Error('Forbidden: only coach/admin can bulk-mark attendance');
      }

      const classId = requiredString(body.class_id, 'class_id');
      const classItem = await getSchedulerClassById(actor.organizationId, classId);
      if (!classItem) {
        throw new Error('Missing class record');
      }
      // Refused before the entries are even read: a coach who does not run
      // this class gets nothing from it, whoever is in the batch.
      assertCoachOwnsClass(actor, classItem);
      if (classItem.status === 'cancelled') {
        throw new ValidationError('This class was cancelled.');
      }

      const entries = body.entries;
      if (!Array.isArray(entries) || entries.length === 0) {
        throw new Error('Missing entries: must be a non-empty array');
      }
      if (entries.length > 200) {
        throw new Error('Unsupported entries: must not exceed 200 per request');
      }

      // The class roster, fetched once for the whole batch.
      const registeredIds = new Set(await listRegisteredAthleteIdsForClass(actor.organizationId, classId));

      const now = new Date().toISOString();
      const seenAthleteIds = new Set<string>();
      const records: SchedulerAttendance[] = [];
      // 18A-F5 (CLASSEDIT-1 PR c): an entry that sends no note keeps the stored one; note: '' erases.
      const noNoteSent = new Set<string>();

      for (const entry of entries) {
        const entryAthleteId = requiredString(entry?.athlete_id, 'entries[].athlete_id');
        const entryStatus = attendanceStatus(entry?.status, 'entries[].status');
        if (seenAthleteIds.has(entryAthleteId)) {
          throw new Error(`Unsupported entries: duplicate athlete_id ${entryAthleteId}`);
        }
        seenAthleteIds.add(entryAthleteId);
        if (typeof entry?.note !== 'string') noNoteSent.add(entryAthleteId);

        // Every athlete in the batch passes the same register check a single
        // mark would (resolveRegisterMark): registered to this class, or a
        // live athlete of the gym marked present as a walk-in. One refusal
        // fails the whole batch before any write.
        const method = await resolveRegisterMark(actor, classItem, entryAthleteId, entryStatus, registeredIds);

        records.push({
          attendance_id: randomUUID(),
          class_id: classId,
          athlete_id: entryAthleteId,
          status: entryStatus,
          method,
          checked_in_by_role: actorRole,
          checked_in_by_account_id: actor.accountId,
          note: typeof entry?.note === 'string' ? entry.note.trim() : '',
          checked_in_at: now,
          updated_at: now,
        });
      }

      const beyondReach = await athletesBeyondReach(actor, records.map((record) => record.athlete_id));
      for (const record of records) assertNoNoteBeyondReach(beyondReach, record.athlete_id, record.note);

      await bulkUpsertSchedulerAttendance(actor.organizationId, records, {
        keepExistingNoteFor: records
          .filter((record) => beyondReach.has(record.athlete_id) || noNoteSent.has(record.athlete_id))
          .map((record) => record.athlete_id),
      });

      // Same ruling as the single check-in above: warn, never block. Staff
      // only by the gate at the top of this action; one list read for the
      // batch (readStaffHoldWarnings), absent keys when nobody is held.
      const [holdRead, restrictionRead] = await Promise.all([
        readStaffHoldWarnings(
          actor.role,
          actor.organizationId,
          records.map((record) => record.athlete_id),
        ),
        readCheckInRestrictions(actor.role, actor.organizationId, records.map((record) => record.athlete_id), beyondReach),
      ]);
      const holdWarnings = holdRead === 'unreadable'
        ? holdRead
        : holdRead.map((warning) => holdWarningWithinReach(warning, beyondReach.has(warning.athlete_id)));
      return NextResponse.json({
        ok: true,
        class_id: classId,
        marked_count: records.length,
        athlete_ids: records.map((record) => record.athlete_id),
        ...(holdWarnings === 'unreadable'
          ? { hold_warnings_unreadable: true }
          : holdWarnings.length > 0
            ? { hold_warnings: holdWarnings }
            : {}),
        // The same rule as the single mark, one query for the batch.
        ...(restrictionRead === 'unreadable'
          ? { restriction_notes_unreadable: true }
          : restrictionRead && restrictionRead.size > 0
            ? { restriction_notes: [...restrictionRead].map(([athlete_id, note]) => ({ athlete_id, ...note })) }
            : {}),
      });
    }

    throw new Error(`Unsupported action: ${action}`);
  } catch (error) {
    return jsonError(error);
  }
}
