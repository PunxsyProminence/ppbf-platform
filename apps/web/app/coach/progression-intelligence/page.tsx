'use client';

import { Fragment, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import Link from 'next/link';
import AppNotesList, { type NotesAnswer, readNotesAnswer } from '@/components/AppNotesList';
import { GapResults, useGapResults } from '@/components/GapResults';
import { GapOpenChoices } from '@/components/GapOpenChoices';
import { GapOptions } from '@/components/GapOptions';
import { GapWorkReadings } from '@/components/GapWorkReadings';
import { useBehaviourNames, useOptionCards } from '@/components/optionCards';
import { GapStartDayControl, useGapStartDays } from '@/components/GapStartDay';
import RabbitHole from '@/components/RabbitHole';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { PROGRESSION_INTELLIGENCE_PAGE } from '@/components/athleteRecordPages';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import CoachInstructionPanel from '@/components/drills/CoachInstructionPanel';
import { readAssignmentInstruction, readReferenceInstruction } from '@/components/drills/drillInstructionRead';
import { useDrillOpener } from '@/components/drills/useDrillOpener';
import { apiBase } from '@/lib/apiBase';
import { scaleLevelName } from '@/src/lib/drillPresentation';
import { formatGymDay, formatGymStamp } from '@/src/lib/gymTime';
import WorkAxis from '@/components/WorkAxis';
import type { CoachRosterAthlete } from '@/src/server/pilot/contracts';
import BackHome from '@/components/BackHome';
import StepNotes from '@/components/IssuedWorkoutStepNotes';
import { orderAssignedWork, readIssuedWorkouts, type IssuedWorkoutView } from '@/src/lib/issuedWorkouts';
import { useRoomLook } from '@/components/look/roomLook';
import { playGymSound } from '@/components/useGymSound';
import { useTabInSight } from '@/components/look/useTabInSight';
import s from './BagBacks.module.css';

// A rabbit hole renders as a paper note pinned to the leather panel, so it
// takes the design system's paper material (which carries its own dark ink)
// plus a brass rule and the page's spacing. Each carries its own top margin
// rather than sitting in a shared wrapper: two anchors are read per gap and
// either may have nothing to show, so there must be no container left behind
// when they do not.
const GAP_RABBIT_HOLE_CLASS =
  'mat-paper mt-[var(--s3)] rounded-[var(--r-sm)] border-l-4 border-[color:var(--brass-500)] p-[var(--s3)]';

/** Behind the bag row in the new look (BagBacks.module.css), or the page as it always was. The words are one. */
const drawnAs = (behind: boolean) => (mine: string, old: string, paper = false) =>
  behind ? { className: mine, ...(paper ? { 'data-paper': true } : {}) } : { className: old };

interface ProgressionGap {
  gap_id: string;
  athlete_id: string;
  gap_type: string;
  gap_description: string;
  severity: string;
  status: string;
  created_at: string;
}

interface DrillAssignment {
  assignment_id: string;
  gap_id: string;
  athlete_id: string;
  drill_id: string | null;
  drill_name: string;
  drill_description: string;
  drill_display_name: string;
  drill_display_description: string;
  drill_difficulty: string;
  due_date: string | null;
  /** The level one drill was given out at. Null: none was named. A workout's step keeps its own. */
  demand_level?: string | null;
  status: string;
  completion_percentage: number;
  frequency_per_week: number | null;
  // Set against a Recovery need: recovery homework (lane REC-1, CAP-L-008).
  // A linked guardian of the athlete may mark it done from home; the tag does
  // not promise one, because an adult's guardian link has ended and some
  // athletes have none. A tick arrives as a pending completion below, checked
  // like the athlete's own.
  is_recovery?: boolean;
  // Set against a Life skill need: life-skill homework (lane LIFE-1,
  // CAP-L-009), a short task that carries a boxing habit into home or school
  // life. Same rule as recovery homework above.
  is_life_skill?: boolean;
}

interface AssignmentCompletion {
  completion_id: string;
  assignment_id: string;
  completed_at: string;
  reps_completed: number | null;
  notes: string;
  verification_status: string;
  verified_at: string | null;
}

// The roster row as the server actually sends it. Typed from the producer
// (getAthletesForCoach -> CoachRosterAthlete) rather than redeclared, which is
// the fix /coach/cards already carries and the reason it carries it: this
// picker read `display_name`, a key /api/pilot/athletes/list has never sent,
// so `athlete.display_name || athlete.athlete_id` fell through to the raw id
// and every coach chose an athlete from a list of `ath-0f3c...` strings.
// A redeclared interface plus an unchecked `as` cast at the fetch boundary
// cannot catch that -- only naming the producer's own type can.
type RosterAthlete = Pick<CoachRosterAthlete, 'athlete_id' | 'full_name'>;

interface GapSuggestionItem {
  athlete_id: string;
  full_name: string;
  rule: string;
  gap_type: string;
  suggested_description: string;
  evidence: Record<string, number | string>;
  /** What is missing; a non-empty list means Confirm is unavailable. */
  blocked?: string[];
  /** Holds, restrictions and limits to know about. They never block. */
  warnings?: string[];
}

const SUGGESTION_RULE_LABEL: Record<string, string> = {
  readiness_falling: 'Readiness falling',
  training_days_dropping: 'Training days dropping',
  assignments_stalled: 'Assignments stalled',
  transfer_check_failed: 'Not transferring live',
  load_jumped: 'Training load jumped',
  load_up_wellness_down: 'Load up, wellness down',
};

// Rule 4 can speak once per metric, so the metric is part of the key.
const suggestionKey = (item: GapSuggestionItem) =>
  `${item.athlete_id}:${item.rule}:${item.evidence.metric_kind ?? ''}`;

// The staff answer to "Why?" on a confirmed gap: the rule that produced it
// and the rollup fields that justify it (GET /progression/gap-justification,
// coach/admin shape). An athlete or parent asking the same route gets one
// plain sentence instead; this page is staff-only, so the numbers belong
// here (OD-2026-10-08-003 R4).
interface GapJustificationItem {
  gap_id: string;
  rule: string;
  /** Today's numbers. */
  fields: Record<string, number | null>;
  /** The numbers the gap was filed on; null for one that was not kept (6F-F4). */
  filed?: Record<string, number | null>;
  filed_at?: string | null;
}

const JUSTIFICATION_FIELD_LABEL: Record<string, string> = {
  avg_readiness: 'Average readiness',
  readiness_count: 'Readiness scores entered',
  readiness_early_avg: 'Readiness, early window',
  readiness_late_avg: 'Readiness, late window',
  readiness_early_count: 'Readiness scores entered, early window',
  readiness_late_count: 'Readiness scores entered, late window',
  training_days: 'Training days',
  training_days_early: 'Training days, early window',
  training_days_late: 'Training days, late window',
};

interface DrillLibraryItem {
  drill_id: string;
  name: string;
  focus: string;
  category: string | null;
  difficulty: string;
  active: boolean;
  // The exact reference version this gym adopted, or null on a drill the gym
  // wrote itself. Sent to coaches by /api/pilot/drills; removed for athletes.
  reference_drill_id?: string | null;
  // Set by /api/pilot/drills when the server would refuse to assign it: no coaching cue.
  needs_cue?: boolean;
}

interface ActiveHoldSummary {
  scope: 'all_training' | 'contact_only' | 'conditioning_only';
  reason_category: string;
  athlete_explanation: string;
}

const HOLD_SCOPE_LABEL: Record<ActiveHoldSummary['scope'], string> = {
  all_training: 'ALL TRAINING',
  contact_only: 'CONTACT WORK',
  conditioning_only: 'CONDITIONING',
};

/**
 * The hold notice, drawn from one place so the banner at the top of the
 * athlete's section and the copy beside the Assign controls cannot drift apart
 * (OD-2026-10-06-024 ruling 1, "Warn only, both places": the warning rides next
 * to the action; nothing is blocked). Wording and markup are the banner's own.
 */
function HoldStatusNotice({ hold, behind }: { hold: ActiveHoldSummary | 'unreadable'; behind: boolean }) {
  const as = drawnAs(behind);
  if (hold === 'unreadable') {
    return (
      /* Not a hold, and not the absence of one. The restricted rung
         rather than the safeguarding red: this is "do not read this
         screen as a clearance", not "this person may not
         participate". */
      <section data-kept=""
        role="status"
        {...as(`${s.hold} ${s.unlooked}`, 'mat-paper rounded-[var(--r-md)] border-2 border-[var(--restricted)] p-[var(--s4)]', true)}
      >
        <p className="t-eyebrow text-[var(--restricted-ink)]">Training hold: could not be read</p>
        <p className="t-body mt-[var(--s2)] font-semibold">
          Whether this athlete is under a training hold is UNKNOWN — nobody could look.
        </p>
        <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
          Do not read this as &quot;no hold&quot;. Check the training holds record before
          assigning or verifying anything that contact work depends on.
        </p>
      </section>
    );
  }
  return (
    <section data-kept=""
      role="status"
      {...as(s.hold, 'mat-paper rounded-[var(--r-md)] border-2 border-[color:var(--brass-700)] p-[var(--s4)]', true)}
    >
      <p className="t-eyebrow">Active Training Hold</p>
      <p className="t-body mt-[var(--s2)] font-semibold">
        Training Hold on {HOLD_SCOPE_LABEL[hold.scope]} for this athlete ({hold.reason_category}).
      </p>
      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">{hold.athlete_explanation}</p>
      <p className="t-data mt-[var(--s2)] text-[color:var(--bone-400)]">
        Progression tools below still work -- this is visibility, not a block. Confirm the hold&apos;s
        scope before assigning or verifying anything that conflicts with it.
      </p>
    </section>
  );
}

/** The `hold_warning` an assignment answer carries, checked before it is drawn. */
function holdWarningFrom(value: unknown): ActiveHoldSummary | 'unreadable' | null {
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
    scope: hold.scope as ActiveHoldSummary['scope'],
    reason_category: hold.reason_category,
    athlete_explanation: hold.athlete_explanation,
  };
}

// A-FIN-06. Work the athlete is still expected to do -- the only work a coach
// can cancel. The same two statuses the server's conditional update accepts;
// completed, incomplete and cancelled work offers nothing.
const isOpenWork = (status: string) => status === 'assigned' || status === 'in_progress';

// F-072: statuses read in words, not as the stored code ("in_progress"). The
// codes are the CHECK lists in pilot_slice_postgres_progression_migration.sql;
// one the list does not know is shown with its underscores taken out.
// Wording PROPOSED.
const STATUS_WORDS: Record<string, string> = {
  identified: 'Noted',
  assigned: 'Assigned',
  in_progress: 'In progress',
  completed: 'Done',
  deferred: 'Put off for now',
  incomplete: 'Not finished',
  cancelled: 'Cancelled',
  pending: 'Waiting for a coach',
  verified: 'Verified',
  disputed: 'Disputed',
};
const statusWords = (status: string) => STATUS_WORDS[status] ?? status.replaceAll('_', ' ');

/** "Due October 20, 2026 · 2 times a week" -- what the coach set, or nothing. */
function assignmentPlan(assignment: { due_date: string | null; frequency_per_week: number | null }): string {
  const parts: string[] = [];
  const due = assignment.due_date ? formatGymDay(assignment.due_date) : null;
  if (due) parts.push(`Due ${due}`);
  const times = assignment.frequency_per_week;
  if (typeof times === 'number' && Number.isFinite(times) && times > 0) {
    parts.push(times === 1 ? 'once a week' : `${times} times a week`);
  }
  return parts.join(' · ');
}

