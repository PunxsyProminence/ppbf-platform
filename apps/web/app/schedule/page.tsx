'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import RoleSessionGate from '@/components/RoleSessionGate';
import type { ClubRole } from '@/components/roleRoutes';
import { apiBase } from '@/lib/apiBase';
import {
  addGymDays,
  formatGymClock24,
  formatGymCustom,
  formatGymDay,
  formatGymDateShort,
  formatGymDateNumeric,
  formatGymStamp,
  formatGymTimeOfDay,
  gymDayIso,
  parseInstantAsGymTime,
} from '@/src/lib/gymTime';
import { defaultStaffAttendanceClassId } from '@/src/shared/attendanceDefaultClass';
import { attendanceMethodWords } from '@/src/shared/attendanceMethodWords';
import {
  REPEAT_WEEKS_DEFAULT,
  REPEAT_WEEKS_MAX,
  weeklyClassDates,
  type WeeklyRepeat,
} from '@/src/shared/weeklyClassDates';
import { coachDisplayNameFor, deriveCoachDisplayName, numberSameNames } from '@/src/shared/coachDisplayName';
import { roleWords } from '@/src/shared/roleWords';
import BackHome from '@/components/BackHome';
import ArmedButton from '@/components/ArmedButton';
import FamilyChildPicker, { familyChildHasName, familyChildLabel } from '@/components/FamilyChildPicker';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { readChosenChild } from '@/src/lib/chosenChild';
import { RestrictedMark } from '@/components/MedicalRestrictionNotice';
import { useRoomLook } from '@/components/look/roomLook';
import { playGymSound } from '@/components/useGymSound';
import CalendarPages from './CalendarPages';
import s from './ScheduleRoom.module.css';
import { checkInRestrictionFrom, checkInRestrictionWords, type CheckInRestriction } from '@/src/lib/checkInRestriction';

type SchedulerRole = 'athlete' | 'coach' | 'parent' | 'organization_admin' | 'admin';

type AthleteRow = {
  athlete_id: string;
  full_name?: string;
};

type SchedulerClass = {
  class_id: string;
  title: string;
  start_at: string;
  end_at: string;
  location: string;
  capacity: number;
  // Optional because GET /api/pilot/scheduler withholds every *_account_id
  // from a parent and an athlete: on this platform an account_id is a staff
  // member's login email unless an admin typed something else
  // (staffProvisioning.ts:316), and this list used to print one under
  // "Coach:" to whoever was signed in.
  coach_account_id?: string;
  covering_coach_account_id?: string;
  status: 'open' | 'full' | 'cancelled';
  registered_count?: number;
  // Staff only: whether the server would accept cancel_class from this
  // caller now (#1536). Never sent to a family.
  can_cancel?: boolean;
  // Set on a private session booked by approving a coaching request (SCHED-1
  // 22B-F1): it takes no other booking and no cover, so neither is offered.
  coaching_request_id?: string | null;
  // Staff only: the name of the session plan this class runs, or null. Never
  // sent to a family (LISTWORDS-1 D12).
  plan_name?: string | null;
};

/** One coach the admin can assign a coaching request to (#1536), from
 *  /api/pilot/admin/staff: an active coach of this gym, named the way the
 *  family screens name a coach. Names only (OD-2026-10-06-025); two that come
 *  out alike are numbered. */
type CoachOption = {
  account_id: string;
  label: string;
  active: boolean;
  addedAt?: string | null;
};

type SchedulerRegistration = {
  registration_id: string;
  class_id: string;
  athlete_id: string;
  requested_by_role: SchedulerRole;
  parent_reviewed: boolean;
  /** False only for an adult's own registration (the server decides); missing counts as true. */
  parent_review_applies?: boolean;
  status: 'registered' | 'waitlisted' | 'cancelled';
  // Family readers only: whether the server would accept a cancel from this
  // reader at the read (SCHED-1, 22A-F1). The screen also drops it at the start.
  can_cancel?: boolean;
  created_at: string;
};

type SchedulerCoachingRequest = {
  request_id: string;
  athlete_id: string;
  preferred_at: string;
  goals: string;
  status: 'pending' | 'approved' | 'declined' | 'withdrawn';
  assigned_coach_account_id?: string | null;
  // Family readers only: whether the server would accept a withdraw from
  // this reader (Jason 2026-10-19, Q4 "A: Family can withdraw (Rec.)").
  can_withdraw?: boolean;
  // Family readers only: the display name of the coach who took an approved
  // request, never the id (SCHED-1 20A-F1; OD-2026-10-06-025 ruling 2).
  assigned_coach_name?: string | null;
  created_at: string;
};

/* The class a family's page opens on (#1524): the athlete's own registered
   class today, else any of today's classes, else the first not cancelled. */
function familyDefaultClassId(
  classes: SchedulerClass[],
  registrations: SchedulerRegistration[],
  ownAthleteId: string | null | undefined,
  todayIso: string | null,
): string | undefined {
  const todaysClasses = todayIso
    ? classes.filter((item) => item.status !== 'cancelled' && gymDayIso(item.start_at) === todayIso)
    : [];
  // An athlete's own registered class first; a parent's children are
  // picked separately, so any of today's classes will do for them.
  const mine = new Set(
    registrations
      .filter((row) => row.athlete_id === ownAthleteId && row.status === 'registered')
      .map((row) => row.class_id),
  );
  const todays = todaysClasses.find((item) => mine.has(item.class_id)) ?? todaysClasses[0];
  return (todays ?? classes.find((item) => item.status !== 'cancelled') ?? classes[0])?.class_id;
}

/* A request nobody answered before its preferred time read "pending" for
   months (F-043). It is still pending in the data and staff can still resolve
   it; the line just says the time has gone. Wording PROPOSED. */
function coachingRequestStatusText(item: SchedulerCoachingRequest, nowMs: number): string {
  const preferredMs = Date.parse(item.preferred_at);
  if (item.status === 'pending' && Number.isFinite(preferredMs) && preferredMs < nowMs) {
    return 'Not answered, and the preferred time has passed';
  }
  return COACHING_REQUEST_STATUS_WORDS[item.status] ?? item.status;
}

/* SCHED-2 31B-F5: the read after an answer that did not come back. Quiet, and in the background:
   if it fails too, the page keeps what it shows and the "did not go through" words stay, rather
   than being replaced by a failed read's (loadSchedulerState, REREAD-2). */
const LOST_ANSWER_REREAD = { quiet: true, background: true } as const;

/* HOW FAR BACK THE PAGE READS AT ONCE (SCHEDWIN-1; App Overwatch Q3 = A on #2770): the last 14
   days of classes, every class still to come, and every coaching request. "Show older classes"
   reads the whole history, and every later read of that visit asks for the whole history too, so a
   class opened from the older days does not drop off when the page reads again after a save. */
const SCHEDULE_RECENT_DAYS = 14;

/* SCHED-1 22B-F1: the approve form's start box starts at the family's
   preferred time, written as a datetime-local value on the gym's clock -- the
   form the server reads a typed time in (toIso, gym time). '' when the stored
   time cannot be read, so the admin types one. */
function gymDateTimeLocalValue(iso: string): string {
  const day = gymDayIso(iso);
  const clock = formatGymClock24(iso);
  if (!day || !clock) return '';
  // Some engines write midnight as "24:00" in a 24-hour clock.
  return `${day}T${clock.replace(/^24:/, '00:')}`;
}

/* The approve form's private session (SCHED-1 22B-F1, Overwatch GO Q1 = A):
   a length in minutes unless the admin changes it. */
const PRIVATE_SESSION_DEFAULT_MINUTES = 60;
// The route's bound (SESSION_MAX_MINUTES in app/api/pilot/scheduler/route.ts).
const PRIVATE_SESSION_MAX_MINUTES = 480;

/* The data's status words, said to a person (parent walk 2026-10-19 item 9:
   "Status: pending", "Status: registered"). Wording PROPOSED. */
const COACHING_REQUEST_STATUS_WORDS: Readonly<Record<SchedulerCoachingRequest['status'], string>> = {
  pending: 'Waiting for an answer',
  approved: 'Approved',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};

const ATTENDANCE_STATUS_WORDS: Readonly<Record<SchedulerAttendance['status'], string>> = {
  present: 'Present',
  absent: 'Absent',
  excused: 'Excused',
};

/* EDIT CLASS (CLASSEDIT-1 PR b, 12B-F11). The six fields edit_class takes, as
   sent: times as the server stored them (what the form opened on) or as typed
   on the gym's clock (toIso reads a typed time as gym time). */
type ClassEditValues = {
  title: string;
  start_at: string;
  end_at: string;
  location: string;
  capacity: number;
  coach_account_id: string;
};

type ClassEditForm = {
  classId: string;
  isPrivateSession: boolean;
  /** What the form was opened on: compared by the server (a stale form is refused as changed). */
  opened: ClassEditValues;
  /** The opened times as the time fields first show them, so an untouched time is sent as stored. */
  startLocal: string;
  endLocal: string;
  title: string;
  start: string;
  end: string;
  location: string;
  capacity: string;
  coachId: string;
};

function classEditFormFor(classId: string, isPrivateSession: boolean, values: ClassEditValues): ClassEditForm {
  const startLocal = gymDateTimeLocalValue(values.start_at);
  const endLocal = gymDateTimeLocalValue(values.end_at);
  return {
    classId,
    isPrivateSession,
    opened: values,
    startLocal,
    endLocal,
    title: values.title,
    start: startLocal,
    end: endLocal,
    location: values.location,
    capacity: String(values.capacity),
    coachId: values.coach_account_id,
  };
}

/** What an edit sends. An empty places box is sent as empty (37-F1), not as 0, so the server's
    words name the box ("Places must be a whole number from 1 to 200."). */
type ClassEditSentValues = Omit<ClassEditValues, 'capacity'> & { capacity: number | null };

function classEditSent(form: ClassEditForm): ClassEditSentValues {
  return {
    title: form.title,
    start_at: form.start === form.startLocal ? form.opened.start_at : form.start,
    end_at: form.end === form.endLocal ? form.opened.end_at : form.end,
    location: form.location,
    capacity: form.capacity.trim() === '' ? null : Number(form.capacity),
    coach_account_id: form.coachId,
  };
}

/** Whether anything was typed in an open edit form: any field away from what it opened on (37-F2). */
function classEditTyped(form: ClassEditForm): boolean {
  return form.title !== form.opened.title
    || form.start !== form.startLocal
    || form.end !== form.endLocal
    || form.location !== form.opened.location
    || form.capacity !== String(form.opened.capacity)
    || form.coachId !== form.opened.coach_account_id;
}

/** The six edit fields of a class as read. */
function classEditValuesOf(item: SchedulerClass): ClassEditValues {
  return {
    title: item.title,
    start_at: item.start_at,
    end_at: item.end_at,
    location: item.location,
    capacity: item.capacity,
    coach_account_id: item.coach_account_id ?? '',
  };
}

/* The form re-based on the class as it now is, after the coach's own earlier save landed
   (OVERWATCH on #2761, 04:24Z): only what the form counts as opened is reset, so the next Save
   is not refused as "changed by someone else". Every typed field stays as typed, and a time
   the earlier save changed is then sent as stored. */
function classEditReopenedOn(form: ClassEditForm, values: ClassEditValues): ClassEditForm {
  return {
    ...form,
    opened: values,
    startLocal: gymDateTimeLocalValue(values.start_at),
    endLocal: gymDateTimeLocalValue(values.end_at),
  };
}

/** Whether a class as read shows every value an edit sent (times as instants). */
function classShowsEdit(item: Omit<ClassEditValues, 'coach_account_id'> & { coach_account_id?: string | null }, sent: ClassEditSentValues): boolean {
  const sameInstant = (stored: string, asSent: string) => {
    const a = parseInstantAsGymTime(stored)?.getTime();
    const b = parseInstantAsGymTime(asSent)?.getTime();
    return a !== undefined && a === b;
  };
  return item.title === sent.title.trim()
    && item.location === sent.location.trim()
    && item.capacity === sent.capacity
    && item.coach_account_id === sent.coach_account_id
    && sameInstant(item.start_at, sent.start_at)
    && sameInstant(item.end_at, sent.end_at);
}

/* After a saved edit (PROPOSED copy). moved_up: waitlisted athletes a raised
   capacity seated (CLASSEDIT-1 Q3 = A). */
function classEditSavedWords(changed: boolean, movedUp: number): string {
  // Unchanged: the class already holds every value sent, a second press after a lost reply
  // included (36-F5), so the words say what the class holds, not that nothing was saved.
  if (!changed) return 'Nothing was changed: the class already shows these values.';
  if (movedUp === 1) return 'Class changed. 1 athlete moved up from the waitlist.';
  if (movedUp > 1) return `Class changed. ${movedUp} athletes moved up from the waitlist.`;
  return 'Class changed.';
}

function registrationLine(athlete: string, classTitle: string, status: SchedulerRegistration['status']): string {
  if (status === 'waitlisted') return `${athlete} is on the waitlist for ${classTitle}`;
  if (status === 'cancelled') return `Registration cancelled: ${athlete}, ${classTitle}`;
  return `${athlete} is registered for ${classTitle}`;
}

type MembershipFlag = {
  membership_id: string;
  program_name: string;
  status: string;
};

/** A staff register mark as typed (18A-F5): null for a field not touched. */
type AttendanceDraft = {
  classId: string;
  athleteId: string;
  status: 'present' | 'absent' | 'excused' | null;
  note: string | null;
};

/** What a staff register press sent: the note only when the coach changed it (18A-F5). */
type AttendanceMarkSent = { classId: string; athleteId: string; status: 'present' | 'absent' | 'excused'; note: string | null };

/** Whether a register row shows a mark as sent. The server trims the note (route.ts). */
function registerShowsMark(rows: readonly SchedulerAttendance[], sent: AttendanceMarkSent): boolean {
  const row = rows.find((item) => item.class_id === sent.classId && item.athlete_id === sent.athleteId);
  if (!row || row.status !== sent.status) return false;
  return sent.note === null || (row.note ?? '') === sent.note.trim();
}

type SchedulerAttendance = {
  attendance_id: string;
  class_id: string;
  athlete_id: string;
  status: 'present' | 'absent' | 'excused';
  method: 'self' | 'parent' | 'coach_override' | 'admin_override' | 'walk_in';
  note: string;
  checked_in_at: string;
};

/** The class screen (/coach/class), opened on one class (lane 6C7, U2-6c; app scrub CF-07). */
function classScreenHref(classId: string): string {
  return `/coach/class?class=${encodeURIComponent(classId)}`;
}

type SchedulerResponse = {
  ok: boolean;
  role: SchedulerRole;
  athlete_id?: string | null;
  /** An athlete reading their own schedule and is an adult (the server decides). */
  viewer_is_adult?: boolean;
  classes: SchedulerClass[];
  registrations: SchedulerRegistration[];
  coaching_requests: SchedulerCoachingRequest[];
  attendance: SchedulerAttendance[];
};

// The rest of a training-hold refusal. register_class answers a held athlete
// with a 403 carrying the explanation the coach wrote for the athlete and the
// condition that lifts the hold; this page used to print only the one-line
// error above them, so a family learned registration was paused and neither
// why nor what ends it.
type HoldRefusalDetail = {
  explanation: string;
  liftCondition: string;
};

function holdRefusalDetailFrom(result: { athlete_explanation?: unknown; lift_condition?: unknown }): HoldRefusalDetail | null {
  if (typeof result.athlete_explanation !== 'string' || !result.athlete_explanation.trim()) {
    return null;
  }
  return {
    explanation: result.athlete_explanation.trim(),
    // The column defaults to '' -- a hold may be placed without one. Carried
    // as blank and said so at render time, never filled with a made-up one.
    liftCondition: typeof result.lift_condition === 'string' ? result.lift_condition.trim() : '',
  };
}

// OD-2026-10-06-024 ruling 1 ("Warn only, both places"): a staff check-in whose
// athlete is on an active training hold still succeeds, and its answer carries
// the hold facts for the screen to show beside the action. The scheduler route
// sends this to a coach or organization admin only, so an athlete's or a
// parent's own check-in never gets one. 'unreadable' means the hold could not
// be read -- which is not "no hold".
type CheckInHoldWarning = {
  scope: 'all_training' | 'contact_only' | 'conditioning_only';
  reason_category: string;
  athlete_explanation: string;
  lift_condition_text: string;
  // The route withholds the reason and the lift condition for an athlete
  // beyond the marker's reach -- since issue #1480, for a coach, only an
  // athlete who is not live in their gym -- and still says the athlete is
  // held and at what scope.
  details_withheld: boolean;
};

const HOLD_SCOPE_LABEL: Record<CheckInHoldWarning['scope'], string> = {
  all_training: 'ALL TRAINING',
  contact_only: 'CONTACT WORK',
  conditioning_only: 'CONDITIONING',
};

