'use client';

import Link from 'next/link';
import React, { useState, useEffect, useRef } from 'react';
import AnnouncementBanner from './AnnouncementBanner';
import AthleteAchievements from './AthleteAchievements';
import IndependentSkills from './IndependentSkills';
import AthleteGoalsReadOnly from './AthleteGoalsReadOnly';
import ParentProgressSummary, { type SupportTasks } from './ParentProgressSummary';
import ParentAssignmentList from './ParentAssignmentList';
import ParentFamilyThreads, { useParentFamilyThreads } from './ParentFamilyThreads';
import ParentObservations from './ParentObservations';
import ParentRecoveryCard from './ParentRecoveryCard';
import Chalkboard from './Chalkboard';
import FightCard from './FightCard';
import OnTheFloorFamilyLine from './OnTheFloorFamilyLine';
import GymWallModule from './GymWallModule';
import ParentDigest from './ParentDigest';
import ProfilePortrait from './ProfilePortrait';
import { ParentSummaryPanel, HelpPanel, type ChildCount } from './RoleSummaryPanels';
import FamilyFridge, { GymSays } from './FamilyFridge';
import s from './FamilyFridge.module.css';
import FamilyChildPicker, { familyChildLabel } from './FamilyChildPicker';
import SentToYourAthlete from './SentToYourAthlete';
import { cardPhotoUrl, type FightCardPayload } from './profileClient';
import { cx } from './uiStyles';
import ParentFamilyGoals from './ParentFamilyGoals';
import ParentHomeExercises from './ParentHomeExercises';
import ParentResources from './ParentResources';
import { apiBase } from '@/lib/apiBase';
import { readChosenChild, rememberChosenChild } from '@/src/lib/chosenChild';
import { formatGymDateNumeric, formatGymDateTimeShort, formatGymDay, gymDayIso } from '@/src/lib/gymTime';
import { earnedMilestoneKeys } from '@/src/shared/achievementPaths';
import { useRoomLook } from './look/roomLook';
import { useTabParam } from './useTabParam';

type TabID = 'overview' | 'parent-floor' | 'home-assignments' | 'observations' | 'family-goals' | 'messages' | 'attendance' | 'progress' | 'resources' | 'shadow';

interface Child {
  id: string;
  name: string;

  /* Identity. A guardian is inside their own child's circle, so a released
     portrait reaches them -- and only their own children's, because the server
     resolves the guardian link per athlete before it decides anything (see
     profileVisibility.ts). Another family's child is not in this list at all,
     and would render a plate even if they were. */
  photoPath: string | null;
  initials: string;
  photoAvailable: boolean;
}

/* The task on a message: present when a coach gave the message a due date
   (pilot.parent_task_state), null when they did not. The route sends null
   rather than omitting the key, so "no task" and "not loaded" stay apart. */
interface ParentMessageTask {
  due_date: string | null;
  completed_at: string | null;
}

/* A guardian's own reply to a parent message (#1542, FC-03). Only this
   guardian's: GET /api/pilot/parent/message-replies never returns a
   co-guardian's. */
interface FamilyReply {
  reply_id: string;
  note_id: string;
  reply_text: string;
  created_at: string;
}

interface ParentMessage {
  note_id: string;
  athlete_id: string;
  athlete_name: string | null;
  sender_role: string;
  // Who sent it by name ("Coach Rivera", an admin's name, or "Gym office"),
  // from GET /api/pilot/parent/messages (F-120). Absent from an older server.
  sender_name?: string | null;
  note_text: string;
  created_at: string;
  task: ParentMessageTask | null;
}

/** "Coach Rivera" when the server names the sender; the role word otherwise (F-120). */
function senderLabel(message: Pick<ParentMessage, 'sender_name' | 'sender_role'>): string {
  const name = message.sender_name?.trim();
  // "Your coach" is the server's floor for a coach it cannot name
  // (deriveCoachDisplayName); "From Your coach" misreads, so the role word stands.
  if (name && name !== 'Your coach') return name;
  return message.sender_role === 'coach' ? 'Coach' : 'Admin';
}

/* A due date is a bare calendar date ('2026-10-20', Postgres date::text).
   formatGymDay keeps a bare date on the calendar day it names (it does not
   shift it into the gym's zone, which would print the day before). Anything
   it cannot read is shown as typed. */
function formatDueDate(value: string): string {
  return formatGymDay(value) ?? value;
}

/* One child's membership, scholarship and community-support standing, as
   /api/pilot/parent/support-status sends it (PH-13). */
interface SupportStatus {
  memberships: Array<{ program_name: string; status: 'active' | 'lapsed' | 'ended'; started_on: string; ended_on: string | null }>;
  scholarship: 'yes' | 'none_recorded';
  supports: Array<{ support_kind: string; provided_on: string }>;
}

/** The payload, or null when it is not the shape the route sends. */
function readSupportStatus(payload: unknown): SupportStatus | null {
  const value = payload as Partial<SupportStatus> | null;
  if (!value || !Array.isArray(value.memberships) || !Array.isArray(value.supports)) return null;
  if (value.scholarship !== 'yes' && value.scholarship !== 'none_recorded') return null;
  const memberships = value.memberships.filter((row) =>
    typeof row?.program_name === 'string' && typeof row.started_on === 'string'
    && (row.status === 'active' || row.status === 'lapsed' || row.status === 'ended'));
  const supports = value.supports.filter((row) =>
    typeof row?.support_kind === 'string' && typeof row.provided_on === 'string');
  if (memberships.length !== value.memberships.length || supports.length !== value.supports.length) return null;
  return { memberships, scholarship: value.scholarship, supports };
}

/** "Youth Boxing: Active since October 1, 2026", from one membership row.
    Every row carries its start date (copy PROPOSED). */
function membershipLine(row: SupportStatus['memberships'][number]): string {
  const started = formatDueDate(row.started_on);
  if (row.status === 'active') return `${row.program_name}: Active since ${started}`;
  if (row.status === 'lapsed') return `${row.program_name}: Lapsed (started ${started})`;
  return row.ended_on
    ? `${row.program_name}: Ended ${formatDueDate(row.ended_on)} (started ${started})`
    : `${row.program_name}: Ended (started ${started})`;
}

/** A task is open until the family ticks it. */
function isOpenTask(message: ParentMessage): boolean {
  return message.task !== null && message.task.completed_at === null;
}

/* ONE COUNT PER CHILD, NAMED (scrub FAM-12; AS-9 Q4 = A, Overwatch
   2026-11-20: "each child's first name beside its own count. Only the
   parent's own children are shown"). The Parent Floor tasks and New messages
   tiles count every child's messages, while the other tiles are the selected
   child's, so a bare total did not say whose it was. Every linked child is
   listed, a zero included, so no child's count is hidden. A child whose name
   is not on file reads "Your child"; two children with the same first name
   keep their full names. A message for a child the roster did not return
   (not expected: both reads are the guardian's own children) is still
   counted, under the name the message carries. */

function firstName(name: string | null | undefined): string | null {
  const trimmed = (name ?? '').trim();
  if (!trimmed || trimmed === 'Unknown') return null;
  return trimmed.split(/\s+/)[0];
}

/* Each child's label on the parent tiles, in tile order: first name; full
   name when two share a first name; "Your child" with no name on file. One
   rule for the all-children tiles and the selected child's (FAM-12). */
function childLabels(
  childList: ReadonlyArray<{ id: string; name: string }>,
  allMessages: ReadonlyArray<ParentMessage>,
): Array<{ id: string; label: string }> {
  // One list of people for both tiles: the roster's children, each once, then
  // any child only a message names (every message, counted or not, so the two
  // tiles never list different children).
  const people: Array<{ id: string; full: string | null; first: string | null }> = [];
  const known = new Set<string>();
  for (const child of childList) {
    if (known.has(child.id)) continue;
    known.add(child.id);
    people.push({
      id: child.id,
      full: child.name && child.name !== 'Unknown' ? child.name.trim() : null,
      first: firstName(child.name),
    });
  }
  for (const message of allMessages) {
    if (known.has(message.athlete_id)) continue;
    known.add(message.athlete_id);
    people.push({ id: message.athlete_id, full: message.athlete_name?.trim() || null, first: firstName(message.athlete_name) });
  }
  const firstUses = new Map<string, number>();
  for (const person of people) {
    if (person.first) firstUses.set(person.first, (firstUses.get(person.first) ?? 0) + 1);
  }
  return people.map((person) => ({
    id: person.id,
    label: person.first
      ? (firstUses.get(person.first) ?? 0) > 1 ? person.full ?? person.first : person.first
      : 'Your child',
  }));
}

function countsByChild(
  childList: ReadonlyArray<{ id: string; name: string }>,
  allMessages: ReadonlyArray<ParentMessage>,
  counted: (message: ParentMessage) => boolean,
  // Counted elsewhere, per child: the gym's unseen replies to the guardian's own messages (W4 item 4).
  extra: ReadonlyMap<string, number> = new Map(),
): ChildCount[] {
  const counts = new Map<string, number>(extra);
  for (const message of allMessages) {
    if (counted(message)) counts.set(message.athlete_id, (counts.get(message.athlete_id) ?? 0) + 1);
  }
  return childLabels(childList, allMessages).map(({ id, label }) => ({ label, count: counts.get(id) ?? 0 }));
}

/* PAST DUE (parent walk 2026-10-19 item 5; Jason 2026-10-19, Q2 "A: "Past
   due" badge (Rec.)"): still open, and its due date is a calendar day before
   the gym's today (America/New_York, gymDayIso). Due today is not late. No
   clock reading yet (0) judges nothing late rather than guessing. */
function isPastDue(message: ParentMessage, nowMs: number): boolean {
  if (!isOpenTask(message) || nowMs <= 0) return false;
  const due = message.task?.due_date;
  const today = gymDayIso(nowMs);
  return isCalendarDay(due) && Boolean(today) && due < (today as string);
}

/* Needs attention, not a safety state: the restricted rung with its glyph
   (Law 3; docs/visual-inventory/03-glyphs-and-photos.md, "needs attention"). */
function PastDueBadge() {
  return (
    <span className="badge badge--restricted"><i aria-hidden="true">▲</i><span>Past due</span></span>
  );
}

/* THE GYM'S WEEK, Monday to Sunday on the gym's calendar (America/New_York,
   gymDayIso), as the two bare dates that bound it. A due date is a bare
   calendar date too ('2026-10-20'), so membership is a string comparison
   between like things. The arithmetic runs on UTC midnight of the gym's
   today, which has no daylight-saving edge to fall off. */
/** A due date the week can be judged by: the bare 'YYYY-MM-DD' the route
 *  sends. Anything else is shown as typed and judged by nobody. */