/**
 * What the coach reads when a cancel fails. Plain sentences keyed on the
 * outcome, never the server's status code or its raw message -- those go to
 * the console for whoever debugs it.
 *
 * "Nothing was cancelled" is only said where it is known: every 4xx here is
 * the server refusing before its write (role, not found, already closed).
 * A 5xx or a request that never came back could have failed either side of
 * the write -- the update commits on its own before the response is built, so
 * a dropped connection or a gateway 5xx can follow a cancel that landed. That
 * sentence therefore claims NEITHER outcome: it says the result is unknown and
 * sends the coach to look. Trying again is safe either way, because work that
 * is already cancelled answers success without writing anything.
 */
function cancelFailureMessage(status: number | null): string {
  if (status === 409) {
    return 'This work is already closed, so it can no longer be cancelled. Nothing was cancelled. Reload this athlete to see where it stands.';
  }
  if (status === 404) {
    return 'This work could not be found for this athlete, or your access to their work has ended. Nothing was cancelled.';
  }
  if (status === 401) {
    return 'Your sign-in has ended. Sign in again, then try again. Nothing was cancelled.';
  }
  if (status === 403) {
    return 'Your account cannot cancel this athlete\'s work. Nothing was cancelled.';
  }
  if (status !== null && status >= 400 && status < 500) {
    return 'The cancel request was refused. Nothing was cancelled.';
  }
  return 'The cancel could not be confirmed, so it may or may not have gone through. The work is shown as it was before you asked. Reload this athlete to see where it stands before trying again.';
}

// TRAIN-3 (22C-F8): what the coach is told when a gap move did not happen. Plain words, nothing moved.
function gapMoveFailureMessage(status: number | null): string {
  if (status === 409) return 'This gap cannot be moved from where it is now. Nothing changed. Reload this athlete to see where it stands.';
  if (status === 404) return 'This gap could not be found for this athlete, or your access to their work has ended. Nothing changed.';
  if (status === 401) return 'Your sign-in has ended. Sign in again, then try again. Nothing changed.';
  if (status === 403) return 'Your account cannot change this athlete\'s gaps. Nothing changed.';
  if (status !== null && status >= 400 && status < 500) return 'The request was refused. Nothing changed.';
  return 'The change could not be confirmed, so it may or may not have gone through. Reload this athlete to see where it stands before trying again.';
}

// The two forms' starting values. Used for the first render and when the coach changes athlete
// (21C-F1), so what was typed for one athlete is never left standing for the next.
const EMPTY_GAP = { gap_type: 'technique', gap_description: '', severity: 'medium' };
const EMPTY_ASSIGN = {
  gap_id: '',
  drill_id: '',
  drill_difficulty: 'intermediate',
  frequency_per_week: '',
  due_date: '',
};