function checkInHoldWarningFrom(value: unknown): CheckInHoldWarning | 'unreadable' | null {
  // Absent is "not held". Anything PRESENT that this screen cannot read as a
  // hold is not drawn as one, and is not "not held" either: it is unknown.
  if (value === undefined || value === null) return null;
  if (value === 'unreadable' || typeof value !== 'object') return 'unreadable';
  const hold = value as Record<string, unknown>;
  if (
    typeof hold.scope !== 'string' || !Object.hasOwn(HOLD_SCOPE_LABEL, hold.scope)
    || typeof hold.reason_category !== 'string'
    || typeof hold.athlete_explanation !== 'string'
  ) {
    return 'unreadable';
  }
  return {
    scope: hold.scope as CheckInHoldWarning['scope'],
    reason_category: hold.reason_category,
    athlete_explanation: hold.athlete_explanation,
    lift_condition_text: typeof hold.lift_condition_text === 'string' ? hold.lift_condition_text.trim() : '',
    details_withheld: hold.details_withheld === true,
  };
}

const allowedRoles: ClubRole[] = ['athlete', 'coach', 'parent', 'admin'];

function roleCanManageClasses(role: SchedulerRole | null): boolean {
  return role === 'coach' || role === 'admin' || role === 'organization_admin';
}

function roleCanManageParents(role: SchedulerRole | null): boolean {
  return role === 'parent' || role === 'admin' || role === 'organization_admin';
}

function roleCanOverrideAttendance(role: SchedulerRole | null): boolean {
  return role === 'coach' || role === 'admin' || role === 'organization_admin';
}

// Deliberately narrower than roleCanManageClasses: resolving a 1:1 coaching
// request is org-admin-only (owner policy, 2026-08-14). A coach may not
// approve, decline, or claim a request -- the server refuses it too; this
// just keeps the controls off a screen where they could never work.
function roleCanResolveCoachingRequests(role: SchedulerRole | null): boolean {
  return role === 'admin' || role === 'organization_admin';
}

/* Schedule Class's request key (lane LW): kept across a tap whose answer never
   came, so pressing again is the same request and makes nothing twice;
   replaced once the server has answered. */
function newRequestKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `class-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/* The key of a Schedule Class press that has not been answered, kept for the tab
   (sessionStorage) so a reload before pressing again does not make a new key and
   a second set of classes. Written when the press goes out, cleared when the
   server answers. Storage can be blocked or full: every touch is in a try, and
   the page works without it (the key then lives in memory only, as before). */
const PENDING_CLASS_KEY = 'ppbf.schedule.pendingCreateClassKey';

const STORED_KEY_SHAPE = /^[A-Za-z0-9_-]{8,128}$/;

function pendingClassKey(): string | null {
  try {
    const stored = typeof window === 'undefined' ? null : window.sessionStorage.getItem(PENDING_CLASS_KEY);
    return stored && STORED_KEY_SHAPE.test(stored) ? stored : null;
  } catch {
    return null;
  }
}

function rememberPendingClassKey(key: string): void {
  try {
    window.sessionStorage.setItem(PENDING_CLASS_KEY, key);
  } catch {
    // Not kept across a reload; still kept in memory.
  }
}

function forgetPendingClassKey(): void {
  try {
    window.sessionStorage.removeItem(PENDING_CLASS_KEY);
  } catch {
    // Nothing to clear if storage cannot be reached.
  }
}

/* THE PLAN A NEW CLASS KEEPS (lane W4-5, SP-4b; OW27-29 A, "Class keeps the plan; Start runs it",
   docs/current/OWNER_DECISIONS.md:1514-1523). Session Plans' "Schedule a class" opens this page with
   ?plan=<script_id>. The form is not filled from the plan: filling it was option B, not chosen. */
type ClassPlan = { scriptId: string; name: string };

/* create_class's refusal of a plan this gym does not have (CLASS_PLAN_NOT_FOUND,
   src/server/pilot/schedulerDb.ts:212), in plain words. */
const CLASS_PLAN_NOT_FOUND_WORDS =
  'That session plan was not found in this gym, so nothing was scheduled. Choose it again on Session Plans, or schedule without a plan.';

/* What Repeat weekly will make, before anything is sent. PROPOSED copy. */
function repeatPreview(startAt: string, endAt: string, repeat: WeeklyRepeat): string {
  const start = startAt ? parseInstantAsGymTime(startAt) : null;
  const end = endAt ? parseInstantAsGymTime(endAt) : null;
  if (!start || !end) return 'Pick when the first class starts and ends.';
  if ('until' in repeat && !repeat.until) return 'Pick the last date.';
  const plan = weeklyClassDates({ start, end }, repeat);
  if (!plan.ok) return plan.error;
  const day = (instant: Date) => formatGymCustom(instant, { weekday: 'short', month: 'short', day: 'numeric' });
  const last = plan.classes[plan.classes.length - 1].start;
  return plan.classes.length === 1
    ? `Makes 1 class, ${day(start)}.`
    : `Makes ${plan.classes.length} classes, ${day(start)} to ${day(last)}, ${formatGymTimeOfDay(start)} each week.`;
}

/* A training hold's stored category in words (UXB-11). PROPOSED; the same
   words Sports Medicine's picker uses. */
const HOLD_REASON_WORDS: Readonly<Record<string, string>> = {
  medical: 'medical',
  fatigue: 'fatigue',
  behavioral: 'behavior',
  administrative: 'paperwork or admin',
  other: 'other',
};

/** The admin's coach picker: active coaches of this gym only, the set
 *  review_coaching_request's assertActiveCoachAccount accepts. */
/**
 * The words for classes scheduled. With a session plan they name it, so the plan line going from
 * the form never reads as "dropped" (App Overwatch on #2240, 7216136881: "A"); without one they are
 * as before.
 */
function classesScheduledWords(count: number, planName: string | null): string {
  const plan = planName ? ` with the session plan ${planName}` : '';
  if (count > 1) return `${count} weekly classes scheduled${plan}.`;
  return planName ? `Class scheduled${plan}.` : 'Class scheduled successfully.';
}

/** The labels for one picker, numbered over exactly the options it lists (UI walk U-15);
 *  never told apart by their sign-in address (OD-2026-10-06-025). */
function numberCoaches(rows: CoachOption[]): CoachOption[] {
  const labels = numberSameNames(rows.map((row) => ({ name: row.label, added: formatGymDateShort(row.addedAt) })));
  return rows.map((row, index) => ({ ...row, label: labels[index] }));
}

/** Every coach on the staff list, unnumbered. One who is not active is kept so that a class
 *  they still hold can name them; the pickers offer the active ones only. */
function coachRowsFrom(members: unknown): CoachOption[] {
  if (!Array.isArray(members)) return [];
  return members.flatMap((raw): CoachOption[] => {
    const member = raw as { account_id?: unknown; login_email?: unknown; staff_display_name?: unknown; role?: unknown; active_flag?: unknown; membership_active?: unknown; created_at?: unknown };
    if (
      member.role !== 'coach'
      || typeof member.account_id !== 'string'
      || member.account_id === ''
    ) {
      return [];
    }
    const email = typeof member.login_email === 'string' && member.login_email !== '' ? member.login_email : null;
    // An account id names someone only when it is itself a login address.
    const login = email ?? (member.account_id.includes('@') ? member.account_id : null);
    // Names only, never the sign-in address (OD-2026-10-06-025, "Show coach name, hide ID");
    // the name the gym typed first (Q1 part B), but not for one who has left the gym
    // (storedStaffNameSql's rule, staffDisplayNameRead.ts).
    const typed = member.membership_active !== false && typeof member.staff_display_name === 'string'
      ? member.staff_display_name
      : null;
    const addedAt = typeof member.created_at === 'string' ? member.created_at : null;
    return [{
      account_id: member.account_id,
      label: coachDisplayNameFor(typed, login, member.account_id),
      active: member.active_flag !== false && member.membership_active !== false,
      addedAt,
    }];
  });
}

// WRONGREC-1: an action for the athlete (or child) chosen before that failed
// after the choice changed. OD-2026-10-01-003 item 3 (A); "child" on a parent's
// view (OVERWATCH: GO on #2537).
const PREVIOUS_ATHLETE_SEND_FAILED =
  'Something you submitted for the athlete you were on before did not go through. Go back to them and check.';
const PREVIOUS_CHILD_SEND_FAILED =
  'Something you submitted for the child you were on before did not go through. Go back to them and check.';

export default function SchedulerPage() {
  // The new look (CalendarPages.tsx, ScheduleRoom.module.css) is the same page in other clothes.
  const newLook = useRoomLook('schedule') === 'new';
  const [role, setRole] = useState<SchedulerRole | null>(null);
  const [athleteId, setAthleteId] = useState<string>('');
  // The signed-in account, so a coach's own classes carry no coach line (UI walk U-10).
  const [viewerAccountId, setViewerAccountId] = useState('');
  // An adult athlete on their own schedule: no parent-review box (the server decides; unknown is false).
  const [viewerIsAdult, setViewerIsAdult] = useState(false);
  const [athletes, setAthletes] = useState<AthleteRow[]>([]);
  // An athlete reads no roster (F-117): only their own record, so their own
  // rows carry their name and every other id stays as it is.
  const [ownAthlete, setOwnAthlete] = useState<AthleteRow | null>(null);

  const [classes, setClasses] = useState<SchedulerClass[]>([]);
  const [registrations, setRegistrations] = useState<SchedulerRegistration[]>([]);
  const [coachingRequests, setCoachingRequests] = useState<SchedulerCoachingRequest[]>([]);
  const [attendance, setAttendance] = useState<SchedulerAttendance[]>([]);
  /* The first gym day the lists on screen were read from (SCHEDWIN-1), or null when they hold the
     whole history. Set with the lists, from the same answer, so no line on the page speaks for a
     day it did not read. */
  const [readFromDay, setReadFromDay] = useState<string | null>(null);
  const readFromDayRef = useRef<string | null>(null);
  // Set once "Show older classes" is pressed; from then on every read of this visit asks for all.
  const wantOlder = useRef(false);
  // The read "Show older classes" started, for a limited read that lands after it to wait on.
  const olderLoad = useRef<Promise<void> | null>(null);
  const [olderRead, setOlderRead] = useState<'idle' | 'reading' | 'failed'>('idle');
  const olderReading = useRef(false);
  // Where focus goes once the older classes are up, as the button pressed goes away with them.
  const olderFocus = useRef<'classes' | 'records' | null>(null);
  const classHeadingRef = useRef<HTMLHeadingElement>(null);
  const pastHeadingRef = useRef<HTMLHeadingElement>(null);
  const recordsHeadingRef = useRef<HTMLHeadingElement>(null);

  const [loading, setLoading] = useState(true);
  // True while a re-read after an action is in flight (F-167): the lists on
  // screen are then the OLD ones, and must not say "no upcoming classes" about
  // a class the server has just made. A count, so two re-reads overlapping
  // leave it on until the last one answers.
  const [refreshing, setRefreshing] = useState(false);
  const refreshesInFlight = useRef(0);
  const [actionMessage, setActionMessage] = useState('');
  // WRONGREC-1: the athlete chosen on the page now, read when an action
  // answers. The answer lines below carry no name, so an answer for the
  // athlete chosen before is not shown as the new one's.
  const chosenAthleteRef = useRef('');
  const [errorMessage, setErrorMessage] = useState('');
  // True when the scheduler read itself failed: the class, record and request
  // lists are then unread, and must not say "no classes" / "no requests".
  // An action error or a failed athlete list leaves this false.
  const [schedulerFailed, setSchedulerFailed] = useState(false);
  const [errorDetail, setErrorDetail] = useState<HoldRefusalDetail | null>(null);
  // Set by a check-in that went through for an athlete on an active hold,
  // stored WITH the athlete it was returned for and matched against the
  // current selection at render: a response that lands after the coach has
  // moved on to another athlete must never be drawn under that athlete's name.
  // Cleared with every new action, like the messages beside it.
  const [checkInRestriction, setCheckInRestriction] = useState<{ athleteId: string; note: CheckInRestriction } | null>(null);
  const [checkInHold, setCheckInHold] = useState<{ athleteId: string; hold: CheckInHoldWarning | 'unreadable' } | null>(null);
  const [actionInFlight, setActionInFlight] = useState(false);

  // Every error write on this page goes through here, so a hold's detail is
  // replaced or cleared together with the message it belongs to and can never
  // linger under a later, unrelated failure.
  const showError = useCallback((message: string, detail: HoldRefusalDetail | null = null) => {
    setErrorMessage(message);
    setErrorDetail(detail);
  }, []);

  const [newClassTitle, setNewClassTitle] = useState('');
  const [newClassStartAt, setNewClassStartAt] = useState('');
  const [newClassEndAt, setNewClassEndAt] = useState('');
  const [newClassLocation, setNewClassLocation] = useState('');
  // As typed (37-F1): an empty box stays empty and is sent as empty, for the server's words.
  const [newClassCapacity, setNewClassCapacity] = useState<string>('16');
  // The coach who runs a class an admin schedules (lane L31 P6). A coach's own
  // class is theirs; an admin is not a coach, so the admin names one.
  const [newClassCoachId, setNewClassCoachId] = useState('');
  // Repeat weekly (lane LW): off unless ticked; for a number of weeks or until a date.
  const [newClassRepeat, setNewClassRepeat] = useState(false);
  const [newClassRepeatMode, setNewClassRepeatMode] = useState<'weeks' | 'until'>('weeks');
  // As typed, so the box can be cleared and retyped; read as a number where it is used.
  const [newClassRepeatWeeks, setNewClassRepeatWeeks] = useState(String(REPEAT_WEEKS_DEFAULT));
  const [newClassRepeatUntil, setNewClassRepeatUntil] = useState('');
  const [createClassKey, setCreateClassKey] = useState(() => pendingClassKey() ?? newRequestKey());
  const newClassRepeatRule: WeeklyRepeat = newClassRepeatMode === 'weeks'
    ? { weeks: newClassRepeatWeeks.trim() === '' ? Number.NaN : Number(newClassRepeatWeeks) }
    : { until: newClassRepeatUntil };

  const [selectedClassId, setSelectedClassId] = useState('');
  const [selectedAthleteId, setSelectedAthleteId] = useState('');
  // WRONGREC-1 (12B-F1): the coaching request draft belongs to the athlete it
  // was typed for; it is shown and sent only while that athlete is chosen.
  const [coachingDraft, setCoachingDraft] = useState({ athleteId: '', preferredAt: '', goals: '' });
  // Per-request, keyed by request_id: two pending requests must not share
  // one coach field, or approving the second silently reuses the first's
  // coach.
  const [assignCoachInputs, setAssignCoachInputs] = useState<Record<string, string>>({});
  // The session an approval books, per request like the coach field (SCHED-1
  // 22B-F1). A field the admin has not touched is absent and shows its default.
  const [approveSessionInputs, setApproveSessionInputs] = useState<
    Record<string, { startAt?: string; lengthMinutes?: string; location?: string }>
  >({});
  // The admin's coach list (#1536): picked by name, never typed as an id.
  const [coachRows, setCoachRows] = useState<CoachOption[]>([]);
  const coachOptions = numberCoaches(coachRows.filter((row) => row.active));
  const [coachesState, setCoachesState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  // A class whose Cancel Class was pressed once: the second press cancels it.
  const [confirmCancelClassId, setConfirmCancelClassId] = useState('');
  // The same for Restore class (lane LRC).
  const [confirmRestoreClassId, setConfirmRestoreClassId] = useState('');
  // A request whose Withdraw was pressed once: the second press withdraws it.
  const [confirmWithdrawRequestId, setConfirmWithdrawRequestId] = useState('');
  // The same for Cancel registration (SCHED-1, 22A-F1).
  const [confirmCancelRegistrationId, setConfirmCancelRegistrationId] = useState('');
  // WRONGREC-1 (12B-F2, 12B-F5): a staff mark's status and note belong to one
  // athlete in one class; shown and sent only while both are still chosen.
  // 18A-F5 (CLASSEDIT-1 PR c, GO condition 2): the draft holds only what was touched. null is
  // untouched, and the form then shows the stored mark, following it on every read.
  const [attendanceDraft, setAttendanceDraft] = useState<AttendanceDraft>(
    { classId: '', athleteId: '', status: null, note: null },
  );
  // The page's clock: what "today", "has this class started" and "has it
  // ended" are measured from. It moves, so a page left open across a class's
  // start (#1595) or past midnight (SCHED-1 20A-F3) does not keep the old
  // answer. Ticked in an effect, not read in render. It also jumps to now on
  // every schedule read and on a return to the page; a return moves the clock
  // only and reads nothing, so a family's page still makes no extra read
  // (REREAD-2; Overwatch GO on SCHED-1 PR b, Q1 = A).
  const [cancelClockMs, setCancelClockMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setCancelClockMs(Date.now()), 15_000);
    const onReturn = () => {
      if (document.visibilityState === 'visible') setCancelClockMs(Date.now());
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, []);
  // The class the page chose itself for a family, and the gym day it chose it
  // on: when the day changes and the family has not chosen since, the page
  // chooses again for the new day (SCHED-1 20A-F3). Any choice the family makes
  // clears it, so their own choice stays. Written outside state updaters only,
  // which React may run twice (StrictMode).
  const autoPick = useRef<{ classId: string; day: string | null } | null>(null);
  const selectedRef = useRef('');

  const athleteMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const athlete of ownAthlete ? [...athletes, ownAthlete] : athletes) {
      map.set(athlete.athlete_id, athlete.full_name ?? athlete.athlete_id);
    }
    return map;
  }, [athletes, ownAthlete]);
  /* Who a record row is about. For a parent, a child is named as the family
     pages name them (familyChildLabel): never the id, "Your child" when no
     name is on file (AS9-4). Every other role reads as before. */
  const recordName = (id: string): string => {
    if (role === 'parent') {
      const child = athletes.find((item) => item.athlete_id === id);
      return child ? familyChildLabel(child, athletes) : 'Your child';
    }
    return athleteMap.get(id) || id;
  };

  // Default selections are applied functionally rather than read out of a
  // closure so this loader keeps a stable identity: depending on the current
  // selection would re-run the whole fetch, and blank the page behind
  // "Loading scheduler...", every time a dropdown changes.
  // `quiet`: re-read after an action without replacing the page with
  // "Loading scheduler…", so the scroll position and the open form stay (UXB-16).
  // When the page's own last load ended, and how many are running (REREAD-2: the return read skips
  // one right after a load and one while another runs, so it never races the page's own reads).
  const lastLoadStartedAt = useRef(0);
  const loadsRunning = useRef(0);
  // The coaching requests the last good schedule read returned (SCHED-2 31B-F5), for runAction's
  // read after a lost answer.
  const lastReadRequests = useRef<SchedulerCoachingRequest[] | null>(null);
  // The classes the last good schedule read returned, for the read after an edit's lost answer.
  const lastReadClasses = useRef<SchedulerClass[] | null>(null);
  // The register the last good schedule read returned, for the read after a mark's lost answer.
  const lastReadAttendance = useRef<SchedulerAttendance[] | null>(null);
  // Reads are numbered for the register (OVERWATCH on #2756, item 1). An answer sets the register
  // only when no newer read has, and a read begun before a staff mark was answered or lost is
  // dropped, so an older read cannot put the old mark back on the form (which the next press sends).
  const readSeq = useRef(0);
  const registerAppliedSeq = useRef(0);
  const registerBarrierSeq = useRef(0);
  // A read failed while the lists of an earlier one stay on screen (wave 5, "Every lane, added"):
  // the register form and the attendance list say they may be out of date. Cleared by a good read.
  const hadGoodRead = useRef(false);
  const [scheduleReadFailed, setScheduleReadFailed] = useState(false);
  // The class being edited (CLASSEDIT-1 PR b), or null.
  const [classEdit, setClassEdit] = useState<ClassEditForm | null>(null);
  /* An edit whose reply was lost and which the class read after it did not show (PR d item 6):
     the server may still be saving, so the form offers a button that reads the schedule again. */
  // Every send of the open form whose outcome is not known, oldest first (OVERWATCH on #2761,
  // 04:31Z: two lost replies in a row). Kept until the form is re-based, saved, closed or opened
  // again; a refusal does not clear it, as an earlier send may still land.
  const [classEditUnsure, setClassEditUnsure] = useState<{ classId: string; sents: ClassEditSentValues[] } | null>(null);
  const loadSchedulerState = useCallback(async (options?: { quiet?: boolean; background?: boolean; olderOnly?: boolean }) => {
    loadsRunning.current += 1;
    // One reading of the clock per load, for the page's clock and its "today" alike.
    const readAt = Date.now();
    setCancelClockMs(readAt);
    if (!options?.quiet) setLoading(true);
    if (!options?.quiet) showError('');
    if (options?.quiet) {
      refreshesInFlight.current += 1;
      setRefreshing(true);
    }
    let schedulerRead = false;
    readSeq.current += 1;
    const seq = readSeq.current;

    try {
      const authRes = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include' });
      const auth = (await authRes.json().catch(() => null)) as { authenticated?: boolean; role?: SchedulerRole; athlete_id?: string | null; account_id?: string } | null;
      // A reply that did not read is not "signed out" (UXB-09).
      if (!auth) throw new Error('Your sign-in could not be checked just now. Try again.');
      if (!authRes.ok || !auth.authenticated || !auth.role) {
        throw new Error('Authentication required');
      }

      setRole(auth.role);
      setAthleteId(auth.athlete_id ?? '');
      setViewerAccountId(auth.account_id ?? '');

      // The last 14 gym days and on, unless the older classes were asked for (SCHEDWIN-1).
      const askedFrom = wantOlder.current ? null : gymDayIso(addGymDays(new Date(readAt), -SCHEDULE_RECENT_DAYS));
      const schedulerRes = await fetch(
        `${apiBase()}/api/pilot/scheduler${askedFrom ? `?from=${askedFrom}` : ''}`,
        { method: 'GET', credentials: 'include' },
      );
      const scheduler = (await schedulerRes.json().catch(() => null)) as (SchedulerResponse & { error?: string }) | null;
      if (!schedulerRes.ok || !scheduler?.ok) {
        throw new Error(scheduler?.error || 'The schedule could not be loaded just now.');
      }
      // A limited answer that lands after the older classes were asked for waits for the read that
      // asked for them. When that read put the whole history up, this answer would take it away
      // again and is dropped. When it failed, this answer is the newest there is and goes up
      // (OVERWATCH on #2776).
      if (askedFrom && wantOlder.current) {
        await olderLoad.current;
        if (readFromDayRef.current === null) return;
      }

      setReadFromDay(askedFrom);
      readFromDayRef.current = askedFrom;
      setClasses(scheduler.classes || []);
      lastReadClasses.current = scheduler.classes || [];
      setRegistrations(scheduler.registrations || []);
      setViewerIsAdult(scheduler.viewer_is_adult === true);
      setCoachingRequests(scheduler.coaching_requests || []);
      lastReadRequests.current = scheduler.coaching_requests || [];
      if (seq > registerAppliedSeq.current && seq > registerBarrierSeq.current) {
        registerAppliedSeq.current = seq;
        setAttendance(scheduler.attendance || []);
        lastReadAttendance.current = scheduler.attendance || [];
        // Only a read that replaced the register says it is current again.
        setScheduleReadFailed(false);
      }
      schedulerRead = true;
      hadGoodRead.current = true;
      setSchedulerFailed(false);

      if (scheduler.classes.length > 0) {
        // A family opens on today's class when there is one, so "I'm here"
        // is in front of them without hunting through the picker (#1524).
        const isFamilyReader = !roleCanOverrideAttendance(auth.role);
        const todayIso = gymDayIso(readAt);
        // Staff open on today's class, the one running now or nearest it, and
        // never a cancelled one (#1536 review). Not the first on the list: the
        // list is oldest first, so that was a class from weeks ago (pilot
        // blocker B2; src/shared/attendanceDefaultClass.ts).
        const firstClassId = isFamilyReader
          ? familyDefaultClassId(scheduler.classes, scheduler.registrations || [], auth.athlete_id, todayIso) ?? scheduler.classes[0].class_id
          // Today's group class, never a private session or another day's class (SCHED-2 31B-F1,
          // 32C-F1): without one nothing is chosen, and the picker asks the coach to choose.
          : defaultStaffAttendanceClassId(scheduler.classes, Date.now()) ?? '';
        if (isFamilyReader) {
          // Only a page with nothing chosen picks here; a new day's pick is the effect's (below).
          if (!selectedRef.current) {
            autoPick.current = { classId: firstClassId, day: todayIso };
            setSelectedClassId(firstClassId);
          }
        } else {
          setSelectedClassId((current) => current || firstClassId);
        }
      }

      if (auth.role === 'parent' || auth.role === 'coach' || auth.role === 'admin' || auth.role === 'organization_admin') {
        const athletesRes = await fetch(`${apiBase()}/api/pilot/athletes/list`, { method: 'GET', credentials: 'include' });
        const athletesPayload = (await athletesRes.json().catch(() => ({}))) as { items?: AthleteRow[]; error?: string };
        if (!athletesRes.ok) {
          throw new Error(athletesPayload.error || 'The athlete list could not be loaded just now.');
        }
        const rows = athletesPayload.items || [];
        setAthletes(rows);
        if (auth.role === 'parent') {
          // A parent opens on the child chosen last on any family page
          // (src/lib/chosenChild.ts) when that child is one of theirs, else on
          // the first, as Parent Hub does (AS9-4; FAM-10).
          // A parent's child is always one from this list: a child
          // kept from before a reload stays only while it is still here, so a
          // link removed in the meantime never stays chosen, named or sent.
          const remembered = readChosenChild();
          const opening = rows.find((row) => row.athlete_id === remembered)?.athlete_id ?? rows[0]?.athlete_id ?? '';
          setSelectedAthleteId((current) => (current && rows.some((row) => row.athlete_id === current) ? current : opening));
        } else if (rows.length > 0) {
          // Staff open on the first athlete, as before.
          const firstAthleteId = rows[0].athlete_id;
          setSelectedAthleteId((current) => current || firstAthleteId);
        }
      } else {
        setAthletes([]);
      }

      if (auth.role === 'athlete' && auth.athlete_id) {
        // Its own try: a record that cannot be read leaves the roster code
        // on the athlete's rows, and the rest of the page as it is.
        const ownId = auth.athlete_id;
        try {
          const ownRes = await fetch(`${apiBase()}/api/pilot/athletes/get`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ athlete_id: ownId }),
          });
          const own = (await ownRes.json()) as { found?: boolean; athlete?: { full_name?: unknown } };
          const fullName = typeof own.athlete?.full_name === 'string' ? own.athlete.full_name.trim() : '';
          // Keyed on the caller's own id, never on what came back.
          setOwnAthlete(ownRes.ok && own.found && fullName ? { athlete_id: ownId, full_name: fullName } : null);
        } catch {
          setOwnAthlete(null);
        }
      } else {
        setOwnAthlete(null);
      }

      if (roleCanResolveCoachingRequests(auth.role)) {
        // Its own try: a coach list that cannot be read leaves the picker
        // saying so, and the rest of the page as it is.
        try {
          const staffRes = await fetch(`${apiBase()}/api/pilot/admin/staff`, { method: 'GET', credentials: 'include' });
          if (!staffRes.ok) throw new Error('staff');
          const staff = (await staffRes.json()) as { members?: unknown };
          setCoachRows(coachRowsFrom(staff.members));
          setCoachesState('loaded');
        } catch {
          setCoachRows([]);
          setCoachesState('unavailable');
        }
      }
    } catch (error) {
      // A read on return that fails leaves the page as it is: a loaded schedule is not replaced by
      // an error the coach did not ask for (REREAD-2).
      // A failed "Show older classes" leaves the limited lists on screen, and they are as current as
      // before: it says so on its own line, not that these lists may be out of date.
      if (!schedulerRead && hadGoodRead.current && !options?.olderOnly) setScheduleReadFailed(true);
      if (options?.background) return;
      if (!schedulerRead) setSchedulerFailed(true);
      // A TypeError is the browser's own network failure text ("Failed to fetch").
      showError(error instanceof Error && !(error instanceof TypeError) && error.message
        ? error.message
        : 'The schedule could not be reached. Check the connection and try again.');
    } finally {
      lastLoadStartedAt.current = Date.now();
      loadsRunning.current -= 1;
      setLoading(false);
      if (options?.quiet) {
        refreshesInFlight.current -= 1;
        if (refreshesInFlight.current === 0) setRefreshing(false);
      }
    }
  }, [showError]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadSchedulerState().catch((err) => console.error('Failed to load scheduler state:', err));
  }, [loadSchedulerState]);

  // The coach's open schedule reads again when the screen comes back into view (REREAD-2), so an
  // athlete's registration shows without a reload. Return only, no timer: this is an office screen.
  // Quiet, so the open form and scroll stay. Only for the roles that pass roleCanOverrideAttendance;
  // an athlete's, a parent's, or a not-yet-known role's page makes no extra read. A read while a load
  // runs, or within two seconds after one, is skipped, so the role arriving does not read twice.
  const coachRereadsOnReturn = roleCanOverrideAttendance(role);
  const rereadForCoach = useCallback(async () => {
    if (!coachRereadsOnReturn) return;
    if (loadsRunning.current > 0 || Date.now() - lastLoadStartedAt.current < 2000) return;
    await loadSchedulerState({ quiet: true, background: true });
  }, [coachRereadsOnReturn, loadSchedulerState]);
  useRereadOnReturn(rereadForCoach);

  /* Show older classes (SCHEDWIN-1): the whole history, for every role whose page holds a limited
     list. A read that does not land keeps the list on screen and says the older ones did not load. */
  const showOlderClasses = useCallback(async (from: 'classes' | 'records') => {
    // One read at a time: the button stays pressable (aria-disabled) so it keeps focus.
    if (olderReading.current) return;
    olderReading.current = true;
    olderFocus.current = from;
    wantOlder.current = true;
    setOlderRead('reading');
    const load = loadSchedulerState({ ...LOST_ANSWER_REREAD, olderOnly: true });
    olderLoad.current = load;
    await load;
    olderReading.current = false;
    const failed = readFromDayRef.current !== null;
    // A read that failed keeps its button, and focus with it.
    if (failed) olderFocus.current = null;
    setOlderRead(failed ? 'failed' : 'idle');
  }, [loadSchedulerState]);
  // Focus to "Past and cancelled", or to the records heading when that button was pressed; to the
  // class heading when the one asked for is not on the page. Only when nothing else holds focus,
  // as when the pressed button has just gone: someone typing in a form keeps their place.
  useEffect(() => {
    if (readFromDay !== null || olderRead !== 'idle' || !olderFocus.current) return;
    const holder = document.activeElement;
    if (holder && holder !== document.body) {
      olderFocus.current = null;
      return;
    }
    const asked = olderFocus.current === 'records' ? recordsHeadingRef.current : pastHeadingRef.current;
    olderFocus.current = null;
    (asked ?? pastHeadingRef.current ?? classHeadingRef.current)?.focus();
  }, [readFromDay, olderRead]);

  // The plan named by ?plan= (ClassPlan above), until it is dropped. planRead: undefined while it
  // is read, null when it could not be read, so the class is scheduled without one.
  const [planAsked, setPlanAsked] = useState<string | null>(null);
  const [planRead, setPlanRead] = useState<ClassPlan | null | undefined>(undefined);
  // Read in an effect, as Session Plans reads ?script= (app/coach/session-scripts/page.tsx:357-364),
  // not with useSearchParams, which needs a Suspense boundary on a prerendered page
  // (node_modules/next/dist/docs/01-app/03-api-reference/04-functions/use-search-params.md:183).
  useEffect(() => {
    void (async () => {
      const asked = await Promise.resolve(new URLSearchParams(window.location.search).get('plan'));
      if (asked) setPlanAsked(asked);
    })();
  }, []);
  // Read only for a role with Schedule New Class (roleCanManageClasses): a parent or an athlete makes
  // no plan read. The GET answers { script }, the plan with its name
  // (app/api/pilot/session-scripts/route.ts:62-67).
  const planToRead = roleCanManageClasses(role) ? planAsked : null;
  useEffect(() => {
    if (planToRead === null) return;
    let current = true;
    // Gives up after 8 seconds, as the read of today's classes does (components/SessionClassPicker.tsx,
    // fetchTieableClasses), so a read that never answers cannot hold Schedule Class (reviewers L and
    // M on #2240): it ends as "could not be read", and the class is scheduled without a plan.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    void (async () => {
      let read: ClassPlan | null = null;
      try {
        const url = `${apiBase()}/api/pilot/session-scripts?script_id=${encodeURIComponent(planToRead)}`;
        const response = await fetch(url, { method: 'GET', credentials: 'include', signal: controller.signal });
        const script = response.ok ? ((await response.json()) as { script?: { script_id?: unknown; name?: unknown } | null }).script : null;
        if (typeof script?.script_id === 'string' && typeof script.name === 'string' && script.name.trim() !== '') {
          read = { scriptId: script.script_id, name: script.name };
        }
      } catch {
        // Not read: no plan is sent.
      } finally {
        clearTimeout(timer);
      }
      if (current) setPlanRead(read);
    })();
    return () => {
      current = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [planToRead]);
  // THE FORM IS BROUGHT INTO VIEW (reviewer L on #2240), as Session Plans brings an opened plan
  // (app/coach/session-scripts/page.tsx:296-309, app scrub CF-08). The form is drawn below the
  // whole class list, so a coach arriving from "Schedule a class" was left at the top with the plan
  // out of sight. Once, on arrival, when the list has loaded and the plan read has ended, so the list
  // cannot grow above it afterwards; and when the plan is dropped, as its button goes and would take
  // focus with it.
  const newClassHeadingRef = useRef<HTMLHeadingElement>(null);
  const [focusNewClass, setFocusNewClass] = useState(0);
  useEffect(() => {
    if (focusNewClass === 0) return;
    const heading = newClassHeadingRef.current;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: 'center' });
  }, [focusNewClass]);
  const arrivalShown = useRef(false);
  useEffect(() => {
    if (arrivalShown.current || loading || planToRead === null || planRead === undefined) return;
    arrivalShown.current = true;
    setFocusNewClass((count) => count + 1);
  }, [loading, planToRead, planRead]);
  // Next keeps window.history.replaceState in step with its router when it is passed null, as its
  // docs do (node_modules/next/dist/docs/01-app/01-getting-started/04-linking-and-navigating.md:403);
  // passed Next's own history state, it skips its router (next/dist/client/components/app-router.js,
  // the `data?.__NA || data?._N` early return; reviewer L on #2240).
  const dropPlan = () => {
    setPlanAsked(null);
    setPlanRead(undefined);
    const params = new URLSearchParams(window.location.search);
    params.delete('plan');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  };

  /* SAVE AN EDITED CLASS (CLASSEDIT-1 PR b, 12B-F11). Its own press, not runAction's, for two
     answers runAction has no words for:
     - 409 CLASS_CHANGED: someone changed the class since the form opened. The server's sentence
       shows, and the form reopens on the class as it is now, so the next press is made on it.
     - No answer (a dropped connection, a gateway page, or a 5xx: the app's own 500 carries an
       error string but says nothing of whether the transaction committed): whether it saved is not
       known. The schedule is read again and the line says what the class shows, never "saved" or
       "not saved". */
  /* After a lost reply: read the schedule and say what the class shows (PR d item 6). Never
     "not saved": the server may still be saving, so a class without the change says "yet". */
  async function readBackClassEdit(classId: string, sents: ClassEditSentValues[], formNow: ClassEditForm | null) {
    const sent = sents[sents.length - 1];
    lastReadClasses.current = null;
    await loadSchedulerState(LOST_ANSWER_REREAD);
    // Set by the read above, or still null when it failed (TypeScript cannot see across the await).
    const read = lastReadClasses.current as SchedulerClass[] | null;
    const now = read?.find((item) => item.class_id === classId);
    if (!read) {
      setActionMessage('Not known whether the change was saved: the schedule could not be read again. Check the class before trying again.');
      setClassEditUnsure({ classId, sents });
    } else if (now && classShowsEdit(now, sent)) {
      setClassEditUnsure(null);
      // Reviewer A on PR d: what was typed after the lost reply is not thrown away. The form
      // closes only when it holds nothing beyond what was sent.
      const typedSince = formNow !== null && formNow.classId === classId
        && JSON.stringify(classEditSent(formNow)) !== JSON.stringify(sent);
      if (typedSince) {
        setActionMessage('The schedule was read again: the class shows your earlier change. What you typed since is still in the form.');
        setClassEdit((current) => (current?.classId === classId ? classEditReopenedOn(current, classEditValuesOf(now)) : current));
      } else {
        setActionMessage('The schedule was read again: the class shows your change.');
        setClassEdit((current) => (current?.classId === classId ? null : current));
      }
    } else if (now && sents.slice(0, -1).some((earlier) => classShowsEdit(now, earlier))) {
      // An earlier send landed, not the last: the last was typed since, so the form is kept.
      setClassEditUnsure(null);
      setActionMessage('The schedule was read again: the class shows your earlier change. What you typed since is still in the form.');
      setClassEdit((current) => (current?.classId === classId ? classEditReopenedOn(current, classEditValuesOf(now)) : current));
    } else {
      setActionMessage('The class does not show your change yet. It may still be saving. Read the schedule again before you save again.');
      setClassEditUnsure({ classId, sents });
    }
  }

  async function checkClassEditAgain() {
    if (actionInFlight || !classEditUnsure) return;
    setActionInFlight(true);
    showError('');
    setActionMessage('Reading the schedule again.');
    try {
      await readBackClassEdit(classEditUnsure.classId, classEditUnsure.sents, classEdit);
    } finally {
      setActionInFlight(false);
    }
  }

  async function saveClassEdit(form: ClassEditForm) {
    if (actionInFlight) return;
    setActionInFlight(true);
    // The earlier sends of this form whose outcome is not known: a CLASS_CHANGED that shows
    // exactly one of them is the coach's own change, not someone else's. Not cleared here: a
    // refusal keeps them, as an earlier send may still land.
    const earlierSents = classEditUnsure?.classId === form.classId ? classEditUnsure.sents : [];
    setConfirmCancelClassId('');
    setConfirmRestoreClassId('');
    setConfirmWithdrawRequestId('');
    setConfirmCancelRegistrationId('');
    setActionMessage('');
    showError('');
    const sent = classEditSent(form);
    try {
      let response: Response | null = null;
      let result: { ok?: boolean; error?: string; code?: string; changed?: boolean; moved_up?: number; current?: ClassEditValues } = {};
      try {
        response = await fetch(`${apiBase()}/api/pilot/scheduler`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'edit_class', class_id: form.classId, ...sent, opened: form.opened }),
        });
        result = (await response.json().catch(() => ({}))) as typeof result;
      } catch {
        response = null;
      }
      const answered = response !== null && response.status < 500 && (result.ok === true || typeof result.error === 'string');
      if (!answered) {
        setActionMessage('Not known whether the change was saved. Reading the schedule again.');
        await readBackClassEdit(form.classId, [...earlierSents, sent], form);
        return;
      }
      if (response?.status === 409 && result.code === 'CLASS_CHANGED' && result.current) {
        const current = result.current;
        // Re-based or opened again on the class as it is now: either way the list ends.
        setClassEditUnsure(null);
        if (earlierSents.some((earlier) => classShowsEdit(current, earlier))) {
          setActionMessage('The class shows your earlier change. What you typed since is still in the form. Save again.');
          setClassEdit((open) => (open?.classId === form.classId ? classEditReopenedOn(open, current) : open));
          await loadSchedulerState(LOST_ANSWER_REREAD);
          return;
        }
        showError(result.error || 'This class was changed by someone else. Here it is now.');
        setClassEdit(classEditFormFor(form.classId, form.isPrivateSession, result.current));
        // In the background: a failed read must not replace the server's sentence.
        await loadSchedulerState(LOST_ANSWER_REREAD);
        return;
      }
      if (!response?.ok || !result.ok) {
        // A refusal keeps the form as typed, with the server's reason.
        showError(result.error || 'That did not go through. Check the schedule before trying again.');
        // The row then shows the class as it is now (cancelled, started), the reason kept.
        await loadSchedulerState(LOST_ANSWER_REREAD);
        return;
      }
      setActionMessage(classEditSavedWords(result.changed !== false, Number(result.moved_up ?? 0)));
      setClassEditUnsure(null);
      setClassEdit(null);
      await loadSchedulerState({ quiet: true });
    } finally {
      setActionInFlight(false);
    }
  }

  // onAnswered: the server replied, whatever it said (never on a lost request).
  async function runAction(
    payload: Record<string, unknown>,
    successMessage: string,
    onDone?: () => void,
    onAnswered?: () => void,
    // A press with its own words for an answer whose outcome is not known (wave 5: a 5xx, a
    // gateway page or no answer; only a 4xx is a refusal). Used by the staff register mark only
    // (OVERWATCH: GO on #2756, Q1 = A); every other action keeps the handling below.
    onLost?: (movedOn: boolean) => Promise<void>,
  ) {
    // Guards every scheduler action (register, cover, create, request,
    // check-in, review) against double-submit -- a second click before the
    // first request resolves used to be able to reach the server as two
    // concurrent register_class calls.
    if (actionInFlight) {
      return;
    }

    setActionInFlight(true);
    // A half-pressed Cancel Class does not survive another action (#1536 review).
    setConfirmCancelClassId('');
    setConfirmRestoreClassId('');
    setConfirmWithdrawRequestId('');
    setConfirmCancelRegistrationId('');
    setActionMessage('');
    setCheckInHold(null);
    setCheckInRestriction(null);
    showError('');
    const actedFor = typeof payload.athlete_id === 'string' ? payload.athlete_id : null;
    const movedOn = () => actedFor !== null && chosenAthleteRef.current !== actedFor;
    // A failure after the switch says so in the ruled words (OD-2026-10-01-003
    // item 3, A; "child" for a parent); a success after it shows nothing.
    const previousFailed = () => showError(role === 'parent' ? PREVIOUS_CHILD_SEND_FAILED : PREVIOUS_ATHLETE_SEND_FAILED);
    // After an answer that did not come back, the schedule is read again (31B-F5). When that read
    // shows the request this press answered is no longer pending, the press landed: the "did not
    // go through" line goes, rather than sitting beside a request that reads Booked.
    const rereadAfterLostAnswer = async () => {
      lastReadRequests.current = null;
      await loadSchedulerState(LOST_ANSWER_REREAD);
      // Set by the read above, or still null when it failed (TypeScript cannot see across the await).
      const read = lastReadRequests.current as SchedulerCoachingRequest[] | null;
      const settled = payload.action === 'review_coaching_request'
        && read?.some((row) => row.request_id === payload.request_id && row.status !== 'pending');
      if (settled) showError('');
    };

    try {
      const response = await fetch(`${apiBase()}/api/pilot/scheduler`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const result = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        membership_flags?: MembershipFlag[];
        athlete_explanation?: unknown;
        lift_condition?: unknown;
        status?: string;
        hold_warning?: unknown;
        restriction_note?: unknown;
        method?: string;
        recorded?: boolean;
        class_ids?: unknown[];
        already_created?: boolean;
        code?: string;
      };
      // The app's own answer, not a gateway page: a timeout there may have landed.
      const answered = result.ok === true || typeof result.error === 'string';
      if (onLost && (!answered || response.status >= 500)) {
        await onLost(movedOn());
        return;
      }
      if (answered) onAnswered?.();
      if (!response.ok || !result.ok) {
        // A refusal carries its code beside its words (jsonError, src/server/pilot/http.ts:186-191).
        // Every refusal but CLASS_PLAN_NOT_FOUND is shown as the server words it, CLASS_PLAN_RETIRED's
        // approved text included (src/server/pilot/schedulerDb.ts:177-179).
        if (movedOn()) {
          previousFailed();
          // An answer that did not come back may have landed (SCHED-2 31B-F5): read the schedule again.
          if (!answered) await rereadAfterLostAnswer();
          return;
        }
        const words = result.code === 'CLASS_PLAN_NOT_FOUND' ? CLASS_PLAN_NOT_FOUND_WORDS : result.error;
        showError(words || 'That did not go through. Check the schedule before trying again.', holdRefusalDetailFrom(result));
        // A refused cancel (the class started, or it was already cancelled
        // elsewhere) or a refused withdraw (the office answered it first,
        // SCHED-1 20A-F4) re-reads, so the row and its button show what is true now.
        if (payload.action === 'cancel_registration' || payload.action === 'withdraw_coaching_request') {
          await loadSchedulerState({ quiet: true });
        } else if (!answered) {
          // An answer that did not come back (a gateway page, no words of the app's own) may have
          // landed: the words say to check the schedule, so the page reads it again (SCHED-2 31B-F5).
          await rereadAfterLostAnswer();
        }
        return;
      }

      // Non-blocking membership flag (capability-network audit finding):
      // registration never refuses a lapsed/ended membership -- only a
      // training hold blocks -- but a coach/admin acting here should still
      // see it, so it rides along on the success message instead of being
      // silently dropped.
      // A full class waitlists rather than refusing (schedulerDb.ts), and the
      // route says which happened in `status`. Saying "submitted" to a family
      // who was waitlisted told them they had a seat.
      const message = payload.action === 'register_class' && result.status === 'waitlisted'
        ? 'The class is full, so this athlete was added to the waitlist.'
        // The route says when a mark went in as a walk-in (OD-2026-10-07-008
        // ruling 4); the screen does not guess it from the picker.
        : payload.action === 'attendance_checkin' && result.method === 'walk_in'
          ? 'Marked present as a walk-in (not registered for this class).'
          // A family check-in never changes a staff mark (#1524); the route
          // says when one already stood.
          : payload.action === 'attendance_checkin' && result.recorded === false
            ? 'Your coach has already taken the register for this class.'
            // Repeat weekly (lane LW): a press whose first answer was lost made nothing twice.
            : payload.action === 'create_class' && result.already_created === true
              ? 'Already scheduled: your earlier tap went through. Nothing was added twice.'
              : payload.action === 'create_class' && (result.class_ids?.length ?? 0) > 1
                // The plan sent is the one this render names (the press built the payload from it).
                ? classesScheduledWords(
                  result.class_ids?.length ?? 0,
                  planRead && payload.script_id === planRead.scriptId ? planRead.name : null,
                )
                : successMessage;
      if (payload.action === 'attendance_checkin') {
        if (result.recorded !== false && !movedOn()) playGymSound('chalk');
        const warned = checkInHoldWarningFrom(result.hold_warning);
        setCheckInHold(warned ? { athleteId: String(payload.athlete_id ?? ''), hold: warned } : null);
        const restricted = checkInRestrictionFrom(result.restriction_note);
        setCheckInRestriction(restricted ? { athleteId: String(payload.athlete_id ?? ''), note: restricted } : null);
      }
      if (movedOn()) {
        // The athlete chosen now is someone else: a success for the one
        // before is not shown under the new one's name (Overwatch GO on
        // WRONGREC-1; answer A at 13:38Z).
      } else if (result.membership_flags && result.membership_flags.length > 0) {
        const summary = result.membership_flags
          .map((flag) => `${flag.program_name} (${flag.status})`)
          .join(', ');
        setActionMessage(
          `${message} Note: this athlete's membership is not active -- ${summary}. `
            + 'Registration was NOT blocked; please follow up with the family.',
        );
      } else {
        setActionMessage(message);
      }
      // A sent form is cleared, so a second tap does not make a duplicate (UXB-16).
      onDone?.();
      await loadSchedulerState({ quiet: true });
    } catch (error) {
      if (onLost) {
        await onLost(movedOn());
        return;
      }
      if (movedOn()) {
        previousFailed();
      } else {
        showError(error instanceof Error && !(error instanceof TypeError) && error.message
          ? error.message
          : 'That did not go through. Check the schedule before trying again.');
      }
      // No answer came back, and the request may have landed (SCHED-2 31B-F5): a lost reply to
      // Approve & Assign, for one, may have booked the session. Read the schedule again.
      await rereadAfterLostAnswer();
    } finally {
      setActionInFlight(false);
    }
  }

  // The class a register is marked for: the selected class unless it is
  // cancelled, which the picker no longer offers (#1596). With none, the
  // picker reads unchosen and no group claims a cancelled class's athletes.
  const markClassId = classes.some((item) => item.class_id === selectedClassId && item.status !== 'cancelled')
    ? selectedClassId
    : '';
  const registeredForSelectedClass = new Set(
    registrations
      .filter((row) => row.class_id === markClassId && row.status === 'registered')
      .map((row) => row.athlete_id),
  );

  const targetAthleteForAthleteRole = athleteId;
  const targetAthleteForOthers = selectedAthleteId;
  const targetAthlete = role === 'athlete' ? targetAthleteForAthleteRole : targetAthleteForOthers;
  useEffect(() => {
    chosenAthleteRef.current = targetAthlete;
  }, [targetAthlete]);

  // The drafts as this render shows them: empty unless typed for who (and
  // which class) is chosen now. Typing stamps the draft with that choice.
  const coachingDraftIsCurrent = coachingDraft.athleteId === targetAthlete;
  const coachingPreferredAt = coachingDraftIsCurrent ? coachingDraft.preferredAt : '';
  const coachingGoals = coachingDraftIsCurrent ? coachingDraft.goals : '';
  const setCoachingPreferredAt = (preferredAt: string) =>
    setCoachingDraft({ athleteId: targetAthlete, preferredAt, goals: coachingGoals });
  const setCoachingGoals = (goals: string) =>
    setCoachingDraft({ athleteId: targetAthlete, preferredAt: coachingPreferredAt, goals });
  const attendanceDraftIsCurrent = attendanceDraft.classId === selectedClassId && attendanceDraft.athleteId === targetAthlete;
  // 18A-F5: an untouched field shows the stored mark for this class and athlete. A family's rows
  // carry no note and a coach beyond reach is sent '' (route.ts), so neither is shown one.
  const storedMark = attendance.find((row) => row.class_id === selectedClassId && row.athlete_id === targetAthlete);
  const attendanceStatus = attendanceDraftIsCurrent && attendanceDraft.status !== null
    ? attendanceDraft.status
    : storedMark?.status ?? 'present';
  const attendanceNoteChanged = attendanceDraftIsCurrent && attendanceDraft.note !== null;
  const attendanceNote = attendanceNoteChanged ? attendanceDraft.note ?? '' : storedMark?.note ?? '';
  // Touching one field leaves the other untouched (GO condition 2).
  const touchAttendanceDraft = (changes: Partial<Pick<AttendanceDraft, 'status' | 'note'>>) => {
    const classId = selectedClassId;
    const athlete = targetAthlete;
    setAttendanceDraft((draft) => {
      const kept = draft.classId === classId && draft.athleteId === athlete ? draft : { status: null, note: null };
      return { classId, athleteId: athlete, status: kept.status, note: kept.note, ...changes };
    });
  };
  const setAttendanceStatus = (status: 'present' | 'absent' | 'excused') => touchAttendanceDraft({ status });
  const setAttendanceNote = (note: string) => touchAttendanceDraft({ note });

  /* After a staff mark is saved (18A-F5, GO condition 1): the server holds it, so the register on
     screen shows it at once, and the draft's fields go back to untouched, unless more was typed
     while it ran. The form keeps showing the mark just stored (WRONGREC-1), and a later press does
     not send an old note again over one another coach wrote since. */
  const attendanceMarkSaved = (sent: AttendanceMarkSent) => {
    // Every read begun before this answer is older than the mark (item 1).
    registerBarrierSeq.current = readSeq.current;
    setAttendance((rows) => {
      const at = rows.findIndex((row) => row.class_id === sent.classId && row.athlete_id === sent.athleteId);
      if (at === -1) {
        return [...rows, {
          attendance_id: `unread-${sent.classId}-${sent.athleteId}`, class_id: sent.classId, athlete_id: sent.athleteId, status: sent.status,
          method: 'coach_override', note: sent.note?.trim() ?? '', checked_in_at: new Date().toISOString(),
        }];
      }
      const next = [...rows];
      next[at] = { ...rows[at], status: sent.status, ...(sent.note === null ? {} : { note: sent.note.trim() }) };
      return next;
    });
    setAttendanceDraft((draft) => {
      if (draft.classId !== sent.classId || draft.athleteId !== sent.athleteId) return draft;
      return {
        ...draft,
        status: draft.status === sent.status ? null : draft.status,
        note: draft.note === sent.note ? null : draft.note,
      };
    });
  };

  /* A staff mark whose answer did not come back, or a 5xx (wave 5; OVERWATCH: GO on #2756, Q1 = A):
     not known. The draft stays as it is, its changed note included (GO condition 3), so the next
     press sends the same. The register is read again and the line says what it shows. PROPOSED copy. */
  const attendanceMarkLost = async (sent: AttendanceMarkSent, movedOn: boolean) => {
    if (!movedOn) setActionMessage('Not known whether the mark was saved. Reading the register again.');
    // Every read begun before this lost answer is older than the mark (item 1).
    registerBarrierSeq.current = readSeq.current;
    lastReadAttendance.current = null;
    await loadSchedulerState(LOST_ANSWER_REREAD);
    if (movedOn) {
      // Staff only (the family press passes no onLost). PROPOSED copy, in place of
      // PREVIOUS_ATHLETE_SEND_FAILED, which says it did not go through.
      showError('Not known whether the mark for the athlete you were on before was saved. Go back to them and check.');
      return;
    }
    // Set by the read above, or still null when it failed (TypeScript cannot see across the await).
    const read = lastReadAttendance.current as SchedulerAttendance[] | null;
    if (!read) {
      setActionMessage('Not known whether the mark was saved: the register could not be read again. Check it before saving again.');
    } else if (registerShowsMark(read, sent)) {
      setActionMessage('The register was read again: it shows this mark.');
    } else {
      // The press may still land (item 3).
      setActionMessage('The register was read again: it does not show this mark yet. Check it before saving again.');
    }
  };

  /* FAMILY CHECK-IN (Jason 2026-10-12, issue #1524: "Self check-in, same day
     only"). An athlete or parent sees one control, "I'm here", and only on the
     selected class's gym day for an athlete registered to it. Absent and
     Excused are the coach's. The server holds the same rule; this keeps the
     screen from offering what it would refuse. */
  const isFamily = !roleCanOverrideAttendance(role);
  const selectedClass = classes.find((item) => item.class_id === selectedClassId) ?? null;
  const today = gymDayIso(cancelClockMs);
  useEffect(() => {
    selectedRef.current = selectedClassId;
  }, [selectedClassId]);
  // The family's own choice of class: the page stops choosing for them.
  const chooseClass = (classId: string) => {
    autoPick.current = null;
    setSelectedClassId(classId);
  };
  // Past midnight on an open page: the family's page-chosen class follows the day.
  useEffect(() => {
    const auto = autoPick.current;
    if (!isFamily || !auto || !today || auto.day === today || selectedClassId !== auto.classId) return;
    const next = familyDefaultClassId(classes, registrations, athleteId, today);
    if (!next) return;
    autoPick.current = { classId: next, day: today };
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedClassId(next);
  }, [isFamily, today, selectedClassId, classes, registrations, athleteId]);
  // Nobody marks a register for a cancelled class (#1536); the route refuses it.
  const selectedClassCancelled = selectedClass?.status === 'cancelled';
  // A family with no class at all today has nothing to check in to; the card
  // says so in one sentence instead of offering pickers with no button (#1596).
  // Only when the schedule was read: a failed read says nothing about today.
  const familyHasClassToday = Boolean(
    today && classes.some((item) => item.status !== 'cancelled' && gymDayIso(item.start_at) === today),
  );
  const noClassToday = isFamily && !schedulerFailed && !familyHasClassToday;
  // The picker offers only classes that are not cancelled; a selection that is
  // not among them shows as unchosen rather than as a class it is not.
  const pickerClasses = classes.filter((item) => item.status !== 'cancelled');
  const pickerHasSelection = markClassId !== '';
  const familyCanCheckIn = Boolean(
    selectedClass
      && !selectedClassCancelled
      && today
      && gymDayIso(selectedClass.start_at) === today
      && targetAthlete
      && registeredForSelectedClass.has(targetAthlete),
  );

  /* Register is not offered for a class that has ended, or one the athlete
     is already on (#1524; the route answered 409 with the button still
     shown). */
  const onClass = new Set(
    registrations
      .filter((row) => row.athlete_id === targetAthlete && (row.status === 'registered' || row.status === 'waitlisted'))
      .map((row) => row.class_id),
  );
  // Measured on the page's moving clock (SCHED-1, 20A-F2): a page left open
  // past a class's end stops offering it within the 15-second tick. The server
  // refuses a class that has ended in any case.
  const canRegisterFor = (item: SchedulerClass) => {
    const endsMs = Date.parse(item.end_at);
    const ended = Number.isFinite(endsMs) && endsMs <= cancelClockMs;
    return item.status !== 'cancelled' && !ended && !onClass.has(item.class_id) && !item.coaching_request_id;
  };
  /* UPCOMING, THEN PAST AND CANCELLED (#1536). A cancelled class, or one
     that has ended, leaves the upcoming list; it is still listed below, so
     its registrations and attendance stay readable. */
  const classIsUpcoming = (item: SchedulerClass) => {
    const endsMs = Date.parse(item.end_at);
    return item.status !== 'cancelled' && !(Number.isFinite(endsMs) && endsMs < cancelClockMs);
  };
  /* A coach cannot cancel a class once it has started (#1595); the office
     can, before or after (Jason, 2026-10-22: "then classes need to be able to
     be canceled"). The server's can_cancel says so at load; for a coach this
     takes the button off a class that starts while the page is open (within
     the clock's 15-second tick). A press after the start is refused by the
     server. */
  const notYetStarted = (item: SchedulerClass) => {
    const startsMs = Date.parse(item.start_at);
    return Number.isFinite(startsMs) && startsMs > cancelClockMs;
  };
  const showCancel = (item: SchedulerClass) =>
    Boolean(item.can_cancel) && (role === 'admin' || role === 'organization_admin' || notYetStarted(item));
  /* Restore class (lane LRC; Jason, 2026-10-22: "go with your recommendation
     build restore class"): the office's undo for a cancel, on every cancelled
     class, past or to come. restore_class refuses anyone else. */
  const showRestore = (item: SchedulerClass) =>
    item.status === 'cancelled' && (role === 'admin' || role === 'organization_admin');
  /* Edit class (CLASSEDIT-1 PR b): offered where edit_class would take it, by the same rule as
     Cancel Class (App Overwatch on #2724, Q1), on a class still to come or running. A private
     session is the office's alone (Q2 = A). The server decides in any case. */
  const isOffice = role === 'admin' || role === 'organization_admin';
  const showEdit = (item: SchedulerClass) =>
    showCancel(item) && classIsUpcoming(item) && (isOffice || !item.coaching_request_id);
  /* OPEN CLASS SCREEN (lane 6C7, U2-6c; app scrub CF-07 and CF-09). Staff reach
     the class screen from each of today's classes that is not cancelled: it
     holds the live session's "Who is here", which marks this class's register.
     The class screen decides what it does with the class (it says so when the
     class is not one of today's free classes). Never offered to a family: the
     class screen admits coaches and admins only. */
  const opensClassScreen = (item: SchedulerClass) =>
    roleCanManageClasses(role)
    && item.status !== 'cancelled'
    && Boolean(today)
    && gymDayIso(item.start_at) === today;
  const upcomingClasses = classes.filter(classIsUpcoming);
  const pastOrCancelledClasses = classes.filter((item) => !classIsUpcoming(item));

  /* WHO REGISTER REGISTERS (#1596). For an athlete it is themselves. For a
     parent or staff it is the athlete selected in the picker above, which
     the button used to leave unnamed: a coach's tap on a class row
     registered whoever that picker happened to show. The button now says
     who, as the picker does: the name, or the id when there is no name. */
  const registerTarget = athletes.find((item) => item.athlete_id === targetAthlete);
  /* A PARENT'S CHILD, BY NAME (AS9-4; FAM-10, FAM-23; Q7 = A). The child
     chosen in the picker at the top of the page, named as the family pages
     name them (familyChildLabel): the name on file, or "Your child", never
     the id. Null for every other role and before the list has a child. */
  const familyChild = role === 'parent' && registerTarget ? registerTarget : null;
  const familyChildName = familyChild ? familyChildLabel(familyChild, athletes) : null;
  // Mid-sentence ("Register your child", "For your child") when no name is on file.
  const familyChildInSentence = familyChild && familyChildName
    ? (familyChildHasName(familyChild) ? familyChildName : familyChildName.replace(/^Your child/, 'your child'))
    : null;
  // A parent's button never falls back to the id: no child from the list, no name.
  const registerTargetName = role === 'athlete' || !targetAthlete
    ? null
    : role === 'parent'
      ? familyChildInSentence
      : registerTarget?.full_name?.trim() || targetAthlete;
  // A class row names its coach, never the login (#1596; OD-2026-10-06-025
  // "Show coach name, hide ID"). The name is derived as the server derives a
  // coach's signature (coachDisplayName.ts): from the login on the admin's
  // staff list when there is one, otherwise from the stored account id when it
  // is an email-shaped login. Any other id is not turned into a name: the row
  // says the name is not available, as the athletes page does (F-058).
  const coachLabels = new Map(coachOptions.map((option) => [option.account_id, option.label]));
  const staffName = (accountId: string) => {
    const known = coachLabels.get(accountId);
    if (known) return known;
    return accountId.includes('@') ? deriveCoachDisplayName(accountId) : 'coach name not available';
  };

  /* What a class is called on this screen (SCHED-2 31B-F2, App Overwatch's ruling on #2700).
     Every private session is stored as "Private session", so two on one day read the same.
     Staff see whose it is and when: the athlete named by the coaching request the session was
     booked from, from the requests and the athlete list staff already read. Nothing new is sent:
     the stored title stays, and a family (who only ever reads its own private session) reads it
     as before. A name that is not in the athlete list is never shown as an id. */
  const classTitle = (item: SchedulerClass, options: { withTime?: boolean } = {}): string => {
    if (!item.coaching_request_id || !roleCanOverrideAttendance(role)) return item.title;
    const request = coachingRequests.find((row) => row.request_id === item.coaching_request_id);
    const name = (request && athleteMap.get(request.athlete_id)) || 'athlete name not available';
    const time = options.withTime === false ? null : formatGymTimeOfDay(item.start_at);
    return time ? `${item.title}: ${name}, ${time}` : `${item.title}: ${name}`;
  };
  /* The session an approved request booked (SCHED-2 31B-F2): its time is the booked one, which
     the office may have moved from the preferred time. A family holds only its own (the
     server's familyClasses), staff hold every class; without it the line keeps the preferred time. */
  // The first day the lists were read from, in the gym's words, or null for the whole history.
  const readFromWords = readFromDay ? formatGymDay(readFromDay) : null;
  const requestTimeLine = (request: SchedulerCoachingRequest): string => {
    const booked = request.status === 'approved'
      ? classes.find((x) => x.coaching_request_id === request.request_id)
      : undefined;
    if (booked) return `Booked: ${formatGymStamp(booked.start_at)}${booked.status === 'cancelled' ? ' (cancelled)' : ''}`;
    const preferred = `Preferred: ${formatGymStamp(request.preferred_at)}`;
    /* A limited read (SCHEDWIN-1) holds no session from before its first day, so an approved
       request's booked time, if it has one, may be with the older classes (App Overwatch on #2770). */
    return request.status === 'approved' && readFromWords
      ? `${preferred}. A booked time before ${readFromWords}, if it has one, shows with the older classes.`
      : preferred;
  };
  const classTitleById = (classId: string): string => {
    const found = classes.find((x) => x.class_id === classId);
    return (found && classTitle(found)) || classId;
  };
  /* What a limited list says about itself, and the way to the older days (SCHEDWIN-1). Drawn under
     the class list for every role, and under the records, whenever the page holds a limited list.
     PROPOSED copy. */
  const olderClassesOffer = (what: string, announce: boolean, from: 'classes' | 'records') => (readFromWords ? (
    <div className="mt-[var(--s3)] space-y-[var(--s2)]">
      <p className="t-muted">{`${what} from ${readFromWords} on.`}</p>
      {olderRead === 'failed' ? (
        <p className="t-muted" role={announce ? 'status' : undefined}>The older classes could not be loaded just now.</p>
      ) : null}
      <button
        type="button"
        onClick={() => void showOlderClasses(from)}
        aria-disabled={olderRead === 'reading'}
        className="btn btn--ghost"
      >
        {olderRead === 'reading' ? 'Loading older classes…' : 'Show older classes'}
      </button>
    </div>
  ) : null);
  const classWhenById = (classId: string): string => {
    const found = classes.find((x) => x.class_id === classId);
    const start = found ? formatGymStamp(found.start_at) : null;
    const end = found ? formatGymTimeOfDay(found.end_at) : null;
    return start && end ? `Class time: ${start} - ${end}` : '';
  };

  /* The edit form under its class row (CLASSEDIT-1 PR b). Create's fields and words; a private
     session shows only start, end and place (Q2 = A), and only the office picks a coach. Registrations,
     attendance, the plan and the cover are not on it: an edit keeps them. No message is sent to anyone. */
  const renderClassEditForm = (form: ClassEditForm) => {
    const update = (changes: Partial<ClassEditForm>) => setClassEdit((current) => (
      current && current.classId === form.classId ? { ...current, ...changes } : current
    ));
    const id = (field: string) => `edit-class-${field}`;
    const coachChoices = coachOptions.some((option) => option.account_id === form.opened.coach_account_id)
      ? coachOptions
      // The class's coach is not among the active ones: listed first, and the whole list is
      // numbered again so no two options read the same.
      : numberCoaches([
        coachRows.find((row) => row.account_id === form.opened.coach_account_id)
          ?? { account_id: form.opened.coach_account_id, label: staffName(form.opened.coach_account_id), active: false, addedAt: null },
        ...coachRows.filter((row) => row.active),
      ]);
    return (
      <form
        className="w-full"
        aria-label="Edit class"
        onSubmit={(event) => {
          event.preventDefault();
          void saveClassEdit(form);
        }}
      >
        {/* PR d item 2: the fields lock with the buttons while a save or read is out, so nothing
            typed then is lost; after a refusal or a lost reply they open with what was typed. */}
        <fieldset disabled={actionInFlight} className="space-y-[var(--s3)]">
        {form.isPrivateSession ? null : (
          <div>
            <label htmlFor={id('title')} className="t-label">Class title</label>
            <input id={id('title')} value={form.title} onChange={(e) => update({ title: e.target.value })} className="input" />
          </div>
        )}
        <div className="grid gap-2 md:grid-cols-2">
          <div>
            <label htmlFor={id('start-at')} className="t-label">Class starts</label>
            <input id={id('start-at')} type="datetime-local" value={form.start} onChange={(e) => update({ start: e.target.value })} className="input" />
          </div>
          <div>
            <label htmlFor={id('end-at')} className="t-label">Class ends</label>
            <input id={id('end-at')} type="datetime-local" value={form.end} onChange={(e) => update({ end: e.target.value })} className="input" />
          </div>
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          <div>
            <label htmlFor={id('location')} className="t-label">Location</label>
            <input id={id('location')} value={form.location} onChange={(e) => update({ location: e.target.value })} className="input" />
          </div>
          {form.isPrivateSession ? null : (
            <div>
              <label htmlFor={id('places')} className="t-label">Places in the class</label>
              <input
                id={id('places')}
                type="number"
                min={1}
                max={200}
                value={form.capacity}
                onChange={(e) => update({ capacity: e.target.value })}
                className="input"
              />
            </div>
          )}
        </div>
        {!form.isPrivateSession && roleCanResolveCoachingRequests(role) ? (
          <div>
            <label htmlFor={id('coach')} className="t-label">Class coach</label>
            <select id={id('coach')} value={form.coachId} onChange={(e) => update({ coachId: e.target.value })} className="select">
              {coachChoices.map((option) => (
                <option key={option.account_id} value={option.account_id}>{option.label}</option>
              ))}
            </select>
          </div>
        ) : null}
        <p className="t-muted">Registrations and attendance stay with the class. Nobody is sent a message about the change.</p>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={actionInFlight} className="btn disabled:opacity-60 disabled:grayscale">
            Save changes
          </button>
          <button
            type="button"
            onClick={() => {
              setClassEdit(null);
              setClassEditUnsure(null);
            }}
            disabled={actionInFlight}
            className="btn btn--ghost disabled:opacity-60"
          >
            Close without saving
          </button>
          {classEditUnsure?.classId === form.classId ? (
            <button type="button" onClick={() => void checkClassEditAgain()} disabled={actionInFlight} className="btn btn--ghost disabled:opacity-60">
              Read the schedule again
            </button>
          ) : null}
        </div>
        </fieldset>
      </form>
    );
  };

  /** The old drawing's letter sizes; the new look's are in its own sheet. */
  const size = (fontSize: string) => (newLook ? undefined : { fontSize });

  /* The stamps on a calendar page (new look): who of this viewer's own is on the class, and a full class. Read from
     the registrations and the class's status already on the page; none while those are out, could not be read
     again, or on a class that is over or cancelled (a booking there does not say who came). A private session is
     one athlete's, so "Full" says nothing on it. */
  const renderClassTags = (item: SchedulerClass) => {
    if (scheduleReadFailed || !classIsUpcoming(item)) return null;
    const tags = isFamily
      ? registrations.filter((row) => row.class_id === item.class_id && row.status !== 'cancelled').map((row) => {
        const waiting = row.status === 'waitlisted';
        const words = role === 'athlete'
          ? (waiting ? 'On the waitlist' : "You're in")
          : `${recordName(row.athlete_id)} is ${waiting ? 'on the waitlist' : 'in'}`;
        return { key: row.registration_id, glyph: waiting ? '…' : '✓', words };
      })
      : [];
    if (item.status === 'full' && !item.coaching_request_id) tags.push({ key: 'full', glyph: '●', words: 'Full' });
    return tags.length === 0 ? null : (
      <div className={refreshing ? `${s.tags} ${s.out}` : s.tags}>
        {tags.map((tag) => (
          <span key={tag.key} className="badge badge--filed"><i aria-hidden="true">{tag.glyph}</i>{tag.words}</span>
        ))}
      </div>
    );
  };

  /* One class row, in the upcoming list or under Past and cancelled (#1536).
     A cancelled class offers only the office's Restore class; Cancel Class
     shows where the server would accept it (can_cancel). Both take a second
     press. */
  const renderClassRow = (item: SchedulerClass) => (
    <div
      key={item.class_id}
      data-class-row
      className={newLook ? s.row : 'flex flex-wrap items-center justify-between gap-[var(--s4)] rounded-[var(--r-md)] mat-leather--raised p-[var(--s4)]'}
    >
      <div>
        <p className={newLook ? `t-command ${s.name}` : 't-command'} style={size('var(--t-sm)')}>
          {classTitle(item)}
          {item.status === 'cancelled' ? (
            <span className="badge badge--filed ml-[var(--s3)]"><i aria-hidden="true">✕</i>Cancelled</span>
          ) : null}
        </p>
        <p className="t-muted">
          {/* The calendar page over the class prints its date (new look). */}
          {newLook && gymDayIso(item.start_at) ? formatGymTimeOfDay(item.start_at) : formatGymStamp(item.start_at)} - {formatGymTimeOfDay(item.end_at)} | {item.location}
        </p>
        {item.plan_name ? <p className="t-muted">Plan: {item.plan_name}</p> : null}
        <p className="t-data">
          Seats: {item.registered_count ?? 0}/{item.capacity}
          {/* staffName() already reads as the coach ("Coach <name>", "Your coach" or
              "coach name not available"): no second "Coach:" (lane U1, SC2-5; dry-run line 34). */}
          {/* A coach is not told who coaches their own class (UI walk U-10). */}
          {item.coach_account_id && !(role === 'coach' && item.coach_account_id === viewerAccountId)
            ? ` | ${staffName(item.coach_account_id)}`
            : ''}
          {item.covering_coach_account_id ? ` | Cover: ${staffName(item.covering_coach_account_id)}` : ''}
        </p>
        {newLook ? renderClassTags(item) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {opensClassScreen(item) ? (
          <Link href={classScreenHref(item.class_id)} className="btn">
            Open class screen
            <span className="sr-only">: {classTitle(item)}</span>
          </Link>
        ) : null}
        {canRegisterFor(item) ? (
          <button
            type="button"
            onClick={() => {
              chooseClass(item.class_id);
              if (!targetAthlete) {
                showError('Select an athlete first before registering.');
                return;
              }
              void runAction(
                { action: 'register_class', class_id: item.class_id, athlete_id: targetAthlete },
                'Class registration submitted.',
              );
            }}
            disabled={actionInFlight}
            className="btn disabled:opacity-60 disabled:grayscale"
          >
            {registerTargetName ? `Register ${registerTargetName}` : 'Register'}
          </button>
        ) : null}
        {roleCanManageClasses(role) && classIsUpcoming(item) && !item.coaching_request_id ? (
          <button
            type="button"
            onClick={() => void runAction({ action: 'cover_class', class_id: item.class_id }, 'Coach cover assignment updated.')}
            disabled={actionInFlight}
            className="btn btn--ghost disabled:opacity-60"
          >
            Cover Class
          </button>
        ) : null}
        {showCancel(item) ? (
          <button
            type="button"
            onClick={() => {
              if (confirmCancelClassId !== item.class_id) {
                setConfirmCancelClassId(item.class_id);
                return;
              }
              setConfirmCancelClassId('');
              void runAction({ action: 'cancel_class', class_id: item.class_id }, 'Class cancelled.');
            }}
            disabled={actionInFlight}
            className="btn btn--ghost disabled:opacity-60"
          >
            {confirmCancelClassId === item.class_id ? 'Press again to cancel' : 'Cancel Class'}
          </button>
        ) : null}
        {showEdit(item) && classEdit?.classId !== item.class_id ? (
          <button
            type="button"
            onClick={() => {
              // 37-F2: a half-typed edit of another class is kept, not dropped without a word.
              if (classEdit && classEditTyped(classEdit)) {
                setActionMessage('');
                showError('Save or close the class you are editing first.');
                return;
              }
              showError('');
              setActionMessage('');
              setClassEditUnsure(null);
              setClassEdit(classEditFormFor(item.class_id, Boolean(item.coaching_request_id), {
                title: item.title,
                start_at: item.start_at,
                end_at: item.end_at,
                location: item.location,
                capacity: item.capacity,
                coach_account_id: item.coach_account_id ?? '',
              }));
            }}
            disabled={actionInFlight}
            className="btn btn--ghost disabled:opacity-60"
          >
            Edit class
            <span className="sr-only">: {classTitle(item)}</span>
          </button>
        ) : null}
        {showRestore(item) ? (
          <button
            type="button"
            onClick={() => {
              if (confirmRestoreClassId !== item.class_id) {
                setConfirmRestoreClassId(item.class_id);
                return;
              }
              setConfirmRestoreClassId('');
              void runAction({ action: 'restore_class', class_id: item.class_id }, 'Class restored.');
            }}
            disabled={actionInFlight}
            className="btn btn--ghost disabled:opacity-60"
          >
            {confirmRestoreClassId === item.class_id ? 'Press again to restore' : 'Restore class'}
          </button>
        ) : null}
      </div>
      {classEdit?.classId === item.class_id ? renderClassEditForm(classEdit) : null}
      {showRestore(item) && confirmRestoreClassId === item.class_id ? (
        // PROPOSED copy (lane LRC), the cancel's confirm read backwards.
        <p className="t-body w-full" role="status">
          {`Restore ${classTitle(item, { withTime: false })}, ${formatGymStamp(item.start_at)}? It will no longer be cancelled, and its attendance marks will count again in attendance reports, on families' screens, in the roster export and on the TV.`}
        </p>
      ) : null}
      {showCancel(item) && confirmCancelClassId === item.class_id ? (
        // The confirm step names the class (lane LC). PROPOSED copy. It names
        // where the marks stop counting: the per-day view behind the coach's
        // day and training days still counts them until a view migration.
        <p className="t-body w-full" role="status">
          {`Cancel ${classTitle(item, { withTime: false })}, ${formatGymStamp(item.start_at)}? Its attendance marks will stop counting in attendance reports, on families' screens, in the roster export and on the TV. They are kept, not deleted.`}
        </p>
      ) : null}
    </div>
  );

  const shownCheckInRestriction = checkInRestriction
    && checkInRestriction.athleteId === (role === 'athlete' ? targetAthleteForAthleteRole : targetAthleteForOthers)
    ? checkInRestriction.note
    : null;

  const shownCheckInHold = checkInHold
    && checkInHold.athleteId === (role === 'athlete' ? targetAthleteForAthleteRole : targetAthleteForOthers)
    ? checkInHold.hold
    : null;

  /** A card beside the class list: a slip of paper in the new look, a leather panel in the old. */
  const card = (spaced = true) => (newLook
    ? { className: s.slip, 'data-paper': true }
    : { className: `mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]${spaced ? ' space-y-[var(--s4)]' : ''}` });

  return (
    <RoleSessionGate allowedRoles={allowedRoles}>
      {/* data-surface="kiosk" -- Law 5, and the same one-attribute device
          app/athlete/layout.tsx uses. This is a CHECK-IN surface: an athlete
          taps "Check In" on it in gloves or wraps, and a parent taps it on a
          phone in a loud room. It reads as an athlete screen and behaves like
          one, but it lives outside /athlete/*, so the 55px floor stopped at
          its door and every one of its controls sat at the 44px desk number.
          The attribute is on the element the whole page already passes
          through, so it covers what is here now and whatever gets added next.

          The globals.css floor covers button / select / the named input types.
          It deliberately does not reach `a` or `textarea`, so those state
          min-h-[var(--tap)] at the call site, the way
          CoachRecognitionPad.tsx already does.

          The TYPE half of the same law now comes from the same attribute:
          design-system/foundation/ppbf-foundation.css floors every control
          inside this subtree at --t-md. Three review controls below carried
          `text-[length:var(--t-xs)]` -- 11.8px, on the surface Law 5 sets at
          19.1px. That utility is in `@layer utilities` and the floor is
          unlayered, so it stopped rendering the moment the floor landed; it is
          removed rather than left to tell a reader of this file a size the
          page does not use. The floor is the one place the figure is stated. */}
      {/* ge-scheduler -- GOLDEN ERA 005, THE SCHEDULE BOARD. One class, on the
          element the whole page already passes through, and the only markup
          change in that pass: the material identity itself lives in
          design-system/current/ppbf-golden-era.css, scoped to this class.
          Nothing about the control set, the roles, or the actions moves. */}
      <main
        data-surface="kiosk"
        className={newLook
          ? 'room room--floor min-h-screen px-[var(--s4)] py-[var(--s6)]'
          : 'ge-scheduler room room--floor min-h-screen bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s6)] text-[color:var(--bone-200)]'}
      >
        <div className={newLook ? s.board : 'mx-auto w-full max-w-7xl space-y-[var(--s5)]'}>
          <header className={newLook ? s.top : 'border-b-2 border-[color:var(--brass-700)] pb-[var(--s5)]'}>
            {newLook ? null : <p className="t-eyebrow">Schedule</p>}
            <h1 className={newLook ? undefined : 't-command mt-[var(--s3)]'} style={size('var(--t-xl)')}>
              Schedule
            </h1>
            <p className={newLook ? 't-body' : 't-body mt-[var(--s3)] max-w-[80ch]'}>
              Members register for classes and ask for individual coaching; coaches schedule and cover classes and take the register; parents review.
            </p>
            <div className={newLook ? 'flex flex-wrap items-center gap-[var(--s3)]' : 'mt-[var(--s4)] flex flex-wrap items-center gap-[var(--s3)]'}>
              {/* Role is identity, not a safety claim, so it wears a patina brass
                  rim rather than any rung of the status ladder (Laws 1 and 2).
                  The words stand on solid dark leather: no ink reads at 4.5:1
                  across the patina gradient (UI walk 2026-12-23, U-20). */}
              <span className="inline-flex min-h-[var(--s6)] items-center rounded-[var(--r-sm)] border-2 border-[color:var(--patina-300)] bg-[var(--hide-950)] px-[var(--s4)] font-mono text-[length:var(--t-md)] uppercase tracking-[0.14em] text-[color:var(--bone-100)]">
                Role: {role ? roleWords(role) : 'loading'}
              </span>
              {roleCanOverrideAttendance(role) ? (
                <Link href="/admin/attendance" className="btn btn--ghost btn--tap">
                  Attendance Dashboard
                </Link>
              ) : null}
              <BackHome className="btn btn--ghost btn--tap" />
            </div>
          </header>

          {/* These two were Tailwind's stock red-700/green-700 with no glyph:
              off the status ladder entirely, and colour as the only channel,
              which Law 3 forbids. They are queue outcomes, so they get the
              badge component and the ladder's own rungs.

              The failure rung is --restricted, not --locked. --locked means
              MEDICALLY_NOT_ALLOWED, and a scheduler request that did not go
              through is not a medical restriction on a child -- dressing it
              in the medical channel is exactly the confusion that meaning
              exists to prevent. (Red itself is not reserved,
              OD-2026-09-29-001.) Success keeps the cleared rung. */}
          {errorMessage ? (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Not done</p>
                <p className="alert-msg">{errorMessage}</p>
              {errorDetail ? (
                <>
                  <p className="t-body mt-[var(--s3)]">Why: {errorDetail.explanation}</p>
                  <p className="t-body mt-[var(--s3)]">
                    To lift it: {errorDetail.liftCondition || 'not written down — ask whoever placed the hold.'}
                  </p>
                </>
              ) : null}
              </div>
            </div>
          ) : null}
          {actionMessage ? (
            <div className="alert alert--success" role="status">
              <span className="alert-icon" aria-hidden="true">✓</span>
              <div className="alert-body">
                <p className="alert-title">Done</p>
                <p className="alert-msg">{actionMessage}</p>
              </div>
            </div>
          ) : null}

          {/* ONE CHILD PICKER FOR A PARENT (AS9-4; FAM-10, FAM-11): at the top,
              opening on the child chosen last on a family page. Register, the
              coaching request and "<name> is here" all act for this child; the
              two selects that sat inside those cards are gone. With one child
              there is nothing to choose and it draws nothing. The list is the
              parent's own children (/api/pilot/athletes/list), and the server
              checks the link again on every action. */}
          {!loading && role === 'parent' ? (
            <FamilyChildPicker
              linked={athletes}
              activeId={selectedAthleteId || null}
              onChoose={(id) => {
                setSelectedAthleteId(id);
                setCheckInHold(null);
                setCheckInRestriction(null);
              }}
              className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]"
            />
          ) : null}

          {loading ? (
            <div className="mat-leather rounded-[var(--r-md)] p-[var(--s5)]">
              <p className="t-muted">Loading scheduler…</p>
            </div>
          ) : (
            <>
              <section className={newLook ? s.wall : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}>
                <h2 ref={classHeadingRef} tabIndex={-1} className="t-command" style={size('var(--t-lg)')}>Class Schedule</h2>
                {schedulerFailed ? (
                  <div className="mt-[var(--s3)] space-y-[var(--s3)]">
                    <p className="t-muted">The schedule could not be loaded just now.</p>
                    <button type="button" onClick={() => void loadSchedulerState()} className="btn btn--ghost">
                      Check again
                    </button>
                  </div>
                ) : classes.length === 0 ? (
                  // PROPOSED copy while a re-read is in flight (F-167).
                  <p className="t-muted mt-[var(--s3)]" role={refreshing ? 'status' : undefined}>
                    {refreshing ? 'Updating the list…' : readFromWords ? `No classes from ${readFromWords} on.` : 'No classes scheduled yet.'}
                  </p>
                ) : (
                  <>
                    {upcomingClasses.length === 0 ? (
                      <p className="t-muted mt-[var(--s3)]" role={refreshing ? 'status' : undefined}>
                        {refreshing ? 'Updating the list…' : 'No upcoming classes.'}
                      </p>
                    ) : (
                      newLook ? <CalendarPages items={upcomingClasses} draw={renderClassRow} /> : <div className="mt-3 space-y-2">{upcomingClasses.map(renderClassRow)}</div>
                    )}
                    {pastOrCancelledClasses.length > 0 ? (
                      <>
                        <h3 ref={pastHeadingRef} tabIndex={-1} className="t-label mt-[var(--s5)]">Past and cancelled</h3>
                        {newLook ? <CalendarPages past items={pastOrCancelledClasses} draw={renderClassRow} /> : <div className="mt-3 space-y-2">{pastOrCancelledClasses.map(renderClassRow)}</div>}
                      </>
                    ) : null}
                  </>
                )}
                {!schedulerFailed ? olderClassesOffer('Showing classes', true, 'classes') : null}
              </section>

              <section className={newLook ? s.slips : 'grid gap-4 lg:grid-cols-2'}>
                {roleCanManageClasses(role) ? (
                  <article {...card()}>
                    <h3 ref={newClassHeadingRef} tabIndex={-1} className="t-command" style={size('var(--t-md)')}>Schedule New Class</h3>
                    {/* One status line whose words change, so the read's end is announced too
                        (reviewer L on #2240); the button sits outside it. */}
                    {planAsked === null ? null : (
                      <div className="flex flex-wrap items-center gap-[var(--s3)]">
                        <p className="t-body" role="status">
                          {planRead === undefined
                            ? 'Reading the session plan…'
                            : planRead === null
                              ? 'The session plan could not be read, so this class will be scheduled without one.'
                              : `Session plan: ${planRead.name}`}
                        </p>
                        {planRead ? (
                          <button
                            type="button"
                            onClick={() => {
                              dropPlan();
                              setFocusNewClass((count) => count + 1);
                            }}
                            disabled={actionInFlight}
                            className="btn btn--ghost disabled:opacity-60"
                          >
                            Schedule without a plan
                          </button>
                        ) : null}
                      </div>
                    )}
                    <div>
                      <label htmlFor="new-class-title" className="t-label">
                        Class title
                      </label>
                      <input
                        id="new-class-title"
                        value={newClassTitle}
                        onChange={(e) => setNewClassTitle(e.target.value)}
                        placeholder="Class title"
                        className="input"
                      />
                    </div>
                    <div className="grid gap-2 md:grid-cols-2">
                      <div>
                        <label htmlFor="new-class-start-at" className="t-label">
                          Class starts
                        </label>
                        <input
                          id="new-class-start-at"
                          type="datetime-local"
                          value={newClassStartAt}
                          onChange={(e) => setNewClassStartAt(e.target.value)}
                          className="input"
                        />
                      </div>
                      <div>
                        <label htmlFor="new-class-end-at" className="t-label">
                          Class ends
                        </label>
                        <input
                          id="new-class-end-at"
                          type="datetime-local"
                          value={newClassEndAt}
                          onChange={(e) => setNewClassEndAt(e.target.value)}
                          className="input"
                        />
                      </div>
                    </div>
                    <div className="grid gap-2 md:grid-cols-2">
                      <div>
                        <label htmlFor="new-class-location" className="t-label">
                          Location
                        </label>
                        <input
                          id="new-class-location"
                          value={newClassLocation}
                          onChange={(e) => setNewClassLocation(e.target.value)}
                          placeholder="Location"
                          className="input"
                        />
                      </div>
                      <div>
                        <label htmlFor="new-class-places" className="t-label">
                          Places in the class
                        </label>
                        <input
                          id="new-class-places"
                          type="number"
                          min={1}
                          max={200}
                          placeholder="Places"
                          value={newClassCapacity}
                          onChange={(e) => setNewClassCapacity(e.target.value)}
                          className="input"
                        />
                      </div>
                    </div>
                    {roleCanResolveCoachingRequests(role) ? (
                      <div>
                        <label htmlFor="new-class-coach" className="t-label">
                          Class coach
                        </label>
                        {/* Picked by name from the gym's active coaches, the
                            same list the coaching-request picker reads; never
                            typed as an id. */}
                        <select
                          id="new-class-coach"
                          value={newClassCoachId}
                          onChange={(e) => setNewClassCoachId(e.target.value)}
                          disabled={coachesState !== 'loaded' || coachOptions.length === 0}
                          className="select"
                        >
                          <option value="">
                            {coachesState === 'loading'
                              ? 'Loading coaches…'
                              : coachesState === 'unavailable'
                                ? 'The coach list could not be loaded'
                                : coachOptions.length === 0
                                  ? 'No active coaches in this gym'
                                  : 'Select the coach who runs it'}
                          </option>
                          {coachOptions.map((option) => (
                            <option key={option.account_id} value={option.account_id}>{option.label}</option>
                          ))}
                        </select>
                      </div>
                    ) : null}
                    <div className="space-y-[var(--s2)]">
                      <label className="t-body flex items-center gap-[var(--s2)]">
                        <input
                          type="checkbox"
                          checked={newClassRepeat}
                          onChange={(e) => setNewClassRepeat(e.target.checked)}
                        />
                        Repeat weekly
                      </label>
                      {newClassRepeat ? (
                        <>
                          <div className="grid gap-2 md:grid-cols-2">
                            <select
                              aria-label="Repeat for"
                              value={newClassRepeatMode}
                              onChange={(e) => setNewClassRepeatMode(e.target.value === 'until' ? 'until' : 'weeks')}
                              className="select"
                            >
                              <option value="weeks">For a number of weeks</option>
                              <option value="until">Until a date</option>
                            </select>
                            {newClassRepeatMode === 'weeks' ? (
                              <input
                                type="number"
                                min={1}
                                max={REPEAT_WEEKS_MAX}
                                aria-label="Number of weeks"
                                value={newClassRepeatWeeks}
                                onChange={(e) => setNewClassRepeatWeeks(e.target.value)}
                                className="input"
                              />
                            ) : (
                              <input
                                type="date"
                                aria-label="Last class on or before"
                                value={newClassRepeatUntil}
                                onChange={(e) => setNewClassRepeatUntil(e.target.value)}
                                className="input"
                              />
                            )}
                          </div>
                          <p className="t-muted">{repeatPreview(newClassStartAt, newClassEndAt, newClassRepeatRule)}</p>
                        </>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        // Kept for the tab until the server answers (lane LW): a reload
                        // before the next press still sends the same key.
                        rememberPendingClassKey(createClassKey);
                        void runAction(
                          {
                            action: 'create_class',
                            title: newClassTitle,
                            start_at: newClassStartAt,
                            end_at: newClassEndAt,
                            location: newClassLocation,
                            capacity: newClassCapacity.trim() === '' ? null : Number(newClassCapacity),
                            ...(roleCanResolveCoachingRequests(role) ? { coach_account_id: newClassCoachId } : {}),
                            request_key: createClassKey,
                            // Sent once; the route puts it on every class of a repeat
                            // (app/api/pilot/scheduler/route.ts:881-882).
                            ...(planRead ? { script_id: planRead.scriptId } : {}),
                            ...(newClassRepeat
                              ? 'weeks' in newClassRepeatRule
                                ? { repeat_weeks: newClassRepeatRule.weeks }
                                : { repeat_until: newClassRepeatRule.until }
                              : {}),
                          },
                          classesScheduledWords(1, planRead ? planRead.name : null),
                          () => {
                            setNewClassTitle('');
                            setNewClassStartAt('');
                            setNewClassEndAt('');
                            setNewClassLocation('');
                            setNewClassCapacity('16');
                            setNewClassRepeat(false);
                            setNewClassRepeatMode('weeks');
                            setNewClassRepeatWeeks(String(REPEAT_WEEKS_DEFAULT));
                            setNewClassRepeatUntil('');
                            dropPlan();
                          },
                          () => {
                            forgetPendingClassKey();
                            setCreateClassKey(newRequestKey());
                          },
                        );
                      }}
                      // Held while ?plan= is being read: a press then would schedule the class
                      // without the plan the screen says it is reading.
                      disabled={actionInFlight || (roleCanResolveCoachingRequests(role) && !newClassCoachId)
                        || (planAsked !== null && planRead === undefined)}
                      className="btn disabled:opacity-60 disabled:grayscale"
                    >
                      Schedule Class
                    </button>
                  </article>
                ) : null}

                <article {...card()}>
                  <h3 className="t-command" style={size('var(--t-md)')}>Request Individual Coaching</h3>

                  {/* A parent's child is the one picked at the top (AS9-4). */}
                  {role === 'parent' && familyChildInSentence ? (
                    <p className="t-body">For {familyChildInSentence}</p>
                  ) : null}
                  {roleCanManageClasses(role) && athletes.length > 0 ? (
                    <select
                      value={selectedAthleteId}
                      onChange={(e) => setSelectedAthleteId(e.target.value)}
                      className="select"
                    >
                      {athletes.map((item) => (
                        <option key={item.athlete_id} value={item.athlete_id}>
                          {item.full_name || item.athlete_id}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  <div>
                    <label htmlFor="coaching-preferred-at" className="t-label">
                      Preferred coaching time
                    </label>
                    <input
                      id="coaching-preferred-at"
                      type="datetime-local"
                      value={coachingPreferredAt}
                      onChange={(e) => setCoachingPreferredAt(e.target.value)}
                      className="input"
                    />
                  </div>
                  <textarea
                    value={coachingGoals}
                    onChange={(e) => setCoachingGoals(e.target.value)}
                    placeholder="Goals and focus areas"
                    className="textarea min-h-[var(--tap)] h-[89px]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const targetAthlete = role === 'athlete' ? targetAthleteForAthleteRole : targetAthleteForOthers;
                      if (!targetAthlete) {
                        showError('Select an athlete first.');
                        return;
                      }
                      void runAction(
                        {
                          action: 'request_coaching',
                          athlete_id: targetAthlete,
                          preferred_at: coachingPreferredAt,
                          goals: coachingGoals,
                        },
                        'Coaching request submitted.',
                        () => {
                          // Cleared only if the draft on hand is still the one sent.
                          setCoachingDraft((draft) => (draft.athleteId === targetAthlete
                            ? { athleteId: targetAthlete, preferredAt: '', goals: '' }
                            : draft));
                        },
                      );
                    }}
                    disabled={actionInFlight}
                    className="btn disabled:opacity-60 disabled:grayscale"
                  >
                    Submit Request
                  </button>
                </article>
              </section>

              <section className={newLook ? s.slips : 'grid gap-4 lg:grid-cols-2'}>
                <article data-kept="" {...card()}>
                  {/* ONE REGISTER WORD FOR COACHES (CF-09; Overwatch Q1 = A on #2043):
                      "Who is here", the class screen's word for the same register.
                      A family's heading and "I'm here" are unchanged here. */}
                  <h3 className="t-command" style={size('var(--t-md)')}>
                    {isFamily ? 'Attendance Check-In' : 'Who is here'}
                  </h3>
                  {noClassToday ? (
                    <p className="t-body">There is no class today to check in to.</p>
                  ) : null}
                  {noClassToday ? null : (
                  <select
                    aria-label="Class"
                    value={pickerHasSelection ? selectedClassId : ''}
                    onChange={(e) => {
                      chooseClass(e.target.value);
                      setCheckInHold(null);
                      setCheckInRestriction(null);
                    }}
                    className="input"
                  >
                    {pickerHasSelection ? null : (
                      <option value="">{pickerClasses.length > 0 ? 'Choose a class' : readFromWords ? `No class to mark from ${readFromWords} on` : 'No class to mark'}</option>
                    )}
                    {/* A cancelled class is not offered (#1596): nobody marks a
                        register for it, and the route refuses it. */}
                    {pickerClasses.map((item) => (
                      <option key={item.class_id} value={item.class_id}>
                        {classTitle(item)} ({formatGymDateNumeric(item.start_at)})
                      </option>
                    ))}
                  </select>
                  )}
                  {/* The other register (CF-09): the class screen marks this same class.
                      Beside the class picker, for a class of today's only (staff only). */}
                  {selectedClass && opensClassScreen(selectedClass) ? (
                    <Link href={classScreenHref(selectedClass.class_id)} className="btn btn--ghost">
                      Open class screen
                      <span className="sr-only">: {classTitle(selectedClass)}</span>
                    </Link>
                  ) : null}

                  {/* The class register (OD-2026-10-07-008 ruling 4): the coach,
                      cover or scheduler marks everyone registered to the
                      selected class, and may mark any other athlete of the gym
                      present as a walk-in. The groups say which is which before
                      the tap, not after a refusal. A parent's list is their own
                      children and stays flat. */}
                  {roleCanOverrideAttendance(role) && athletes.length > 0 && markClassId ? (
                    <select
                      aria-label="Athlete to mark"
                      value={selectedAthleteId}
                      onChange={(e) => setSelectedAthleteId(e.target.value)}
                      className="select"
                    >
                      <optgroup label="Registered for this class">
                        {athletes.filter((item) => registeredForSelectedClass.has(item.athlete_id)).map((item) => (
                          <option key={item.athlete_id} value={item.athlete_id}>
                            {item.full_name || item.athlete_id}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Walk-in (marks present only)">
                        {athletes.filter((item) => !registeredForSelectedClass.has(item.athlete_id)).map((item) => (
                          <option key={item.athlete_id} value={item.athlete_id}>
                            {item.full_name || item.athlete_id}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  ) : null}

                  {!isFamily && markClassId ? (
                    <select
                      value={attendanceStatus}
                      onChange={(e) => setAttendanceStatus(e.target.value as 'present' | 'absent' | 'excused')}
                      aria-label="Mark as"
                      className="select"
                    >
                      <option value="present">Present</option>
                      <option value="absent">Absent</option>
                      <option value="excused">Excused</option>
                    </select>
                  ) : null}

                  {/* This was a bare textarea with a hand-rolled border and
                      no minimum height of any kind -- 80px of box on the one
                      control a coach writes in standing up. The same file
                      already uses .textarea correctly a few dozen lines above;
                      @layer base does not floor a textarea, so the tap height
                      is stated here. */}
                  {!isFamily && markClassId ? (
                    <textarea
                      value={attendanceNote}
                      onChange={(e) => setAttendanceNote(e.target.value)}
                      placeholder="Attendance notes"
                      className="textarea min-h-[var(--tap)] h-[89px]"
                    />
                  ) : null}
                  {!isFamily && markClassId && scheduleReadFailed ? (
                    <p className="t-muted" role="status">The schedule could not be read again, so this mark and note may be out of date.</p>
                  ) : null}

                  {/* Why there is no button for a parent's child on today's class
                      (AS9-4 review; PROPOSED words): the child chosen at the
                      top is not on it. The picker at the top changes child. */}
                  {familyChildName && selectedClass && !selectedClassCancelled && today
                    && gymDayIso(selectedClass.start_at) === today && !registeredForSelectedClass.has(targetAthlete) ? (
                    <p className="t-body">{familyChildName} is not registered for this class.</p>
                  ) : null}
                  {(!isFamily && markClassId) || familyCanCheckIn ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (!targetAthlete) {
                          showError('Select an athlete first.');
                          return;
                        }

                        // The note goes only when the coach changed it: a press that leaves it alone
                        // keeps the stored one, and a box cleared on purpose erases it (18A-F5).
                        const sentMark: AttendanceMarkSent = {
                          classId: selectedClassId,
                          athleteId: targetAthlete,
                          status: attendanceStatus,
                          note: attendanceNoteChanged ? attendanceNote : null,
                        };
                        void runAction(
                          isFamily
                            ? { action: 'attendance_checkin', class_id: selectedClassId, athlete_id: targetAthlete, status: 'present' }
                            : {
                              action: 'attendance_checkin',
                              class_id: selectedClassId,
                              athlete_id: targetAthlete,
                              status: sentMark.status,
                              ...(sentMark.note === null ? {} : { note: sentMark.note }),
                            },
                          // "override" is the stored method name for every staff mark,
                          // not something the coach did; a first normal mark read as one
                          // (live walkthrough 2026-10-19). PROPOSED copy.
                          // A parent marks a child, so the line names the child
                          // (Q7 = A; the words mirror "You are marked here. Your
                          // coach can see it.", AthleteImHere.tsx). An athlete's
                          // line on this page is unchanged.
                          familyChildName
                            ? `${familyChildName} is marked here. Their coach can see it.`
                            : isFamily ? 'Checked in. Your coach can see you are here.' : 'Attendance saved.',
                          // No clear after a save (OVERWATCH: B, WRONGREC-1 PR b): the
                          // form keeps showing the mark just stored, so a second
                          // press does not turn an Absent into Present. A switch of
                          // athlete or class still empties it (12B-F2, 12B-F5).
                          isFamily ? undefined : () => attendanceMarkSaved(sentMark),
                          undefined,
                          isFamily ? undefined : (movedOn) => attendanceMarkLost(sentMark, movedOn),
                        );
                      }}
                      disabled={actionInFlight}
                      className="btn disabled:opacity-60 disabled:grayscale"
                    >
                      {familyChildName ? `${familyChildName} is here` : isFamily ? "I'm here" : 'Save'}
                    </button>
                  ) : null}

                  {/* Beside the action it belongs to (OD-2026-10-06-024 ruling 1). */}
                  {shownCheckInHold && shownCheckInHold !== 'unreadable' ? (
                    <div className="rounded-[var(--r-md)] border-2 border-[color:var(--brass-700)] p-[var(--s4)]" role="status">
                      <p className="t-eyebrow">Active Training Hold</p>
                      <p className="t-body mt-[var(--s3)] font-semibold">
                        Training Hold on {HOLD_SCOPE_LABEL[shownCheckInHold.scope]} for this athlete
                        {shownCheckInHold.details_withheld ? '.' : ` (${HOLD_REASON_WORDS[shownCheckInHold.reason_category] ?? 'reason on file'}).`}
                        {' '}The check-in was NOT blocked.
                      </p>
                      {shownCheckInHold.details_withheld ? (
                        <p className="t-body mt-[var(--s3)]">
                          The reason and what lifts it are not shown to you here.
                        </p>
                      ) : (
                        <>
                          <p className="t-body mt-[var(--s3)]">{shownCheckInHold.athlete_explanation}</p>
                          <p className="t-body mt-[var(--s3)]">
                            To lift it: {shownCheckInHold.lift_condition_text || 'not written down — ask whoever placed the hold.'}
                          </p>
                        </>
                      )}
                    </div>
                  ) : null}
                  {shownCheckInHold === 'unreadable' ? (
                    <div className="rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s4)]" role="status">
                      <p className="t-eyebrow">Training hold: could not be read</p>
                      <p className="t-body mt-[var(--s3)] font-semibold">
                        The check-in was saved, but whether this athlete is under a training hold is UNKNOWN. Do not read this as &quot;no hold&quot;.
                      </p>
                    </div>
                  ) : null}
                  {/* A USA Boxing medical restriction in force (RESTRICT-1, 18B-F1): the
                      Restricted mark, never the medical-stop mark (OW25-38 A). Warn only. */}
                  {shownCheckInRestriction && shownCheckInRestriction.kind !== 'unreadable' ? (
                    <div className="rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s4)]" role="status" data-testid="check-in-restriction">
                      <p className="t-eyebrow flex flex-wrap items-center gap-[var(--s2)]"><RestrictedMark />USA Boxing medical restriction on file</p>
                      <p className="t-body mt-[var(--s3)] font-semibold">
                        {shownCheckInRestriction.kind === 'in_force'
                          ? checkInRestrictionWords(shownCheckInRestriction)
                          : 'The end date and release are not shown to you here. The check-in was NOT blocked.'}
                      </p>
                    </div>
                  ) : null}
                  {shownCheckInRestriction?.kind === 'unreadable' ? (
                    <div className="rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s4)]" role="status" data-testid="check-in-restriction-unread">
                      <p className="t-eyebrow">Medical restriction: could not be checked</p>
                      <p className="t-body mt-[var(--s3)] font-semibold">
                        The check-in was saved, but whether a USA Boxing medical restriction is in force is UNKNOWN. Do not read this as &quot;none&quot;.
                      </p>
                    </div>
                  ) : null}
                </article>

                {/* Hidden for an adult with nothing on record, but not on a limited list: their records
                    may be with the older classes (SCHEDWIN-1, App Overwatch on #2770). */}
                {viewerIsAdult && !schedulerFailed && !scheduleReadFailed && !readFromWords && registrations.length === 0 && attendance.length === 0 ? null : (
                <article {...card(false)}>
                  {/* Titled by what it lists for staff (CF-26; Overwatch Q2 = A on #2043):
                      a coach has nothing to review here. The family title is unchanged. */}
                  <h3 ref={recordsHeadingRef} tabIndex={-1} className="t-command" style={size('var(--t-md)')}>
                    {isFamily && !viewerIsAdult ? 'Parent Review and Records' : 'Registrations and attendance'}
                  </h3>
                  <div className="mt-3 space-y-2 max-h-[340px] overflow-y-auto">
                    {/* A failed read that kept these lists says so, and "none visible" is not claimed
                        from them (wave 5; OVERWATCH: GO on #2756, Q2 = A). PROPOSED copy. */}
                    {scheduleReadFailed && !schedulerFailed ? (
                      <p className="t-muted" role="status">The schedule could not be read again, so these records may be out of date.</p>
                    ) : null}
                    {schedulerFailed ? (
                      <p className="t-muted">Records could not be loaded just now.</p>
                    ) : scheduleReadFailed ? null : registrations.length === 0 && attendance.length === 0 ? (
                      <p className="t-muted">
                        {readFromWords
                          ? `No registration or attendance records from ${readFromWords} on.`
                          : 'No registration or attendance records visible for your role.'}
                      </p>
                    ) : null}

                    {registrations.map((item) => (
                      <div key={item.registration_id} className="input">
                        <p className="t-command" style={size('var(--t-sm)')}>
                          {registrationLine(
                            recordName(item.athlete_id),
                            classTitleById(item.class_id),
                            item.status,
                          )}
                        </p>
                        {/* The class's time as read now, so a moved class shows its new time on
                            every booking line, a family's own included (CLASSEDIT-1 PR b). */}
                        {classWhenById(item.class_id) ? (
                          <p className="text-[color:var(--bone-300)]">{classWhenById(item.class_id)}</p>
                        ) : null}
                        {item.parent_review_applies === false ? null : (
                          <p className="text-[color:var(--bone-300)]">Parent reviewed: {item.parent_reviewed ? 'Yes' : 'No'}</p>
                        )}
                        {/* The family cancels its own booking before the class
                            starts (SCHED-1, 22A-F1; Overwatch Q1 = A). The server
                            says which rows it may cancel; the start takes the
                            button off a page left open. A second press cancels. */}
                        {item.can_cancel
                          && (item.status === 'registered' || item.status === 'waitlisted')
                          && (() => {
                            const startsMs = Date.parse(classes.find((x) => x.class_id === item.class_id)?.start_at ?? '');
                            return Number.isFinite(startsMs) && startsMs > cancelClockMs;
                          })() ? (
                          <button
                            type="button"
                            onClick={() => {
                              if (confirmCancelRegistrationId !== item.registration_id) {
                                setConfirmCancelRegistrationId(item.registration_id);
                                return;
                              }
                              setConfirmCancelRegistrationId('');
                              void runAction(
                                { action: 'cancel_registration', registration_id: item.registration_id },
                                'Registration cancelled.',
                              );
                            }}
                            disabled={actionInFlight}
                            className="btn btn--ghost mt-2 disabled:opacity-60"
                          >
                            {confirmCancelRegistrationId === item.registration_id ? 'Press again to cancel' : 'Cancel registration'}
                          </button>
                        ) : null}
                        {/* Nothing to review on a booking that was cancelled (SCHED-1 review of PR a). */}
                        {item.parent_review_applies !== false && roleCanManageParents(role) && !item.parent_reviewed
                          && item.status !== 'cancelled' ? (
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(
                                { action: 'parent_review_registration', registration_id: item.registration_id },
                                'Parent review completed.',
                              )
                            }
                            disabled={actionInFlight}
                            className={newLook ? 'btn btn--ghost mt-2' : 'mt-1 min-h-[var(--tap)] border border-[color:var(--brass-700)] bg-[var(--rust-900)] px-2 font-bold uppercase tracking-[0.08em] disabled:opacity-50'}
                          >
                            Mark Parent Reviewed
                          </button>
                        ) : null}
                      </div>
                    ))}

                    {attendance.map((item) => (
                      <div key={item.attendance_id} className="input">
                        <p className="t-command" style={size('var(--t-sm)')}>
                          {`${recordName(item.athlete_id)} at ${classTitleById(item.class_id)}`}
                        </p>
                        <p className="text-[color:var(--bone-300)]">{ATTENDANCE_STATUS_WORDS[item.status] ?? item.status}{attendanceMethodWords(item.method) ? `, via ${attendanceMethodWords(item.method)}` : ''}</p>
                        <p className="text-[color:var(--bone-400)]">{formatGymStamp(item.checked_in_at)}</p>
                      </div>
                    ))}
                  </div>
                  {!schedulerFailed ? olderClassesOffer('Showing records', false, 'records') : null}
                </article>
                )}
              </section>

              <section {...card(false)}>
                <h3 className="t-command" style={size('var(--t-md)')}>Coaching Requests</h3>
                <div className="mt-3 space-y-2">
                  {schedulerFailed ? (
                    <p className="t-muted">Coaching requests could not be loaded just now.</p>
                  ) : coachingRequests.length === 0 ? <p className="t-muted">No coaching requests yet.</p> : null}
                  {coachingRequests.map((item) => (
                    <div key={item.request_id} className="input">
                      <p className="t-command" style={size('var(--t-sm)')}>{recordName(item.athlete_id)}</p>
                      <p className="text-[color:var(--bone-300)]">
                        {requestTimeLine(item)} | Status: {coachingRequestStatusText(item, cancelClockMs)}
                        {/* A family reads the name the server built; when it could not
                            be read, the line says so rather than naming nobody. */}
                        {item.status === 'approved' && isFamily
                          ? ` | ${item.assigned_coach_name || 'coach name not available'}`
                          : item.status === 'approved' && item.assigned_coach_account_id
                            ? ` | ${staffName(item.assigned_coach_account_id)}`
                            : ''}
                      </p>
                      <p className="text-[color:var(--bone-400)]">Goals: <span>{item.goals}</span></p>
                      {/* The family closes its own request (parent walk 2026-10-19
                          item 9); the server says which rows it may close. */}
                      {item.can_withdraw && item.status === 'pending' ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (confirmWithdrawRequestId !== item.request_id) {
                              setConfirmWithdrawRequestId(item.request_id);
                              return;
                            }
                            setConfirmWithdrawRequestId('');
                            void runAction(
                              { action: 'withdraw_coaching_request', request_id: item.request_id },
                              'Coaching request withdrawn.',
                            );
                          }}
                          disabled={actionInFlight}
                          className="btn btn--ghost mt-2 disabled:opacity-60"
                        >
                          {confirmWithdrawRequestId === item.request_id ? 'Press again to withdraw' : 'Withdraw request'}
                        </button>
                      ) : null}
                      {roleCanResolveCoachingRequests(role) && item.status === 'pending' ? (
                        <div className="mt-2 space-y-1">
                          <label htmlFor={`assign-coach-${item.request_id}`} className="t-label">
                            Coach to assign (any coach of the gym)
                          </label>
                          {/* Picked by name from the gym's active coaches, never
                              typed as an id (#1536). No free-text fallback: a
                              list that cannot be read says so. */}
                          <select
                            id={`assign-coach-${item.request_id}`}
                            value={assignCoachInputs[item.request_id] ?? ''}
                            onChange={(e) =>
                              setAssignCoachInputs((current) => ({ ...current, [item.request_id]: e.target.value }))
                            }
                            disabled={coachesState !== 'loaded' || coachOptions.length === 0}
                            className="select"
                          >
                            <option value="">
                              {coachesState === 'loading'
                                ? 'Loading coaches…'
                                : coachesState === 'unavailable'
                                  ? 'The coach list could not be loaded'
                                  : coachOptions.length === 0
                                    ? 'No active coaches in this gym'
                                    : 'Select a coach'}
                            </option>
                            {coachOptions.map((option) => (
                              <option key={option.account_id} value={option.account_id}>{option.label}</option>
                            ))}
                          </select>
                          {/* Approving books a private session at this time with
                              the assigned coach (SCHED-1 22B-F1). The location is
                              required and has no default, as on the class form. */}
                          <div className="grid gap-2 md:grid-cols-3">
                            <div>
                              <label htmlFor={`approve-start-${item.request_id}`} className="t-label">
                                Session starts
                              </label>
                              <input
                                id={`approve-start-${item.request_id}`}
                                type="datetime-local"
                                value={approveSessionInputs[item.request_id]?.startAt ?? gymDateTimeLocalValue(item.preferred_at)}
                                onChange={(e) =>
                                  setApproveSessionInputs((current) => ({
                                    ...current,
                                    [item.request_id]: { ...current[item.request_id], startAt: e.target.value },
                                  }))
                                }
                                className="input"
                              />
                            </div>
                            <div>
                              <label htmlFor={`approve-length-${item.request_id}`} className="t-label">
                                Length (minutes)
                              </label>
                              <input
                                id={`approve-length-${item.request_id}`}
                                type="number"
                                min={1}
                                max={PRIVATE_SESSION_MAX_MINUTES}
                                value={approveSessionInputs[item.request_id]?.lengthMinutes ?? String(PRIVATE_SESSION_DEFAULT_MINUTES)}
                                onChange={(e) =>
                                  setApproveSessionInputs((current) => ({
                                    ...current,
                                    [item.request_id]: { ...current[item.request_id], lengthMinutes: e.target.value },
                                  }))
                                }
                                className="input"
                              />
                            </div>
                            <div>
                              <label htmlFor={`approve-location-${item.request_id}`} className="t-label">
                                Location
                              </label>
                              <input
                                id={`approve-location-${item.request_id}`}
                                value={approveSessionInputs[item.request_id]?.location ?? ''}
                                onChange={(e) =>
                                  setApproveSessionInputs((current) => ({
                                    ...current,
                                    [item.request_id]: { ...current[item.request_id], location: e.target.value },
                                  }))
                                }
                                placeholder="Where the session is"
                                className="input"
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                const coachId = (assignCoachInputs[item.request_id] ?? '').trim();
                                if (!coachId) {
                                  showError('Choose the coach to assign first.');
                                  return;
                                }
                                const draft = approveSessionInputs[item.request_id] ?? {};
                                const startAt = (draft.startAt ?? gymDateTimeLocalValue(item.preferred_at)).trim();
                                const location = (draft.location ?? '').trim();
                                const lengthText = (draft.lengthMinutes ?? String(PRIVATE_SESSION_DEFAULT_MINUTES)).trim();
                                const lengthMinutes = Number(lengthText);
                                if (!startAt) {
                                  showError('Enter when the session starts first.');
                                  return;
                                }
                                if (!lengthText || !Number.isInteger(lengthMinutes) || lengthMinutes < 1 || lengthMinutes > PRIVATE_SESSION_MAX_MINUTES) {
                                  showError(`Enter the session length in whole minutes, up to ${PRIVATE_SESSION_MAX_MINUTES}.`);
                                  return;
                                }
                                if (!location) {
                                  showError('Enter where the session is first.');
                                  return;
                                }
                                void runAction(
                                  {
                                    action: 'review_coaching_request',
                                    request_id: item.request_id,
                                    decision: 'approve',
                                    assigned_coach_account_id: coachId,
                                    start_at: startAt,
                                    length_minutes: lengthMinutes,
                                    location,
                                  },
                                  'Coaching request approved. The session is on the schedule.',
                                );
                              }}
                              disabled={actionInFlight}
                              className="btn disabled:opacity-50"
                            >
                              Approve &amp; Assign
                            </button>
                            <ArmedButton
                              armKey={item.request_id}
                              armedLabel="Press again: decline"
                              busy={actionInFlight}
                              disabled={actionInFlight}
                              onConfirm={() =>
                                void runAction(
                                  {
                                    action: 'review_coaching_request',
                                    request_id: item.request_id,
                                    decision: 'decline',
                                  },
                                  'Coaching request declined.',
                                )
                              }
                              className="btn btn--ghost disabled:opacity-50"
                            >
                              Decline
                            </ArmedButton>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </main>
    </RoleSessionGate>
  );
}