function isCalendarDay(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function gymWeekBounds(nowMs: number): { start: string; end: string } | null {
  const today = gymDayIso(nowMs);
  if (!today) return null;
  const midnight = Date.parse(`${today}T00:00:00Z`);
  const sinceMonday = (new Date(midnight).getUTCDay() + 6) % 7;
  const day = 24 * 60 * 60 * 1000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { start: iso(midnight - sinceMonday * day), end: iso(midnight + (6 - sinceMonday) * day) };
}

/** A time as a sort key: unparseable sorts last. */
const orderingMs = (ms: number): number => (Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms);

interface AttendanceEntry {
  id: string;
  childId: string;
  /** When the class was held. When the class is no longer on the schedule only
   *  the time the mark was written is known; `dateIsClass` is then false and
   *  the screen says "Marked ...", so a mark time is never read as a class
   *  date (parent walk 2026-10-19 item 2). */
  date: string;
  /** True when `date` is the class's own start. */
  dateIsClass: boolean;
  session: string;
  status: 'Present' | 'Excused' | 'Absent';
}

/* `focus` is gone. The scheduler has no such field -- pilot.scheduler_classes
   carries title, start/end, location, capacity and status, and nothing that
   says what a session is working on. It was renderable only while this list
   was hardcoded. `location` and `standing` replace it because both are real
   columns a guardian can act on: where to drop their kid off, and whether the
   kid actually has a place or is on the waitlist. */
interface UpcomingSession {
  id: string;
  startMs: number;
  date: string;
  title: string;
  location: string;
  standing: 'Registered' | 'Waitlisted';
}

/* The three scheduler shapes this hub reads, narrowed to the fields it
   renders. Deliberately not the full SchedulerClass/Registration/Attendance
   interfaces from schedulerDb: a client type listing columns the client never
   shows invites the next person to show them. */
interface SchedulerFeedClass {
  class_id: string;
  title: string;
  start_at: string;
  location: string;
  status: 'open' | 'full' | 'cancelled';
}

interface SchedulerFeedRegistration {
  registration_id: string;
  class_id: string;
  athlete_id: string;
  status: 'registered' | 'waitlisted' | 'cancelled';
}

interface SchedulerFeedAttendance {
  attendance_id: string;
  class_id: string;
  athlete_id: string;
  status: 'present' | 'absent' | 'excused';
  checked_in_at: string;
}

/* OW25-47 A (Jason: "A: Count restrictions and missing waivers, name the
   child (Recommended)"; lane SH, PR SH-3). One entry per child the parent
   safety route returned -- that route answers only for this account's own
   linked children (guardianAthleteIds). The Safety & Consent line names only
   what the ruling names: the child, counts of holds, gates and missing
   waivers, "a medical restriction in force", or "could not be checked". No
   restriction detail, date, release flag or waiver type reaches it; those
   stay on the Safety page. */
interface SafetyChild {
  name: string | null;
  activeHolds: number;
  flaggedGates: number;
  restrictionInForce: boolean;
  restrictionUnread: boolean;
  missingWaivers: number;
}

interface SafetySummary {
  children: SafetyChild[];
}

interface ParentSafetyItem {
  athlete_name?: string | null;
  hold?: unknown;
  gates?: Array<{ outcome: string }>;
  waivers?: Record<string, unknown> | null;
  medical_restriction?: unknown;
  medical_restriction_unread?: boolean;
}

export function safetyChildFromItem(item: ParentSafetyItem): SafetyChild {
  const name = typeof item.athlete_name === 'string' && item.athlete_name.trim() ? item.athlete_name.trim() : null;
  const restrictionUnread = item.medical_restriction_unread === true;
  return {
    name,
    activeHolds: item.hold ? 1 : 0,
    flaggedGates: (item.gates ?? []).filter((gate) => gate.outcome === 'flagged' || gate.outcome === 'blocked').length,
    // An unread restriction is "could not be checked", never "in force" and
    // never "none" (UXB-24).
    restrictionInForce: !restrictionUnread && item.medical_restriction != null,
    restrictionUnread,
    // Only 'missing' counts. Declined and withdrawn are a guardian's answer,
    // not a form left undone.
    missingWaivers: Object.values(item.waivers ?? {}).filter((status) => status === 'missing').length,
  };
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The child's sentence, or null when there is nothing to say about them. */
export function safetyChildSentence(child: SafetyChild): string | null {
  const parts: string[] = [];
  if (child.activeHolds > 0) parts.push(counted(child.activeHolds, 'active training hold', 'active training holds'));
  if (child.flaggedGates > 0) parts.push(counted(child.flaggedGates, 'gate awaiting clearance', 'gates awaiting clearance'));
  if (child.restrictionInForce) parts.push('a medical restriction in force');
  if (child.restrictionUnread) parts.push('medical restriction could not be checked');
  if (child.missingWaivers > 0) parts.push(counted(child.missingWaivers, 'waiver missing', 'waivers missing'));
  if (parts.length === 0) return null;
  return `${child.name ?? 'Your child'}: ${parts.join(', ')}.`;
}

/* This hub sits on the warm canvas ground (Law 6 — family-facing), so every
   tone below is mixed against paper, and every state pairs its colour with a
   glyph and an uppercase label via the .badge component (Law 3). */

/* AS9-3 (FAM-03; Q2 = A): the ten tabs sit in one row that scrolls sideways
   on a phone instead of wrapping to five or six rows, so a tab never shrinks
   or breaks its label. From xl (1280px) the row wraps instead (UI walk U-19):
   on a desk the last tabs sat off the right edge. The child picker is FamilyChildPicker's buttons, not
   this tab style, so a child no longer looks like a tab. */
/* Selected tab: a control in the "on" position is brass
   chassis, never a status colour (Laws 1 and 2). */
/* --t-sm, not --t-xs: a guardian reads these on a phone in the car park,
   and 11.8px uppercase mono was the smallest text on the page. Still a
   desk size (no kiosk attribute; OD-2026-10-08-011). */
const TAB_BASE =
  'inline-flex shrink-0 whitespace-nowrap min-h-[var(--tap)] items-center rounded-[var(--r-sm)] border-2 px-[var(--s4)] font-mono text-[length:var(--t-sm)] font-bold uppercase tracking-[0.1em] transition focus-visible:outline-none focus-visible:shadow-[var(--focus)]';
const TAB_ACTIVE = 'border-[color:var(--brass-700)] bg-[var(--brass-500)] text-[color:var(--hide-950)]';
const TAB_INACTIVE =
  'border-[color:rgba(0,0,0,.18)] bg-[var(--paper-2)] text-[color:var(--hide-800)] hover:border-[color:var(--brass-700)]';

/* The tab rail, in order. Also the tabs the address may open (`?tab=`; lane
   AS4-4D4E, AS-4 part 4e): every tab here is drawn for every parent. */
const PARENT_HUB_TABS: readonly { id: TabID; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'parent-floor', label: 'Parent Floor' },
  { id: 'home-assignments', label: 'Assignments' },
  { id: 'observations', label: 'Observations' },
  { id: 'family-goals', label: 'Family Goals' },
  { id: 'messages', label: 'Messages' },
  { id: 'attendance', label: 'Attendance' },
  { id: 'progress', label: 'Progress' },
  { id: 'resources', label: 'Resources' },
  { id: 'shadow', label: 'SHADOW Intel' },
];
const ADDRESSABLE_TABS: readonly TabID[] = PARENT_HUB_TABS.map((tab) => tab.id);

// WRONGREC-1: a send for the child the parent was on before that failed after
// they chose another child. OD-2026-10-01-003 item 3 (A), with "child" for
// "athlete" on this parent screen (OVERWATCH: GO on #2537).
const PREVIOUS_CHILD_SEND_FAILED =
  'Something you submitted for the child you were on before did not go through. Go back to them and check.';

export default function ParentHub() {
  // The new look hangs the same parts on a fridge door (FamilyFridge.tsx); the reads and actions below serve both.
  const fridge = useRoomLook('familyHome') === 'new';
  /* The open tab is kept in the address (`?tab=`), so "Back to Parent Hub"
     and the job bar's tab items open the tab, not Overview (app scrub FAM-06;
     lane AS4-4D4E). No value, or one the rail does not draw, opens Overview. */
  const [activeTab, setActiveTab] = useTabParam<TabID>(ADDRESSABLE_TABS, 'overview');
  // The tab row scrolls sideways below xl (AS9-3), so the open tab is
  // brought into view in the row when it changes. Not on first paint, so
  // opening the hub never moves the page.
  const tabButtonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const tabShownOnceRef = useRef(false);
  useEffect(() => {
    if (!tabShownOnceRef.current) {
      tabShownOnceRef.current = true;
      /* A tab opened from the address (lane AS4-4D4E) may sit off the side of
         the row on a phone. The row alone is scrolled to it, so opening the hub
         still never moves the page (review on #2130). */
      const button = tabButtonsRef.current.get(activeTab);
      const row = button?.parentElement;
      // Measured on screen, so it holds whatever the row's positioning parent is.
      if (activeTab !== 'overview' && button && row) {
        row.scrollLeft += button.getBoundingClientRect().left - row.getBoundingClientRect().left;
      }
      return;
    }
    /* The row alone is scrolled, never scrollIntoView: that can move the page
       too, when a wrapped row (xl) sits partly off screen (review on #2999). */
    const button = tabButtonsRef.current.get(activeTab);
    const row = button?.parentElement;
    if (!button || !row || row.scrollWidth <= row.clientWidth) return;
    const tab = button.getBoundingClientRect();
    const view = row.getBoundingClientRect();
    if (tab.left < view.left) row.scrollLeft += tab.left - view.left;
    else if (tab.right > view.right) row.scrollLeft += tab.right - view.right;
  }, [activeTab]);

  // Real API: Children (athletes accessible to parent)
  const [children, setChildren] = useState<Child[]>([]);
  // The active child's fight card, fetched per selection. Fetched rather than
  // assembled here because the server decides what a guardian may see -- the
  // ring name and the coach's face on it have both been through the visibility
  // gate before they arrive.
  //
  // Stored WITH the id of the child it was fetched for, and matched against
  // the current selection at render -- the same shape RabbitHole.tsx uses to
  // keep one anchor's lessons off another anchor's card. This card carries a
  // named child's face, their handwritten ring name and the coach who is with
  // them; rendering it under a sibling's name is the wrong child's identity,
  // not a stale field. Absence is honest here -- a guardian whose card read
  // has not answered yet, or failed, simply has no card on the page -- so the
  // previous child's card comes down the moment the selection changes instead
  // of hanging there until the new one arrives.
  const [childCard, setChildCard] = useState<{ athleteId: string; card: FightCardPayload | null }>({
    athleteId: '',
    card: null,
  });
  const [childrenLoading, setChildrenLoading] = useState(true);
  const [childrenError, setChildrenError] = useState<string | null>(null);
  const [childrenRetryNonce, setChildrenRetryNonce] = useState(0);

  const [activeChildId, setActiveChildId] = useState<string | null>(null);
  // The child on screen is the one other pages mean (print; #1596 item 2b):
  // kept in this tab whenever the selection changes, so a link opened in any
  // way -- clicked, middle-clicked, from the building map -- prints this child.
  // Nothing is written until the roster read has made the first selection
  // (null is a no-op), and that selection starts from the remembered child, so
  // opening the hub never replaces a pick made on another page.
  useEffect(() => {
    rememberChosenChild(activeChildId);
  }, [activeChildId]);

  // Capability #90, scoped to one-directional read: /api/pilot/parent/messages
  // reads pilot.coach_observations rows a coach/admin filed with
  // note_type: 'parent_message' (see coach/decision-loop's Message Home
  // panel). Best-effort, own effect, own state -- same doctrine as the
  // Safety & Consent card above: a failed read leaves the rest of the hub
  // working, it just shows no messages.
  // The guardian's own messages to the coach and the gym's replies (W4 item 4): read once the hub
  // opens, so the summary tile can count unseen replies; shown on the Messages tab.
  const familyThreads = useParentFamilyThreads();
  const [messages, setMessages] = useState<ParentMessage[]>([]);
  // Whether the messages read actually answered. Neither surface that reads
  // it may render an unanswered read as an absence of messages: the SUMMARY
  // TILE must not show "0" and the MESSAGES TAB must not say "No messages
  // yet." Both of those tell a guardian the gym has said nothing to them,
  // which nobody verified. (The tab was exempted here until 2026-08-25 on the
  // grounds that its empty state was "fine either way"; it is the same claim
  // as the tile's zero, in words.)
  const [messagesLoaded, setMessagesLoaded] = useState(false);
  // Kept apart from "not loaded yet" for the one reader that says the two
  // differently (the Progress tab's support-task line).
  const [messagesFailed, setMessagesFailed] = useState(false);
  // The clock reading the Parent Floor's week is judged against. Taken as the
  // messages land, then again each minute and whenever the page comes back
  // into view, so a hub left open past Sunday midnight moves to the new week
  // rather than going on calling last week "this week". Render must not read
  // the clock itself (react-hooks/purity).
  const [floorClockMs, setFloorClockMs] = useState(0);
  useEffect(() => {
    const tick = () => setFloorClockMs(Date.now());
    const interval = window.setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', tick);
    };
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/parent/messages`, {
          method: 'GET',
          credentials: 'include',
        });
        if (!response.ok) {
          setMessagesFailed(true);
          return;
        }
        const payload = (await response.json()) as { items?: Array<Omit<ParentMessage, 'task'> & { task?: ParentMessageTask | null }> };
        // The route sends task: null, never omits it; an item without the
        // key (an older answer, a stub) is read as "no task", not as a crash.
        setMessages((payload.items ?? []).map((item) => ({ ...item, task: item.task ?? null })));
        setFloorClockMs(Date.now());
        setMessagesLoaded(true);
      } catch {
        // The Messages tab and the summary tile both show Unavailable:
        // messagesLoaded stays false and messagesFailed is set.
        setMessagesFailed(true);
      }
    })();
  }, []);

  /* NEW TO THIS GUARDIAN (#1542, FC-08). A message is "New" until this
     guardian has opened it (FC-05's rule below). Their own opens are read once,
     on their own (GET /api/pilot/parent/message-reads; never a co-guardian's),
     and each open the observer records here is added as it lands. Until that
     read has answered -- or when it failed -- no card says "New" and the tile
     is Unavailable: "all new" and "nothing new" are both claims nobody checked.
     Keyed by note id, so the child selected does not enter into it: the
     Messages tab lists every child's messages whichever child is selected. */
  const [ownReadIds, setOwnReadIds] = useState<Set<string>>(() => new Set());
  const [ownReadsLoaded, setOwnReadsLoaded] = useState(false);
  // What this guardian had opened when the hub loaded. The card's "New" is
  // decided from this, so it stays on for this visit -- a message half on
  // screen is opened at once (FC-05), and a badge that went with it would be
  // gone before anyone read it. The tile counts live (ownReadIds).
  const [openedAtLoad, setOpenedAtLoad] = useState<Set<string>>(() => new Set());
  // Opens this visit recorded: kept out of the at-load snapshot, so an open
  // that commits before the reads answer is taken does not cost the message
  // its visit-long "New".
  const openedThisVisitRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/parent/message-reads`, {
          method: 'GET',
          credentials: 'include',
        });
        const payload = (await response.json().catch(() => null)) as { items?: unknown } | null;
        if (!response.ok || !Array.isArray(payload?.items)) return;
        const fetched = (payload.items as Array<{ note_id?: unknown }>)
          .map((item) => item.note_id)
          .filter((noteId): noteId is string => typeof noteId === 'string');
        // Merged, not replaced: an open recorded before this answered stays.
        setOwnReadIds((held) => new Set([...held, ...fetched]));
        setOpenedAtLoad(new Set(fetched.filter((noteId) => !openedThisVisitRef.current.has(noteId))));
        setOwnReadsLoaded(true);
      } catch {
        // ownReadsLoaded stays false: no "New", and the tile is Unavailable.
      }
    })();
  }, []);
  const isNewToMe = (message: ParentMessage) => ownReadsLoaded && !ownReadIds.has(message.note_id);
  const wasNewThisVisit = (message: ParentMessage) => ownReadsLoaded && !openedAtLoad.has(message.note_id);

  /* OPENING A MESSAGE (#1542, FC-05). A coach's message counts as opened when
     at least half of it is on screen on the Messages tab (FC-05 Q-1 default
     A) -- not when the inbox is fetched, which the hub does on load for its
     summary tile too. Each message is recorded once per visit (POST
     /api/pilot/parent/message-reads; the server keeps the first time). Only
     the message itself is watched, not the replies under it. A failed write
     is not the guardian's to deal with: it is not shown, and the message is
     tried again when the tab is next opened or the list reloads. */
  const readsSentRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (activeTab !== 'messages' || !messagesLoaded || messages.length === 0) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        // Half of the message on screen -- or, for a message taller than the
        // screen, half of the screen filled with it, since such a message can
        // never be half on screen at once.
        const fillsHalfTheScreen = entry.rootBounds !== null
          && entry.intersectionRect.height >= 0.5 * entry.rootBounds.height;
        if (!entry.isIntersecting || (entry.intersectionRatio < 0.5 && !fillsHalfTheScreen)) continue;
        const noteId = (entry.target as HTMLElement).dataset.readNote;
        if (!noteId || readsSentRef.current.has(noteId)) continue;
        readsSentRef.current.add(noteId);
        observer.unobserve(entry.target);
        void fetch(`${apiBase()}/api/pilot/parent/message-reads`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ note_id: noteId }),
        })
          .then((response) => {
            if (!response.ok) {
              readsSentRef.current.delete(noteId);
              return;
            }
            // Opened: its "New" comes off now, not on the next reload (FC-08).
            openedThisVisitRef.current.add(noteId);
            setOwnReadIds((held) => new Set(held).add(noteId));
          })
          .catch(() => {
            readsSentRef.current.delete(noteId);
          });
      }
    // Every 1%: a message many screens tall changes its visible share only a
    // little as it scrolls, so coarse steps could never fire again after the
    // first sliver, and it would never be seen filling half the screen.
    }, { threshold: Array.from({ length: 101 }, (_, step) => step / 100) });
    document.querySelectorAll<HTMLElement>('[data-read-note]').forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [activeTab, messagesLoaded, messages]);

  /* REPLYING TO A MESSAGE (#1542, FC-03). Each message has its own reply
     box; a reply is stored under that message and the gym's staff read it
     under the note they posted. This guardian's earlier replies are read once,
     on their own: a failed read says so above the list and the boxes still
     work. One send per press per message (a ref, as with the barrier report:
     two presses in one tick both read the same state). A failed send keeps the
     text and says why. Nothing here is emailed or pushed. */
  const [ownReplies, setOwnReplies] = useState<FamilyReply[]>([]);
  const [repliesFailed, setRepliesFailed] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyBusy, setReplyBusy] = useState<Set<string>>(() => new Set());
  const replySendingRef = useRef<Set<string>>(new Set());
  // One notice per message: a send on one message leaves another's failure
  // showing while its unsent text is still in the box.
  const [replyNotices, setReplyNotices] = useState<Record<string, string>>({});

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/parent/message-replies`, {
          method: 'GET',
          credentials: 'include',
        });
        const payload = (await response.json().catch(() => null)) as { items?: unknown } | null;
        if (!response.ok || !Array.isArray(payload?.items)) {
          setRepliesFailed(true);
          return;
        }
        setOwnReplies(payload.items as FamilyReply[]);
      } catch {
        setRepliesFailed(true);
      }
    })();
  }, []);

  async function handleSendReply(noteId: string) {
    const text = (replyDrafts[noteId] ?? '').trim();
    if (!text || replySendingRef.current.has(noteId)) return;
    replySendingRef.current.add(noteId);
    setReplyNotices((held) => ({ ...held, [noteId]: '' }));
    setReplyBusy((held) => new Set(held).add(noteId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/parent/message-replies`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note_id: noteId, reply_text: text }),
      });
      const payload = (await response.json().catch(() => null)) as
        { ok?: boolean; error?: string; item?: FamilyReply } | null;
      if (!response.ok || payload?.ok !== true || !payload.item || typeof payload.item !== 'object') {
        throw new Error(typeof payload?.error === 'string' && payload.error ? payload.error : 'The reply did not save.');
      }
      const item = payload.item;
      setOwnReplies((held) => [...held, item]);
      // Cleared only if the box still holds what was sent: anything typed
      // while the send was in flight stays.
      setReplyDrafts((held) => ((held[noteId] ?? '').trim() === text ? { ...held, [noteId]: '' } : held));
    } catch (error) {
      const reason = (error instanceof Error && error.message ? error.message : 'the gym could not be reached').replace(/\.$/, '');
      setReplyNotices((held) => ({
        ...held,
        [noteId]: `That reply did not send — ${reason}. Your text is still in the box; try again.`,
      }));
    } finally {
      replySendingRef.current.delete(noteId);
      setReplyBusy((held) => {
        const next = new Set(held);
        next.delete(noteId);
        return next;
      });
    }
  }

  /* TICKING A TASK OFF. POST /api/pilot/parent/messages {note_id, completed}
     is the one write a guardian makes on this tab; the route scopes the note
     to this guardian's own children on every call. Both directions are
     allowed (a wrong tick must be undoable). The row is updated from the
     ANSWER, not from the click: the box shows what the server holds, and a
     refused or dropped write leaves it where it was and says so in words. */
  const [taskBusy, setTaskBusy] = useState<Set<string>>(() => new Set());
  // A failed tick's notice carries the child the task is about, so the
  // Parent Floor shows it only under that child -- including when the write
  // fails after the guardian has switched to a sibling. The Messages tab
  // lists every child's messages and shows it whichever child is selected.
  const [taskNotice, setTaskNotice] = useState<{ athleteId: string; text: string } | null>(null);
  // Tasks ticked or unticked on this visit. A carry-forward task ticked off
  // stays on the Parent Floor, ticked, until the page is next loaded, so a
  // wrong tick can be undone where it was made instead of vanishing.
  const [tasksTouched, setTasksTouched] = useState<Set<string>>(() => new Set());

  async function handleTaskToggle(noteId: string, completed: boolean) {
    if (taskBusy.has(noteId)) return;
    setTaskNotice(null);
    const aboutAthlete = messages.find((message) => message.note_id === noteId)?.athlete_id ?? '';
    setTaskBusy((held) => new Set(held).add(noteId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/parent/messages`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note_id: noteId, completed }),
      });
      const payload = (await response.json().catch(() => null)) as
        { ok?: boolean; error?: string; task?: ParentMessageTask } | null;
      if (!response.ok || payload?.ok !== true || !payload.task || typeof payload.task !== 'object') {
        throw new Error(typeof payload?.error === 'string' && payload.error ? payload.error : 'The tick did not save.');
      }
      const task = payload.task;
      setTasksTouched((held) => new Set(held).add(noteId));
      setMessages((held) =>
        held.map((message) => (message.note_id === noteId ? { ...message, task } : message)),
      );
    } catch (error) {
      setTaskNotice({
        athleteId: aboutAthlete,
        text: `That tick did not save — ${error instanceof Error ? error.message : 'the gym could not be reached'}. The box shows what the gym has on record; try again.`,
      });
    } finally {
      setTaskBusy((held) => {
        const next = new Set(held);
        next.delete(noteId);
        return next;
      });
    }
  }

  /* SLICE 8. The scheduler already answers this and the hub was not asking.
     GET /api/pilot/scheduler's parent branch filters registrations, coaching
     requests and attendance to the guardian's linked athletes server-side, so
     ONE read covers every child and the per-child split happens in render
     below.

     NOT classes, and that correction is deliberate rather than pedantic: this
     comment used to say "filters classes, registrations and attendance", and
     the classes half was never true. route.ts binds `const classes =
     store.classes` and returns it verbatim on every branch, because a family
     browses the whole catalogue to register against it. A comment that
     asserts a filter nobody wrote is worse than no comment -- the next reader
     leans on it. What the route DOES narrow on the class rows is their
     fields: no *_account_id reaches a parent or an athlete. 

     That is also why this effect has no activeChildId dependency: switching
     children re-filters data already in hand rather than firing a request
     that could land after the guardian has moved on. The stale-response
     hazard the child-card effect has to guard against does not arise here,
     because there is nothing in flight to arrive late.

     NO PERCENTAGE IS COMPUTED HERE, and that is a decision rather than an
     omission.

     Correcting what an earlier version of this comment claimed: pilot DOES
     define an attendance rate. attendanceReporting.ts computes
     present / (present + absent), rounded to three places, with excused marks
     excluded from both sides and null returned when there is no present or
     absent mark to divide -- never a fabricated 0%. That is a real metric with
     a real source authority, and saying otherwise here was wrong.

     What it is not is a rate a GUARDIAN can read without being misled. Its
     denominator is sessions somebody MARKED, not sessions this child was
     expected at, because pilot.scheduler_attendance records what happened and
     nothing records what was supposed to happen. A child marked present once
     and never marked again reads 100%. A coach who marks a register every week
     produces a lower number, for the same child, than a coach who marks it
     when something notable occurs -- so the figure moves with staff habit
     rather than with the kid. A guardian reading "68% attendance" has no way
     to see any of that.

     So the events below are shown and no rate is derived from them. If a
     parent-facing attendance figure is wanted, the decision to make first is
     which denominator it uses, and that is already flagged as its own
     scoping decision on the read route that owns this data --
     /api/pilot/scheduler/attendance-summary forbids parent outright and says
     why. This comment should not be read as "nobody has defined a rate"; it
     should be read as "the defined one answers a different question." */
  const [schedulerFeedState, setSchedulerFeedState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [schedulerFeed, setSchedulerFeed] = useState<{
    classes: SchedulerFeedClass[];
    registrations: SchedulerFeedRegistration[];
    attendance: SchedulerFeedAttendance[];
    /** The clock reading the feed is judged against, taken as it landed.
     *  Render must not read the clock itself (react-hooks/purity). */
    readAtMs: number;
  }>({ classes: [], registrations: [], attendance: [], readAtMs: 0 });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/scheduler`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setSchedulerFeedState('failed');
          return;
        }
        const payload = (await response.json()) as {
          classes?: SchedulerFeedClass[];
          registrations?: SchedulerFeedRegistration[];
          attendance?: SchedulerFeedAttendance[];
        };
        if (controller.signal.aborted) return;
        setSchedulerFeed({
          classes: payload.classes ?? [],
          registrations: payload.registrations ?? [],
          attendance: payload.attendance ?? [],
          readAtMs: Date.now(),
        });
        setSchedulerFeedState('loaded');
      } catch (error) {
        // A cancelled read is not a failure: nothing was observed, so nothing
        // should be claimed. Only a real fault becomes 'failed', which is what
        // makes "Unavailable" below mean unavailable and not merely empty.
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setSchedulerFeedState('failed');
      }
    })();
    return () => controller.abort();
  }, []);


  // Capabilities #93/#167: this hub links to /parent/safety and
  // /parent/consent (both already built, #84/T-008) but never surfaced
  // either, so a guardian had no reason to know they existed. Best-effort,
  // own effect, own state -- a failure here must never block the rest of
  // this page, same doctrine as every other secondary read on this hub.
  const [safetySummary, setSafetySummary] = useState<SafetySummary | null>(null);
  // UXB-24: a refused or broken read is not "nothing to report". Until the
  // read answers the card says it is checking; if it fails, it says so.
  const [safetyFailed, setSafetyFailed] = useState(false);
  const safetySentences = (safetySummary?.children ?? [])
    .map(safetyChildSentence)
    .filter((sentence): sentence is string => sentence !== null);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/parent/safety`, {
          method: 'GET',
          credentials: 'include',
        });
        if (!response.ok) {
          setSafetyFailed(true);
          return;
        }
        const payload = (await response.json()) as { items?: ParentSafetyItem[] } | null;
        // UXB-24: an answer with no items list checked nothing, so it is the
        // failed-read line, never the neutral one.
        if (!Array.isArray(payload?.items)) {
          setSafetyFailed(true);
          return;
        }
        setSafetySummary({ children: payload.items.map(safetyChildFromItem) });
      } catch {
        // The links still work; the card says the check did not answer.
        setSafetyFailed(true);
      }
    })();
  }, []);

  // Capabilities #95/#96: a real write path for a guardian-reported barrier
  // (no ride, an unsafe walk, something at home getting in the way), where
  // none existed before. Rides on pilot.coach_observations via a new
  // parent-only route -- see api/pilot/parent/barrier-report/route.ts for
  // why this is its own route rather than widening intake/domain-upsert.
  // WRONGREC-1 (3D-F1): the draft belongs to the child it was typed for.
  // Choosing another child shows an empty form, and only a draft typed for
  // the chosen child is ever sent, so one child's report cannot be filed on
  // a sibling's record.
  const [barrierDraft, setBarrierDraft] = useState<{
    childId: string | null;
    type: 'home' | 'transportation';
    description: string;
  }>({ childId: null, type: 'home', description: '' });
  const barrierDraftIsCurrent = barrierDraft.childId === activeChildId;
  const barrierType = barrierDraftIsCurrent ? barrierDraft.type : 'home';
  const barrierDescription = barrierDraftIsCurrent ? barrierDraft.description : '';
  const setBarrierType = (type: 'home' | 'transportation') =>
    setBarrierDraft({ childId: activeChildId, type, description: barrierDescription });
  const setBarrierDescription = (description: string) =>
    setBarrierDraft({ childId: activeChildId, type: barrierType, description });
  // UXB-23: a sent report and a failed one must not look alike. The line
  // carries the child it was about (WRONGREC-1): it is shown only under that
  // child; a failure seen after switching away reads as the ruled line below.
  const [barrierMessage, setBarrierMessage] = useState<{ tone: 'sent' | 'failed'; text: string; childId: string } | null>(null);
  const [barrierSubmitting, setBarrierSubmitting] = useState(false);
  // One report per press (#1529): a ref, because two presses in one tick both
  // read the same `barrierSubmitting` and both got through.
  const barrierSubmittingRef = useRef(false);

  async function handleReportBarrier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeChildId || !barrierDraftIsCurrent || !barrierDescription.trim() || barrierSubmitting || barrierSubmittingRef.current) return;
    const sentFor = activeChildId;
    barrierSubmittingRef.current = true;
    setBarrierMessage(null);
    setBarrierSubmitting(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/parent/barrier-report`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athleteId: sentFor,
          barrierType,
          description: barrierDescription,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || payload.ok === false) {
        throw new Error(payload.error || 'Failed to send the report.');
      }
      // Cleared only if the draft on hand is still the one that was sent.
      setBarrierDraft((draft) => (draft.childId === sentFor ? { ...draft, description: '' } : draft));
      setBarrierMessage({ tone: 'sent', text: 'Sent to your child\'s coach.', childId: sentFor });
    } catch (error) {
      setBarrierMessage({ tone: 'failed', text: error instanceof Error ? error.message : 'Failed to send the report.', childId: sentFor });
    } finally {
      barrierSubmittingRef.current = false;
      setBarrierSubmitting(false);
    }
  }

  // Fetch parent's children (athletes) from API
  //
  // The Retry button below bumps childrenRetryNonce, so this effect can run
  // again while its previous run is still in flight -- two roster reads, and
  // whichever lands last decides both the child list and the default
  // selection. Same AbortController guard as the per-child card read further
  // down: the superseded run is cancelled, and the aborted re-checks stop a
  // response that was already in the pipe from writing the list, the
  // selection, the error, or the spinner. The spinner is the one that would
  // bite hardest -- an aborted run's finally clearing childrenLoading would
  // put the empty "No children found" state on screen while the live read is
  // still working.
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        setChildrenLoading(true);
        setChildrenError(null);
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error('Failed to load children');

        const data = (await response.json()) as { items?: Array<{ athlete_id: string; full_name?: string }> };
        const items = data.items || [];
        
        // Do not fabricate attendance/progression values from index-based placeholders.
        // One child per athlete id: a roster row sent twice is one child, so the
        // picker never draws the same child twice (AS9-3; the tiles already
        // counted it once).
        const seen = new Set<string>();
        const unique = items.filter((item) => {
          if (seen.has(item.athlete_id)) return false;
          seen.add(item.athlete_id);
          return true;
        });
        const childList: Child[] = unique.map((item) => {
          return {
            id: item.athlete_id,
            name: item.full_name || 'Unknown',
            photoPath: null,
            initials: '\u2014',
            photoAvailable: false,
          };
        });

        // One card per child, from the route that runs the visibility gate.
        // A guardian has one or two children, so this is one or two requests --
        // and going through /profile/card rather than a roster read is the
        // point: the roster route is staff-only, and a guardian must reach a
        // child's identity through the guardian link and nothing else.
        //
        // Best-effort: a failure leaves the child on the brass plate, which is
        // a finished object rather than a broken row.
        await Promise.all(childList.map(async (child) => {
          try {
            const cardResponse = await fetch(
              `${apiBase()}/api/pilot/profile/card?athlete_id=${encodeURIComponent(child.id)}`,
              { method: 'GET', credentials: 'include', signal: controller.signal },
            );
            if (!cardResponse.ok) return;
            const payload = (await cardResponse.json()) as { card?: FightCardPayload };
            if (!payload.card) return;
            child.photoPath = payload.card.portraitPath;
            child.initials = payload.card.initials;
            child.photoAvailable = payload.card.photoAvailable;
          } catch {
            // Plate. An abort lands here too, and the plate is the correct
            // rendering for a portrait nobody managed to read.
          }
        }));
        if (controller.signal.aborted) return;

        setChildren(childList);
        // Functional update so the default selection does not read activeChildId
        // here: depending on it would refetch the whole roster and re-show the
        // loading spinner every time the parent switches child. The first
        // selection is the child last chosen on any family page when that child
        // is one of these (src/lib/chosenChild.ts), otherwise the first child.
        const chosen = readChosenChild();
        const opening = childList.find((child) => child.id === chosen)?.id ?? childList[0]?.id;
        setActiveChildId((current) => current || opening || current);
      } catch (error) {
        // A cancelled roster read is not a failed one -- it says nothing about
        // whether this guardian has children, so it must not empty the list or
        // put an error banner over a read that is still running.
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setChildrenError(error instanceof Error ? error.message : 'Failed to load children');
        setChildren([]);
      } finally {
        if (!controller.signal.aborted) setChildrenLoading(false);
      }
    })();
    return () => controller.abort();
  }, [childrenRetryNonce]);

  /* The active child's card, refetched on every switch. Refetched rather than
     cached from the list read so a ring name a coach cleared thirty seconds ago
     is gone the next time the guardian looks at it -- a takedown that survives
     only until the next full page load is not a takedown.

     REQUEST ORDERING. A guardian with two children switches between them with
     one tap, and the two card reads then race: the earlier request is not
     cancelled, so on a slow connection the FIRST child's card can arrive after
     the second child's and overwrite it, leaving one child's face, ring name
     and coach printed under their sibling's name. The AbortController closes
     it from both ends -- effect cleanup aborts the superseded request so it
     never lands, and the signal.aborted re-checks below mean a response that
     was already in the pipe when we aborted still cannot write state.

     Cleanup also covers unmount, which this effect previously had nothing for.
     This is the same guard, in the same shape, as the coach surface these
     records are shared with (app/coach/progression-intelligence) and the
     guardian's own progression page (app/parent/progression-visibility). */
  useEffect(() => {
    if (!activeChildId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setChildCard({ athleteId: '', card: null });
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/profile/card?athlete_id=${encodeURIComponent(activeChildId)}`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setChildCard({ athleteId: activeChildId, card: null });
          return;
        }
        const payload = (await response.json()) as { card?: FightCardPayload };
        if (controller.signal.aborted) return;
        setChildCard({ athleteId: activeChildId, card: payload.card ?? null });
      } catch (error) {
        // A cancelled read is not a failure and must not write anything: the
        // guardian has already moved to another child, and "no card" for THIS
        // child was never observed. A genuine failure still falls through to
        // the plate, which is what a card that cannot be read looks like.
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setChildCard({ athleteId: activeChildId, card: null });
      }
    })();
    return () => controller.abort();
  }, [activeChildId]);

  /* The selected child's latest weigh-in and seven-day change
     (/api/pilot/parent/body-mass; elite-boxing item 5). Keyed by athlete like
     childCard, so a slow answer for one child never shows under another's
     name. Null when there is nothing in the last month or the read failed;
     the card is simply absent then. */
  const [childBodyMass, setChildBodyMass] = useState<{
    athleteId: string;
    pounds: number;
    observedAt: string;
    flagText: string | null;
  } | null>(null);
  useEffect(() => {
    if (!activeChildId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/parent/body-mass?athlete_id=${encodeURIComponent(activeChildId)}`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const payload = response.ok
          ? (await response.json().catch(() => ({}))) as {
            body_mass?: { latest?: { pounds?: unknown; observed_at?: unknown }; flag_text?: unknown } | null;
          }
          : {};
        if (controller.signal.aborted) return;
        const latest = payload.body_mass?.latest;
        setChildBodyMass(
          latest && typeof latest.pounds === 'number' && typeof latest.observed_at === 'string'
            ? {
              athleteId: activeChildId,
              pounds: latest.pounds,
              observedAt: latest.observed_at,
              flagText: typeof payload.body_mass?.flag_text === 'string' ? payload.body_mass.flag_text : null,
            }
            : null,
        );
      } catch {
        if (!controller.signal.aborted) setChildBodyMass(null);
      }
    })();
    return () => controller.abort();
  }, [activeChildId]);
  const shownBodyMass = childBodyMass?.athleteId === activeChildId ? childBodyMass : null;

  /* PROGRESS is what the child has earned, not a score (WO-PH-01 Q1 = A),
     from the awards and the logged-session count that
     /api/pilot/achievements/milestones already serves a guardian, after the
     route checks the guardian link to this child. The count is
     earnedMilestoneKeys, the function AthleteAchievements on the Progress tab
     counts with: the session-count milestones are earned from the count and
     have no award row, and an award whose key left the catalogue is not
     shown there, so a raw row count would disagree with the tab. Keyed by
     athlete like childBodyMass, and the superseded read is aborted, so a
     slow answer for one child never shows under the other's name. 'failed'
     is kept apart from a real zero: a child with nothing earned yet reads 0,
     a read that did not answer reads Unavailable. */
  const [childProgress, setChildProgress] = useState<
    | { athleteId: string; state: 'loaded'; milestonesEarned: number; sessionsCompleted: number }
    | { athleteId: string; state: 'failed' }
    | null
  >(null);
  useEffect(() => {
    if (!activeChildId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/achievements/milestones?athlete_id=${encodeURIComponent(activeChildId)}`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const payload = response.ok
          ? (await response.json().catch(() => null)) as { items?: unknown; completed_sessions?: unknown } | null
          : null;
        if (controller.signal.aborted) return;
        if (!payload || !Array.isArray(payload.items) || typeof payload.completed_sessions !== 'number') {
          setChildProgress({ athleteId: activeChildId, state: 'failed' });
          return;
        }
        setChildProgress({
          athleteId: activeChildId,
          state: 'loaded',
          milestonesEarned: earnedMilestoneKeys({
            completedSessions: payload.completed_sessions,
            awardedKeys: payload.items
              .map((item) => (item as { milestone_key?: unknown } | null)?.milestone_key)
              .filter((key): key is string => typeof key === 'string'),
          }).length,
          sessionsCompleted: payload.completed_sessions,
        });
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setChildProgress({ athleteId: activeChildId, state: 'failed' });
      }
    })();
    return () => controller.abort();
  }, [activeChildId]);
  const shownProgress = childProgress?.athleteId === activeChildId ? childProgress : null;

  /* MEMBERSHIP, SCHOLARSHIP AND COMMUNITY SUPPORT (PH-13), from
     /api/pilot/parent/support-status, which checks the guardian link to this
     child on the request. Each program's standing with its dates; scholarship
     is yes or none recorded, never a percent; recorded supports with their
     dates (Q-D A). Keyed by athlete and aborted on a switch, like
     childProgress. A read that did not answer is 'failed' (Unavailable),
     never an empty list (none recorded). */
  const [childSupport, setChildSupport] = useState<
    | { athleteId: string; state: 'loaded'; status: SupportStatus }
    | { athleteId: string; state: 'failed' }
    | null
  >(null);
  useEffect(() => {
    if (!activeChildId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/parent/support-status?athlete_id=${encodeURIComponent(activeChildId)}`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const payload = response.ok ? await response.json().catch(() => null) : null;
        if (controller.signal.aborted) return;
        const status = readSupportStatus(payload);
        setChildSupport(status
          ? { athleteId: activeChildId, state: 'loaded', status }
          : { athleteId: activeChildId, state: 'failed' });
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setChildSupport({ athleteId: activeChildId, state: 'failed' });
      }
    })();
    return () => controller.abort();
  }, [activeChildId]);
  /* 'loading' until this child's own answer arrives (an answer for another
     child counts as not arrived); 'failed' only when this child's read did
     not answer. Loading is neutral, never Unavailable or none recorded. */
  const shownSupport: SupportStatus | 'loading' | 'failed' = childSupport?.athleteId !== activeChildId
    ? 'loading'
    : childSupport.state === 'loaded'
      ? childSupport.status
      : 'failed';
  /* "Training sessions logged" is the athlete's training log
     (pilot.sessions); the Attendance tile beside it counts the gym's class
     register. Two records, so two names (parent walk 2026-10-19 item 3: "4
     sessions logged" next to "Present 1" read as a contradiction). PROPOSED
     wording. */
  const progressText = shownProgress?.state === 'loaded'
    ? `${shownProgress.milestonesEarned} ${shownProgress.milestonesEarned === 1 ? 'milestone' : 'milestones'} earned · ${shownProgress.sessionsCompleted} training ${shownProgress.sessionsCompleted === 1 ? 'session' : 'sessions'} logged`
    : 'Unavailable';

  const activeChild = children.find(c => c.id === activeChildId);

  /* PARENT FLOOR TASKS (WO-PH-02). The selected child's parent-support tasks,
     cut from the one messages read the Messages tab and the Parent Floor tasks tile
     also use, so a tick in either place moves all three. "This week" is every
     task due in the gym's current week, done or not; "Still open" is every
     unticked task due before it or with no due date, so an unfinished task
     does not drop out because Sunday passed (Q1 = B), plus any of those ticked
     on this visit. A task ticked off on an earlier visit, or due after this
     week, is on Messages. */
  /* No child selected (the roster failed or is still loading) is an unknown,
     not an empty week: the card says it cannot show the list. */
  // The children read has answered (not loading, not failed). The two tiles
  // that name every child wait for it (countsByChild).
  const rosterAnswered = !childrenLoading && !childrenError;
  const weekBounds = messagesLoaded && activeChildId ? gymWeekBounds(floorClockMs) : null;
  const byDueDate = (a: ParentMessage, b: ParentMessage) =>
    (a.task?.due_date ?? '').localeCompare(b.task?.due_date ?? '');
  const tasksInWeek = (bounds: { start: string; end: string } | null, of: (message: ParentMessage) => boolean) => {
    const tasks = bounds ? messages.filter((message) => message.task !== null && of(message)) : [];
    const thisWeek = tasks
      .filter((message) => {
        const due = message.task?.due_date;
        return bounds !== null && isCalendarDay(due) && due >= bounds.start && due <= bounds.end;
      })
      .sort(byDueDate);
    const earlier = tasks
      .filter((message) => {
        const due = message.task?.due_date ?? null;
        const before = bounds !== null && (!isCalendarDay(due) || due < bounds.start);
        return before && (isOpenTask(message) || tasksTouched.has(message.note_id));
      })
      // Dated ones oldest first; undated after them.
      .sort((a, b) => {
        const dueA = a.task?.due_date ?? null;
        const dueB = b.task?.due_date ?? null;
        if (dueA === null || dueB === null) return dueA === dueB ? 0 : dueA === null ? 1 : -1;
        return dueA.localeCompare(dueB);
      });
    return { thisWeek, earlier, done: thisWeek.filter((message) => !isOpenTask(message)).length };
  };
  const { thisWeek: thisWeekTasks, earlier: earlierOpenTasks, done: thisWeekDone } =
    tasksInWeek(weekBounds, (message) => message.athlete_id === activeChildId);
  // Only the card that was read for the child now selected. See the note on
  // the childCard state for why the match happens here.
  const shownCard = childCard.athleteId === activeChildId ? childCard.card : null;
  /* Per-child views of the one family-scoped read above. The server already
     refused every athlete this guardian does not hold; this narrows to the
     child on screen. */
  const schedulerClassById = new Map(schedulerFeed.classes.map((row) => [row.class_id, row]));

  /* THE DATE IS THE CLASS'S, NOT THE MARK'S (parent walk 2026-10-19 item 2).
     checked_in_at is when the mark was written or re-written, so a coach who
     marked an October 5 class on October 13 made the row read October 13 while
     /schedule showed the class on October 5. The row now shows when the class
     was held, and newest-first means newest CLASS first. A class that is no
     longer listed (or whose start will not parse) has no class date to give,
     so that row says "Marked" and shows the only time it has. start_at and
     checked_in_at arrive as Postgres timestamptz text ('2026-10-13
     18:27:00.5+00'), so both are parsed, never compared as text (see the note
     on the upcoming list). */
  const activeAttendanceEntries: AttendanceEntry[] = schedulerFeed.attendance
    .filter((row) => row.athlete_id === activeChildId)
    .map((row) => {
      const klass = schedulerClassById.get(row.class_id);
      const classDate = klass ? formatGymDateTimeShort(klass.start_at) : null;
      const markedMs = Date.parse(row.checked_in_at);
      const classMs = klass ? Date.parse(klass.start_at) : Number.NaN;
      const whenMs = classDate && !Number.isNaN(classMs) ? classMs : markedMs;
      const entry: AttendanceEntry = {
        id: row.attendance_id,
        childId: row.athlete_id,
        date: classDate ?? formatGymDateTimeShort(row.checked_in_at) ?? row.checked_in_at,
        dateIsClass: classDate !== null,
        // A class can be removed while its attendance rows survive. Saying so is
        // better than rendering a bare id or, worse, dropping the row -- the
        // child was there, and that fact does not stop being true.
        session: klass?.title ?? 'Session no longer listed',
        status: row.status === 'present' ? 'Present' : row.status === 'excused' ? 'Excused' : 'Absent',
      };
      return { entry, whenMs: orderingMs(whenMs), markedMs: orderingMs(markedMs) };
    })
    // Newest class first; on the same time, the later mark first. An
    // unparseable time sorts last (-Infinity), so the === keeps the subtraction
    // from ever being -Infinity - -Infinity.
    .sort((a, b) => (b.whenMs === a.whenMs
      ? (b.markedMs === a.markedMs ? 0 : b.markedMs - a.markedMs)
      : b.whenMs - a.whenMs))
    .map(({ entry }) => entry);

  /* PARSED, NOT COMPARED AS TEXT. start_at arrives as Postgres timestamptz
     text ('2026-10-08 18:00:00+00'), and the old compare held it against
     new Date().toISOString() ('2026-10-08T17:00:00.000Z') as strings: the
     space sorts before the 'T', so every class on today's date read as
     already past, and the format of either side could change the answer.
     Date.parse reads both. A start that will not parse is not shown as
     upcoming: nothing can say when it is. "Now" is the moment the feed
     landed: the page reads one schedule and judges it against one clock. */
  const nowMs = schedulerFeed.readAtMs;
  const startMs = (klass: SchedulerFeedClass): number => Date.parse(klass.start_at);
  const activeUpcomingSessions: UpcomingSession[] = schedulerFeed.registrations
    .filter((row) => row.athlete_id === activeChildId && row.status !== 'cancelled')
    .map((row) => ({ registration: row, klass: schedulerClassById.get(row.class_id) }))
    // A cancelled class is not upcoming, and a registration whose class this
    // guardian cannot see is not something to render half of.
    .filter((pair) => pair.klass !== undefined && pair.klass.status !== 'cancelled' && startMs(pair.klass) > nowMs)
    .sort((a, b) => startMs(a.klass as SchedulerFeedClass) - startMs(b.klass as SchedulerFeedClass))
    .map(({ registration, klass }) => ({
      id: registration.registration_id,
      startMs: startMs(klass as SchedulerFeedClass),
      date: formatGymDateTimeShort((klass as SchedulerFeedClass).start_at) ?? (klass as SchedulerFeedClass).start_at,
      title: (klass as SchedulerFeedClass).title,
      location: (klass as SchedulerFeedClass).location,
      // Waitlisted is not a place. A guardian who reads "registered" and turns
      // up to find their kid was never in the class has been misled by this
      // panel, so the standing is shown rather than flattened away.
      standing: registration.status === 'waitlisted' ? 'Waitlisted' : 'Registered',
    }));
  /* The summary's attendance figures count the rows the Attendance tab lists
     for the same child, from the same read. Neither figure exists until that
     read answered AND a child is selected: a schedule still loading is not
     zero sessions, and neither is a schedule filtered against no child (the
     roster read can land after the schedule, or fail). */
  // Newest class first, so the head of the list is the latest class the gym
  // recorded a mark for -- ANY mark: present, excused or absent -- which is why
  // the line says "on the register" and not "attended". "Latest class on the
  // register" when the date is the class's own; "Last marked" only for a class
  // that is no longer listed, where the mark time is all there is. PROPOSED
  // wording.
  const latestAttendance = activeAttendanceEntries[0] ?? null;
  const latestAttendanceLine = latestAttendance
    ? latestAttendance.dateIsClass
      ? `Latest class on the register: ${latestAttendance.date}`
      : `Last marked ${latestAttendance.date}`
    : null;
  const activeAttendanceTally = schedulerFeedState === 'loaded' && activeChildId
    ? {
      present: activeAttendanceEntries.filter((entry) => entry.status === 'Present').length,
      excused: activeAttendanceEntries.filter((entry) => entry.status === 'Excused').length,
      absent: activeAttendanceEntries.filter((entry) => entry.status === 'Absent').length,
      latest: latestAttendanceLine,
    }
    : null;
  // A waitlist is not a place, so this count differs from the tab's Upcoming
  // Sessions list by the waitlisted rows the tab shows marked as such. Judged
  // against the clock reading taken when the schedule landed, like the list.
  const activeUpcomingPlaces = schedulerFeedState === 'loaded' && activeChildId
    ? activeUpcomingSessions.filter((session) => session.standing === 'Registered').length
    : null;
  /* The selected child's parent-support tasks, done of all set so far, for
     the Progress tab's summary, from the messages read: reading while that
     read is out, Unavailable when it failed. */
  const activeSupportTasks: SupportTasks = messagesLoaded
    ? (() => {
      const tasks = messages.filter((message) => message.athlete_id === activeChildId && message.task !== null);
      return { state: 'loaded', done: tasks.filter((message) => !isOpenTask(message)).length, total: tasks.length };
    })()
    : messagesFailed ? { state: 'failed' } : { state: 'loading' };

  /* Attendance outcomes on canvas take the -deep rungs (the text weights the
     sheet ships for the warm ground) and always carry their glyph. An absence
     is not a medical stop, so it takes the restricted rung and its triangle,
     as Excused does; the word says which it is. It used to wear the
     medical-stop rung and its X (OW25-48 A: that mark is only for a medical
     stop; Overwatch on #2033, 2026-11-20). */
  function attendanceStatusTone(status: AttendanceEntry['status']): string {
    if (status === 'Present') return 'text-[color:var(--cleared-deep)]';
    return 'text-[color:var(--restricted-deep)]';
  }

  function attendanceGlyph(status: AttendanceEntry['status']): string {
    return status === 'Present' ? '✓' : '▲';
  }

  /* One parent-support task on the Parent Floor: the coach's words, when it is
     due, and the same Done box the Messages tab carries, through the same
     handleTaskToggle -- the box shows what the server holds. */
  function renderParentTask(message: ParentMessage, whose?: string) {
    const task = message.task;
    if (!task) return null;
    const done = task.completed_at !== null;
    return (
      <li key={message.note_id} className="rounded-[var(--r-md)] border border-[color:rgba(0,0,0,.14)] bg-[var(--paper-2)] p-[var(--s4)]">
        {whose ? <p className="t-label" id={`floor-whose-${message.note_id}`}>{whose}</p> : null}
        <p className="t-body" id={`floor-task-${message.note_id}`}>{message.note_text}</p>
        <p className="t-muted mt-[var(--s2)] flex flex-wrap items-center gap-[var(--s2)]">
          <span>{`From ${senderLabel(message)} · ${task.due_date ? `Due ${isCalendarDay(task.due_date) ? formatDueDate(task.due_date) : task.due_date}` : 'No due date'}`}</span>
          {isPastDue(message, floorClockMs) && <PastDueBadge />}
        </p>
        <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]">
          <label className="inline-flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s2)]">
            <input
              type="checkbox"
              className="h-[var(--s5)] w-[var(--s5)] accent-[var(--brass-600)]"
              checked={done}
              aria-describedby={`${whose ? `floor-whose-${message.note_id} ` : ''}floor-task-${message.note_id}`}
              disabled={taskBusy.has(message.note_id)}
              onChange={(event) => void handleTaskToggle(message.note_id, event.target.checked)}
            />
            <span className="t-body">
              {done ? `Done ${formatGymDateTimeShort(task.completed_at) ?? ''}`.trim() : 'Done'}
            </span>
          </label>
          {!done && <span className="t-muted">Still to do</span>}
        </div>
      </li>
    );
  }

  /* WHO IS ON THE FLOOR NOW (lane W4-3, FN-2; Jason Q3.2 A): a line for each of the guardian's
     own children who counts, by the hub's own label, read once when the page opens; nothing for
     a child who does not (no mark is not absence). */
  const floorLine = !childrenLoading && children.length > 0 ? (
    <OnTheFloorFamilyLine reader="parent" childList={childLabels(children, []).map(({ id, label }) => ({ id, name: label }))} />
  ) : null;

  /* This hub asks for its own surface. 'parent_hub' draws what an
     author addressed to guardians, and the read includes 'everywhere'
     by definition, so gym-wide items still arrive; items placed on the
     athlete or coach workspace still do not.
     Labelled as posted for every family, so a guardian never takes it
     for a message written to them; those are on the Messages tab
     (#1542, FC-07; Q-1 A: announcements stay out of the message
     history). */
  const gymAnnouncements = (
    <AnnouncementBanner
      placement="parent_hub"
      kind="notice"
      heading="Gym announcements"
      note="Posted for every family at the gym, not a message to you."
      className="mat-paper rounded-[var(--r-lg)] p-[var(--s4)]"
    />
  );

  /* The chalkboard REPLACES the paper "From the Gym" card. Same rows,
     same placement ('parent_hub', which reads 'everywhere' too), same
     kind ('motivation'). What changed is that a line somebody wrote by
     hand now looks like one. See Chalkboard.tsx. */
  const chalkboard = <Chalkboard placement="parent_hub" />;

  /* SAFETY FIRST (scrub FAM-02; AS-9 Q5 = A). The Safety & Consent
     card is the first block of the Overview, above the coach's
     digest, so on a phone it follows the tab row and the tiles
     instead of sitting about tenth. Its count line is SH-3's
     (#1969): pure aggregation of two guardian-facing surfaces,
     non-alarming by default, naming a scope or outcome and never
     staff detail. The film link that sat in this card moved to
     the top of the Progress tab with the other record pages
     (FAM-07). */
  const safetyCard = (
    <section className={fridge ? undefined : 'mat-paper rounded-[var(--r-lg)] p-[var(--s4)]'} data-testid="parent-safety-card" data-kept="">
      {fridge ? <h2>Safety &amp; Consent</h2> : <h3 className="t-label">Safety &amp; Consent</h3>}
      {safetySummary && safetySentences.length > 0 ? (
        <p className="t-body mt-[var(--s2)]" data-testid="parent-safety-line">
          {safetySentences.join(' ')} This is not a punishment — see the Safety page for details.
        </p>
      ) : safetySummary ? (
        <p className="t-body mt-[var(--s2)]">Check your child&apos;s active training-hold and safety-gate status, and manage photo/video consent.</p>
      ) : safetyFailed ? (
        <p className="t-body mt-[var(--s2)]">Couldn&apos;t check right now. Use View Safety Status to see it.</p>
      ) : (
        <p className="working mt-[var(--s2)]">Checking safety status</p>
      )}
      <div className="mt-[var(--s4)] grid gap-[var(--s3)] md:grid-cols-2">
        <Link href="/parent/safety" className="btn w-full">
          View Safety Status
        </Link>
        <Link href="/parent/consent" className="btn btn--ghost w-full">
          Manage Consent
        </Link>
      </div>
    </section>
  );

  /* ROLE SUMMARY PANEL. Progress, Upcoming and Attendance are the
     selected child's; Parent Floor tasks and New messages count across every
     child. Each tile is Unavailable until the read it counts from has
     answered, never 0: a derived 0 would tell a parent "nothing is
     scheduled" or "nothing is due", which nobody verified. The two
     all-children tiles name each child, so they also wait for the
     children read: without it a child with nothing counted would be
     missing from the line, or the line would be a bare 0. */
  const tiles = (
    <ParentSummaryPanel
      childProgress={progressText}
      childLabel={activeChildId ? childLabels(children, messages).find((entry) => entry.id === activeChildId)?.label ?? null : null}
      tasksDue={messagesLoaded && rosterAnswered ? countsByChild(children, messages, isOpenTask) : null}
      upcomingEvents={activeUpcomingPlaces}
      attendance={activeAttendanceTally}
      unreadMessages={messagesLoaded && ownReadsLoaded && rosterAnswered && familyThreads.unseenByChild
        ? countsByChild(children, messages, isNewToMe, familyThreads.unseenByChild)
        : null}
    />
  );
  const summaryTiles = fridge ? <div className={s.tiles}>{tiles}</div> : tiles;

  /* What the fridge's notes say. The jobs are every child's, as the Parent Floor tasks tile counts them, so each
     names its child unless the family is known to have one. The newest message is named and dated, never printed: a message
     counts as opened on the Messages tab alone (FC-05). */
  function renderFridge() {
    const labels = new Map(childLabels(children, messages).map(({ id, label }) => [id, label]));
    const familyWeek = messagesLoaded ? gymWeekBounds(floorClockMs) : null;
    const jobs = tasksInWeek(familyWeek, () => true);
    const linked = children.map((child) => ({ athlete_id: child.id, full_name: child.name }));
    const whose = (athleteId: string) => {
      const label = labels.get(athleteId);
      // Two who would read the same are told apart as the picker tells them.
      const child = [...labels.values()].filter((one) => one === label).length > 1
        ? linked.find((one) => one.athlete_id === athleteId) : undefined;
      return child ? familyChildLabel(child, linked) : label;
    };
    const oneChild = rosterAnswered && labels.size === 1;
    const jobRow = (message: ParentMessage) => renderParentTask(message, oneChild ? undefined : whose(message.athlete_id));
    // The gym writes in two places: notes to the family, and replies under what the family wrote. "None" needs both reads.
    const threads = familyThreads.read;
    const written = [
      ...messages
        .filter((message) => message.athlete_id === activeChildId)
        .map((message) => ({ from: senderLabel(message), at: message.created_at, isNew: isNewToMe(message) })),
      ...(threads.state === 'loaded' ? threads.items : [])
        .filter((thread) => thread.athlete_id === activeChildId)
        .flatMap((thread) => thread.posts.filter((post) => post.from === 'staff'))
        .map((post) => ({ from: post.staff_name ? senderLabel({ sender_name: post.staff_name, sender_role: 'coach' }) : 'the gym', at: post.created_at, isNew: post.new_to_me && !familyThreads.seen.has(post.post_id) })),
    ].sort((a, b) => orderingMs(Date.parse(b.at)) - orderingMs(Date.parse(a.at)) || 0);
    const newest = written[0] ?? null;
    return (
      <FamilyFridge
        safety={safetyCard}
        chosen={activeChildId ? 'yes' : childrenLoading ? 'reading' : 'no'}
        childLabel={activeChildId ? labels.get(activeChildId) ?? null : null}
        schedule={schedulerFeedState}
        next={activeUpcomingSessions.find((session) => session.startMs > floorClockMs) ?? null}
        messages={messagesFailed || threads.state === 'failed' ? 'failed' : messagesLoaded && threads.state === 'loaded' ? 'loaded' : 'loading'}
        tasks={messagesLoaded ? 'loaded' : messagesFailed ? 'failed' : 'loading'}
        newest={newest && { ...newest, at: formatGymDateTimeShort(newest.at) ?? newest.at }}
        jobs={familyWeek && {
          line: jobs.thisWeek.length === 0
            ? `Nothing from the gym is due this week (${formatDueDate(familyWeek.start)} to ${formatDueDate(familyWeek.end)}).`
            : `${jobs.done} of ${jobs.thisWeek.length} done this week (${formatDueDate(familyWeek.start)} to ${formatDueDate(familyWeek.end)}).`,
          notice: taskNotice?.text ?? null,
          thisWeek: jobs.thisWeek.map(jobRow),
          earlier: jobs.earlier.map(jobRow),
        }}
        card={shownCard ? <FightCard card={shownCard} /> : childCard.athleteId === activeChildId ? 'unread' : 'reading'}
        progress={shownProgress ? progressText : null}
        onPrint={() => rememberChosenChild(activeChildId)}
        onOpen={setActiveTab}
      />
    );
  }

  return (
    /* Family-facing surface — the warm canvas ground itself (Law 6), stated on
       the full-bleed wrapper so every component inside restates for cream. */
    /* In the new look every word and control here is the size the gym floor's are (data-surface="kiosk", Law 5):
       a parent reads it on a phone at arm's length. */
    <div
      className={cx('ge-family on-canvas min-h-screen rounded-[var(--r-lg)] font-sans text-[color:var(--hide-900)]', fridge && s.home)}
      data-surface={fridge ? 'kiosk' : undefined}
    >
      <div className="max-w-7xl mx-auto p-[var(--s4)] space-y-[var(--s6)]">
        {/* HEADER */}
        <div className="border-b-2 border-[color:var(--brass-700)] pb-[var(--s5)] space-y-[var(--s4)]">
          <div>
            <p className="t-eyebrow">{fridge ? 'The fridge' : 'Parent Support Hub'}</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'clamp(var(--t-lg), 8vw, var(--t-2xl))' }}>Parent Hub</h1>
            <p className="t-body mt-[var(--s3)]">Support your child&apos;s boxing journey with at-home assignments, family goals, and coach communication.</p>
          </div>
          {/* Both SHADOW buttons removed, and both destinations kept: the chat
              is offered by RoleStandaloneView above this component, and the
              Intel tab is in the tab row below. See the same note in
              CoachWorkspace.tsx.

              The motto strip went too. A gym's motto belongs on the gym's own
              voice -- the chalkboard, which is right below this -- not
              restated in --t-xs chrome at the top of every role's dashboard. */}
        </div>

        {floorLine}
        {fridge ? <GymSays>{gymAnnouncements}{chalkboard}</GymSays> : <>{gymAnnouncements}{chalkboard}</>}

        {/* The gym wall moved to the foot of this page for the same reason it
            moved on the athlete workspace: 421px of empty frames sat third from
            the top, above everything a parent came here to do. It is ambient
            furniture and correct as an object -- it is just not what a parent
            opens this page for. Rendered at the bottom now. */}

        {/* CHILD SELECTOR */}
        {childrenLoading && (
          <div className="mat-paper rounded-[var(--r-md)] p-[var(--s4)] text-center">
            <p className="working">Loading your children...</p>
            <div className="mt-[var(--s4)] flex justify-center">
              <div className="animate-spin h-5 w-5 rounded-[var(--r-pill)] border-2 border-[color:var(--brass-700)] border-t-transparent"></div>
            </div>
          </div>
        )}

        {childrenError && !childrenLoading && (
          /* A read that failed is not a medical stop, so it wears the
             restricted rung with its glyph, as the film and progress pages do
             (SC2-4, #2002; scrub FAM-13), not --locked. Same words. */
          <div className="alert alert--warning" role="alert">
            <div className="alert-body">
              <div className="mb-[var(--s3)] flex items-center justify-between gap-[var(--s4)]">
                <span className="badge badge--restricted"><i>▲</i>Failed</span>
                <button
                  onClick={() => {
                    // Loading in the same render as clearing the error, so the
                    // hub never shows "No children found" between the two.
                    setChildrenLoading(true);
                    setChildrenError(null);
                    setChildrenRetryNonce((value) => value + 1);
                  }}
                  className="btn btn--ghost"
                  aria-label="Retry loading children"
                >
                  Retry
                </button>
              </div>
              <p className="alert-msg">Error loading children: {childrenError}</p>
            </div>
          </div>
        )}

        {!childrenLoading && children.length === 0 && !childrenError && (
          <div className="mat-paper rounded-[var(--r-md)] p-[var(--s4)] text-center">
            <p className="t-muted">No children found</p>
            {/* The next step, in the sentence the film and progress pages
                already use (scrub FAM-27). */}
            <p className="t-body mt-[var(--s2)]">Your account is not linked to an athlete yet. Ask the front desk to connect your family.</p>
          </div>
        )}

        {/* THE CHILD PICKER (AS9-3; FAM-11): the family pages' one picker, so
            a child is a button with the child's name, not a tab. Labels come
            from familyChildLabel ("Your child" when no name is on file; two
            that would read the same are told apart). With one child there is
            nothing to choose and it draws nothing. The small portrait stays
            in each button, decorative. Only this guardian's own children are
            in the list (/api/pilot/athletes/list), and every read the hub
            makes for the chosen child is checked again on the server. */}
        {!childrenLoading && children.length > 0 && (
          <FamilyChildPicker
            linked={children.map((child) => ({ athlete_id: child.id, full_name: child.name }))}
            activeId={activeChildId}
            onChoose={setActiveChildId}
            className="mat-paper rounded-[var(--r-md)] p-[var(--s3)]"
            lead={(option) => {
              const child = children.find((each) => each.id === option.athlete_id);
              if (!child) return null;
              return (
                <ProfilePortrait
                  accountId={null}
                  src={cardPhotoUrl(apiBase(), child.photoPath)}
                  initials={child.initials}
                  name={child.name}
                  photoAvailable={child.photoAvailable}
                  size="sm"
                  decorative
                />
              );
            }}
          />
        )}

        {/* TAB NAVIGATION */}
        <div className="ge-family__rail mat-paper rounded-[var(--r-md)]">
          <div className="flex flex-nowrap gap-[var(--s2)] overflow-x-auto p-[var(--s3)] xl:flex-wrap">
            {PARENT_HUB_TABS.map(tab => (
              <button
                key={tab.id}
                ref={(element) => {
                  if (element) tabButtonsRef.current.set(tab.id, element);
                  else tabButtonsRef.current.delete(tab.id);
                }}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-pressed={activeTab === tab.id}
                aria-current={activeTab === tab.id ? 'true' : undefined}
                className={cx(
                  TAB_BASE,
                  activeTab === tab.id ? TAB_ACTIVE : TAB_INACTIVE,
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* PHONE ORDER (parent walk 2026-10-19 item 11: the tabs began about a
            screen and a half down, below the stat boxes). The child selector
            and the tab row come first, so any tab is one tap from the top of
            the page; the summary tiles follow the row and show on every tab.
            The fixed "Family Commitment" card that sat here went with AS-9
            (scrub FAM-20): the same words on every tab pushed each tab's own
            content down. */}
        {fridge && activeTab === 'overview' ? null : summaryTiles}

        {/* TAB CONTENT */}
        <div className="space-y-6">
          {/* OVERVIEW */}
          {activeTab === 'overview' && (
            <div className="space-y-6 panel-settle">
              {fridge ? <>{renderFridge()}{summaryTiles}</> : safetyCard}

              {/* The coach's own words come next: the roadmap's "blind spot"
                  is the guardian who never sees the room. */}
              {/* The roster maps a missing name to 'Unknown' for the selector;
                  the digest gets null instead, so its lines read "your child"
                  rather than "Marked by a coach or by Unknown". */}
              <ParentDigest
                athleteId={activeChildId || null}
                childName={activeChild && activeChild.name !== 'Unknown' ? activeChild.name : null}
              />

              {/* Quick Actions keeps the one action that leaves the hub. The
                  four buttons that only switched to a tab already in the row
                  above (Open Assignments, Check Attendance, View Messages from
                  the Coaches, Open SHADOW Intel) went, and so did "SHADOW
                  Chat", which repeated the page's own SHADOW button (scrub
                  FAM-04, FAM-05; AS-9 Q3 = A). */}
              {!fridge && (
                <section className="mat-paper rounded-[var(--r-lg)] p-[var(--s4)]">
                  <h3 className="t-label">Quick Actions</h3>
                  <div className="mt-[var(--s4)] grid gap-[var(--s3)] md:grid-cols-2 lg:grid-cols-4">
                    <Link href="/schedule" className="btn w-full">
                      Open Schedule
                    </Link>
                  </div>
                </section>
              )}

              {/* The child's own card, on the family ground. Same component and
                  same materials the athlete sees on their own surface -- a
                  guardian looking at their kid's card is looking at the kid's
                  card, not at a parent-flavoured summary of it.

                  It carries the coach's name and face, which is the answer to
                  the question a guardian actually has: who is with my child.
                  Both the portrait and the ring name on it have already been
                  through the visibility gate server-side. */}
              {!fridge && shownCard && <FightCard card={shownCard} />}

              {shownBodyMass && (
                <div className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]" data-testid="parent-body-mass">
                  <p className="t-label">Body mass</p>
                  <p className="t-body mt-[var(--s2)]">
                    {shownBodyMass.pounds} lb, logged {formatGymDateNumeric(shownBodyMass.observedAt)}.
                  </p>
                  {shownBodyMass.flagText && (
                    <p className="t-body mt-[var(--s2)] font-semibold" role="status">{shownBodyMass.flagText}</p>
                  )}
                </div>
              )}

              {/* A youth's sleep and recovery notes, read only (NUTRI-1 PR 11b; OD-2026-12-16-005 ruling 2). Keyed by
                  the child, draws nothing for an adult child or when there is nothing to show. */}
              {activeChildId && <ParentRecoveryCard athleteId={activeChildId} />}

              {/* The paper version. Scoped to the child currently selected, and
                  the print route re-checks the guardian link server-side before
                  it renders anything -- a link is not an authorisation. The
                  child goes over in this tab's storage, not in the address
                  (#1596 item 2b; src/lib/chosenChild.ts). */}
              {!fridge && activeChildId && (
                <div className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]">
                  <p className="t-label">For the fridge</p>
                  <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                    <Link
                      href="/print"
                      onClick={() => rememberChosenChild(activeChildId)}
                      className="btn btn--ghost"
                    >
                      Print their card and certificate
                    </Link>
                    <Link href="/names" className="btn btn--ghost">
                      The Wall of Names
                    </Link>
                  </div>
                </div>
              )}

              <HelpPanel
                title="Child Overview"
                description="Quick snapshot of your child's current training status, progress, and upcoming events."
                usage={[
                  'Review membership, scholarship and support status',
                  'Check attendance and progress summary',
                  'See upcoming events and important dates',
                  'Review coach messages'
                ]}
                mistakes={[
                  'Not staying informed about upcoming events',
                  'Missing coach communication',
                  'Overlooking skill milestones'
                ]}
              />

              {/* Current Status keeps what is shown nowhere else: membership,
                  scholarship and community service support. The child's name,
                  Progress and Class attendance rows went (scrub FAM-20): the
                  child picker and the tiles above already show them. The fixed
                  "How to Support" card went with them. */}
              {activeChild && (
                <div className="grid grid-cols-1 gap-[var(--s5)]">
                  <div className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]">
                    <h3 className="t-label">Current Status</h3>
                    <div className="space-y-[var(--s4)]">
                      <div>
                        <p className="t-label mb-[var(--s2)]">Membership Status</p>
                        {shownSupport === 'loading' ? (
                          <p className="t-muted">Loading…</p>
                        ) : shownSupport === 'failed' ? (
                          <p className="t-body font-semibold">Unavailable</p>
                        ) : shownSupport.memberships.length === 0 ? (
                          <p className="t-muted">No membership recorded</p>
                        ) : (
                          shownSupport.memberships.map((row, index) => (
                            <p key={`${row.program_name}-${row.started_on}-${index}`} className="t-body font-semibold">
                              {membershipLine(row)}
                            </p>
                          ))
                        )}
                      </div>
                      <div>
                        <p className="t-label mb-[var(--s2)]">Scholarship Status</p>
                        {shownSupport === 'loading' ? (
                          <p className="t-muted">Loading…</p>
                        ) : shownSupport === 'failed' ? (
                          <p className="t-body font-semibold">Unavailable</p>
                        ) : shownSupport.scholarship === 'yes' ? (
                          <p className="t-body font-semibold">Scholarship: yes</p>
                        ) : (
                          <p className="t-muted">No current scholarship recorded</p>
                        )}
                      </div>
                      <div>
                        <p className="t-label mb-[var(--s2)]">Community Service Support Status</p>
                        {shownSupport === 'loading' ? (
                          <p className="t-muted">Loading…</p>
                        ) : shownSupport === 'failed' ? (
                          <p className="t-body font-semibold">Unavailable</p>
                        ) : shownSupport.supports.length === 0 ? (
                          <p className="t-muted">No support recorded</p>
                        ) : (
                          shownSupport.supports.map((row, index) => (
                            <p key={`${row.provided_on}-${index}`} className="t-body font-semibold">
                              {`${row.support_kind} · ${formatDueDate(row.provided_on)}`}
                            </p>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* PARENT FLOOR */}
          {activeTab === 'parent-floor' && (
            <div className="space-y-6 panel-settle">
              <HelpPanel
                title="Parent Floor"
                description="The things your child's coach has asked you to do, and a way to tell the coach what is getting in the way."
                usage={[
                  'Review what the gym has asked of you this week',
                  'Tick a task Done when it is done (a wrong tick can be unticked)',
                  'Check what is still open from earlier weeks',
                  'Report a barrier at home or with getting here'
                ]}
                mistakes={[
                  'Leaving a finished task unticked, so it keeps showing as open',
                  'Waiting until the due date to say something is in the way'
                ]}
              />

              {/* AS9-3 (FAM-24; Q6 = A): the coach's tasks come first, and
                  "Report a Barrier" follows them. The tab keeps its name. */}
              <div className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]">
                <h3 className="t-label">This Week&apos;s Parent Support Tasks</h3>
                {!weekBounds ? (
                  <p className="t-muted">
                    Unavailable - your tasks could not be shown. This is not an empty list.
                  </p>
                ) : (
                  <>
                    <p className="t-body">
                      {thisWeekTasks.length === 0
                        ? `Nothing from the gym is due this week (${formatDueDate(weekBounds.start)} to ${formatDueDate(weekBounds.end)}).`
                        : `${thisWeekDone} of ${thisWeekTasks.length} done this week (${formatDueDate(weekBounds.start)} to ${formatDueDate(weekBounds.end)}).`}
                    </p>
                    {taskNotice && taskNotice.athleteId === activeChildId && (
                      <p role="alert" className="t-body font-bold text-[var(--restricted-ink)]">{taskNotice.text}</p>
                    )}
                    {thisWeekTasks.length > 0 && (
                      <ul className="space-y-[var(--s3)]" aria-label="Due this week">
                        {thisWeekTasks.map((message) => renderParentTask(message))}
                      </ul>
                    )}
                    {earlierOpenTasks.length > 0 && (
                      <>
                        <h4 className="t-label">Still open: earlier or no due date</h4>
                        <ul className="space-y-[var(--s3)]" aria-label="Still open: earlier or no due date">
                          {earlierOpenTasks.map((message) => renderParentTask(message))}
                        </ul>
                      </>
                    )}
                  </>
                )}
              </div>

              {/* #95/#96: the guardian's barrier report. */}
              <div className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]">
                <h3 className="t-label">Report a Barrier</h3>
                <p className="t-body">
                  Let your child&apos;s coach know if something at home, or getting here, is getting in the way of training.
                </p>

                {barrierMessage && (barrierMessage.childId === activeChildId || barrierMessage.tone === 'failed') && (
                  <p
                    role={barrierMessage.tone === 'failed' ? 'alert' : 'status'}
                    className={barrierMessage.tone === 'failed' ? 't-body font-bold text-[var(--restricted-ink)]' : 't-body'}
                  >
                    {barrierMessage.childId === activeChildId ? barrierMessage.text : PREVIOUS_CHILD_SEND_FAILED}
                  </p>
                )}

                <form onSubmit={handleReportBarrier} className="space-y-[var(--s3)]">
                  <label className="field block">
                    <span className="t-label">Type</span>
                    <select
                      value={barrierType}
                      onChange={(event) => setBarrierType(event.target.value as 'home' | 'transportation')}
                      className="select"
                    >
                      <option value="home">Home</option>
                      <option value="transportation">Transportation</option>
                    </select>
                  </label>
                  <label className="field block">
                    <span className="t-label">What&apos;s going on</span>
                    <textarea
                      value={barrierDescription}
                      onChange={(event) => setBarrierDescription(event.target.value)}
                      className="textarea min-h-[56px]"
                    />
                  </label>
                  <button type="submit" className="btn w-full" disabled={!activeChildId || barrierSubmitting}>
                    {barrierSubmitting ? 'Sending…' : 'Send to Coach'}
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* HOME ASSIGNMENTS */}
          {activeTab === 'home-assignments' && (
            <div className="space-y-6 panel-settle">
              <HelpPanel
                title="Home Assignments"
                description="What your child's coach has set them to work on: drills, and workouts in the coach's order."
                usage={[
                  'Review what is being worked on now and when it is due',
                  'Make time and space for the practice at home',
                  'Recovery or life-skill homework: press Mark done when it has been done at home, and the coach sees it',
                  'Open Progress Visibility for the logged work'
                ]}
                mistakes={[
                  'Missing a due date',
                  'Not asking the coach when a drill is unclear'
                ]}
              />

              {activeChildId ? (
                <ParentAssignmentList athleteId={activeChildId} />
              ) : (
                <p className="t-muted">Unavailable - no child selected.</p>
              )}
            </div>
          )}

          {/* OBSERVATIONS */}
          {activeTab === 'observations' && (
            <div className="space-y-6 panel-settle">
              <HelpPanel
                title="Parent Observations"
                description="Write down what you notice at home — energy, motivation, sleep and recovery, how they are developing — and it is saved to your child's record at the gym, where the coaches can read it."
                usage={[
                  'Pick what it is about and say what you noticed',
                  'Add a rating from 1 to 10 if it helps; it is optional',
                  'Look back at what you have written',
                  'Something the coach needs to know now: use Report a Barrier on the Parent Floor, or speak to the coach'
                ]}
                mistakes={[
                  'Not mentioning a change because it seems small',
                  'Leaving out the good weeks as well as the hard ones'
                ]}
              />

              {activeChildId ? (
                <ParentObservations key={activeChildId} athleteId={activeChildId} />
              ) : (
                <p className="t-muted">Unavailable - no child selected.</p>
              )}
            </div>
          )}

          {/* FAMILY GOALS */}
          {activeTab === 'family-goals' && (
            <div className="space-y-6 panel-settle">
              {/* PROPOSED copy: the gym-set goal clause (PH-06 Q-2 A). */}
              <HelpPanel
                title="Family Goals"
                description="Goals your family sets to support your child. Each says what the family will do; it shows Done with the date it was ticked, or In progress. Goals the gym sets show here too; only the gym can change them."
                usage={[
                  'Add a goal: what you are aiming for and what the family will do',
                  'Tick Done when it is done; untick it if it was ticked by mistake',
                  'Edit or retire a goal you set'
                ]}
                mistakes={[
                  'Writing a goal without what the family will actually do',
                  'Leaving a finished goal unticked'
                ]}
              />

              {/* #1593 PH-06: built, so F-019's "not built yet" note goes.
                  Per child (key), like Observations. */}
              {activeChildId ? (
                <ParentFamilyGoals key={activeChildId} athleteId={activeChildId} />
              ) : (
                <p className="t-muted">Unavailable - no child selected.</p>
              )}
            </div>
          )}

          {/* MESSAGES */}
          {activeTab === 'messages' && (
            <div className="space-y-6 panel-settle">
              <HelpPanel
                title="Messages from the coaches"
                description="Each message here was written by a coach or the gym's staff to your family, about your child. Gym-wide announcements are not messages; they sit at the top of the hub."
                usage={[
                  'Read each message the coaches wrote to your family',
                  'Reply under a message to answer the gym',
                  'Write to the coach about your child, and read the reply under it',
                  'Tick a to-do as Done when it is done',
                  'Share what you see at home on the Observations tab'
                ]}
                mistakes={[
                  'Looking here for gym-wide announcements (they are at the top of the hub)',
                  'Leaving a to-do unticked after it is done'
                ]}
              />

              {/* What this tab holds, always on screen (FC-07): only what was
                  written to this family; gym announcements are not here. */}
              <p className="t-body">
                What the coaches and gym staff wrote to your family about your child. You can reply under a message, or write to the coach first. Gym announcements for every family are at the top of the hub.
              </p>

              <ParentFamilyThreads
                threads={familyThreads}
                childNames={new Map(children.filter((child) => child.name && child.name !== 'Unknown').map((child) => [child.id, child.name.trim()]))}
                activeChildId={activeChildId}
              />

              {/* A read that did not answer is not an empty inbox.
                  `messagesLoaded` stays false when /api/pilot/parent/messages
                  did not answer, and this tab used to render that as "No
                  messages yet." -- which tells a guardian the gym has written
                  nothing to them, as a fact, when nobody knows. The summary
                  tile above already made this distinction (it renders
                  Unavailable); the tab did not, and the tab is what a guardian
                  opens to read their messages.

                  UXB-13: a read still in flight is not a failed one either.
                  The fetch starts when the hub mounts, so a guardian who taps
                  Messages quickly is looking at a read that has not come back
                  yet: that reads as loading. "Unavailable" is only for a read
                  that was refused or broke (`messagesFailed`). */}
              {taskNotice && (
                <p role="alert" className="t-body font-bold text-[var(--restricted-ink)]">{taskNotice.text}</p>
              )}

              {repliesFailed && messagesLoaded && messages.length > 0 && (
                <p className="t-muted">Your earlier replies have not loaded. This is not a statement that you have not replied.</p>
              )}

              {!messagesLoaded && !messagesFailed ? (
                <p className="working">Reading your messages</p>
              ) : !messagesLoaded ? (
                <p className="t-muted">Unavailable - your messages have not loaded. This is not an empty inbox.</p>
              ) : messages.length === 0 ? (
                <p className="t-muted">No messages yet.</p>
              ) : (
                <div className="space-y-[var(--s4)]">
                  {messages.map((message) => (
                    <div key={message.note_id} className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]">
                      {/* What counts as opening it is the message itself, not
                          the replies and reply box under it: a long thread must
                          not keep the card from ever being half on screen. */}
                      <div data-read-note={message.note_id}>
                        <div className="flex justify-between items-start gap-[var(--s3)] mb-[var(--s3)]">
                          <h4 className="t-body font-semibold">{message.athlete_name ?? 'Your child'}</h4>
                          <span className="flex items-center gap-[var(--s2)]">
                            {/* PROPOSED copy (FC-08): "New" on a message this guardian had
                                not opened when the hub loaded; it stays for the visit.
                                Administrative, not a safety state, hence --filed, with
                                its glyph (Law 3). */}
                            {wasNewThisVisit(message) && (
                              <span className="badge badge--filed"><i aria-hidden="true">◉</i><span>New</span></span>
                            )}
                            <span className="t-label">From {senderLabel(message)}</span>
                          </span>
                        </div>
                        <p className="t-body mb-[var(--s3)]">{message.note_text}</p>
                      </div>
                      <p className="t-muted">{formatGymDateTimeShort(message.created_at) ?? message.created_at}</p>
                      {/* A message with a due date is something to do. The box
                          is the guardian's one write here; "Done" / "Still to
                          do" is printed beside it so the state is never the
                          tick mark alone. */}
                      {message.task && (
                        <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)] border-t border-[color:rgba(0,0,0,.14)] pt-[var(--s3)]">
                          <span className="t-body font-semibold">
                            {message.task.due_date ? `Due ${formatDueDate(message.task.due_date)}` : 'To do'}
                          </span>
                          {isPastDue(message, floorClockMs) && <PastDueBadge />}
                          <label className="inline-flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s2)]">
                            <input
                              type="checkbox"
                              className="h-[var(--s5)] w-[var(--s5)] accent-[var(--brass-600)]"
                              checked={message.task.completed_at !== null}
                              disabled={taskBusy.has(message.note_id)}
                              onChange={(event) => void handleTaskToggle(message.note_id, event.target.checked)}
                            />
                            <span className="t-body">
                              {message.task.completed_at !== null
                                ? `Done ${formatGymDateTimeShort(message.task.completed_at) ?? ''}`.trim()
                                : 'Done'}
                            </span>
                          </label>
                          {message.task.completed_at === null && <span className="t-muted">Still to do</span>}
                        </div>
                      )}
                      {/* Replies: this guardian's own, oldest first, then a box
                          for another. Staff read them under the note. */}
                      <div className="mt-[var(--s3)] space-y-[var(--s2)] border-t border-[color:rgba(0,0,0,.14)] pt-[var(--s3)]">
                        {ownReplies
                          .filter((reply) => reply.note_id === message.note_id)
                          .map((reply) => (
                            <div key={reply.reply_id} className="rounded-[var(--r-sm)] bg-[color:rgba(0,0,0,.05)] p-[var(--s2)]">
                              <p className="t-label">You replied · {formatGymDateTimeShort(reply.created_at) ?? reply.created_at}</p>
                              <p className="t-body whitespace-pre-wrap">{reply.reply_text}</p>
                            </div>
                          ))}
                        {/* Each box and button says which message it answers, for a
                            screen reader reading several in a row. */}
                        <label className="t-label block" htmlFor={`reply-${message.note_id}`}>
                          Your reply
                          <span className="sr-only">
                            {` to the message about ${message.athlete_name ?? 'your child'}, ${formatGymDateTimeShort(message.created_at) ?? message.created_at}`}
                          </span>
                        </label>
                        <textarea
                          id={`reply-${message.note_id}`}
                          value={replyDrafts[message.note_id] ?? ''}
                          onChange={(event) => {
                            const value = event.target.value;
                            setReplyDrafts((held) => ({ ...held, [message.note_id]: value }));
                          }}
                          className="textarea h-20 resize-y"
                        />
                        {replyNotices[message.note_id] ? (
                          <p role="alert" className="t-body font-bold text-[var(--restricted-ink)]">{replyNotices[message.note_id]}</p>
                        ) : null}
                        <button
                          type="button"
                          className="btn"
                          disabled={replyBusy.has(message.note_id) || !(replyDrafts[message.note_id] ?? '').trim()}
                          onClick={() => void handleSendReply(message.note_id)}
                        >
                          {replyBusy.has(message.note_id) ? 'Sending…' : 'Send reply'}
                          <span className="sr-only">{` about ${message.athlete_name ?? 'your child'}`}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* A copy of what staff wrote to the guardian's children under 18
                  (#1542, FC-06 Q-2, ruled B), kept apart from the family's own
                  messages above. */}
              <SentToYourAthlete childNames={Object.fromEntries(children.map((child) => [child.id, child.name]))} />
            </div>
          )}

          {/* ATTENDANCE */}
          {activeTab === 'attendance' && (
            <div className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)] panel-settle">
              <h3 className="t-label">Attendance Tracking</h3>
              <p className="t-body">Attendance history and upcoming sessions, from the gym schedule.</p>

              {/* THREE STATES, KEPT APART. A failed read is not an empty
                  record and an empty record is not a zero: a guardian who is
                  told "no sessions" when the truth is "we could not ask" has
                  been given a fact that was never observed. Each branch below
                  says only what it knows. */}
              <div className="space-y-[var(--s3)]">
                {schedulerFeedState === 'loading' && <p className="working">Reading the schedule</p>}

                {/* alert--warning, not alert--critical. alert--critical wears
                    --locked, which means the top of the safety ladder -- a
                    person who may not participate -- and a schedule that would
                    not load is not that. Putting the medical stop on a failed
                    fetch is what makes it stop meaning anything when a real
                    participation block needs it. (Red itself is not reserved,
                    OD-2026-09-29-001.) */}
                {schedulerFeedState === 'failed' && (
                  <div className="alert alert--warning alert--tight" role="alert">
                    Unavailable - the schedule could not be read. This is not an empty attendance record.
                  </div>
                )}

                {schedulerFeedState === 'loaded' && activeAttendanceEntries.length === 0 && (
                  <p className="t-body">No attendance recorded for this athlete yet.</p>
                )}

                {schedulerFeedState === 'loaded' && activeAttendanceEntries.map((entry) => (
                  <div key={entry.id} className="flex flex-wrap items-center justify-between gap-[var(--s4)] rounded-[var(--r-md)] border border-[color:rgba(0,0,0,.14)] bg-[var(--paper-2)] p-[var(--s4)]">
                    <div>
                      <p className="t-body font-semibold">{entry.dateIsClass ? entry.date : `Marked ${entry.date}`} | {entry.session}</p>
                    </div>
                    {/* The glyph is aria-hidden and the word carries the
                        meaning, so status is never colour-only. */}
                    <span className={`text-[length:var(--t-sm)] font-semibold uppercase ${attendanceStatusTone(entry.status)}`}>
                      <span aria-hidden="true">{attendanceGlyph(entry.status)}</span> {entry.status}
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded-[var(--r-md)] border border-[color:rgba(0,0,0,.14)] bg-[var(--paper-2)] p-[var(--s4)] space-y-[var(--s3)]">
                <h4 className="t-body font-semibold">Upcoming Sessions</h4>

                {schedulerFeedState === 'loading' && <p className="working">Reading the schedule</p>}

                {schedulerFeedState === 'failed' && (
                  <p className="t-body">Unavailable - the schedule could not be read.</p>
                )}

                {schedulerFeedState === 'loaded' && activeUpcomingSessions.length === 0 && (
                  <p className="t-body">No upcoming sessions this athlete is registered for.</p>
                )}

                {schedulerFeedState === 'loaded' && activeUpcomingSessions.map((session) => (
                  <div key={session.id} className="t-body">
                    <p><strong>{session.date}</strong> - {session.title}</p>
                    <p>{session.location} | {session.standing}</p>
                  </div>
                ))}

                <p className="t-body">
                  <Link href="/schedule">Open the full scheduler</Link> to register, review a registration, or
                  mark your child here.
                </p>
              </div>
            </div>
          )}

          {/* PROGRESS */}
          {activeTab === 'progress' && (
            <div className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)] panel-settle">
              <h3 className="t-label">Progress & Achievements</h3>
              <p className="t-body">Track skill development and milestone achievements.</p>

              {/* THE RECORD'S OTHER PAGES, FIRST (scrub FAM-07, FAM-08): the
                  full record, the film, the plan and mental skills. The film
                  link moved here from the Safety & Consent card, and the
                  Development Plan and Mental Skills links moved up from the
                  foot of this tab, below achievements, goals and the summary.
                  Each page opens on the child chosen here
                  (src/lib/chosenChild.ts), and its read re-checks the link. */}
              <nav aria-label="Your child's progress pages" className="flex flex-wrap gap-[var(--s3)]">
                {/* The full record, by its door's name (AS-9 Q13 = A). The
                    summary below keeps its own link to the same page. */}
                <Link
                  href="/parent/progression-visibility"
                  onClick={() => rememberChosenChild(activeChildId)}
                  className="btn btn--ghost"
                >
                  Progress Visibility
                </Link>
                <Link
                  href="/parent/video"
                  onClick={() => rememberChosenChild(activeChildId)}
                  className="btn btn--ghost"
                >
                  Your athlete&apos;s film
                </Link>
                <Link
                  href="/parent/development-blocks"
                  onClick={() => rememberChosenChild(activeChildId)}
                  className="btn btn--ghost"
                >
                  Their Development Plan
                </Link>
                <Link
                  href="/parent/mental-skills"
                  onClick={() => rememberChosenChild(activeChildId)}
                  className="btn btn--ghost"
                >
                  Mental Skills
                </Link>
              </nav>

              {/* THE SAME ACHIEVEMENTS, SAID TO SOMEBODY WHO WAS NOT IN THE ROOM.
                  Not a simplified subset and not a different set of facts: the
                  identical rows the athlete sees, rendered with each entry's
                  family wording. A parent does not parse RPE or "slip and
                  return", and translating that is not talking down -- it is
                  answering the question they actually have, which is whether
                  their kid is showing up, sticking with it, helping anyone, and
                  getting stronger.

                  READ-ONLY, and the ceremony is silent here: the bell belongs to
                  the person who earned the thing. */}
              {activeChildId && (
                <AthleteAchievements
                  key={`achievements-${activeChildId}`}
                  athleteId={activeChildId}
                  athleteName={activeChild?.name}
                  audience="family"
                  allowProgramChange={false}
                />
              )}
              {activeChildId && <IndependentSkills key={`skills-${activeChildId}`} athleteId={activeChildId} audience="family" />}

              {/* The goals the child set, their reported progress and the ones
                  they marked done (lane N8-05). Read-only; the reason line
                  each goal carries is the coach's and never reaches here. */}
              {activeChildId && (
                <AthleteGoalsReadOnly key={`goals-${activeChildId}`} athleteId={activeChildId} audience="family" />
              )}

              {activeChildId ? (
                <ParentProgressSummary athleteId={activeChildId} supportTasks={activeSupportTasks} />
              ) : childrenLoading ? (
                <p className="working">Reading...</p>
              ) : (
                <>
                  <p className="t-muted">Unavailable - no child selected.</p>
                  <Link href="/parent/progression-visibility" className="btn btn--ghost">
                    Open Progress Visibility
                  </Link>
                </>
              )}

            </div>
          )}

          {/* RESOURCES */}
          {activeTab === 'resources' && (
            <div className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)] panel-settle">
              <h3 className="t-label">Parent Support Resources</h3>
              <p className="t-body">Guides, videos, and tips for supporting young athletes.</p>
              {/* #1593 PH-11: built, so F-019's "not built yet" note goes.
                  Per child (key): program resources follow the child. */}
              {activeChildId ? (
                <ParentResources key={activeChildId} athleteId={activeChildId} />
              ) : (
                <p className="t-muted">Unavailable - no child selected.</p>
              )}
              {/* Lane HOME-1 (CAP-L-014): the gym's drills its coaches marked
                  safe to do at home. The gym's list, not a child's, so it shows
                  with or without a child selected. */}
              <ParentHomeExercises />
            </div>
          )}

          {/* SHADOW AI */}
          {activeTab === 'shadow' && (
            <div className="space-y-6 panel-settle">
              {/* AS9-3 (FAM-04; Q3 = A): one way into SHADOW Chat on the hub.
                  The parent job bar points at the chat page, /shadow
                  (components/jobBars.ts, the parent's "More"), which is where
                  the shell's OPEN SHADOW CHAT button at the top of this page
                  goes. So that button stays, and this tab's own "Ask SHADOW"
                  button goes. The tab itself stays (Q2 = A, all ten tabs) and
                  says where the chat is. HelpPanel's "ASK SHADOW" stays. */}
              <div className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]">
                <h3 className="t-label">SHADOW Chat</h3>
                <p className="t-body">
                  Ask SHADOW how to support your child at home. The chat opens from the OPEN SHADOW CHAT button at the top of this page.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* The gym wall, at the foot of the page. See the note where it used to
            hang, above the child selector. */}
        <GymWallModule className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]" />
      </div>
    </div>
  );
}