export default function CoachProgressionIntelligencePage() {
  const behind = useRoomLook('coachPath') === 'new';
  const as = drawnAs(behind);
  const room = useRef<HTMLDivElement | null>(null);
  useTabInSight(room, behind);
  const [gaps, setGaps] = useState<ProgressionGap[]>([]);
  const [assignments, setAssignments] = useState<DrillAssignment[]>([]);
  // The issued workouts the assignments answer names, read and set WITH the assignments (20C-F7).
  const [workouts, setWorkouts] = useState<IssuedWorkoutView[]>([]);
  /* Whether the selected athlete's gaps and assignments could not be read.
     errorMessage alone is one line in the header; the lists below must not
     say "(0)" or "none yet" for an athlete nobody could look at. */
  const [progressionUnreadable, setProgressionUnreadable] = useState(false);
  // "Why?" on a gap card. Read on demand, once per athlete, and stored WITH
  // the athlete it was read for so a switch mid-flight never shows one
  // child's numbers under another's gap (the activeHold pattern below).
  // `items: null` = not read yet or unreadable; the card says which.
  const [justification, setJustification] = useState<{
    athleteId: string;
    items: GapJustificationItem[] | null;
    unreadable: boolean;
  }>({ athleteId: '', items: null, unreadable: false });
  const [openWhy, setOpenWhy] = useState<Set<string>>(new Set());
  const [completionsByAssignment, setCompletionsByAssignment] = useState<Record<string, AssignmentCompletion[]>>({});
  // The athlete the gaps, assignments and completions above were read for (TRAIN-1, 16E-F1). They
  // are drawn only while it is the athlete selected, so a switch shows a loading line at once
  // instead of the previous athlete's lists (matched at render, as activeHold is, not cleared).
  const [loadedFor, setLoadedFor] = useState('');
  // Assignments whose completions read failed: not the same as "no completions" (16E-F5).
  const [completionsUnread, setCompletionsUnread] = useState<Record<string, true>>({});
  const [roster, setRoster] = useState<RosterAthlete[]>([]);
  // 6F-F11: the roster read's own state. An empty answer is a gym with no athletes; only a read that
  // did not answer is "failed". Try again raises the attempt number, which reads the roster alone.
  const [rosterRead, setRosterRead] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const rosterRetryRef = useRef<HTMLButtonElement | null>(null);
  const rosterFocusRef = useRef(false);
  const [drills, setDrills] = useState<DrillLibraryItem[]>([]);
  const [selectedAthlete, setSelectedAthlete] = useState('');
  const optionCards = useOptionCards(selectedAthlete);
  const behaviourNames = useBehaviourNames(selectedAthlete !== '');
  // Capability #5: best-effort and independent of the gaps/assignments load
  // above. progression.ts has no readiness rule connecting a hold to
  // anything -- this is deliberately just visibility, not an enforced
  // block, so a coach assigning drills or verifying completions for a held
  // athlete sees that context instead of it being invisible on this page.
  //
  // The hold is stored WITH the athlete it was read for, and matched against
  // the current selection at render, the same way RabbitHole.tsx stores its
  // anchor alongside the lessons it fetched. A hold banner is a safety claim
  // about one particular child's body: it must never be shown, or withheld,
  // on the strength of a read that was about somebody else. Absence is the
  // honest state while the read for the newly selected athlete is in flight
  // -- no banner says "this page knows of no hold", which is exactly true --
  // so the previous athlete's banner comes down the instant the selection
  // changes rather than lingering over the new name.
  /* THREE STATES, NOT TWO. `hold: null` means the platform looked and this
     athlete is not held. `hold: 'unreadable'` means nobody could look. On
     this page the banner's ABSENCE is the claim "not held", so collapsing
     those two renders a failed read as a clearance -- which is the exact harm
     the read's own comment below names. */
  const [activeHold, setActiveHold] = useState<{
    athleteId: string;
    hold: ActiveHoldSummary | null | 'unreadable';
  }>({
    athleteId: '',
    hold: null,
  });
  // The athlete a drill was just assigned to while a hold was on them. Kept
  // after the assign form closes so the warning outlives the click that
  // triggered it; matched against the selection at render like activeHold.
  const [assignedUnderHold, setAssignedUnderHold] = useState<{
    athleteId: string;
    hold: ActiveHoldSummary | 'unreadable';
  } | null>(null);
  // P14 notes on a sparring-level assignment (lane BB2-FU, FU-7; plan PR #2379
  // Q2 A): information after the save, never a hold. Kept like the hold note
  // above, matched against the selection at render, cleared by the next assign.
  const [assignedNotes, setAssignedNotes] = useState<{ athleteId: string; answer: NotesAnswer } | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  // A refused or incomplete assign is said beside the Assign drill button, not
  // only in the header the coach has scrolled past (UI walk U-02).
  // Tied to the selection that was submitted, so it never stands beside another gap or drill.
  const [assignError, setAssignError] = useState<{ athleteId: string; gapId: string; drillId: string; message: string } | null>(null);
  const assignErrorRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    if (assignError) assignErrorRef.current?.focus();
  }, [assignError]);
  const [showGapForm, setShowGapForm] = useState(false);
  const [showAssignForm, setShowAssignForm] = useState(false);
  const [newGap, setNewGap] = useState(EMPTY_GAP);
  // No drill_name or drill_description: since W-D3 (OD-2026-09-18-001) an
  // assignment takes its wording from the drill it points at, so there is
  // nothing for the coach to type. The drill IS the identity.
  const [assignForm, setAssignForm] = useState(EMPTY_ASSIGN);
  // Distinguishes "this gym has no drills" from "the drill list did not load",
  // so the empty state below never tells a coach their gym is empty when the
  // truth is that the request failed.
  const [drillsLoadFailed, setDrillsLoadFailed] = useState(false);
  // And from "the drill list has not answered yet". An empty array is also what
  // the page holds BEFORE the read lands, so "this gym has no drills" may only
  // be said once the read has actually succeeded.
  const [drillsLoaded, setDrillsLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  // WATCHED-1: "Log what I watched". One card's form open at a time; the key is
  // made when the form opens so a double tap or retry is the same save.
  const [ownAthleteId, setOwnAthleteId] = useState<string | null>(null);
  const [watched, setWatched] = useState<{ assignmentId: string; reps: string; notes: string; key: string } | null>(null);
  const [watchedSavedEarlier, setWatchedSavedEarlier] = useState<string | null>(null);
  const [watchedFailure, setWatchedFailure] = useState<{ assignmentId: string; message: string } | null>(null);
  // One drill's instruction open at a time, from the assign form or from an
  // assigned drill. Reading only: every read behind it is a GET (W-D4B).
  const instruction = useDrillOpener();
  // Deterministic gap suggestions (owner decision 2026-08-15): computed
  // server-side from transparent arithmetic rules, never stored, and shown to
  // staff only. A suggestion becomes a real gap only through the confirm
  // button below, which files it through the ordinary gaps POST under this
  // coach's name. Dismissal is this-visit-only by design: nothing about an
  // unconfirmed machine observation deserves a database row.
  const [suggestions, setSuggestions] = useState<GapSuggestionItem[]>([]);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<ReadonlySet<string>>(new Set());
  const [confirmingSuggestion, setConfirmingSuggestion] = useState<string | null>(null);
  // A-FIN-06 (owner decisions 2026-09-22): a coach can cancel work that is
  // still open. Cancel is the only change offered -- no edit, no delete, no
  // undo -- and it takes two presses: the first only asks. Each piece of
  // state names the assignment it belongs to, so a question, a failure or a
  // result can only ever render on the card it is about.
  const [confirmingCancel, setConfirmingCancel] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  // TRAIN-3 (22C-F8): the gap whose move is in flight, and the last refused move.
  const [movingGap, setMovingGap] = useState<string | null>(null);
  const [gapMoveFailure, setGapMoveFailure] = useState<{ gapId: string; message: string } | null>(null);
  const [cancelFailure, setCancelFailure] = useState<{ assignmentId: string; message: string } | null>(null);
  const [cancelNotice, setCancelNotice] = useState('');
  // The athlete on screen right now, readable from inside an async handler.
  // A cancel is a write the coach can walk away from mid-flight; when it
  // lands, the reload it triggers must be for the athlete still selected, or
  // it would draw the previous athlete's list under the new one's name (see
  // REQUEST ORDERING below). Written only in chooseAthlete, the one place the
  // selection changes.
  const selectedAthleteRef = useRef('');
  // The athlete a link handed to this page ("Assign a drill" on Passbook Gaps
  // and the Morning Read; lane AS-11, app scrub CF-23). It travels in page
  // memory, never the address (#1474 Q2 = C). Undefined until taken, once, on
  // the first mount; then the id or null until the roster answers.
  const arrivalAthleteRef = useRef<string | null | undefined>(undefined);

  // The picked drill, for the two answers that arrive later: a drill read that no longer offers it,
  // and an assign refusal for a form that has since closed or changed.
  const selectedDrillRef = useRef<{ id: string; name: string } | null>(null);
  const selectionEpochRef = useRef(0);
  const [clearedDrillNote, setClearedDrillNote] = useState('');
  // A refusal for a form that has since closed or changed. Its own state, so a later load's failure
  // or success cannot write over it.
  const [displacedRefusal, setDisplacedRefusal] = useState<
    { reason: string; drillName: string; athleteName: string; athleteId: string } | null
  >(null);

  // A drill opened for one athlete's work is closed when the coach moves to
  // another athlete, so it cannot reappear, expanded and unasked, on the way
  // back -- and its read, if still in flight, is cancelled with it.
  const chooseAthlete = (athleteId: string) => {
    if (instruction.openKey) instruction.close({ returnFocus: false });
    // A cancel question, failure or result belongs to the athlete it was
    // asked about, and does not follow the coach to the next one.
    setConfirmingCancel(null);
    setCancelFailure(null);
    setGapMoveFailure(null);
    setCancelNotice('');
    setAssignError(null);
    setClearedDrillNote('');
    selectionEpochRef.current += 1;
    setWatched(null);
    setWatchedFailure(null);
    setWatchedSavedEarlier(null);
    // 21C-F1: text typed for one athlete is never left to be saved on the next. Both forms close
    // and empty. A save already in flight lands on the athlete it started for (handleCreateGap).
    setShowGapForm(false);
    setNewGap(EMPTY_GAP);
    setShowAssignForm(false);
    setAssignForm(EMPTY_ASSIGN);
    // 21C-F6: an open "Why?" row belongs to the athlete it was opened for; coming back shows it closed.
    setOpenWhy(new Set());
    selectedAthleteRef.current = athleteId;
    setSelectedAthlete(athleteId);
  };

  // Chooses the athlete a link handed over, once the roster answers. The
  // roster is the server's answer to whom this coach may reach: an athlete it
  // does not list is not chosen, and the page opens as it always has. A coach
  // who already chose someone (the free-text box shows before the roster
  // answers) keeps their own choice. An effect event, so the roster load below
  // calls the current chooseAthlete and still loads only once.
  const openArrivingAthlete = useEffectEvent((items: RosterAthlete[]) => {
    const arriving = arrivalAthleteRef.current;
    arrivalAthleteRef.current = null;
    if (arriving && !selectedAthleteRef.current && items.some((athlete) => athlete.athlete_id === arriving)) {
      chooseAthlete(arriving);
    }
  });

  // Whose own athlete record this coach holds, if any, so the watched-log button
  // is not drawn on it. Unreadable means unknown: the button shows and the server
  // refuses a self-verify anyway.
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include' });
        if (!res.ok) return;
        const data = (await res.json()) as { athlete_id?: unknown };
        if (typeof data?.athlete_id === 'string') setOwnAthleteId(data.athlete_id);
      } catch {
        /* unknown */
      }
    })();
  }, []);

  // The roster and the drill list are two reads that fail on their own (6F-F11). Each has its own
  // state and its own Try again, which raises only its own attempt number: one failing never marks
  // the other, and a retry reads only the one that failed.
  useEffect(() => {
    if (arrivalAthleteRef.current === undefined) arrivalAthleteRef.current = takeArrivalAthlete(PROGRESSION_INTELLIGENCE_PAGE);
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include', signal: controller.signal });
        if (!res.ok) throw new Error('roster not read');
        const data = (await res.json()) as { items?: RosterAthlete[] };
        if (controller.signal.aborted) return;
        const items = data.items ?? [];
        // Focus is the coach's if Try again had it when the answer came: it moves to the selector,
        // which the button's own block is about to leave.
        rosterFocusRef.current = document.activeElement === rosterRetryRef.current;
        setRoster(items);
        setRosterRead('loaded');
        openArrivingAthlete(items);
      } catch {
        if (controller.signal.aborted) return;
        // Not an empty gym: say it did not load. The typed-ID box stays, a chosen fallback.
        setRosterRead('failed');
      }
    })();
    return () => controller.abort();
  }, [rosterAttempt]);

  useEffect(() => {
    if (rosterRead !== 'loaded' || !rosterFocusRef.current) return;
    rosterFocusRef.current = false;
    document.getElementById('athlete-select')?.focus();
  }, [rosterRead, roster]);

  // The drill library. A drill list that did not load is fatal for assigning, which requires a drill, so say so.
  // Read on load, again on return to the page and when the assign form opens, so which drills need a cue
  // is current (UI walk U-02). A later read that fails keeps the list already shown.
  const drillsReadRef = useRef(false);
  useEffect(() => {
    const picked = drills.find((d) => d.drill_id === assignForm.drill_id);
    selectedDrillRef.current = picked ? { id: picked.drill_id, name: picked.name } : null;
  }, [drills, assignForm.drill_id]);
  const loadDrills = useCallback(async (signal: AbortSignal) => {
    try {
      const res = await fetch(`${apiBase()}/api/pilot/drills`, { credentials: 'include', signal });
      if (!res.ok) throw new Error('drills not read');
      const data = (await res.json()) as { items?: DrillLibraryItem[] };
      if (signal.aborted) return;
      drillsReadRef.current = true;
      const next = (data.items ?? []).filter((d) => d.active !== false);
      setDrills(next);
      const selected = selectedDrillRef.current;
      const found = selected ? next.find((d) => d.drill_id === selected.id) : undefined;
      if (selected && (!found || found.needs_cue)) {
        selectedDrillRef.current = null;
        setAssignForm((prev) => ({ ...prev, drill_id: '' }));
        setClearedDrillNote(found
          ? `"${found.name}" was cleared: it now needs a coaching cue.`
          : `"${selected.name}" was cleared: it is no longer in the gym's drill list.`);
      }
      setDrillsLoaded(true);
      setDrillsLoadFailed(false);
    } catch {
      if (signal.aborted || drillsReadRef.current) return;
      setDrillsLoadFailed(true);
    }
  }, []);
  const reloadDrills = useRereadOnReturn(loadDrills);

  // Load deterministic suggestions once per visit. Best-effort: a coach with
  // no suggestions endpoint sees the same page they always did.
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/progression/suggestions`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) return;
        const payload = (await response.json()) as { items?: GapSuggestionItem[] };
        if (!controller.signal.aborted) setSuggestions(payload.items ?? []);
      } catch {
        // Best-effort (and aborted-on-unmount lands here too): no suggestions
        // is a smaller loss than a broken page.
      }
    })();
    return () => controller.abort();
  }, []);

  const handleConfirmSuggestion = async (item: GapSuggestionItem) => {
    const key = suggestionKey(item);
    setConfirmingSuggestion(key);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/progression/gaps`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: item.athlete_id,
          gap_type: item.gap_type,
          gap_description: item.suggested_description,
          severity: 'medium',
          detected_from: `deterministic_rule:${item.rule}`,
          detection_data: item.evidence,
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Confirm failed (${response.status})`);
      }
      setSuggestions((current) => current.filter((s) => suggestionKey(s) !== key));
      if (selectedAthlete === item.athlete_id) {
        await reloadAthleteData(item.athlete_id);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to confirm the suggestion.');
    } finally {
      setConfirmingSuggestion(null);
    }
  };

  // REQUEST ORDERING. Every athlete-scoped read on this page shares one
  // AbortController, kept in a ref rather than a local because two different
  // things start these loads: the selection effect below, and each write
  // handler that reloads after it succeeds. Whichever starts second aborts
  // whatever the first still has in flight.
  //
  // Without that, the loads simply raced. This is not one request but a chain
  // -- gaps and assignments in parallel, then one completions read per
  // assignment -- so two chains for two athletes resolve interleaved, in
  // whatever order the network hands them back, and the LOSER can land last.
  // A coach clicking from one athlete to the next on a slow phone would then
  // be shown the first athlete's gaps, drills and verification queue with the
  // second athlete's name selected above them, and would assign and verify
  // work against that. On a platform where the record is a minor's, that is a
  // data-integrity failure, not a flicker.
  //
  // AbortController rather than comparing the id after the fact because these
  // are chains: aborting stops the per-assignment completions fan-out
  // mid-flight instead of paying for a dozen requests whose answers are
  // already known to be discardable, and one signal covers every request in
  // the chain. It is also the shape this codebase already uses everywhere a
  // fetch is keyed to something that changes -- RabbitHole.tsx,
  // AnnouncementBanner.tsx, app/admin/platform/page.tsx and the suggestions
  // effect a few lines above all abort in effect cleanup and then re-check
  // controller.signal.aborted before touching state. Same pattern here, and
  // the same pattern on the two parent surfaces this page shares its records
  // with (components/ParentHub.tsx, app/parent/progression-visibility).
  const athleteLoadRef = useRef<AbortController | null>(null);

  const reloadAthleteData = useCallback(async (athleteId: string) => {
    // A reload for an athlete who is no longer the one selected is dropped before it can abort the
    // selected athlete's own load (TRAIN-1, 16E-F1/F2, 20C-F10): a write that finished after the
    // coach moved on would otherwise cancel the new athlete's chain and draw the old athlete's
    // data. selectedAthleteRef is written in chooseAthlete, ahead of the state that triggers a load.
    if (athleteId && selectedAthleteRef.current !== athleteId) return;
    // Supersede anything still in flight for the previously requested athlete
    // before this load starts, so there is only ever one live chain.
    athleteLoadRef.current?.abort();
    const controller = new AbortController();
    athleteLoadRef.current = controller;
    const { signal } = controller;

    // Clearing lives here rather than in the effect below: setState called
    // synchronously in an effect body triggers cascading renders, and the lint
    // rule that blocks CI is pointing at a real problem rather than a style
    // preference. Deselecting an athlete is just a load of "no athlete".
    if (!athleteId) {
      setGaps([]);
      setAssignments([]);
      setWorkouts([]);
      setCompletionsByAssignment({});
      setCompletionsUnread({});
      setLoadedFor('');
      setProgressionUnreadable(false);
      return;
    }
    try {
      const [gapsRes, assignRes] = await Promise.all([
        fetch(`${apiBase()}/api/pilot/progression/gaps?athlete_id=${encodeURIComponent(athleteId)}`, { credentials: 'include', signal }),
        fetch(`${apiBase()}/api/pilot/progression/assignments?athlete_id=${encodeURIComponent(athleteId)}`, { credentials: 'include', signal }),
      ]);
      if (signal.aborted) return;
      if (!gapsRes.ok || !assignRes.ok) {
        throw new Error('Unable to load progression data.');
      }
      const gapsData = (await gapsRes.json()) as { items?: ProgressionGap[] };
      const assignData = (await assignRes.json()) as { items?: DrillAssignment[]; workouts?: unknown };
      if (signal.aborted) return;
      const items = assignData.items ?? [];
      // A workouts answer this page cannot read is a failed read, never "no workouts": the steps
      // would be drawn as loose drills (the thing this fixes). Thrown to the catch below.
      const issuedWorkouts = readIssuedWorkouts(assignData.workouts);

      const nextCompletions: Record<string, AssignmentCompletion[]> = {};
      const nextUnread: Record<string, true> = {};
      await Promise.all(
        items.map(async (a) => {
          const compRes = await fetch(
            `${apiBase()}/api/pilot/progression/completions?assignment_id=${encodeURIComponent(a.assignment_id)}`,
            { credentials: 'include', signal },
          );
          if (compRes.ok) {
            const compData = (await compRes.json()) as { items?: AssignmentCompletion[] };
            nextCompletions[a.assignment_id] = compData.items ?? [];
          } else {
            nextUnread[a.assignment_id] = true;
          }
        }),
      );
      if (signal.aborted) return;
      // Everything for this athlete lands together, tagged with the athlete it was read for.
      setGaps(gapsData.items ?? []);
      setAssignments(items);
      setWorkouts(issuedWorkouts);
      setCompletionsByAssignment(nextCompletions);
      setCompletionsUnread(nextUnread);
      setLoadedFor(athleteId);
      setProgressionUnreadable(false);
      // A failure that names ANOTHER athlete ("(this was for ...)") belongs to a write the coach
      // moved on from; this athlete's load landing must not wipe it (TRAIN-1 review).
      setErrorMessage((current) => (/\(this was for [^)]*\)$/.test(current) ? current : ''));
    } catch (error) {
      // A superseded or unmounted load is not something a coach needs to
      // read: it was cancelled on purpose. Swallowing it HERE, rather than in
      // each of the five callers, is what keeps every caller's own catch
      // reporting genuine failures exactly as it did before -- a real refusal
      // or a dead network still reaches errorMessage.
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
      // Clear, not keep: what is on screen may be the PREVIOUS athlete's.
      setGaps([]);
      setAssignments([]);
      setWorkouts([]);
      setCompletionsByAssignment({});
      setCompletionsUnread({});
      setLoadedFor(athleteId);
      setProgressionUnreadable(true);
      throw error;
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        await reloadAthleteData(selectedAthlete);
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load progression data.');
      }
    })();
    // Unmount, and a selection change while a write-triggered reload is in
    // flight: reloadAthleteData supersedes its own predecessor, but nothing
    // else would cancel a chain when this page goes away.
    return () => athleteLoadRef.current?.abort();
  }, [selectedAthlete, reloadAthleteData]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      if (!selectedAthlete) {
        setActiveHold({ athleteId: '', hold: null });
        return;
      }
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/training-holds?athlete_id=${encodeURIComponent(selectedAthlete)}&status=active`,
          { credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setActiveHold({ athleteId: selectedAthlete, hold: 'unreadable' });
          return;
        }
        const payload = (await response.json().catch(() => ({}))) as { holds?: ActiveHoldSummary[] };
        if (controller.signal.aborted) return;
        setActiveHold({ athleteId: selectedAthlete, hold: payload.holds?.[0] ?? null });
      } catch (error) {
        // An ABORT must not write anything -- this read was superseded by the
        // next athlete's, and writing here would be the previous athlete's
        // answer landing on the current athlete.
        //
        // ANY OTHER FAILURE IS SAID OUT LOUD. This used to write `hold: null`,
        // which renders as no banner, which on this page reads as "this
        // athlete is not held" -- the precise failure the previous version of
        // this comment named and then performed: a coach who cannot see an
        // active hold puts a child who is not cleared back into contact work.
        // A silent absence and a real absence must not look the same here.
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setActiveHold({ athleteId: selectedAthlete, hold: 'unreadable' });
      }
    })();
    return () => controller.abort();
  }, [selectedAthlete]);

  const handleWhy = async (gapId: string) => {
    setOpenWhy((current) => {
      const next = new Set(current);
      if (next.has(gapId)) next.delete(gapId); else next.add(gapId);
      return next;
    });
    if (justification.athleteId === selectedAthlete && (justification.items || justification.unreadable)) return;
    const athleteId = selectedAthlete;
    try {
      const res = await fetch(
        `${apiBase()}/api/pilot/progression/gap-justification?athlete_id=${encodeURIComponent(athleteId)}`,
        { credentials: 'include' },
      );
      if (!res.ok) throw new Error('Unable to read the justification.');
      const data = (await res.json()) as { items?: GapJustificationItem[] };
      // 21C-F6: a late answer for another athlete is dropped, so it cannot replace the one the
      // selected athlete's row is waiting for.
      if (selectedAthleteRef.current !== athleteId) return;
      setJustification({ athleteId, items: data.items ?? [], unreadable: false });
    } catch {
      if (selectedAthleteRef.current !== athleteId) return;
      setJustification({ athleteId, items: null, unreadable: true });
    }
  };

  // A write for an athlete the coach has since moved on from (TRAIN-1, 16E-F1/F2, 20C-F10). Its
  // SUCCESS changes nothing on screen: no form reset, no reload under the new athlete. Its FAILURE
  // is still said, with the athlete it was for named, so nobody believes it was saved.
  const failureFor = (athleteId: string, message: string) => {
    if (selectedAthleteRef.current === athleteId) return message;
    const name = roster.find((row) => row.athlete_id === athleteId)?.full_name;
    return `${message} (this was for ${name || athleteId})`;
  };

  const handleCreateGap = async () => {
    if (!selectedAthlete || !newGap.gap_description) {
      setErrorMessage('Please select athlete and describe gap');
      return;
    }
    const athleteId = selectedAthlete;
    setBusy(true);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/progression/gaps`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: athleteId,
          gap_type: newGap.gap_type,
          gap_description: newGap.gap_description,
          severity: newGap.severity,
          detected_from: 'coach_observation',
        }),
      });
      if (!res.ok) throw new Error('Failed to create gap');
      // Saved, but the coach is on another athlete now: nothing here is theirs to reset or reload.
      if (selectedAthleteRef.current !== athleteId) return;
      setShowGapForm(false);
      setNewGap(EMPTY_GAP);
      await reloadAthleteData(athleteId);
    } catch (error) {
      setErrorMessage(failureFor(athleteId, error instanceof Error ? error.message : 'Failed to create gap'));
    } finally {
      setBusy(false);
    }
  };

  const handleAssignDrill = async () => {
    // A note about the LAST assignment does not stand beside a new attempt.
    setAssignError(null);
    setDisplacedRefusal(null);
    setAssignedUnderHold(null);
    setAssignedNotes(null);
    if (!selectedAthlete || !assignForm.gap_id || !assignForm.drill_id) {
      setAssignError({ athleteId: selectedAthlete, gapId: assignForm.gap_id, drillId: assignForm.drill_id, message: 'Select a gap and a drill from this gym\'s library' });
      return;
    }
    // Never send a drill the list no longer offers.
    const chosenDrill = drills.find((d) => d.drill_id === assignForm.drill_id);
    if (!chosenDrill || chosenDrill.needs_cue) {
      setAssignForm((prev) => ({ ...prev, drill_id: '' }));
      setClearedDrillNote(chosenDrill
        ? `"${chosenDrill.name}" was cleared: it now needs a coaching cue.`
        : 'The chosen drill was cleared: it is no longer in the gym\'s drill list.');
      return;
    }
    const athleteId = selectedAthlete;
    const submittedEpoch = selectionEpochRef.current;
    setBusy(true);
    try {
      // drill_id and nothing that names the drill in words -- the server
      // snapshots the wording from the drill, and refuses a request that tries
      // to supply it.
      const body: Record<string, unknown> = {
        gap_id: assignForm.gap_id,
        athlete_id: athleteId,
        drill_id: assignForm.drill_id,
        drill_difficulty: assignForm.drill_difficulty,
      };
      if (assignForm.frequency_per_week) body.frequency_per_week = Number(assignForm.frequency_per_week);
      if (assignForm.due_date) body.due_date = assignForm.due_date;

      const res = await fetch(`${apiBase()}/api/pilot/progression/assignments`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || 'Failed to assign drill');
      }
      // OD-2026-10-06-024 ruling 1: the assignment went through whether or not
      // the athlete is held; the answer says if they are. A hold the banner's
      // own read did not know about (placed since) joins the banner too.
      // An answer that cannot be read is not "no warning": the write is
      // committed and this answer is the only fresh hold read, so it says unknown.
      const assigned = (await res.json().catch(() => null)) as { hold_warning?: unknown; app_notes?: unknown } | null;
      // 21C-F4: a reply for an athlete who is no longer on screen changes nothing on screen. The
      // hold notice, the notes and the hold banner are single slots: writing A's here would
      // replace B's. A's hold is read again when the coach goes back to A.
      if (selectedAthleteRef.current !== athleteId) return;
      const warned = assigned && typeof assigned === 'object' ? holdWarningFrom(assigned.hold_warning) : 'unreadable';
      setAssignedUnderHold(warned ? { athleteId, hold: warned } : null);
      // app_notes is absent below sparring (nothing to show), and null when the
      // notes could not be checked. An answer that cannot be read at all says
      // the notes could not be checked too: unknown is never none.
      if (!assigned || typeof assigned !== 'object') {
        setAssignedNotes({ athleteId, answer: 'not_checked' });
      } else if ('app_notes' in assigned) {
        setAssignedNotes({ athleteId, answer: readNotesAnswer(assigned.app_notes) });
      }
      if (warned && warned !== 'unreadable') setActiveHold({ athleteId, hold: warned });
      setShowAssignForm(false);
      playGymSound('card');
      if (instruction.openKey?.startsWith('picked:')) instruction.close({ returnFocus: false });
      setAssignForm(EMPTY_ASSIGN);
      await reloadAthleteData(athleteId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to assign drill';
      // Beside the button only while the form that sent it is still there with that drill. Otherwise
      // (another athlete, away and back, or the drill cleared) it is said at the top, naming both.
      if (selectionEpochRef.current === submittedEpoch && selectedDrillRef.current?.id === chosenDrill.drill_id) {
        setAssignError({ athleteId, gapId: assignForm.gap_id, drillId: assignForm.drill_id, message });
      } else {
        const name = roster.find((row) => row.athlete_id === athleteId)?.full_name || athleteId;
        setDisplacedRefusal({ reason: message, drillName: chosenDrill.name, athleteName: name, athleteId });
      }
    } finally {
      setBusy(false);
    }
  };

  // One request saves the log and verifies it (route: record, then verify).
  // verified:true is sent on purpose: verify alone is stored as disputed.
  const handleLogWatched = async (assignmentId: string) => {
    if (!selectedAthlete || !watched || watched.assignmentId !== assignmentId) return;
    const athleteId = selectedAthlete;
    const { reps, notes, key } = watched;
    const repsNumber = reps.trim() === '' ? undefined : Number(reps);
    if (repsNumber !== undefined && (!Number.isInteger(repsNumber) || repsNumber < 0 || repsNumber > 100000)) {
      setWatchedFailure({ assignmentId, message: 'Reps must be a whole number, or left empty.' });
      return;
    }
    setBusy(true);
    setWatchedFailure(null);
    setWatchedSavedEarlier(null);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/progression/completions`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignment_id: assignmentId,
          athlete_id: athleteId,
          reps_completed: repsNumber,
          notes: notes.trim() || undefined,
          completion_key: key || undefined,
          verify: true,
          verified: true,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        // The first save may have landed with its answer lost: show what is stored.
        if (err.code === 'COMPLETION_KEY_REUSED') {
          if (selectedAthleteRef.current !== athleteId) return;
          // The form closes, so the line is drawn on the card, outside it.
          setWatched(null);
          setWatchedSavedEarlier(assignmentId);
          await reloadAthleteData(athleteId);
          return;
        }
        throw new Error(err.error || 'Not saved. Try again.');
      }
      if (selectedAthleteRef.current !== athleteId) return;
      setWatched(null);
      await reloadAthleteData(athleteId);
    } catch (error) {
      setWatchedFailure({ assignmentId, message: error instanceof Error ? error.message : 'Not saved. Try again.' });
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async (completion: AssignmentCompletion, verified: boolean) => {
    if (!selectedAthlete) return;
    const athleteId = selectedAthlete;
    setBusy(true);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/progression/completions`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          completion_id: completion.completion_id,
          athlete_id: athleteId,
          verify: true,
          verified,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || 'Verify failed');
      }
      if (selectedAthleteRef.current !== athleteId) return;
      await reloadAthleteData(athleteId);
    } catch (error) {
      setErrorMessage(failureFor(athleteId, error instanceof Error ? error.message : 'Verify failed'));
    } finally {
      setBusy(false);
    }
  };

  // The first press on "Cancel assignment" only opens the question, and puts
  // focus on the safe answer. Keeping the work hands focus back to the button
  // that asked, the same courtesy the instruction toggles give.
  const askToCancel = (assignmentId: string) => {
    setCancelFailure(null);
    setCancelNotice('');
    setConfirmingCancel(assignmentId);
    window.requestAnimationFrame(() => document.getElementById(`cancel-keep-${assignmentId}`)?.focus());
  };

  const keepAssignment = (assignmentId: string) => {
    setCancelFailure(null);
    setConfirmingCancel(null);
    window.requestAnimationFrame(() => document.getElementById(`cancel-assignment-${assignmentId}`)?.focus());
  };

  const handleCancelAssignment = async (assignment: DrillAssignment, name: string) => {
    const athleteId = selectedAthlete;
    if (!athleteId) return;
    const { assignment_id: assignmentId } = assignment;
    setBusy(true);
    setCancelling(assignmentId);
    setCancelFailure(null);
    try {
      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/progression/assignments/cancel`, {
          credentials: 'include',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assignment_id: assignmentId, athlete_id: athleteId }),
        });
      } catch (error) {
        console.error({ event: 'assignment-cancel-failed', assignmentId, error });
        setCancelFailure({ assignmentId, message: cancelFailureMessage(null) });
        return;
      }

      // A FAILED CANCEL CHANGES NOTHING ON SCREEN. The card keeps the status
      // the server last reported and the question stays open, so the coach can
      // try again or keep the work. The page never marks work cancelled on its
      // own say-so -- only the reload below, after the server agreed, does.
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { code?: unknown };
        console.error({
          event: 'assignment-cancel-failed',
          assignmentId,
          status: response.status,
          ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
        });
        setCancelFailure({ assignmentId, message: cancelFailureMessage(response.status) });
        return;
      }

      setConfirmingCancel(null);
      // The coach moved to another athlete while this was in flight. The
      // cancel still happened, but this screen is somebody else's now and
      // their own load is already running -- reloading this athlete here would
      // put their list under the new name.
      if (selectedAthleteRef.current !== athleteId) return;
      setCancelNotice(
        `${name} is cancelled. The athlete is no longer expected to do it; completions already logged are kept.`,
      );
      try {
        await reloadAthleteData(athleteId);
      } catch {
        // Said as what it is: the cancel landed, the refresh did not. The card
        // still shows the old status, and the coach must not read that as the
        // cancel having failed.
        setErrorMessage(
          'The work was cancelled, but the list could not be reloaded to show it. Reload this athlete to see where it stands.',
        );
      }
    } finally {
      setCancelling(null);
      setBusy(false);
    }
  };

  // Staff move a gap on: defer it, mark it done, or reopen a deferred one. The card shows the new
  // status only after the server agreed and the list was read again; a refused move changes nothing.
  // A move that did not happen is said where the coach is looking (TRAIN-3 PR c, 30C-F4): on the
  // gap's card while that athlete is on screen, otherwise in the page's error line with the athlete
  // named, as create and assign do (failureFor).
  const reportGapMoveFailure = (athleteId: string, gapId: string, message: string) => {
    if (selectedAthleteRef.current === athleteId) {
      setGapMoveFailure({ gapId, message });
    } else {
      setErrorMessage(failureFor(athleteId, message));
    }
  };

  const handleMoveGap = async (gapId: string, action: 'defer' | 'complete' | 'reopen') => {
    const athleteId = selectedAthlete;
    if (!athleteId) return;
    setBusy(true);
    setMovingGap(gapId);
    setGapMoveFailure(null);
    try {
      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/progression/gaps/status`, {
          credentials: 'include',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ gap_id: gapId, athlete_id: athleteId, action }),
        });
      } catch (error) {
        console.error({ event: 'gap-move-failed', gapId, error });
        reportGapMoveFailure(athleteId, gapId, gapMoveFailureMessage(null));
        return;
      }
      if (!response.ok) {
        console.error({ event: 'gap-move-failed', gapId, status: response.status });
        reportGapMoveFailure(athleteId, gapId, gapMoveFailureMessage(response.status));
        return;
      }
      if (selectedAthleteRef.current !== athleteId) return;
      try {
        await reloadAthleteData(athleteId);
      } catch {
        setErrorMessage('The gap was moved, but the list could not be reloaded to show it. Reload this athlete to see where it stands.');
      }
    } finally {
      setMovingGap(null);
      setBusy(false);
    }
  };

  // The lists below are the selected athlete's only once their read has landed (loadedFor); until
  // then they are a loading line, never the previous athlete's rows and never "none yet".
  const dataCurrent = loadedFor === selectedAthlete;
  const startDays = useGapStartDays(dataCurrent ? selectedAthlete : '', gaps);
  const gapResults = useGapResults(dataCurrent ? selectedAthlete : '', gaps, startDays);
  const openGaps = (dataCurrent ? gaps : []).filter(
    (g) => g.status === 'identified' || g.status === 'assigned' || g.status === 'in_progress',
  );

  // A hold read for somebody else is not shown at all. See the note on the
  // activeHold state for why this is matched at render rather than cleared on
  // switch.
  const shownHold = activeHold.athleteId === selectedAthlete ? activeHold.hold : null;
  const shownAssignedUnderHold = assignedUnderHold?.athleteId === selectedAthlete ? assignedUnderHold.hold : null;
  const shownAssignedNotes = assignedNotes?.athleteId === selectedAthlete ? assignedNotes.answer : null;

  const onLibraryPick = (drillId: string) => {
    // Instructions opened for the previous pick describe a drill that is no
    // longer the one being assigned.
    if (instruction.openKey?.startsWith('picked:')) instruction.close({ returnFocus: false });
    const d = drills.find((x) => x.drill_id === drillId);
    if (!d) {
      setAssignForm((prev) => ({ ...prev, drill_id: '' }));
      return;
    }
    setAssignForm((prev) => ({
      ...prev,
      drill_id: d.drill_id,
      drill_difficulty: d.difficulty || 'intermediate',
    }));
  };

  // The drill the coach picked, so its wording can be SHOWN -- as what the
  // athlete will read -- without being editable.
  const pickedDrill = drills.find((d) => d.drill_id === assignForm.drill_id) ?? null;
  const blockedDrills = drills.filter((d) => d.needs_cue);
  const allDrillsBlocked = drills.length > 0 && blockedDrills.length === drills.length;
  const shownAssignError = assignError && assignError.athleteId === selectedAthlete
    && assignError.gapId === assignForm.gap_id && assignError.drillId === assignForm.drill_id ? assignError.message : '';
  const pickedKey = pickedDrill ? `picked:${pickedDrill.drill_id}` : null;
  const pickedOpen = pickedKey !== null && instruction.openKey === pickedKey;

  // Before assigning: the exact reference version this gym adopted, by the
  // pointer the operational drill carries -- never a name match.
  const togglePickedInstructions = () => {
    if (!pickedDrill?.reference_drill_id || !pickedKey) return;
    if (pickedOpen) {
      instruction.close();
      return;
    }
    const referenceDrillId = pickedDrill.reference_drill_id;
    instruction.open(pickedKey, 'assign-picked-instructions', (signal) => readReferenceInstruction(referenceDrillId, signal));
  };

  // After assigning: the instruction the assignment links to, resolved on the
  // server from the assignment itself -- so a drill the gym has since retired
  // still opens, at the version the work was assigned against.
  const toggleAssignmentInstructions = (assignmentId: string) => {
    const key = `assignment:${assignmentId}`;
    if (instruction.openKey === key) {
      instruction.close();
      return;
    }
    instruction.open(key, `assignment-instructions-${assignmentId}`, (signal) => readAssignmentInstruction(assignmentId, signal));
  };

  /* A-FIN-06 review fix. The cancel route this page posts to admits coach,
     admin and organization_admin, and every read the page makes answers an
     organization admin as well -- the roster, gaps, assignments, completions,
     suggestions and the hold read. The SURFACE was still gated to ['coach'],
     so an Admin the server authorizes had no way to reach the control through
     the product. Opening the gate is the whole correction: nothing below
     branches on role, so an admin gets this page exactly as a coach does, and
     the server's own checks are untouched.

     'admin' is the ORGANIZATION administrator bucket -- roleSession.ts folds
     organization_admin into it -- and deliberately not platform_owner, which
     assertActorCanAccessAthlete refuses by name, so every athlete-scoped read
     behind this page would bounce it. */
  return (
    <RoleStandaloneView roleLabel="Coach Workspace" routeLabel="/coach/progression-intelligence" allowedRoles={['coach', 'admin']} room="floor" showShellHeader={false}>
      <div ref={room} {...as(s.room, 'space-y-[var(--s5)]')}>
        <header {...as(s.beam, 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]')}>
          <p className="t-eyebrow">Closed-Loop Progression Intelligence</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)]">Progression Intelligence</h1>
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            Detect performance gaps, assign drills, and track athlete completion and progression.
          </p>
          {/* --restricted-ink, not --locked-ink: see sports-medicine, where
              the same correction is made and the reason written out. */}
          {errorMessage ? <p {...as(`${s.wrong} text-[var(--restricted-ink)]`, 'mt-[var(--s3)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]', true)}>{errorMessage}</p> : null}
          {displacedRefusal ? (
            <p {...as(`${s.wrong} text-[var(--restricted-ink)]`, 'mt-[var(--s3)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]', true)}>
              {displacedRefusal.reason} Drill: {displacedRefusal.drillName} (this was for {displacedRefusal.athleteName})
            </p>
          ) : null}
        </header>

        {/* Athlete Selector — roster first, free-text fallback for edge IDs */}
        <div {...as(s.collar, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
          <div className="field">
            <label htmlFor="athlete-select" className="t-label">Select Athlete</label>
            {rosterRead === 'loading' && rosterAttempt === 0 && (
              <p className="t-muted" role="status" data-testid="roster-loading">Loading your roster…</p>
            )}
            {(rosterRead === 'failed' || (rosterRead === 'loading' && rosterAttempt > 0)) && (
              <div role="status" data-testid="roster-unread" className="space-y-[var(--s2)]">
                <p className="t-body text-[color:var(--bone-300)]">
                  {rosterRead === 'failed' ? 'Your roster could not be loaded.' : 'Loading your roster…'}
                </p>
                <button
                  ref={rosterRetryRef}
                  type="button"
                  className="btn btn--ghost"
                  aria-disabled={rosterRead === 'loading'}
                  onClick={() => {
                    if (rosterRead !== 'failed') return;
                    setRosterRead('loading');
                    setRosterAttempt((n) => n + 1);
                  }}
                >
                  Try again
                </button>
              </div>
            )}
            {roster.length > 0 ? (
              <select
                id="athlete-select"
                value={selectedAthlete}
                onChange={(e) => chooseAthlete(e.target.value)}
                className="select"
              >
                <option value="">Choose from roster…</option>
                {/* An athlete the coach typed or arrived with before the roster answered stays the
                    choice, shown as typed, until they pick someone else. */}
                {selectedAthlete && !roster.some((athlete) => athlete.athlete_id === selectedAthlete) && (
                  <option value={selectedAthlete}>{selectedAthlete}</option>
                )}
                {roster.map((athlete) => (
                  <option key={athlete.athlete_id} value={athlete.athlete_id}>
                    {athlete.full_name || athlete.athlete_id}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="athlete-select"
                type="text"
                placeholder="Type the athlete's ID."
                value={selectedAthlete}
                onChange={(e) => chooseAthlete(e.target.value)}
                className="input"
              />
            )}
          </div>
        </div>

        {suggestions.filter((item) => !dismissedSuggestions.has(suggestionKey(item))).length > 0 && (
          <section data-kept="" {...as(s.part, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
            <h2 {...as(s.name, 't-command text-[length:var(--t-lg)]')}>Suggested Gaps</h2>
            <p {...as(s.says, 't-body mt-[var(--s2)] text-[color:var(--bone-300)]', true)} style={behind ? undefined : { fontSize: 'var(--t-sm)' }}>
              Deterministic rules over records the gym already keeps — readiness scores gym staff entered, training days,
              overdue assignments, and session load. Training load jumped means the last 7 days&apos; session load
              (RPE × minutes) is at least twice the athlete&apos;s usual week over the 4 weeks before; it is a prompt
              to look, not a limit or a diagnosis. Load up, wellness down is that same jump while, over the same
              weeks, check-in energy fell or soreness rose by a point or more (last 7 days against the 28 before,
              at least 2 check-ins each) or readiness fell (its usual two-week halves); it offers a lighter week for you to weigh, not an order.
              Nothing here reaches an athlete unless you confirm it as a gap.
              Items with a warning about a hold, restriction or limit come first, then newest; being first does not
              mean act. A warning never blocks. Items waiting on data are listed last.
              Dismissing hides a suggestion for this visit only.
            </p>
            <ul {...as(s.strips, 'mt-[var(--s4)] space-y-[var(--s3)]')}>
              {suggestions
                .filter((item) => !dismissedSuggestions.has(suggestionKey(item)))
                .map((item, index, shown) => {
                  const key = suggestionKey(item);
                  const blocked = (item.blocked?.length ?? 0) > 0;
                  // The server sends the waiting items last; head them once.
                  const firstWaiting = blocked && (index === 0 || (shown[index - 1].blocked?.length ?? 0) === 0);
                  return (
                    <Fragment key={key}>
                      {firstWaiting && (
                        <li {...as(s.waitingOn, 't-label')}>Waiting on data — these cannot be confirmed yet.</li>
                      )}
                      <li {...as(blocked ? `${s.printed} ${s.held}` : s.printed, 'mat-paper rounded-[var(--r-md)] p-[var(--s4)]', true)}>
                        <div className="flex flex-wrap items-center gap-[var(--s3)]">
                          <span className="badge badge--monitor"><i aria-hidden="true">◉</i>{blocked ? 'waiting on data' : 'suggested'}</span>
                          <span className="t-body font-semibold">{item.full_name}</span>
                          <span className="t-label">
                            {blocked ? 'Training load check' : SUGGESTION_RULE_LABEL[item.rule] ?? item.rule}
                          </span>
                        </div>
                        <p {...as(s.reads, 't-body mt-[var(--s2)]')} style={behind ? undefined : { fontSize: 'var(--t-sm)' }}>{item.suggested_description}</p>
                        {item.blocked?.map((line) => (
                          <p key={line} {...as(s.reads, 't-body mt-[var(--s2)]')} style={behind ? undefined : { fontSize: 'var(--t-sm)' }}>Missing: {line}</p>
                        ))}
                        {item.warnings?.map((line) => (
                          <p key={line} {...as(`${s.reads} ${s.first}`, 't-body mt-[var(--s2)]')} style={behind ? undefined : { fontSize: 'var(--t-sm)' }}>Warning: {line}</p>
                        ))}
                        <div {...as(s.acts, 'mt-[var(--s3)] flex gap-[var(--s2)]')}>
                          <button
                            type="button"
                            className="btn"
                            disabled={blocked || confirmingSuggestion === key}
                            onClick={() => void handleConfirmSuggestion(item)}
                          >
                            {confirmingSuggestion === key ? 'Confirming…' : 'Confirm as gap'}
                          </button>
                          <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={() => setDismissedSuggestions((current) => new Set([...current, key]))}
                          >
                            Dismiss
                          </button>
                        </div>
                      </li>
                    </Fragment>
                  );
                })}
            </ul>
          </section>
        )}

        {selectedAthlete && (
          <>
            {shownHold && <HoldStatusNotice hold={shownHold} behind={behind} />}

            {/* What a coach picked from a list of options, and a list for work no gap names (ALGO-IMPROVE 15c-3). */}
            <section {...as(s.part, 'space-y-[var(--s4)]')}>
              <h2 {...as(s.name, 't-command text-[length:var(--t-lg)]')}>Options for this athlete</h2>
              <GapOpenChoices athleteId={selectedAthlete} behaviours={behaviourNames} cards={optionCards} />
              <GapOptions athleteId={selectedAthlete} gapId={null} gapName="no gap" behaviours={behaviourNames} cards={optionCards} />
            </section>

            {/* Progression Gaps Section */}
            <section {...as(s.part, 'space-y-[var(--s4)]')}>
              <div {...as(s.head, 'flex items-center justify-between gap-[var(--s3)]')}>
                <h2 {...as(s.name, 't-command text-[length:var(--t-lg)]')}>Progression Gaps ({!dataCurrent ? '…' : progressionUnreadable ? 'unavailable' : gaps.length})</h2>
                <div {...as(s.acts, 'flex gap-[var(--s2)]')}>
                  <button
                    type="button"
                    onClick={() => {
                      // Collapsing the form takes the picked drill's preview with it.
                      if (showAssignForm && instruction.openKey?.startsWith('picked:')) {
                        instruction.close({ returnFocus: false });
                      }
                      setAssignError(null);
                      setClearedDrillNote('');
                      if (!showAssignForm) reloadDrills();
                      setShowAssignForm((v) => !v);
                      if (!showAssignForm && openGaps.length === 1) {
                        setAssignForm((prev) => ({ ...prev, gap_id: openGaps[0].gap_id }));
                      }
                    }}
                    className="btn btn--ghost"
                    disabled={busy || openGaps.length === 0}
                  >
                    {showAssignForm ? 'Cancel assign' : 'Assign drill'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowGapForm(!showGapForm)}
                    className="btn btn--ghost"
                    disabled={busy}
                  >
                    {showGapForm ? 'Cancel' : '+ Add Gap'}
                  </button>
                </div>
              </div>

              {/* OD-2026-10-06-024 ruling 1: told beside the action, after the
                  fact, and nothing was blocked. Stays up after the form closes. */}
              {shownAssignedUnderHold && shownAssignedUnderHold !== 'unreadable' && (
                <p role="status" {...as(s.note, 't-body font-semibold', true)}>
                  Drill assigned. This athlete has an active training hold ({HOLD_SCOPE_LABEL[shownAssignedUnderHold.scope]}).
                  Assigning was NOT blocked; confirm the hold&apos;s scope covers this drill.
                </p>
              )}
              {shownAssignedUnderHold === 'unreadable' && (
                <p role="status" {...as(s.note, 't-body font-semibold', true)}>
                  Drill assigned. Whether this athlete is under a training hold could not be read; check the
                  training holds record.
                </p>
              )}
              {shownAssignedNotes && (
                <div data-testid="assignment-app-notes">
                  <AppNotesList answer={shownAssignedNotes} />
                </div>
              )}

              {showGapForm && (
                <div {...as(`mat-leather ${s.form}`, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)] space-y-[var(--s3)]')}>
                  <div className="field">
                    <label htmlFor="gap-type-select" className="t-label">Gap Type</label>
                    <select
                      id="gap-type-select"
                      value={newGap.gap_type}
                      onChange={(e) => setNewGap({ ...newGap, gap_type: e.target.value })}
                      className="select"
                    >
                      <option value="technique">Technique</option>
                      <option value="strength">Strength</option>
                      <option value="endurance">Endurance</option>
                      <option value="skill">Skill</option>
                      <option value="mental">Mental</option>
                      <option value="tactical">Tactical</option>
                      <option value="recovery">Recovery</option>
                      <option value="life_skill">Life skill</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="gap-desc-textarea" className="t-label">Description (the athlete reads this)</label>
                    <textarea
                      id="gap-desc-textarea"
                      value={newGap.gap_description}
                      onChange={(e) => setNewGap({ ...newGap, gap_description: e.target.value })}
                      placeholder="Say it the way you would say it to the athlete..."
                      className="textarea"
                      rows={3}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="severity-select" className="t-label">Severity</label>
                    <select
                      id="severity-select"
                      value={newGap.severity}
                      onChange={(e) => setNewGap({ ...newGap, severity: e.target.value })}
                      className="select"
                    >
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="critical">Critical</option>
                    </select>
                  </div>
                  <button type="button" onClick={() => void handleCreateGap()} className="btn w-full" disabled={busy}>
                    Create Gap
                  </button>
                </div>
              )}

              {/* Since W-D3 an assignment requires a drill from this gym's
                  library. So the form is only worth showing when there IS one
                  to pick -- a form whose only submit can never succeed is a
                  dead end dressed as a control. The two empty cases are told
                  apart deliberately: "the list did not load" and "your gym has
                  no drills" call for different actions, and conflating them
                  would send a coach to add drills that already exist. */}
              {showAssignForm && drillsLoadFailed && (
                <div {...as(`mat-leather ${s.form}`, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <p className="t-body text-[color:var(--bone-300)]">
                    The gym&apos;s drill library did not load, so a drill cannot be assigned right now. This is a
                    failure to load, not an empty library.
                  </p>
                  <button
                    type="button"
                    className="btn btn--ghost mt-[var(--s3)]"
                    onClick={() => {
                      setDrillsLoadFailed(false);
                      reloadDrills();
                    }}
                  >
                    Try again
                  </button>
                </div>
              )}

              {/* Not answered yet: say only that. */}
              {showAssignForm && !drillsLoaded && !drillsLoadFailed && (
                <div {...as(`mat-leather ${s.form}`, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                  <p className="t-body text-[color:var(--bone-300)]">Loading the gym&apos;s drills…</p>
                </div>
              )}

              {/* Outside the form card: removing the only drill takes the card away. */}
              {showAssignForm && clearedDrillNote && <p role="status" {...as(s.note, 't-body font-semibold', true)}>{clearedDrillNote}</p>}

              {showAssignForm && drillsLoaded && drills.length === 0 && (
                <div {...as(`mat-leather ${s.form}`, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)] space-y-[var(--s2)]')}>
                  <p className="t-body text-[color:var(--bone-300)]">
                    This gym has no drills to assign yet. Every assignment is built from a drill in the gym&apos;s own
                    library -- add one there, or promote one from the reference library, and it will appear here.
                  </p>
                  <Link href="/coach/drills" className="t-label">Open the Drill Library</Link>
                </div>
              )}

              {showAssignForm && !drillsLoadFailed && drills.length > 0 && (
                <div {...as(`mat-leather ${s.form}`, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)] space-y-[var(--s3)]')}>
                  {/* The hold, beside the Assign controls (OD-2026-10-06-024
                      ruling 1). A warning only: the form below is unchanged. */}
                  {shownHold && <HoldStatusNotice hold={shownHold} behind={behind} />}
                  <div className="field">
                    <label htmlFor="assign-gap" className="t-label">Gap</label>
                    <select
                      id="assign-gap"
                      value={assignForm.gap_id}
                      onChange={(e) => { setAssignError(null); setAssignForm((prev) => ({ ...prev, gap_id: e.target.value })); }}
                      className="select"
                      disabled={busy}
                    >
                      <option value="">Select gap…</option>
                      {openGaps.map((g) => (
                        <option key={g.gap_id} value={g.gap_id}>
                          [{g.gap_type.replaceAll('_', ' ')}, {g.severity}] {g.gap_description.slice(0, 80)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="library-pick" className="t-label">Drill</label>
                    <select
                      id="library-pick"
                      value={assignForm.drill_id}
                      onChange={(e) => { setAssignError(null); setClearedDrillNote(''); onLibraryPick(e.target.value); }}
                      className="select"
                      required
                      disabled={busy}
                      aria-describedby={blockedDrills.length > 0 ? 'assign-blocked-drills' : undefined}
                    >
                      <option value="">Select a drill…</option>
                      {drills.map((d) => (
                        <option key={d.drill_id} value={d.drill_id} disabled={d.needs_cue}>
                          {d.name} ({d.difficulty}){d.needs_cue ? ', needs a cue' : ''}
                        </option>
                      ))}
                    </select>
                    {blockedDrills.length > 0 && (
                      <p id="assign-blocked-drills" className="t-muted text-[length:var(--t-xs)]">
                        {allDrillsBlocked ? 'No drill can be assigned yet. Each needs' : `Cannot be assigned until ${blockedDrills.length === 1 ? 'it has' : 'they have'}`}{' '}
                        a coaching cue: {blockedDrills.map((d) => d.name).join('; ')}. Add one in the{' '}
                        <Link href="/coach/drills" className="underline">Drill Library</Link>.
                      </p>
                    )}
                  </div>
                  {/* Read-only, and that is the point: this is the wording the
                      athlete will see, taken from the drill. It used to be two
                      editable fields whose typed text replaced the drill's own. */}
                  {pickedDrill && (
                    <div className="field">
                      <p className="t-label">What the athlete will see</p>
                      <p className="font-semibold text-[color:var(--bone-100)]">{pickedDrill.name}</p>
                      {pickedDrill.focus && (
                        <p className="t-body text-[color:var(--bone-300)]">{pickedDrill.focus}</p>
                      )}
                      {/* The full drill, read before it is assigned: safety,
                          scaling, stop rules. A drill this gym wrote itself has
                          no reference instruction, and says so. */}
                      {pickedDrill.reference_drill_id ? (
                        <div>
                          <button
                            type="button"
                            id="assign-picked-instructions"
                            className="btn btn--ghost"
                            aria-expanded={pickedOpen}
                            aria-label={`${pickedOpen ? 'Hide' : 'View'} instructions: ${pickedDrill.name}`}
                            onClick={togglePickedInstructions}
                          >
                            {pickedOpen ? 'Hide instructions' : 'View instructions'}
                          </button>
                          {pickedOpen && (
                            <CoachInstructionPanel loading={instruction.loading} failed={instruction.failed} opened={instruction.opened} />
                          )}
                        </div>
                      ) : (
                        <p className="t-muted text-[length:var(--t-xs)]">
                          Written by this gym, so there are no reference instructions to open.
                        </p>
                      )}
                    </div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-[var(--s3)]">
                    <div className="field">
                      <label htmlFor="drill-diff" className="t-label">Difficulty</label>
                      <select
                        id="drill-diff"
                        className="select"
                        value={assignForm.drill_difficulty}
                        onChange={(e) => setAssignForm((prev) => ({ ...prev, drill_difficulty: e.target.value }))}
                      >
                        <option value="beginner">Beginner</option>
                        <option value="intermediate">Intermediate</option>
                        <option value="advanced">Advanced</option>
                        <option value="elite">Elite</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="freq" className="t-label">Frequency / week</label>
                      <input
                        id="freq"
                        type="number"
                        min={1}
                        className="input"
                        value={assignForm.frequency_per_week}
                        onChange={(e) => setAssignForm((prev) => ({ ...prev, frequency_per_week: e.target.value }))}
                        placeholder="e.g. 3"
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="due" className="t-label">Due date</label>
                      <input
                        id="due"
                        type="date"
                        className="input"
                        value={assignForm.due_date}
                        onChange={(e) => setAssignForm((prev) => ({ ...prev, due_date: e.target.value }))}
                      />
                    </div>
                  </div>
                  {shownAssignError && (
                    <p ref={assignErrorRef} role="alert" tabIndex={-1} className="t-body font-semibold text-[var(--restricted-ink)]">
                      {shownAssignError}
                    </p>
                  )}
                  <button type="button" onClick={() => void handleAssignDrill()} className="btn w-full" disabled={busy || allDrillsBlocked}>
                    Assign drill
                  </button>
                </div>
              )}

              {/* Always mounted, so a screen reader is already listening when a line is written into it. */}
              <div data-surface="kiosk" {...(behind ? { className: s.heard } : {})}>
                <p role="status" data-testid="gap-results-notice" className="t-body text-[color:var(--bone-300)]">{gapResults.notice}</p>
              </div>
              <div {...as(s.patches, 'space-y-[var(--s3)]')}>
                {!dataCurrent ? (
                  <p {...as(s.note, 't-body text-[color:var(--bone-300)]', true)} data-testid="gaps-loading">Loading…</p>
                ) : progressionUnreadable ? (
                  <p {...as(`${s.note} ${s.unread}`, 't-body text-[color:var(--bone-300)]', true)} data-testid="gaps-unreadable">
                    This athlete&rsquo;s gaps could not be read, so this cannot say whether they have any.
                  </p>
                ) : gaps.length === 0 ? (
                  <p {...as(s.note, 't-body text-[color:var(--bone-300)]', true)}>No gaps identified yet.</p>
                ) : (<>
                  {gaps.map((gap) => (
                    <div key={gap.gap_id} {...as(s.patch, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}>
                      <div {...as(s.sewn, 'flex items-start justify-between gap-[var(--s3)]')}>
                        <div className="flex-1">
                          <p {...as(s.title, 'font-semibold text-[color:var(--bone-100)]')}>{gap.gap_description}</p>
                          <div {...as(s.tags, 'mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]')}>
                            <span className="t-data text-[color:var(--bone-300)]">{gap.gap_type.replaceAll('_', ' ')}</span>
                            <span className="t-data text-[color:var(--bone-300)]">{gap.severity}</span>
                            <span className="t-data text-[color:var(--bone-400)]">{statusWords(gap.status)}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn--ghost"
                          aria-expanded={openWhy.has(gap.gap_id)}
                          onClick={() => void handleWhy(gap.gap_id)}
                        >
                          Why?
                        </button>
                      </div>
                      {gap.status !== 'completed' ? (
                        <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                          {gap.status === 'deferred' ? (
                            <button
                              type="button"
                              className="btn btn--ghost"
                              disabled={busy || movingGap !== null}
                              onClick={() => void handleMoveGap(gap.gap_id, 'reopen')}
                            >
                              Reopen
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn btn--ghost"
                                disabled={busy || movingGap !== null}
                                onClick={() => void handleMoveGap(gap.gap_id, 'complete')}
                              >
                                Mark done
                              </button>
                              <button
                                type="button"
                                className="btn btn--ghost"
                                disabled={busy || movingGap !== null}
                                onClick={() => void handleMoveGap(gap.gap_id, 'defer')}
                              >
                                Defer
                              </button>
                            </>
                          )}
                        </div>
                      ) : null}
                      {gapMoveFailure?.gapId === gap.gap_id ? (
                        <p role="alert" {...as(`${s.wrong} text-[var(--restricted-ink)]`, 't-body mt-[var(--s2)] text-[var(--restricted-ink)]', true)}>
                          {gapMoveFailure.message}
                        </p>
                      ) : null}
                      {openWhy.has(gap.gap_id) ? (() => {
                        const current = justification.athleteId === selectedAthlete ? justification : null;
                        const item = current?.items?.find((entry) => entry.gap_id === gap.gap_id);
                        return (
                          <div {...(item ? as(s.figures, 'mt-[var(--s3)]', true) : as(s.why, 'mt-[var(--s3)]'))} data-testid={`gap-why-${gap.gap_id}`}>
                            {!current || (!current.items && !current.unreadable) ? (
                              <p className="t-body text-[color:var(--bone-300)]">Reading…</p>
                            ) : current.unreadable ? (
                              <p className="t-body text-[color:var(--bone-300)]">The reasons behind this gap could not be read.</p>
                            ) : !item ? (
                              <p className="t-body text-[color:var(--bone-300)]">A coach filed this gap by observation; there are no rule numbers behind it.</p>
                            ) : (
                              <>
                                <p {...as(s.typed, 't-data text-[color:var(--bone-300)]')}>
                                  Rule: {SUGGESTION_RULE_LABEL[item.rule] ?? item.rule}
                                </p>
                                <p {...as(s.typed, 't-data mt-[var(--s2)] text-[color:var(--bone-300)]')}>
                                  Filed {(item.filed_at && formatGymDay(item.filed_at)) || '(date unknown)'}, against today
                                </p>
                                <ul className="mt-[var(--s2)] space-y-[var(--s1)]">
                                  {Object.entries(item.fields).map(([field, value]) => {
                                    const filedValue = item.filed?.[field];
                                    return (
                                      <li key={field} {...as(s.typed, 't-data text-[color:var(--bone-200)]')}>
                                        {JUSTIFICATION_FIELD_LABEL[field] ?? field}:{' '}
                                        filed {typeof filedValue === 'number' ? filedValue : 'not kept'}
                                        {' · '}today {value === null ? 'no reading' : value}
                                      </li>
                                    );
                                  })}
                                </ul>
                              </>
                            )}
                          </div>
                        );
                      })() : null}
                      <GapResults gapId={gap.gap_id} gapName={gap.gap_description} results={gapResults} paper={behind ? s.figures : undefined} />
                      <GapWorkReadings key={`${selectedAthlete}:${gap.gap_id}`} athleteId={dataCurrent ? selectedAthlete : ''} gapId={gap.gap_id} gapName={gap.gap_description} />
                      {/* No list is made from a gap that is done or deferred: the route refuses it. */}
                      {['identified', 'assigned', 'in_progress'].includes(gap.status) ? (
                        <GapOptions athleteId={dataCurrent ? selectedAthlete : ''} gapId={gap.gap_id} gapName={gap.gap_description} behaviours={behaviourNames} cards={optionCards} />
                      ) : null}
                      <GapStartDayControl gapId={gap.gap_id} gapName={gap.gap_description} startDays={startDays} />
                      <RabbitHole
                        anchor={{ anchorType: 'gap_type', anchorKey: gap.gap_type }}
                        className={GAP_RABBIT_HOLE_CLASS}
                      />
                      <RabbitHole
                        anchor={{ anchorType: 'severity', anchorKey: gap.severity }}
                        className={GAP_RABBIT_HOLE_CLASS}
                      />
                    </div>
                  ))}
                </>)}
              </div>
            </section>

            {/* Drill Assignments + verify surface */}
            <section {...(behind ? { className: s.part } : {})}>
              <h2 {...as(s.name, 't-command mb-[var(--s4)] text-[length:var(--t-lg)]')}>Assigned Drills ({!dataCurrent ? '…' : progressionUnreadable ? 'unavailable' : assignments.length})</h2>
              {/* Always mounted, so a screen reader is already listening when
                  a cancel's result is written into it. Empty otherwise. */}
              <p role="status" aria-live="polite" {...as(s.heard, 't-body text-[color:var(--bone-300)]')}>
                {cancelNotice ? <span {...as(s.note, 'mb-[var(--s3)] block', true)}>{cancelNotice}</span> : null}
              </p>
              <div {...as(s.row, 'space-y-[var(--s3)]')}>
                {!dataCurrent ? (
                  <p {...as(s.note, 't-body text-[color:var(--bone-300)]', true)} data-testid="assignments-loading">Loading…</p>
                ) : progressionUnreadable ? (
                  <p {...as(`${s.note} ${s.unread}`, 't-body text-[color:var(--bone-300)]', true)} data-testid="assignments-unreadable">
                    This athlete&rsquo;s assigned drills could not be read, so this cannot say whether they have any.
                  </p>
                ) : assignments.length === 0 ? (
                  <p {...as(s.note, 't-body text-[color:var(--bone-300)]', true)}>No drills assigned yet.</p>
                ) : (
                  orderAssignedWork(assignments, workouts).map((row) => {
                    // An issued workout is one workout: its heading, its blocks, then its steps in the coach's order (20C-F7).
                    if (row.kind === 'workout') {
                      return (
                        <div key={row.key} {...as(s.workout, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')} data-testid="issued-workout">
                          <p className="t-eyebrow">Workout</p>
                          <h3 className="mt-[var(--s1)] font-bold text-[color:var(--bone-100)]">{row.workout.template_name}</h3>
                          <p className="t-muted mt-[var(--s1)]">
                            {row.stepCount === 1 ? '1 step' : `${row.stepCount} steps`}, in this order
                          </p>
                        </div>
                      );
                    }
                    if (row.kind === 'block') {
                      return (
                        <h4 key={row.key} {...as(s.block, 't-label ml-[var(--s4)]')}>
                          {row.block.replace(/_/g, ' ')}
                        </h4>
                      );
                    }
                    const { assignment, step } = row;
                    const comps = completionsByAssignment[assignment.assignment_id] ?? [];
                    const assignmentOpen = instruction.openKey === `assignment:${assignment.assignment_id}`;
                    const assignmentName = assignment.drill_display_name || assignment.drill_name;
                    // Only open work can be cancelled, and the question is only
                    // ever shown on the card it was asked about.
                    const cancellable = isOpenWork(assignment.status);
                    const askingToCancel = cancellable && confirmingCancel === assignment.assignment_id;
                    const failedCancel =
                      cancelFailure?.assignmentId === assignment.assignment_id ? cancelFailure.message : null;
                    return (
                      <div
                        key={assignment.assignment_id}
                        {...as(step ? `${s.bag} ${s.step}` : s.bag, step ? 'mat-leather ml-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s4)]' : 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}
                      >
                        <div className="flex items-start justify-between gap-[var(--s3)]">
                          <div className="flex-1">
                            {assignment.is_recovery === true && (
                              <p className="t-eyebrow" data-testid="coach-recovery-homework">
                                Recovery homework
                              </p>
                            )}
                            {assignment.is_life_skill === true && (
                              <p className="t-eyebrow" data-testid="coach-life-skill-homework">
                                Life-skill homework
                              </p>
                            )}
                            {step && <p className="t-label">Step {step.ordinal}</p>}
                            <p {...as(s.title, 'font-semibold text-[color:var(--bone-100)]')}>
                              {assignment.drill_display_name || assignment.drill_name}
                            </p>
                            <p className="t-muted text-[color:var(--bone-300)]">
                              {assignment.drill_display_description || assignment.drill_description}
                            </p>
                            {step && <StepNotes step={step} />}
                            {!step && assignment.demand_level && <p className="t-muted">Level: {scaleLevelName(assignment.demand_level)}</p>}
                            <div {...as(s.gauge, 'mt-[var(--s3)] h-2 rounded-[var(--r-sm)] bg-[rgba(0,0,0,.4)]')}>
                              <div
                                {...as(s.wound, 'h-full rounded-[var(--r-sm)] bg-[var(--brass-500)]')}
                                style={{ width: `${assignment.completion_percentage}%` }}
                              />
                            </div>
                            <p className="t-data mt-[var(--s2)] text-[color:var(--bone-400)]">
                              {assignment.completion_percentage}% complete · {statusWords(assignment.status)}
                            </p>
                            {/* The due date and times a week the coach set (F-072: the row dropped them). */}
                            {assignmentPlan(assignment) && (
                              <p className="t-data mt-[var(--s1)] text-[color:var(--bone-300)]">{assignmentPlan(assignment)}</p>
                            )}
                            {/* A legacy assignment has no drill behind it, so nothing to open. */}
                            {assignment.drill_id && (
                              <div className="mt-[var(--s3)]">
                                <button
                                  type="button"
                                  id={`assignment-instructions-${assignment.assignment_id}`}
                                  className="btn btn--ghost"
                                  aria-expanded={assignmentOpen}
                                  aria-label={`${assignmentOpen ? 'Hide' : 'View'} instructions: ${assignmentName}`}
                                  onClick={() => toggleAssignmentInstructions(assignment.assignment_id)}
                                >
                                  {assignmentOpen ? 'Hide instructions' : 'View instructions'}
                                </button>
                                {assignmentOpen && (
                                  <CoachInstructionPanel loading={instruction.loading} failed={instruction.failed} opened={instruction.opened} chosenScale={(step ? step.scale_level : assignment.demand_level) ?? null} />
                                )}
                              </div>
                            )}
                            {/* The cancelled state, as the server reported it on
                                the last read -- never drawn from the button press
                                alone. */}
                            {assignment.status === 'cancelled' && (
                              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                                Cancelled. The athlete is no longer expected to do this work; completions already logged
                                stay on its record.
                              </p>
                            )}
                            {/* A-FIN-06: cancel is the only change a coach can
                                make to issued work here, and only while it is
                                open. Two presses: this one asks, the next one
                                acts. */}
                            {cancellable && (
                              <div className="mt-[var(--s3)]">
                                {askingToCancel ? (
                                  <div
                                    role="group"
                                    aria-labelledby={`cancel-question-${assignment.assignment_id}`}
                                    {...as(s.ask, 'mat-leather--raised rounded-[var(--r-md)] border-l-4 border-[color:var(--brass-500)] p-[var(--s3)] space-y-[var(--s2)]', true)}
                                  >
                                    <p id={`cancel-question-${assignment.assignment_id}`} className="t-body font-semibold">
                                      Cancel {assignmentName}?
                                    </p>
                                    <p className="t-body text-[color:var(--bone-300)]">
                                      The athlete will no longer be expected to do this work. Its history stays:
                                      completions already logged are kept, and nothing is deleted. Cancelled work cannot
                                      be reopened.
                                    </p>
                                    {/* A failed write, so the page's alert
                                        channel -- said once, on this card. */}
                                    {failedCancel && (
                                      <p role="alert" {...as(`${s.wrong} text-[var(--restricted-ink)]`, 't-body text-[var(--restricted-ink)]', true)}>
                                        {failedCancel}
                                      </p>
                                    )}
                                    <div className="flex flex-wrap gap-[var(--s2)]">
                                      <button
                                        type="button"
                                        className="btn"
                                        disabled={busy}
                                        onClick={() => void handleCancelAssignment(assignment, assignmentName)}
                                      >
                                        {cancelling === assignment.assignment_id ? 'Cancelling…' : 'Yes, cancel assignment'}
                                      </button>
                                      {/* Not while the request is in flight: a
                                          sent cancel cannot be taken back, and a
                                          "keep" pressed then would promise it. */}
                                      <button
                                        type="button"
                                        id={`cancel-keep-${assignment.assignment_id}`}
                                        className="btn btn--ghost"
                                        disabled={cancelling === assignment.assignment_id}
                                        onClick={() => keepAssignment(assignment.assignment_id)}
                                      >
                                        Keep assignment
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    id={`cancel-assignment-${assignment.assignment_id}`}
                                    className="btn btn--ghost"
                                    disabled={busy}
                                    aria-label={`Cancel assignment: ${assignmentName}`}
                                    onClick={() => askToCancel(assignment.assignment_id)}
                                  >
                                    Cancel assignment
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                        {isOpenWork(assignment.status) && selectedAthlete !== ownAthleteId && (
                          <div className="mt-[var(--s3)] space-y-[var(--s2)]">
                            {watched?.assignmentId === assignment.assignment_id ? (
                              <div className="space-y-[var(--s2)]" data-testid="watched-form">
                                <label className="t-label block" htmlFor={`watched-reps-${assignment.assignment_id}`}>Reps (optional)</label>
                                <input
                                  id={`watched-reps-${assignment.assignment_id}`}
                                  className="input"
                                  inputMode="numeric"
                                  value={watched.reps}
                                  onChange={(e) => setWatched({ ...watched, reps: e.target.value })}
                                />
                                <label className="t-label block" htmlFor={`watched-notes-${assignment.assignment_id}`}>Note (optional)</label>
                                <input
                                  id={`watched-notes-${assignment.assignment_id}`}
                                  className="input"
                                  value={watched.notes}
                                  onChange={(e) => setWatched({ ...watched, notes: e.target.value })}
                                />
                                {watchedFailure?.assignmentId === assignment.assignment_id && (
                                  <p role="alert" {...as(`${s.wrong} text-[var(--restricted-ink)]`, 't-body text-[var(--restricted-ink)]', true)}>{watchedFailure.message}</p>
                                )}
                                <div className="flex flex-wrap gap-[var(--s2)]">
                                  <button type="button" className="btn" disabled={busy} onClick={() => void handleLogWatched(assignment.assignment_id)}>
                                    Save as verified
                                  </button>
                                  <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { setWatched(null); setWatchedFailure(null); }}>
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                              {watchedSavedEarlier === assignment.assignment_id && (
                                <p role="status" {...as(s.note, 't-body', true)} data-testid="watched-saved-earlier">
                                  This was already saved the first time. Changes you made after that were not saved.
                                </p>
                              )}
                              <button
                                type="button"
                                className="btn btn--ghost"
                                disabled={busy}
                                aria-label={`Log what I watched: ${assignmentName}`}
                                onClick={() => {
                                  setWatchedFailure(null);
                                  setWatchedSavedEarlier(null);
                                  setWatched({ assignmentId: assignment.assignment_id, reps: '', notes: '', key: typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : '' });
                                }}
                              >
                                Log what I watched
                              </button>
                              </>
                            )}
                          </div>
                        )}
                        {completionsUnread[assignment.assignment_id] && (
                          <p {...as(`${s.note} ${s.unread}`, 't-body mt-[var(--s3)] text-[color:var(--bone-300)]', true)} data-testid="completions-unreadable">
                            This drill&rsquo;s completions could not be read, so this cannot say whether any are waiting
                            for verification.
                          </p>
                        )}
                        {comps.length > 0 && (
                          <div {...as(s.log, 'mt-[var(--s4)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s3)] space-y-[var(--s2)]', true)}>
                            <p className="t-label">Completions</p>
                            {comps.map((completion) => (
                              <div
                                key={completion.completion_id}
                                {...as(completion.verification_status === 'verified' ? `${s.entry} ${s.verified}` : s.entry, 'flex flex-wrap items-center justify-between gap-[var(--s2)] mat-leather--raised rounded-[var(--r-md)] p-[var(--s3)]')}
                              >
                                <div>
                                  <span className="t-data text-[length:var(--t-xs)]">
                                    {formatGymStamp(completion.completed_at)}
                                  </span>
                                  <span className="t-data ml-[var(--s2)] text-[color:var(--bone-400)]">
                                    {statusWords(completion.verification_status)}
                                  </span>
                                  <p className="t-muted mt-[var(--s1)] text-[length:var(--t-xs)]" data-testid="completion-reps">
                                    {completion.reps_completed != null ? `Reps: ${completion.reps_completed}` : 'Reps not given'}
                                  </p>
                                  {completion.notes ? (
                                    <p className="t-muted mt-[var(--s1)] text-[length:var(--t-xs)]">{completion.notes}</p>
                                  ) : null}
                                </div>
                                {completion.verification_status === 'disputed' && (
                                  <div className="flex gap-[var(--s2)]">
                                    {/* A disputed log can be verified later; the server allows it and it counts again (20C-F1). */}
                                    <button
                                      type="button"
                                      className="btn btn--ghost"
                                      disabled={busy}
                                      onClick={() => void handleVerify(completion, true)}
                                    >
                                      Verify
                                    </button>
                                  </div>
                                )}
                                {completion.verification_status === 'verified' && (
                                  <div className="flex gap-[var(--s2)]">
                                    {/* A wrong Verify can be taken back: the same route with verified:false; the log stops counting (22C-F2). */}
                                    <button
                                      type="button"
                                      className="btn btn--ghost"
                                      disabled={busy}
                                      onClick={() => void handleVerify(completion, false)}
                                    >
                                      Dispute
                                    </button>
                                  </div>
                                )}
                                {completion.verification_status === 'pending' && (
                                  <div className="flex gap-[var(--s2)]">
                                    <button
                                      type="button"
                                      className="btn btn--ghost"
                                      disabled={busy}
                                      onClick={() => void handleVerify(completion, true)}
                                    >
                                      Verify
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn--ghost"
                                      disabled={busy}
                                      onClick={() => void handleVerify(completion, false)}
                                    >
                                      Dispute
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </>
        )}

        <div {...as(s.foot, 'flex flex-wrap gap-[var(--s3)]')}>
          <BackHome />
          <Link href="/rabbit-holes" className="btn btn--ghost">
            Write a Rabbit Hole
          </Link>

        {/* The four words, at the foot of the page — the same foot the
            approved boards put under every full screen. See WorkAxis. */}
        <WorkAxis />
        </div>
      </div>
    </RoleStandaloneView>
  );
}
