'use client';

import Link from 'next/link';
import React, { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import AnnouncementBanner from './AnnouncementBanner';
import AthleteAchievements from './AthleteAchievements';
import IndependentSkills from './IndependentSkills';
import AthleteAttemptLog from './AthleteAttemptLog';
import { useRereadOnReturn } from './useRereadOnReturn';
import AthleteAssessmentResults, { athleteTabGroups, useOwnAssessmentResults } from './AthleteAssessmentResults';
import AthleteCheckInPanel, { type AthleteCheckInDraft, type AthleteCheckInRecord } from './AthleteCheckInPanel';
import AthleteNutritionLog from './AthleteNutritionLog';
import AthleteCyclePanel from './AthleteCyclePanel';
import AthleteMediaConsentPanel from './AthleteMediaConsentPanel';
import { ENJOYMENT_LEVELS, ENJOYMENT_QUESTION, type EnjoymentLevel, enjoymentLabel } from '@/src/shared/enjoyment';
import {
  FIRST_SLIP_QUESTION,
  NEXT_TIME_QUESTION,
  SESSION_LOG_TEXT_MAX,
  SESSION_QUALITY_LEVELS,
  SESSION_QUALITY_QUESTION,
} from '@/src/shared/sessionLogScale';
import AfterTrainingLog from './AfterTrainingLog';
import { RECOVERY_SEEN_BY_CHECKOUT_LINE, recoverySeenByLineShows } from '@/src/shared/recoverySeenByLines';
import { useEndedSessionLogs } from './useEndedSessionLogs';
import { PAIN_NOTE_MAX } from '@/src/shared/painNote';
import { PAIN_REPORT_MARK } from '@/src/shared/painReportLink';
import { SESSION_TYPES, SESSION_TYPE_QUESTION, type SessionType } from '@/src/shared/sessionTypes';
import SparringSymptomCheck from './SparringSymptomCheck';
import Chalkboard from './Chalkboard';
import GymWallModule from './GymWallModule';
import WorkAxis from './WorkAxis';
import { OnTheFloorLine, useOnTheFloorRead } from './OnTheFloorFamilyLine';
import PersonalGoalBoard from './PersonalGoalBoard';
import type { RabbitHoleLessonItem } from './RabbitHole';
import { ANCHOR_KEY_OPTIONS, anchorLabel } from './rabbitHoleAnchorLabels';
import ProfileHeader from './ProfileHeader';
import MyInjuries from './MyInjuries';
import TrainingHoldBanner, { type HoldReadOutcome } from './TrainingHoldBanner';
import MedicalRestrictionNotice from './MedicalRestrictionNotice';
import {
  AthleteSummaryPanel,
  HelpPanel,
  RoleSpecificShadow,
  type AthleteCountRead,
  type AthleteWellnessTodayRead,
} from './RoleSummaryPanels';
import ShadowChatButton from './ShadowChatButton';
import { observationsForAthlete, reviewStateLine } from './shadowObservationsForAthlete';
import AthleteCorner, { type AthleteCornerProps } from './AthleteCorner';
import AthleteCornerRoom, { type CornerSteps, type StepMark } from './AthleteCornerRoom';
import AthleteArrivalSteps, { type ArrivalStepsDone } from './AthleteArrivalSteps';
import { TabletDoneBar, TabletWho, useGymTabletMarked, useShowArrival } from './TabletArrival';
import type { FightCardPayload } from './profileClient';
import ThenAndNow from './ThenAndNow';
import FromYourCoach from './FromYourCoach';
import TrainingCard, { type TrainingCardSummary, type TrainingSession } from './TrainingCard';
import { allTrackIds, trackManifests, type TrackID } from './trackAssignments';
import { cx } from './uiStyles';
import useGymSound from './useGymSound';
import DrillDetail from './drills/DrillDetail';
import DrillLevels, { type ClosedState, WorkoutTopRules, closedCardsFrom, drillLevels, gymRulesApplyTo } from './drills/DrillLevels';
import { readAssignmentInstruction } from './drills/drillInstructionRead';
import { type DrillLevelState, useDrillLevelState } from './drills/useDrillLevelState';
import { hasLevelThree } from '@/src/lib/drillLevels';
import { readOpenWorkCards, rememberOpenWorkCards } from '@/src/lib/openWorkCards';
import type { ClosedCards } from '@/src/server/pilot/drillClosedCard';
import { fromAthleteDrillDetail, type DrillDetailView } from './drills/drillDetailView';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { humanizeContactLevel, scaleLevelName } from '@/src/lib/drillPresentation';
import { formatGymDateTime, formatGymStamp, formatGymTimeOfDay, gymDayIso } from '@/src/lib/gymTime';
import { templateSectionWords } from '@/src/lib/sessionScriptWords';
import {
  readIssuedWorkouts,
  sectionAssignedWork,
  type IssuedWorkoutStepView,
  type IssuedWorkoutView,
} from '@/src/lib/issuedWorkouts';
import type { SessionRpeMethod } from '@/src/server/pilot/contracts';
import type { AthleteDrillDetail } from '@/src/server/pilot/drillLibraryV3';
import { NO_ATHLETE_NOTE_PLACEHOLDER, isSystemCheckInNote } from '@/src/shared/sessionNoteSemantics';
import { ImHereCard, todaysLimit, useImHere, useTodaySchedulerRead, type TodaySchedulerRead } from './AthleteImHere';
import { ASK_SHADOW_HELP_LINE, ASK_SHADOW_SAFESPORT_LINE, ASK_SHADOW_SENT_LINE } from './askShadowWords';
import { PAIN_REPORT_DID_NOT_SAVE_LINE, PAIN_REPORT_MAY_NOT_HAVE_SAVED_LINE, SaveRefusal, connectionDroppedLine, isConnectionDrop } from './saveFailureWords';
import { replaceAddress, useTabParam } from './useTabParam';
import { useRoomLook } from './look/roomLook';
import { AthleteCoachReviews } from './AthleteCoachReviews';
import { SessionDetail } from './RecordDetails';

type TabID = 'my-dashboard' | 'athlete-floor' | 'smart-goals' | 'attempt-log' | 'tracks' | 'assessments' | 'bio-checkin' | 'drill-library' | 'rabbit-holes' | 'message-coach' | 'schedule-session' | 'shadow';
type GroupID = 'today' | 'development' | 'learn' | 'schedule' | 'shadow';

/**
 * The five task-oriented groups the eleven surfaces sit under, approved by the
 * owner on 2026-08-16 (see docs/design/ATHLETE_WORKSPACE_IA_MOCKUP.md).
 *
 * Grouping is the whole change: every panel below still renders off its own
 * TabID exactly as before, so no surface moved, gained, or lost content. What
 * moved is how an athlete reaches it -- eleven equal-weight buttons asked a kid
 * to know the whole app before choosing, which is the opposite of task-oriented.
 *
 * The order is the order of a visit: check in, do the work, look at your own
 * record, study, then the things that are not about today at all.
 *
 * WHAT IS NOT LISTED HERE, AND WHY (2026-08-21). Three surfaces an athlete
 * could reach carried nothing behind them, and a tab is a promise that there
 * is something behind it:
 *
 * - Bio Check-In: every field was local React state. Nothing in this app called
 *   /api/pilot/athlete/check-in, so a "Daily Biological Check-In" screen told a
 *   child they had checked in and wrote nothing down.
 * - Tracks: every field read "Nobody has written this down yet". Honest, and
 *   still a tab an athlete opens to find nothing.
 * - Assessments: labelled "NOT BUILT YET" over a disabled Start button.
 *
 * The panels themselves are left in place further down, unreachable rather
 * than deleted -- the work stands, and each comes back by adding its entry
 * here once something stores what it collects.
 *
 * BIO CHECK-IN CAME BACK (2026-08-28), on exactly that condition. Something
 * stores what it collects: /api/pilot/athlete/check-in is built, tested and
 * live, and the panel is now AthleteCheckInPanel writing to it rather than to
 * local state. The old sliders could not have come back as they were -- an
 * HTML range always has a position, so they recorded four opinions the child
 * never expressed -- so the questions are described choices that start
 * unanswered and stay absent when skipped.
 *
 * IT IS LABELLED "Wellness", NOT "Check In". The Session Log's button on the
 * Dashboard is already called Check In and opens a TRAINING SESSION -- a
 * different record with a different meaning. Two controls sharing that name
 * one screen apart is the confusion this workspace has been carrying since
 * the two check-ins diverged, and naming this one after what it collects
 * ends it. (It also stopped six tests dead on an ambiguous accessible name,
 * which is the cheap version of the same lesson.)
 *
 * It is FIRST in Today by owner decision: "wellness and bios should be the
 * first screen that opens, to encourage use". openingTabFor's comment below
 * described the opposite and has been corrected rather than left to rot; this
 * list is what actually decides, which is the lesson from last time.
 *
 * TRACKS CAME BACK (2026-10-10), by owner ruling: tracks are assigned to real
 * athletes and "shown on the athlete's Tracks tab" (OD-2026-10-07-010 ruling
 * 3). Something stores it now: the gym's admin sets a track per athlete on
 * /admin, and AthleteTracksPanel reads the athlete's own from
 * /api/pilot/athlete/tracks. It sits in Progress (the group read "Development"
 * until lane AS-8, OD-2026-11-19-017).
 *
 * Assessments stays unlisted for minors and unknown ages. An adult's rail adds
 * it under Progress once the server says so (20D-F1 A; athleteTabGroups).
 */
const TAB_GROUPS: { id: GroupID; label: string; tabs: { id: TabID; label: string }[] }[] = [
  {
    id: 'today',
    label: 'Today',
    tabs: [
      { id: 'bio-checkin', label: 'How I feel today' },
      { id: 'my-dashboard', label: 'Dashboard' },
      { id: 'athlete-floor', label: 'Floor' },
    ],
  },
  // "Progress", label only (OD-2026-11-19-017, Q14 A); the id stays.
  {
    id: 'development',
    label: 'Progress',
    tabs: [
      { id: 'smart-goals', label: 'Goals' },
      // BASE-05: the athlete's own attempt log over the training-attempts ledger.
      { id: 'attempt-log', label: 'Attempts' },
      { id: 'tracks', label: 'Tracks' },
    ],
  },
  {
    id: 'learn',
    label: 'Learn',
    tabs: [
      { id: 'drill-library', label: 'Drills' },
      { id: 'rabbit-holes', label: 'Rabbit Holes' },
    ],
  },
  { id: 'schedule', label: 'Schedule', tabs: [{ id: 'schedule-session', label: 'Schedule' }] },
  // Ask SHADOW lives with SHADOW (WO-N5-02, N5-02-Q1 A). It was a "Messages" group of its own,
  // which read as messaging a coach; the question is answered by SHADOW, and a coach is told
  // only when it sounds like someone may not be safe (askShadowWords.ts).
  // The tab id stays 'message-coach' so anything that opens it still does.
  {
    id: 'shadow',
    label: 'SHADOW',
    tabs: [
      { id: 'shadow', label: 'SHADOW Intel' },
      { id: 'message-coach', label: 'Ask SHADOW' },
    ],
  },
];

type TabGroup = (typeof TAB_GROUPS)[number];

/* The tabs the address may open (`?tab=`; lane AS4-4D4E, AS-4 part 4e): the
   ones the group rail draws for this reader, and only those. Assessments is
   drawn only for an adult, after /api/pilot/athlete/assessments says so
   (20D-F1 A, athleteTabGroups); for everyone else the address cannot open it. */
function addressableTabs(groups: readonly TabGroup[]): readonly TabID[] {
  return groups.flatMap((group) => group.tabs.map((tab) => tab.id));
}

/** Which group owns a surface. Derived, never stored -- the tab stays the truth. */
function groupForTab(tab: TabID, groups: readonly TabGroup[]): GroupID {
  return groups.find((group) => group.tabs.some((entry) => entry.id === tab))?.id ?? 'today';
}
/* My Corner (Report pain first, then Start training and End training) is drawn
   on How I feel today, where the workspace opens, and on the Dashboard (lane
   AS-8, Overwatch Q1 A on #2020). On every other tab the hold and restriction
   notices stand at the top instead, as before. */
function cornerShownOn(tab: TabID): boolean {
  return tab === 'bio-checkin' || tab === 'my-dashboard';
}
/**
 * The categories a goal can be filed under, and the mirror of GOAL_CATEGORIES
 * in src/server/pilot/contracts.ts and the CHECK in
 * pilot_slice_postgres_goal_category_progress_migration.sql. Exported so
 * athleteWorkspace.test.tsx can assert the three stay identical -- a value
 * offered here that the API rejects would fail goal creation outright, and this
 * component cannot import the server contract to find that out at build time.
 *
 * 'Weight Loss' and 'Weight Gain' have a history worth knowing before touching
 * them: offered here until 2026-08-03 but never stored (the category was
 * dropped before the request was built), then deliberately withheld, then
 * admitted by owner decision 2026-08-28 once the Privacy-Tier System the
 * withholding waited on had shipped. See the migration header.
 *
 * Choosing one is now a real, stored choice -- and the guidance that replaced
 * them is kept rather than deleted, shown when one of the two is selected. The
 * 2026-08-03 owner principle is that the stop carries the lesson; the lesson
 * outlived the stop. Making weight is still a plan built with a coach and a
 * guardian, and the form still says so.
 */
export const SMART_GOAL_CATEGORIES = [
  'Boxing',
  'Fitness',
  'Academics',
  'Attendance',
  'Recovery',
  'Lifestyle',
  'Leadership',
  'Weight Loss',
  'Weight Gain',
] as const;

/** The two categories whose selection surfaces the coach-and-guardian note. */
export const WEIGHT_GOAL_CATEGORIES: readonly string[] = ['Weight Loss', 'Weight Gain'];

type SMARTCategory = (typeof SMART_GOAL_CATEGORIES)[number];
type GoalStatus = 'Not Started' | 'Active' | 'Completed' | 'Paused';
type PainType = 'Sharp' | 'Dull' | 'Burning' | 'Tight' | 'Pulling' | 'Throbbing' | 'Swollen' | 'Numbness/Tingling' | 'Instability' | 'Other';

/* Who /api/pilot/auth/session says is signed in. */
type SessionIdentity = { authenticated?: boolean; athlete_id?: string; account_id?: string; organization_id?: string };
// A row or an identity without a usable id cannot be shown, matched or confirmed.
const isBlank = (value: unknown) => typeof value !== 'string' || !value.trim();
// Null unless signed in with gym, account and athlete all named: two half answers never match.
const sessionKeyOf = (who: SessionIdentity) => {
  const ids = [who.organization_id, who.account_id, who.athlete_id];
  return who.authenticated !== true || ids.some(isBlank) ? null : JSON.stringify(ids);
};
// Whether a held send belongs to this sign-in. An unconfirmed sign-in owns nothing.
export const isSameSender = (held: string | null, now: string | null) => held !== null && held === now;
const SESSION_CHECK_MS = 10_000;

/* Is it still the sign-in a goal was bound to? Only a positive answer is
   'same'. An error, a refusal, nobody signed in or no answer in time is
   'unknown' (A-013b). Never throws. */
async function checkSignIn(key: string | null): Promise<'same' | 'other' | 'unknown'> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), SESSION_CHECK_MS);
  try {
    const response = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include', signal: limit.signal });
    if (!response.ok) return 'unknown';
    const now = (await response.json()) as SessionIdentity;
    if (now.authenticated !== true) return 'unknown';
    if (key === null) return 'unknown';
    const named = sessionKeyOf(now);
    if (named !== null) return named === key ? 'same' : 'other';
    // Half named (a coach or parent has no athlete): a different gym or account
    // is still somebody else. Nothing different is just unconfirmed.
    const [gym, account] = JSON.parse(key) as string[];
    const differs = (theirs: unknown, ours: string) => !isBlank(theirs) && theirs !== ours;
    return now.authenticated === true && (differs(now.organization_id, gym) || differs(now.account_id, account))
      ? 'other'
      : 'unknown';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

const GOAL_SIGN_IN_CHANGED = 'The sign-in on this screen changed. Reload the page before you save a goal.';

interface SMARTGoal {
  id: string;
  title: string;
  // Null is a goal nobody categorised and a goal nobody has reported progress
  // on. Both render as unknown rather than as a category and a 0% bar -- until
  // 2026-08-03 this screen substituted 'Boxing' and 0 for the two columns that
  // did not exist, so every goal in the gym read as an untouched boxing goal.
  category: SMARTCategory | null;
  targetDate: string;
  successMetric: string;
  progressPercent: number | null;
  status: GoalStatus;
  // The two fields a progress report has to send back untouched. /api/pilot/
  // goals/update takes a whole goal and writes what it is given, so a partial
  // payload does not leave the rest alone -- it clears it. `status` is held
  // separately from the display-cased `status` above because the round trip
  // must return the server's own value, not 'Active' where it wrote 'active'.
  createdAt: string;
  statusRaw: string;
  specific: string;
  measurable: string;
  achievable: string;
  relevant: string;
  timeBound: string;
}

/* A SMART goal as /goals/list sends it to its athlete: the whole row, so at
   least the fields named in goalProjection.ts FamilySmartGoal. */
type GoalRow = { goal_id: string; title: string; category?: string | null; target_date?: string; metric?: string; progress_percent?: number | null; status?: string; created_at?: string; goal_kind?: string | null };

// Convert PilotGoal to SMARTGoal format.
//
// Neither null is coerced. `item.category || 'Boxing'` and
// `item.progress_percent || 0` are what this did before the columns
// existed, and both were claims the row did not support -- the second
// doubly so, since `|| 0` also rewrites a real reported 0 into the same
// value as "unreported" and then draws a bar from it.
const goalCard = (item: GoalRow): SMARTGoal => ({
  id: item.goal_id,
  title: item.title,
  category: (item.category ?? null) as SMARTCategory | null,
  targetDate: item.target_date?.split('T')[0] || '',
  successMetric: item.metric || '',
  progressPercent: item.progress_percent ?? null,
  status: (item.status ? item.status.charAt(0).toUpperCase() + item.status.slice(1).toLowerCase() : 'Not Started') as GoalStatus,
  createdAt: item.created_at || '',
  statusRaw: item.status || 'active',
  specific: '',
  measurable: '',
  achievable: '',
  relevant: '',
  timeBound: ''
});

/**
 * One piece of work a coach assigned this athlete, as the Floor shows it.
 *
 * A read of GET /api/pilot/progression/assignments -- the same rows
 * /athlete/progression-intelligence lists -- carrying only the fields the Floor
 * draws. Nothing here is derived: the dose and the due date are the coach's,
 * or absent. The Progression page stays the owner of the full record, the
 * drill instruction and the completion log; the Floor links to them.
 *
 * The Floor used to hold a plan this component generated at check-in -- the
 * same three items for every athlete, stored as if it were somebody's plan.
 * That is gone (A-FIN-04): the Floor is what a coach assigned, or it says
 * nobody has.
 */
interface CoachWorkItem {
  assignment_id: string;
  drill_id?: string | null;
  drill_name: string;
  drill_display_name?: string | null;
  // What the drill is for and its coaching cues, from the same row; the
  // card's details draw them only when the row carries them.
  drill_description?: string | null;
  drill_display_description?: string | null;
  drill_cues?: string[] | null;
  status: string;
  rep_count?: number | null;
  duration_minutes?: number | null;
  frequency_per_week?: number | null;
  due_date?: string | null;
}

/** 'assigned' and 'in_progress' mean "still to do"; the rest are record, not today. */
function isOpenCoachWork(status: string | undefined): boolean {
  return status === 'assigned' || status === 'in_progress';
}

/** Where the Floor sends an athlete to act on one assignment. See the deep-link on that page. */
function progressionLink(assignmentId: string, intent: 'instruction' | 'log'): string {
  return `/athlete/progression-intelligence?assignment=${encodeURIComponent(assignmentId)}&intent=${intent}`;
}

/**
 * The Floor's open work, every card starting closed and opening in place (lane
 * RH-1). The list holds each card's open level and its drill, keyed by the
 * assignment, so a card stays open across a re-read of the list, and the open
 * levels are kept for this athlete while they step out to the Progress page
 * and back (openWorkCards.ts). The gym's rules and the re-warm line are said
 * once, above every card.
 */
function FloorWorkList({ athleteId, work, workouts, closed }: {
  athleteId: string;
  work: CoachWorkItem[];
  workouts: IssuedWorkoutView[];
  closed: ClosedCards | null;
}) {
  const readDrill = useCallback((assignmentId: string, signal: AbortSignal) => readAssignmentInstruction(assignmentId, signal), []);
  const remember = useCallback((open: Record<string, number>) => rememberOpenWorkCards(athleteId, open), [athleteId]);
  const levels = useDrillLevelState(readDrill, () => readOpenWorkCards(athleteId), remember);
  const card = (key: string, assignment: CoachWorkItem, step: IssuedWorkoutStepView | null) => (
    <FloorWorkCard key={key} work={assignment} step={step} closed={closed} levels={levels} />
  );
  return (
    <>
      <WorkoutTopRules top={closed ? closed.top : null} />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-[var(--s4)]">
        {/* An issued workout template keeps its shape here too (lane
            P7c): ONE panel across the grid holding its name, a block
            name wherever the block changes, and its open steps in
            the coach's order. Only OPEN work is on the Floor, so the
            panel says how many of the workout's steps that is; the
            total is every step of the workout, which the assignments
            answer sends whatever their status. */}
        {sectionAssignedWork(work, workouts).map((section) => {
          if (section.kind === 'assignment') return card(section.key, section.assignment, null);
          const total = section.workout.steps.length;
          return (
            <div key={section.key} className={`${PANEL} md:col-span-2`} data-testid="floor-issued-workout-panel">
              <div data-testid="floor-issued-workout">
                <p className="t-eyebrow">Workout</p>
                <h4 className="mt-[var(--s2)] text-[length:var(--t-lg)] font-bold text-[color:var(--bone-100)]">
                  {section.workout.template_name}
                </h4>
                <p className="t-muted mt-[var(--s2)]">
                  {section.stepCount === total
                    ? `${total === 1 ? '1 step' : `${total} steps`} to do, in this order`
                    : `${section.stepCount} of ${total} steps still to do, in this order`}
                </p>
              </div>
              <div className="mt-[var(--s4)] grid grid-cols-1 md:grid-cols-2 gap-[var(--s4)]">
                {section.parts.map((part) => (part.kind === 'block' ? (
                  <h5 key={part.key} className="t-label md:col-span-2">
                    {templateSectionWords(part.block)}
                  </h5>
                ) : card(part.key, part.assignment, part.step)))}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * One piece of open work on the Floor (RH-1). Closed: the step, the name, the
 * time or reps, the contact level as the coach entered it (and the drill's or
 * the chosen scale level's where it differs, named), the sign-off and the
 * drill's own stop rules. "Do it" opens what to train from, with the dose and
 * Log completion; "Fix it, scale it" opens errors, corrections, what to avoid
 * and the other scale levels. Every figure is the coach's, drawn only when
 * they set it. Opening reads the drill once; reading records nothing.
 */
function FloorWorkCard({ work, step, closed, levels }: {
  work: CoachWorkItem;
  step: IssuedWorkoutStepView | null;
  closed: ClosedCards | null;
  levels: DrillLevelState;
}) {
  const name = work.drill_display_name || work.drill_name;
  const label = step ? `Step ${step.ordinal}, ${name}` : name;
  const key = work.assignment_id;
  const freeText = step?.free_text_step === true || !work.drill_id;
  const lines = closed?.cards[key];
  const closedState: ClosedState = freeText ? { shape: 'free_text' }
    : closed === null ? { shape: 'not_read' }
      : lines ? { shape: 'lines', lines } : { shape: 'no_instruction' };
  const chosenScale = step?.scale_level ?? null;
  const scaleLines = lines?.scale_levels.map((level) => ({ level: level.level, isStartingPoint: level.is_starting_point })) ?? [];
  const levelThree = closedState.shape === 'lines' ? hasLevelThree(closedState.lines.level_three_text, scaleLines, chosenScale)
    : closedState.shape === 'not_read';
  const amount = [
    work.duration_minutes != null ? `${work.duration_minutes} min` : null,
    work.rep_count != null ? `${work.rep_count} reps` : null,
  ].filter(Boolean).join(' · ') || null;
  // The step's own contact level, as the coach entered it; the drill's, or the chosen level's, beside it where different.
  const chosenContact = lines?.scale_levels.find((level) => level.level === chosenScale)?.contact_level;
  const contact = step?.free_text_step ? <p>Contact level: not set</p> : (
    <>
      {step && <p>Contact: {humanizeContactLevel(step.contact_level)}</p>}
      {lines && (!step || lines.contact_level !== step.contact_level) && (
        <p>{step ? "Drill's contact level" : 'Contact'}: {humanizeContactLevel(lines.contact_level)}</p>
      )}
      {step && chosenScale && chosenContact && chosenContact !== step.contact_level && (
        <p>Contact at {scaleLevelName(chosenScale)}: {humanizeContactLevel(chosenContact)}</p>
      )}
    </>
  );
  // Rules stand at the top for this drill: its own re-warm line, or a gym rule that covers any contact level
  // the card shows (the step's, the drill's, the chosen scale level's). Another drill's re-warm line does not count.
  const shownContact = [step && !step.free_text_step ? step.contact_level : null, lines?.contact_level, chosenContact]
    .filter((level): level is string => typeof level === 'string');
  const gymRulesApply = gymRulesApplyTo(lines, closed?.top, shownContact);
  const description = [work.drill_display_description, work.drill_description]
    .map((text) => (text ?? '').trim())
    .find((text) => text !== '') ?? '';
  const cues = (work.drill_cues ?? []).filter((cue): cue is string => typeof cue === 'string' && cue.trim() !== '');
  const read = levels.readOf(key);
  const { startRead: startLevelRead } = levels;
  const startRead = useCallback(() => startLevelRead(key), [startLevelRead, key]);
  const doIt = (
    <>
      <dl className="grid grid-cols-2 gap-[var(--s3)] text-[length:var(--t-md)]">
        <div>
          <dt className="t-label">Status</dt>
          <dd className="t-data mt-[var(--s2)]">{work.status.replaceAll('_', ' ')}</dd>
        </div>
        {work.rep_count != null && (
          <div>
            <dt className="t-label">Reps</dt>
            <dd className="t-data mt-[var(--s2)]">{work.rep_count}</dd>
          </div>
        )}
        {work.duration_minutes != null && (
          <div>
            <dt className="t-label">Duration</dt>
            <dd className="t-data mt-[var(--s2)]">{work.duration_minutes} min</dd>
          </div>
        )}
        {work.frequency_per_week != null && (
          <div>
            <dt className="t-label">Frequency</dt>
            <dd className="t-data mt-[var(--s2)]">{work.frequency_per_week}x/week</dd>
          </div>
        )}
        {work.due_date && (
          <div>
            <dt className="t-label">Due</dt>
            <dd className="t-data mt-[var(--s2)]">{formatCalendarDay(work.due_date)}</dd>
          </div>
        )}
      </dl>
      {chosenScale && <p className="t-body">Scale: {scaleLevelName(chosenScale)}</p>}
      {/* No step note: an athlete is not sent one (STEPNOTE-1; Overwatch change 10 on #2798). */}
      <div>
        <Link href={progressionLink(work.assignment_id, 'log')} aria-label={`Log completion: ${label}`} className="btn btn--kiosk">
          Log completion
        </Link>
      </div>
    </>
  );
  const fullPage = work.drill_id ? (
    <div>
      <Link href={progressionLink(work.assignment_id, 'instruction')} aria-label={`Open drill: ${label}`} className="btn btn--kiosk btn--ghost">
        Open drill
      </Link>
    </div>
  ) : null;
  return (
    <DrillLevels
      label={label}
      name={name}
      stepNumber={step ? step.ordinal : null}
      headingLevel={step ? 'h6' : 'h4'}
      amount={amount}
      contact={contact}
      closed={closedState}
      gymRulesApply={gymRulesApply}
      levels={drillLevels({ purpose: description, cues, doIt, fullPage, chosenScale }, read, levelThree, 'athlete', startRead, closedState.shape !== 'not_read')}
      depth={levels.depthOf(key)}
      onDepth={(depth) => levels.setDepth(key, depth)}
      read={read}
      onRead={startRead}
      needsRead={!freeText && closedState.shape !== 'no_instruction'}
    />
  );
}

/**
 * A reference drill the gym has adopted, as an athlete reads it.
 *
 * This is REFERENCE material, not the gym's operational drill list. Before W-D2
 * this panel read /api/pilot/drills -- the operational library -- which meant
 * an athlete's "Learn" surface was showing the same rows a coach assigns from,
 * and the instructional content behind them was unreachable. It now reads the
 * reference library itself, already filtered by the server to what this gym has
 * promoted and still runs, and already stripped of authoring and provenance
 * metadata.
 *
 * THE BROWSE SHAPE -- LEVEL 1 of OD-2026-09-19-001. The card renders only the
 * name, what the drill is for, the contact level and the coach-authorization
 * flag. Everything else -- steps, what good and bad look like, corrections,
 * scaling and stop rules -- is LEVEL 2, read from AthleteDrillDetail when the
 * athlete opens a drill, and rendered by the shared DrillDetail component.
 *
 * What is excluded outright is planning taxonomy -- no category, no difficulty
 * band, no skill code -- because this screen is for learning the drill, not for
 * planning sessions.
 */
/** What the athlete reads when an opened drill has been withdrawn since the list loaded. */
// What a stored check-in tells the athlete, by whether today's wellness is
// already recorded. Named so the wellness line can be swapped for the floor
// line once wellness lands (F-042).
const CHECKED_IN_WELLNESS_NEXT = 'Training started. Say how you feel today next -- it opens your floor.';
const CHECKED_IN_FLOOR_OPEN = "Training started. Your coach's work is on your floor.";
// On a gym tablet's arrival screen the floor is not shown (ARRIVAL-1 PR d,
// ROUND-62 N1), so the line says only what happened.
const CHECKED_IN_ARRIVAL = 'Training started.';

const DRILL_WITHDRAWN = "This drill is no longer in your gym's library.";

/** The Learn card's Open button, addressable so Back can return focus to it. */
function learnOpenButtonId(drillId: string): string {
  return `learn-open-${drillId}`;
}

interface ReferenceDrill {
  id: string;
  name: string;
  purpose: string;
  setup: string;
  execution: string;
  contactLevel: string;
  requiresCoachAuthorization: boolean;
  cues: string[];
}

interface ShadowObservationItem {
  id: string;
  source: 'event' | 'telemetry';
  label: string;
  review_state: 'pending_review' | 'approved' | 'rejected' | 'promoted' | 'unknown';
  created_at: string;
}

interface PainLogEntry {
  id: string;
  location: string;
  type: PainType;
  severity: number;
  capturedAt: string;
}

/**
 * The stored session a check-out updates. Held from check-in because
 * /api/pilot/sessions/update replaces the whole record: every field below has
 * to be sent back unchanged for the notes to be added to it.
 */
interface ActiveSessionRecord {
  sessionId: string;
  athleteId: string;
  date: string;
  // NULL until check-out. An open session has not been trained yet, so there
  // is no exertion to rate -- see the rpe comment on PilotSession.
  rpe: number | null;
  rpeMethod: SessionRpeMethod;
  checkInNote: string;
  createdAt: string;
}

/** A row of pilot.sessions as GET /api/pilot/sessions/list returns it. */
interface StoredSession {
  sessionId: string;
  athleteId: string;
  date: string;
  rpe: number | null;
  rpeMethod: SessionRpeMethod;
  notes: string;
  completed: boolean;
  createdAt: string;
  /** Last write's stamp. An auto-close sets it to the sweep time, so it is NOT the check-out. '' when absent. */
  updatedAt: string;
  /** The check-out time (a manual check-out's, or an auto-close's last activity plus the window). '' when absent. */
  checkedOutAt: string;
  /** The app closed it after 20 minutes with nothing saved (close_method 'auto_inactivity'), read as the coach's session picker reads it. */
  closedByApp: boolean;
}

type StoredSessionLoadState = 'loading' | 'loaded' | 'unavailable';
type NotesSaveState = 'idle' | 'saving' | 'saved' | 'failed';
type AthleteIdentityState = 'loading' | 'resolved' | 'unavailable';

/**
 * The post-session effort question an athlete answers at check-out, on the
 * 0-10 range pilot.sessions.rpe and validateSessionPayload accept.
 *
 * NUMBERS ONLY, with the two ends explained. The session contract defines the
 * range and the provenance; it does not adopt any published instrument's
 * verbal anchors, and words on 1-9 would change what the athlete is answering.
 * Adopting a sourced scale is its own measurement decision, not copy.
 *
 * Asked about the session JUST FINISHED, never about how ready the athlete
 * felt beforehand. That was the check-in slider until A-FIN-01 removed it; the
 * pre-session self-report is now the wellness check, a different record that
 * must never reach this one -- and neither may the pre-check-in note.
 */
/** Said by the End training form when the app closed the held session (33D-F1). */
export const CLOSED_BY_APP_LINE = 'The app closed this session after 20 minutes with nothing saved. You can still answer and press End training.';
const POST_SESSION_EFFORT_QUESTION = 'How hard was the session you just finished?';
const POST_SESSION_EFFORT_VALUES: readonly number[] = Array.from({ length: 11 }, (_, value) => value);

/**
 * The post-session minutes question, answered at check-out beside the effort
 * question and stored as pilot.sessions.duration_minutes. Optional, starts
 * empty, and only ever the athlete's own number: nothing is prefilled from the
 * check-in time, because check-out is when the button was pressed, not when
 * training ended. Bounds match validateSessionPayload and the column CHECK.
 */
const POST_SESSION_MINUTES_QUESTION = 'How many minutes did you train?';
const POST_SESSION_MINUTES_MIN = 1;
const POST_SESSION_MINUTES_MAX = 300;

/* ---------------------------------------------------------- schedule tab --- */

/**
 * THE SCHEDULE TAB'S READ (WO-N5-01, OD-2026-10-08-009 D13).
 *
 * The unified scheduler stays the booking authority: this view books nothing
 * (its one write is the athlete's own cancel, through the scheduler, SCHED-1);
 * it reads GET /api/pilot/scheduler -- the same call /schedule makes -- and
 * draws two lists. The route already scopes what an athlete gets: every class
 * in the gym (the catalogue), and only this athlete's own registrations, each
 * through the family projection with no staff account id (scheduler route,
 * filterStateForActor and familyClass / familyRegistration). Nothing here
 * widens that; the view draws only fields the route sends a family reader.
 */
export interface ScheduleClassRow {
  class_id: string;
  title: string;
  start_at: string;
  end_at: string;
  location: string;
  capacity: number;
  status: 'open' | 'full' | 'cancelled';
  registered_count: number;
}

export interface ScheduleRegistrationRow {
  registration_id: string;
  class_id: string;
  status: 'registered' | 'waitlisted' | 'cancelled';
  /** Whether the scheduler would accept this athlete's cancel at the read (SCHED-1, 22A-F1). */
  can_cancel?: boolean;
}

const BOOKING_WORD: Record<'registered' | 'waitlisted', string> = {
  registered: 'Booked',
  waitlisted: 'Waitlisted',
};

/** The two lists, from one scheduler read: booked first, the rest of the upcoming catalogue after. */
export function scheduleLists(
  classes: ScheduleClassRow[],
  registrations: ScheduleRegistrationRow[],
  now: number,
): {
  booked: Array<{ registration: ScheduleRegistrationRow & { status: 'registered' | 'waitlisted' }; item: ScheduleClassRow }>;
  available: ScheduleClassRow[];
} {
  const upcoming = classes
    .filter((item) => item.status !== 'cancelled' && Date.parse(item.start_at) > now)
    .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  // A booked session stays listed until its class ENDS, so one in progress is
  // still there; and a booked class the gym cancelled stays, labelled as such,
  // rather than vanishing from the athlete's list.
  const byId = new Map(
    classes.filter((item) => Date.parse(item.end_at) > now).map((item) => [item.class_id, item]),
  );
  const booked: Array<{ registration: ScheduleRegistrationRow & { status: 'registered' | 'waitlisted' }; item: ScheduleClassRow }> = [];
  const bookedIds = new Set<string>();
  for (const registration of registrations) {
    if (registration.status !== 'registered' && registration.status !== 'waitlisted') continue;
    const item = byId.get(registration.class_id);
    if (!item || bookedIds.has(item.class_id)) continue;
    bookedIds.add(item.class_id);
    booked.push({ registration: registration as ScheduleRegistrationRow & { status: 'registered' | 'waitlisted' }, item });
  }
  booked.sort((a, b) => Date.parse(a.item.start_at) - Date.parse(b.item.start_at));
  return { booked, available: upcoming.filter((item) => !bookedIds.has(item.class_id)) };
}

function classWhen(item: ScheduleClassRow): string {
  return formatGymDateTime(item.start_at) ?? item.start_at;
}

type ScheduleReadPayload = { ok?: boolean; classes?: ScheduleClassRow[]; registrations?: ScheduleRegistrationRow[] } | null;

/**
 * The dashboard's Next Session tile (UXB-17): the athlete's first booked class
 * that is not cancelled, from the same scheduler read the Schedule tab makes.
 * It said "Nothing posted yet." always, while Schedule listed real bookings.
 * Words only, never a number that did not come from a read. PROPOSED wording.
 * The read is the one Today shares with the I'm here card (F-127).
 */
function nextSessionLineFrom(read: TodaySchedulerRead, clockMs: number): string {
  if (read.state === 'loading') return 'Checking...';
  if (read.state === 'failed') return 'Unavailable';
  const next = scheduleLists(read.classes as ScheduleClassRow[], read.registrations, Math.max(clockMs, read.readAt))
    .booked.find(({ item }) => item.status !== 'cancelled');
  return next
    ? `${next.item.title} · ${classWhen(next.item)}${next.registration.status === 'waitlisted' ? ' (waitlist)' : ''}`
    : 'Nothing booked.';
}

/** The Schedule tab's lists. Reads when mounted -- the tab mounts it only while open -- and again on Try again. */
export function AthleteScheduleView() {
  const [read, setRead] = useState<
    | { state: 'loading' }
    | { state: 'failed' }
    | { state: 'ready'; classes: ScheduleClassRow[]; registrations: ScheduleRegistrationRow[]; readAt: number }
  >({ state: 'loading' });
  const [readAttempt, setReadAttempt] = useState(0);
  /* CANCEL A BOOKING (SCHED-1, 22A-F1; Overwatch Q1 = A). The athlete cancels
     their own booking before the class starts, through the scheduler, which
     decides (can_cancel at the read, and cancel_registration itself). A second
     press cancels. Whatever the answer, the lists are read again, so a refusal
     (the class started, or it was already cancelled) leaves nothing stale. The
     clock ticks so the button leaves a class that starts while the tab is open. */
  const [clockMs, setClockMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClockMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const [confirmCancelId, setConfirmCancelId] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelAnswer, setCancelAnswer] = useState<{ ok: boolean; words: string } | null>(null);
  const cancelBooking = async (registrationId: string) => {
    if (cancelBusy) return;
    setCancelBusy(true);
    setCancelAnswer(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/scheduler`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel_registration', registration_id: registrationId }),
      });
      const result = (await response.json().catch(() => null)) as { ok?: boolean; error?: unknown } | null;
      if (response.ok && result?.ok === true) {
        setCancelAnswer({ ok: true, words: 'Booking cancelled.' });
      } else {
        setCancelAnswer({
          ok: false,
          words: typeof result?.error === 'string' && result.error
            ? result.error
            : 'That did not go through. Check your sessions before trying again.',
        });
      }
    } catch {
      setCancelAnswer({ ok: false, words: 'That did not go through. Check your sessions before trying again.' });
    } finally {
      // Busy until the re-read lands (the read effect clears it), so the old
      // row's button cannot send a second cancel meanwhile.
      setReadAttempt((n) => n + 1);
    }
  };

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        // Upcoming classes, and booked ones until they end (SCHEDWIN-1): from the gym day of this read.
        const response = await fetch(`${apiBase()}/api/pilot/scheduler${todaysLimit()}`, { method: 'GET', credentials: 'include' });
        const payload = (await response.json().catch(() => null)) as ScheduleReadPayload;
        if (!response.ok || !payload?.ok || !Array.isArray(payload.classes) || !Array.isArray(payload.registrations)) {
          throw new Error('unreadable');
        }
        // "Upcoming" is measured from the moment of the read, not re-taken on every render.
        if (live) setRead({ state: 'ready', classes: payload.classes, registrations: payload.registrations, readAt: Date.now() });
        if (live) setCancelBusy(false);
      } catch {
        if (live) setRead({ state: 'failed' });
        if (live) setCancelBusy(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [readAttempt]);

  if (read.state === 'loading') {
    return <p className="t-body text-[color:var(--bone-300)]" role="status">Loading your schedule...</p>;
  }
  if (read.state === 'failed') {
    // Never an empty list: an unread schedule and an empty one mean opposite things.
    return (
      <div className="space-y-[var(--s3)]">
        {/* A cancel's answer stays said even when the read after it fails. */}
        {cancelAnswer ? (
          <p className="t-body" role={cancelAnswer.ok ? 'status' : 'alert'}>{cancelAnswer.words}</p>
        ) : null}
        <p className="t-body" role="alert">Your schedule could not be loaded.</p>
        <button
          type="button"
          onClick={() => {
            setRead({ state: 'loading' });
            setReadAttempt((n) => n + 1);
          }}
          className="btn btn--kiosk"
        >
          Try again
        </button>
      </div>
    );
  }

  // Upcoming and finished are judged by the ticking clock, not by when the page was read (R1 C-F6).
  const { booked, available } = scheduleLists(read.classes, read.registrations, Math.max(clockMs, read.readAt));
  return (
    <div className="space-y-[var(--s5)]">
      <section className={`${PANEL_RAISED} space-y-[var(--s3)]`} aria-label="Your sessions">
        <h3 className="t-label">Your sessions</h3>
        {cancelAnswer ? (
          <p className="t-body" role={cancelAnswer.ok ? 'status' : 'alert'}>{cancelAnswer.words}</p>
        ) : null}
        {booked.length === 0 ? (
          <p className="t-body text-[color:var(--bone-300)]">You have no booked sessions.</p>
        ) : (
          <ul className="space-y-[var(--s3)]">
            {booked.map(({ registration, item }) => (
              <li key={registration.registration_id} className="flex flex-wrap items-baseline justify-between gap-[var(--s3)]">
                <div className="min-w-0">
                  <p className="font-semibold text-[color:var(--bone-100)]">{item.title}</p>
                  <p className="t-body text-[color:var(--bone-300)]">
                    {classWhen(item)}{item.location ? ` · ${item.location}` : ''}
                  </p>
                </div>
                <span className="t-label">{item.status === 'cancelled' ? 'Class cancelled' : BOOKING_WORD[registration.status]}</span>
                {registration.can_cancel && item.status !== 'cancelled' && Date.parse(item.start_at) > clockMs ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmCancelId !== registration.registration_id) {
                        setConfirmCancelId(registration.registration_id);
                        return;
                      }
                      setConfirmCancelId('');
                      void cancelBooking(registration.registration_id);
                    }}
                    disabled={cancelBusy}
                    className="btn btn--ghost disabled:opacity-60"
                  >
                    {confirmCancelId === registration.registration_id ? 'Press again to cancel' : 'Cancel'}
                    <span className="sr-only">: {item.title}</span>
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={`${PANEL_RAISED} space-y-[var(--s3)]`} aria-label="Upcoming classes">
        <h3 className="t-label">Upcoming classes</h3>
        {available.length === 0 ? (
          <p className="t-body text-[color:var(--bone-300)]">No upcoming classes are scheduled.</p>
        ) : (
          <ul className="space-y-[var(--s3)]">
            {available.map((item) => {
              const left = Math.max(0, item.capacity - item.registered_count);
              const full = item.status === 'full' || left === 0;
              return (
                <li key={item.class_id} className="flex flex-wrap items-baseline justify-between gap-[var(--s3)]">
                  <div className="min-w-0">
                    <p className="font-semibold text-[color:var(--bone-100)]">{item.title}</p>
                    <p className="t-body text-[color:var(--bone-300)]">
                      {classWhen(item)}{item.location ? ` · ${item.location}` : ''}
                    </p>
                  </div>
                  <span className="t-label">{full ? 'Full' : `${left} ${left === 1 ? 'spot' : 'spots'} left`}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * The minutes box as check-out reads it: empty is "not answered" (null), a
 * whole number in range is the answer, anything else is invalid and check-out
 * waits for it to be fixed or cleared -- it never drops a typed answer
 * silently or guesses what was meant.
 */
export function parsePostSessionMinutes(
  draft: string,
): { status: 'empty' } | { status: 'valid'; minutes: number } | { status: 'invalid' } {
  const trimmed = draft.trim();
  if (trimmed === '') return { status: 'empty' };
  if (!/^\d+$/.test(trimmed)) return { status: 'invalid' };
  const minutes = Number(trimmed);
  if (minutes < POST_SESSION_MINUTES_MIN || minutes > POST_SESSION_MINUTES_MAX) return { status: 'invalid' };
  return { status: 'valid', minutes };
}

/**
 * A-FIN-07. Pain severity, 1 to 10 -- and deliberately NOT 0 to 10 like the
 * effort scale above it.
 *
 * `severity_1_10` is the unit the observation is stored under, and
 * `painReportAlert.ts` treats a value at or below zero as "not a pain report"
 * and raises no coach alert for it. A 0 button would therefore be a control
 * that files a report nobody is told about, which is the failure this slice
 * exists to remove rather than a second way to express it. An athlete with no
 * pain does not open this modal.
 */
const PAIN_SEVERITY_VALUES: readonly number[] = Array.from({ length: 10 }, (_, index) => index + 1);

/**
 * pilot.sessions stores date as `date` and rpe as `numeric`, and node-postgres
 * hands both back in shapes the session validator rejects on the way in: a
 * timestamp for the first, a string for the second. A rehydrated record is
 * sent straight back by check-out, so it is normalized on arrival. A row that
 * cannot be normalized is dropped rather than half-trusted -- a session whose
 * identity or timing is unreadable must not become the one the athlete is
 * offered a check-out for.
 */
/**
 * pilot.sessions.rpe as the training card needs it: a number, or null for
 * "nobody has rated this session".
 *
 * The column is `numeric` and node-postgres hands it back as a string, so a
 * coercion is unavoidable -- but absence is tested first, because Number(null)
 * is 0 and 0 is a real RPE. An unparseable value is absent too: a row that
 * cannot be read is not a row rated zero.
 */
function normalizeCardRpe(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeStoredSession(row: unknown): StoredSession | null {
  if (!row || typeof row !== 'object') {
    return null;
  }

  const record = row as Record<string, unknown>;
  const sessionId = typeof record.session_id === 'string' ? record.session_id.trim() : '';
  const athleteId = typeof record.athlete_id === 'string' ? record.athlete_id.trim() : '';
  const date = typeof record.date === 'string' ? record.date.slice(0, 10) : '';
  const createdAt = typeof record.created_at === 'string' ? record.created_at : '';

  // null and undefined are checked BEFORE Number(), because Number(null) is 0
  // and 0 is a legitimate RPE. Coercing first would turn "not rated yet" into
  // "rated it zero" -- a fabricated reading, and the exact class of defect the
  // rpe/readiness separation exists to end.
  const rpeIsAbsent = record.rpe === null || record.rpe === undefined;
  const rpe = rpeIsAbsent ? null : Number(record.rpe);

  if (!sessionId || !athleteId || !date || !createdAt) {
    return null;
  }
  if (rpe !== null && !Number.isFinite(rpe)) {
    return null;
  }

  // An unrecognised method is not silently treated as the honest one. Anything
  // this client does not know reads as UNKNOWN, which is what a row predating
  // the method column genuinely is.
  const rpeMethod: SessionRpeMethod = record.rpe_method === 'athlete_post_session_self_report'
    ? 'athlete_post_session_self_report'
    : 'UNKNOWN';

  return {
    sessionId,
    athleteId,
    date,
    rpe,
    rpeMethod,
    notes: typeof record.notes === 'string' ? record.notes : '',
    completed: record.completed_flag === true,
    createdAt,
    updatedAt: typeof record.updated_at === 'string' ? record.updated_at : '',
    checkedOutAt: typeof record.checked_out_at === 'string' ? record.checked_out_at : '',
    closedByApp: record.close_method === 'auto_inactivity',
  };
}

/* Goal states are queue outcomes, so they wear the design system's badge rungs
   with a glyph beside the label (Laws 2 + 3), never colour alone. */
function getGoalStatusBadge(status: GoalStatus): { className: string; glyph: string } {
  if (status === 'Active') return { className: 'badge badge--monitor', glyph: '◉' };
  if (status === 'Completed') return { className: 'badge badge--cleared', glyph: '✓' };
  return { className: 'badge badge--restricted', glyph: '▲' };
}

/* This workspace is a gym-floor kiosk surface (PAGE_MAP: ink, Law 5), so tabs
   are floor-sized: every target clears var(--tap). A selected tab is a control
   in the "on" position — brass chassis, never a status colour (Laws 1 + 2). */
const KIOSK_TAB_BASE =
  'inline-flex min-h-[var(--tap)] items-center rounded-[var(--r-md)] border-2 px-[var(--s4)] font-mono text-[length:var(--t-md)] font-bold uppercase tracking-[0.08em] transition focus-visible:outline-none focus-visible:shadow-[var(--focus)]';
const KIOSK_TAB_ACTIVE = 'border-[color:var(--brass-600)] bg-[var(--brass-500)] text-[color:var(--hide-950)]';
const KIOSK_TAB_INACTIVE =
  'border-[color:rgb(var(--brass-400-rgb)_/_.28)] bg-[rgba(0,0,0,.26)] text-[color:var(--bone-300)] hover:border-[color:var(--brass-400)] hover:text-[color:var(--bone-100)]';

/* What the workspace is for, said on Today only. */
const WORKSPACE_LEAD = "Say how you feel, do today's work, and keep your goals where you can see them.";

/* Kiosk panel shells — the sheet's materials instead of bordered rectangles. */
const PANEL = 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]';
const PANEL_RAISED = 'mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)]';

// SHADOW Session Load feed: none from this screen. It used to run at
// check-in with the pre-session readiness slider as `session_rpe` and a
// pre-session duration box as `duration`, so SHADOW multiplied two numbers
// that had not measured anything yet. Check-out now collects both real inputs
// -- the effort answer and the minutes trained -- and stores them on the
// session (pilot.sessions.rpe / duration_minutes); session load is computed
// from those by the reads that show it. Wiring them into SHADOW's formula
// engine is separate work. No default and no prefill on either input: a
// prefilled control that nobody touches is indistinguishable from an answer,
// which is exactly how a planned 60 minutes once became an observed duration.

// The vocabularies this tab reads. A rabbit hole is stored against one stable
// key, and the read takes one anchor at a time, so the tab asks for the terms
// that describe an athlete's own development: every progression gap type and
// every severity. Built from the shared vocabulary rather than retyped, so a
// term added to either list is asked for here without another edit.
const RABBIT_HOLE_TAB_ANCHORS: ReadonlyArray<{ anchorType: 'gap_type' | 'severity'; anchorKey: string }> = [
  ...ANCHOR_KEY_OPTIONS.gap_type.map((option) => ({ anchorType: 'gap_type' as const, anchorKey: option.key })),
  ...ANCHOR_KEY_OPTIONS.severity.map((option) => ({ anchorType: 'severity' as const, anchorKey: option.key })),
];

interface RabbitHoleTopic {
  anchorType: string;
  anchorKey: string;
  lessons: RabbitHoleLessonItem[];
}

type RabbitHoleLoadState = 'loading' | 'loaded' | 'unavailable';

type AthleteTracksRead =
  | { state: 'loading' }
  | { state: 'unavailable' }
  | { state: 'loaded'; tracks: TrackID[] };

/**
 * The tracks this athlete is on, by name.
 *
 * Read from /api/pilot/athlete/tracks, which serves the signed-in athlete's
 * own entry in the map the gym's admin saves on /admin -- the same record, so
 * what the admin set is what shows here.
 *
 * NAMES ONLY. A track's description and focus workout are not shown.
 *
 * A read that did not complete is never shown as "no track": that would tell
 * an athlete nobody has placed them when the app simply could not look.
 */
function AthleteTracksPanel() {
  const [read, setRead] = useState<AthleteTracksRead>({ state: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athlete/tracks`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        const payload = response.ok ? ((await response.json()) as { tracks?: unknown }) : null;
        if (controller.signal.aborted) {
          return;
        }
        if (!payload || !Array.isArray(payload.tracks)) {
          setRead({ state: 'unavailable' });
          return;
        }
        const assigned = payload.tracks;
        setRead({ state: 'loaded', tracks: allTrackIds.filter((trackId) => assigned.includes(trackId)) });
      } catch {
        if (!controller.signal.aborted) {
          setRead({ state: 'unavailable' });
        }
      }
    })();

    return () => controller.abort();
  }, []);

  return (
    <>
      <h3 className="t-label">Your tracks</h3>
      {read.state === 'loading' && (
        <p className="text-[length:var(--t-md)] text-[color:var(--bone-400)]">Reading your tracks…</p>
      )}
      {read.state === 'unavailable' && (
        <p role="alert" className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
          Your tracks could not be read. If this keeps happening, tell your coach.
        </p>
      )}
      {read.state === 'loaded' && read.tracks.length === 0 && (
        <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
          No track has been assigned to you in the app yet.
        </p>
      )}
      {read.state === 'loaded' && read.tracks.length > 0 && (
        <ul className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)] space-y-[var(--s2)]">
          {read.tracks.map((trackId) => (
            <li key={trackId} className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
              {trackManifests[trackId].name}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * The gym's authored lessons, as the athlete reads them.
 *
 * Every lesson here was written by a person at this gym. Nothing on this
 * surface carries a SHADOW evidence tier -- PROVEN / EMERGING / EXPERIMENTAL /
 * RESEARCH_NEEDED grade retrieved and cited material, and coaching written by
 * hand cannot borrow that authority.
 *
 * A topic with no lesson is not drawn at all, and a read that did not complete
 * is never reported as an empty library: "the gym has published nothing" is a
 * claim about the coaches, not about the network.
 */
function AthleteRabbitHoleLibrary() {
  const [topics, setTopics] = useState<RabbitHoleTopic[]>([]);
  const [loadState, setLoadState] = useState<RabbitHoleLoadState>('loading');
  const [isPartial, setIsPartial] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    void (async () => {
      const results = await Promise.all(RABBIT_HOLE_TAB_ANCHORS.map(async (anchor) => {
        try {
          const response = await fetch(`${apiBase()}/api/pilot/rabbit-holes/get`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ anchor_type: anchor.anchorType, anchor_key: anchor.anchorKey }),
            signal: controller.signal,
          });

          if (!response.ok) {
            return { anchor, lessons: null };
          }

          const payload = (await response.json()) as { ok?: boolean; rabbit_holes?: RabbitHoleLessonItem[] };
          if (payload.ok !== true || !Array.isArray(payload.rabbit_holes)) {
            return { anchor, lessons: null };
          }

          return { anchor, lessons: payload.rabbit_holes };
        } catch {
          return { anchor, lessons: null };
        }
      }));

      if (controller.signal.aborted) {
        return;
      }

      const failures = results.filter((result) => result.lessons === null).length;
      if (failures === results.length) {
        setTopics([]);
        setIsPartial(false);
        setLoadState('unavailable');
        return;
      }

      setTopics(
        results
          .filter((result) => result.lessons !== null && result.lessons.length > 0)
          .map((result) => ({
            anchorType: result.anchor.anchorType,
            anchorKey: result.anchor.anchorKey,
            lessons: result.lessons as RabbitHoleLessonItem[],
          })),
      );
      setIsPartial(failures > 0);
      setLoadState('loaded');
    })();

    return () => controller.abort();
  }, [readAttempt]);

  if (loadState === 'loading') {
    return <span className="working">Loading the gym&apos;s rabbit holes...</span>;
  }

  if (loadState === 'unavailable') {
    return (
      <div className="space-y-[var(--s3)]">
        <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]" role="alert">
          The gym&apos;s rabbit holes could not be loaded right now. That is a problem reaching the app, not a sign
          that none have been written.
        </p>
        <button
          type="button"
          onClick={() => {
            setLoadState('loading');
            setReadAttempt((n) => n + 1);
          }}
          className="btn btn--kiosk"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-[var(--s5)]">
      {isPartial ? (
        <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
          Some topics could not be loaded, so what follows is not the full list.
        </p>
      ) : null}

      {topics.length === 0 && !isPartial ? (
        <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
          Your coaches have not published a rabbit hole yet. When they do, it appears here.
        </p>
      ) : null}

      {topics.map((topic) => (
        <div key={`${topic.anchorType}:${topic.anchorKey}`} className="space-y-[var(--s4)]">
          <h3 className="t-eyebrow">
            {anchorLabel(topic.anchorType, topic.anchorKey)}
          </h3>
          {/* A lesson is an authored sheet, so it is a paper object on the
              leather ground — its ink comes from the material itself. */}
          {topic.lessons.map((lesson) => (
            <article key={lesson.rabbit_hole_id} className="mat-paper rounded-[var(--r-md)] p-[var(--s5)] space-y-[var(--s4)]">
              {/* Provenance before content: who is talking, and on what
                  authority, before the claim itself. */}
              <p className="t-label">
                Gym coaching · Written by {lesson.author_display_name}
              </p>
              <h4 className="text-[length:var(--t-md)] font-semibold">{lesson.title}</h4>
              <p className="text-[length:var(--t-md)] leading-relaxed"><strong>Concept:</strong> {lesson.concept}</p>
              {lesson.homework ? (
                <div className="rounded-[var(--r-md)] border-l-4 border-[color:var(--brass-700)] bg-[var(--paper-2)] p-[var(--s4)]">
                  <p className="text-[length:var(--t-md)] leading-relaxed"><strong>Homework:</strong> {lesson.homework}</p>
                </div>
              ) : null}
              {lesson.citation ? (
                <p className="text-[length:var(--t-md)] opacity-80">
                  <strong>Library source:</strong> {lesson.citation.document_name}
                </p>
              ) : null}
            </article>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * End training, collapsed (lane U3 B4, Overwatch Q1 B): one End training
 * button opens the check-out questions in place, and their own End training
 * ends the session. The opener gives way, so a screen never shows two, and
 * focus moves to what opened. It holds only "open"; the questions and the end
 * are the workspace's (children). A refused end is said under it (Q2 A).
 */
function EndTrainingControl({ children, failure, note }: { children: ReactNode; failure: string | null; note?: string | null }) {
  const [open, setOpen] = useState(false);
  const questionsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) questionsRef.current?.focus({ preventScroll: true });
  }, [open]);
  return (
    <div className="locker-controls space-y-[var(--s4)]">
      {note ? <p className="t-body" role="status">{note}</p> : null}
      {open ? (
        <div ref={questionsRef} tabIndex={-1} role="group" aria-label="End training" className="space-y-[var(--s4)]">
          {children}
        </div>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="btn btn--main btn--kiosk">
          End training
        </button>
      )}
      {failure ? (
        <p role="alert" className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-200)]">{failure}</p>
      ) : null}
    </div>
  );
}

export default function AthleteWorkspace() {
  const cornerLook = useRoomLook('athleteCorner');
  /* What the hold banner's last read found, for the restriction notice beside it (RESTRICT-1, 20G-F4). */
  const [holdRead, setHoldRead] = useState<HoldReadOutcome>('loading');
  /* The workspace opens on How I feel today, Today's first tab (lane AS-8,
     Overwatch Q1 A on #2020; the plan in OD-2026-11-19-007 ruling 1: "opens on
     I'm here and How I feel today"). My Corner is drawn on that tab too, so
     Report pain, Start training and End training are on the opening screen. */
  /* The open tab is kept in the address (`?tab=`), so coming back to the
     workspace opens the tab the athlete left (app scrub ATH-16; lane
     AS4-4D4E). No value, or one the rail does not draw, opens How I feel
     today as before. A Floor in the address before today's check-in still
     draws the Floor's lock below; the address does not get past it. */
  const assessmentsRead = useOwnAssessmentResults();
  const tabGroups = React.useMemo(() => athleteTabGroups<TabID, TabGroup>(TAB_GROUPS, assessmentsRead), [assessmentsRead]);
  const addressable = React.useMemo(() => addressableTabs(tabGroups), [tabGroups]);
  const [activeTab, setActiveTabRaw] = useTabParam<TabID>(addressable, 'bio-checkin');
  /* A gym tablet (ARRIVAL-1 PR d): see ARRIVAL MODE below. */
  const tabletMarked = useGymTabletMarked();
  const [fightCard, setFightCard] = useState<FightCardPayload | null>(null);
  const [backendAthleteId, setBackendAthleteId] = useState<string | null>(null);
  const [athleteIdentityState, setAthleteIdentityState] = useState<AthleteIdentityState>('loading');
  /* The last word from the backend about what just saved. A goal's message
     belongs to the Goals tab: "Progress saved: 30%." stayed on screen over
     every other tab until something else overwrote it (F-048). `tab` is the
     one tab a message belongs to; null means it is about the visit as a
     whole (check-in, check-out) and stays as it always did. Leaving the tab
     drops a message that belongs to it, in the same step as the tab change,
     so coming back does not bring it back. */
  const [syncMessage, setSyncMessage] = useState<{ text: string; tab: TabID | null }>({ text: '', tab: null });
  const backendSyncMessage = syncMessage.tab === null || syncMessage.tab === activeTab ? syncMessage.text : '';
  const setBackendSyncMessage = useCallback((text: string) => setSyncMessage({ text, tab: null }), []);
  // The tab the athlete is on RIGHT NOW, for handlers that finish later: a
  // save that lands after they have left Goals has nobody to tell, and storing
  // its message would only bring it back on the next visit. Kept in step by
  // setActiveTab below, which is the only thing that changes the tab.
  const currentTabRef = useRef<TabID>(activeTab);
  const setGoalSyncMessage = useCallback((text: string) => {
    if (currentTabRef.current !== 'smart-goals') return;
    setSyncMessage({ text, tab: 'smart-goals' });
  }, []);
  const setActiveTab = useCallback((tab: TabID) => {
    currentTabRef.current = tab;
    setActiveTabRaw(tab);
    setSyncMessage((current) => (current.tab !== null && current.tab !== tab ? { text: '', tab: null } : current));
    // useTabParam's setter is stable (its own useCallback on a constant default).
  }, [setActiveTabRaw]);

  // Check-In State.
  //
  // The five sliders that used to sit here (sleepHours, motivation, soreness,
  // hydrationStatus, expandedCheckIn) are gone: they were local state bound to
  // controls that persisted nothing, and their replacements live in
  // AthleteCheckInPanel writing to /api/pilot/athlete/check-in.
  //
  // The RECORD is owned here rather than in the panel on purpose. The Floor tab
  // is gated on having checked in, and that gate has to be right whether or not
  // the athlete has ever opened the check-in tab -- a panel that fetches its own
  // state would leave the gate guessing until it mounted.
  const [todayCheckIn, setTodayCheckIn] = useState<AthleteCheckInRecord | null>(null);
  const [recentCheckIns, setRecentCheckIns] = useState<AthleteCheckInRecord[]>([]);
  // The How I feel today form's unsaved answers (lane AS-8). My Corner's Report
  // pain sits right above the form and opens the Dashboard, which unmounts it;
  // without this the athlete came back to an empty form. Held here, so it goes
  // with the workspace when the athlete signs out. A ref: nothing on screen
  // reads it, and a keystroke must not redraw the workspace.
  const checkInDraftRef = useRef<AthleteCheckInDraft | null>(null);
  const rememberCheckInDraft = useCallback((draft: AthleteCheckInDraft) => {
    checkInDraftRef.current = draft;
  }, []);
  const readCheckInDraft = useCallback(() => checkInDraftRef.current, []);
  const [checkInLoading, setCheckInLoading] = useState(true);
  const [checkInLoadError, setCheckInLoadError] = useState<string | null>(null);
  /* Set by the pain report below, never by the athlete directly. It is a
     display of "a pain report was filed this session", which is why it is
     rendered as a status line and not as a tickbox: the tickbox let an athlete
     set it by hand, and that hand-set value went nowhere. */
  const [injuryFlag, setInjuryFlag] = useState(false);
  /* `readinessToTrain` stood here as useState(8) until A-FIN-01. It drove the
     "How ready do you feel today?" slider, so before the athlete touched
     anything the screen already claimed they had said 8/10 -- on the slider,
     on the summary tile ("8/10 · GREEN"), and in the note check-in stored.
     There is no replacement state: the pre-session self-report is the wellness
     check (todayCheckIn above), and the only pre-session input on the Session
     Log is an optional note that starts empty (checkInNotes below). */
  const [selectedPainLocation, setSelectedPainLocation] = useState<string | null>(null);
  const [showPainModal, setShowPainModal] = useState(false);
  /* WHERE THE PAIN MODAL MOUNTS (lane U1, SC2-4; dry-run item 5). The root
     .room is `isolation: isolate` and `.room > *` is z-index 1, so a modal
     inside it can never paint above the sticky role header (z-50), whatever
     its own z-index: on a phone the header covered the modal's title. The
     header and this page share one layer (ThemeProvider's div), so the modal
     mounts in the room's parent -- still inside the kiosk surface and the
     .ge-locker look, outside the room -- where its z-[60] beats the header's
     z-50. Before the room has mounted it renders in place. */
  const [modalHost, setModalHost] = useState<HTMLElement | null>(null);
  const roomRef = useCallback((room: HTMLDivElement | null) => {
    setModalHost(room?.parentElement ?? null);
  }, []);
  const aboveTheHeader = (node: ReactNode) => (modalHost ? createPortal(node, modalHost) : node);
  /* A-FIN-07. These two started as 'Dull' and 3, so the pain modal opened with
     "Dull, 3/10" already on screen -- an answer about a child's body that the
     child had not given. It is the same false-answer defect A-FIN-01 removed
     from the readiness slider, and it sat on the one input whose whole purpose
     is telling an adult that something hurts.

     `null` is the unanswered state and is not a legal pain report: the save
     guard refuses it before any fetch. That refusal is deliberate rather than
     a nullable payload. `painReportAlert.ts` reads a null observation value as
     "no reading" and raises no coach alert, so sending an incomplete report
     would store a row that looks filed and alerts nobody -- worse than
     refusing it here, where the athlete can still see the form. */
  const [currentPainType, setCurrentPainType] = useState<PainType | null>(null);
  const [currentPainSeverity, setCurrentPainSeverity] = useState<number | null>(null);
  /* DR-25 (Jason 2026-11-23, DR-25 A): the athlete's optional note. Empty
     until the athlete writes in it; an empty or blank note sends nothing. */
  const [currentPainNote, setCurrentPainNote] = useState('');
  const [painLog, setPainLog] = useState<PainLogEntry[]>([]);
  const [isSavingPain, setIsSavingPain] = useState(false);
  const [painSaveMessage, setPainSaveMessage] = useState('');
  /* A-FIN-07. One expression, read by both the disabled Save button and the
     line that says why it is disabled, so the control and its explanation
     cannot drift apart. The save handler repeats the same test rather than
     trusting this, because a disabled button is a courtesy and a guard is a
     guarantee. */
  const painReportIncomplete = currentPainType === null || currentPainSeverity === null;
  /* DR-25. The note is counted the way the server counts it (painReportNotes.ts):
     trimmed, in characters (code points), so an emoji is one, not two. A box
     limit (maxLength) counts differently per browser and could pass a note the
     server refuses -- which refuses the whole pain report, and no coach is told
     -- so the limit is checked here and Save waits, with the reason on screen. */
  const painNoteLength = [...currentPainNote.trim()].length;
  const painNoteTooLong = painNoteLength > PAIN_NOTE_MAX;

  // Goals State - Real API data
  const [smartGoals, setSmartGoals] = useState<SMARTGoal[]>([]);
  /* Own-words goals still being worked on. They have their own board, so they
     are not SMART cards, but "Active Goals" counts them too (UXB-18; Overwatch
     Q2 A: the number matches the Goals tab). */
  const [ownWordsActive, setOwnWordsActive] = useState(0);
  // Every own-words goal, reached or not: the Goals tab's empty line must not
  // say "Nothing on the board yet" under a board that lists some (L5a review).
  const [ownWordsCount, setOwnWordsCount] = useState(0);
  const [goalsLoading, setGoalsLoading] = useState(true);
  const [goalsError, setGoalsError] = useState<string | null>(null);
  const [trainingSessions, setTrainingSessions] = useState<TrainingSession[]>([]);
  const [trainingCardUnavailable, setTrainingCardUnavailable] = useState(false);
  const [trainingSummary, setTrainingSummary] = useState<TrainingCardSummary | null>(null);

  const [showGoalForm, setShowGoalForm] = useState(false);
  // Adult or not, from the answer the athlete already gets for their own media
  // consent (is_adult). Missing, failed or not yet read counts as a minor, so
  // the guardian clause stays (OD-2026-10-04-010).
  const [isAdultAthlete, setIsAdultAthlete] = useState(false);
  // A THIRD state for the same read: has the age answer finished (landed or failed)? Lines that are only true for a minor (the supervision words) wait for it, so an adult never sees one while it loads. The rule itself
  // is unchanged: no answer still counts as a minor.
  const [isAdultKnown, setIsAdultKnown] = useState(false);
  useEffect(() => {
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsAdultAthlete(false);
    setIsAdultKnown(false);
    if (!backendAthleteId) return undefined;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athlete/media-consent`, { credentials: 'include' });
        const payload = (await response.json().catch(() => null)) as { is_adult?: unknown } | null;
        if (live && response.ok && payload?.is_adult === true) setIsAdultAthlete(true);
      } catch {
        // Stays a minor.
      } finally {
        if (live) setIsAdultKnown(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [backendAthleteId]);
  const [isCreatingGoal, setIsCreatingGoal] = useState(false);
  const [savingGoalProgressId, setSavingGoalProgressId] = useState<string | null>(null);
  const [newGoalTitle, setNewGoalTitle] = useState('');
  const [newGoalCategory, setNewGoalCategory] = useState<SMARTCategory>('Boxing');
  const [newGoalTargetDate, setNewGoalTargetDate] = useState('');
  const [newGoalSuccessMetric, setNewGoalSuccessMetric] = useState('');

  // The work a coach assigned this athlete that is still open: the Floor's
  // list and the Today card's count, from the one read. Kept in the order the
  // API returned it -- the Floor does not re-rank a coach's list.
  const [openCoachWork, setOpenCoachWork] = useState<CoachWorkItem[]>([]);
  // The issued workouts the open work is steps of (lane P7c), as the same
  // read sends them beside the items.
  const [coachWorkouts, setCoachWorkouts] = useState<IssuedWorkoutView[]>([]);
  // The closed cards' lines (RH-1); null when the answer did not carry them readably.
  const [coachClosedCards, setCoachClosedCards] = useState<ClosedCards | null>(null);
  const [assignedWorkLoading, setAssignedWorkLoading] = useState(true);
  // The athlete the shown assigned work was read for (null: nothing shown).
  const assignedWorkReadOnceRef = useRef<string | null>(null);
  const [assignedWorkError, setAssignedWorkError] = useState<string | null>(null);

  // The gym's own drill library, written by its coaches.
  const [drills, setDrills] = useState<ReferenceDrill[]>([]);
  const [drillsLoading, setDrillsLoading] = useState(true);
  // Bumped by "Try again" to run the reference-library read once more (UXB-13).
  const [drillsReadAttempt, setDrillsReadAttempt] = useState(0);
  const [drillsError, setDrillsError] = useState<string | null>(null);
  // LEVEL 2 of OD-2026-09-19-001: the one drill an athlete has opened. Read
  // from the athlete detail endpoint, which is the server's constructive,
  // provenance-free projection. Reading it writes nothing.
  const [openDrillId, setOpenDrillId] = useState<string | null>(null);
  const [openDrill, setOpenDrill] = useState<DrillDetailView | null>(null);
  const [openDrillLoading, setOpenDrillLoading] = useState(false);
  const [openDrillError, setOpenDrillError] = useState<string | null>(null);

  // Shadow State
  const [shadowObservations, setShadowObservations] = useState<ShadowObservationItem[]>([]);
  const [shadowObservationError, setShadowObservationError] = useState('');
  const [coachMessageBody, setCoachMessageBody] = useState('');
  const [isSendingCoachMessage, setIsSendingCoachMessage] = useState(false);
  const [coachMessageStatus, setCoachMessageStatus] = useState('');

  // Session Log State. The open session is the server's, not this tab's: a
  // shared gym tablet recycles the tab without warning, and an athlete who
  // came back to a check-in button had no way to close the session they were
  // still inside.
  const [storedSessions, setStoredSessions] = useState<StoredSession[]>([]);
  const [storedSessionLoad, setStoredSessionLoad] = useState<StoredSessionLoadState>('loading');
  // The one past session opened under Your Last Sessions (lane REC, REC-1): read by its id
  // from sessions/get, which sends the athlete named fields of their own session only.
  const [openPastSession, setOpenPastSession] = useState<string | null>(null);
  /* The athlete's notes for their coach: typed before check-in (the optional
     pre-check-in note) and after it (the open session's notes box). One state
     for both, so what was written before pressing Check In is the same text
     the open session then shows and keeps saving. It starts empty and only the
     athlete fills it. */
  const [checkInNotes, setCheckInNotes] = useState('');
  const [activeSessionRecord, setActiveSessionRecord] = useState<ActiveSessionRecord | null>(null);
  // The held session the app closed after 20 minutes with nothing saved (33D-F1).
  // It is still held, so the End training form and every answer picked stay;
  // it is dropped once answered or when the gym day changes.
  const [closedByAppId, setClosedByAppId] = useState<string | null>(null);
  const heldClosedByApp = activeSessionRecord !== null && closedByAppId === activeSessionRecord.sessionId;
  const activeSessionRef = useRef<ActiveSessionRecord | null>(null);
  useEffect(() => {
    activeSessionRef.current = activeSessionRecord;
  });
  const [notesSaveState, setNotesSaveState] = useState<NotesSaveState>('idle');
  /* WHICH DRAFT THE 'failed' STATE IS ABOUT. A send error describes one attempt
     on one draft; it is not a property of the box. Held so the screen can stop
     saying "try again" once the athlete has changed what is in the box -- that
     attempt is no longer retryable, and there may be no button left to retry
     with. Meaningful only while notesSaveState is 'failed'. For a withdrawal it
     is the EMPTY box, not the sentinel being written: what the message has to
     be checked against is what the athlete can see. */
  const [notesFailedDraft, setNotesFailedDraft] = useState<string | null>(null);
  /* THE NOTES OF TODAY'S OTHER SESSIONS (SESSNOTE-1, 28C-F1; PR c). The coach
     keeps reading every note shared that gym day, ended or not, so the
     athlete keeps a way to change or withdraw it (OD-2026-09-25-001: "must
     have an intentional way to withdraw one"). Its own draft and send state,
     keyed to that session, so it never mixes with the pre-check-in box. */
  const [endedNoteDrafts, setEndedNoteDrafts] = useState<Record<string, string>>({});
  const [endedNoteSaves, setEndedNoteSaves] = useState<Record<string, { state: NotesSaveState; failedDraft: string | null }>>({});
  const [isCheckingIn, setIsCheckingIn] = useState(false);
  /* Whether the last check-in attempt failed. My Corner sits at the top of the
     screen and the sync message that explains a failure renders below the tab
     content, so the corner needs its own signal to say the tap did not land. */
  const [checkInFailed, setCheckInFailed] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);

  /* The athlete's answer to the post-session effort question, if they gave
     one (A-FIN-05). The check-in controls that used to supply an RPE measured
     the wrong thing -- readiness before training -- and were disconnected; this
     is the control that was missing, asked at the end of the session.

     KEYED TO THE SESSION IT WAS GIVEN FOR. An answer carries the session id,
     and it only counts while that session is the open one, so an answer can
     never drift onto a later session -- "no value from previous sessions" is
     structural, not a reset someone has to remember. It starts null, which is
     "not answered", and stays null unless the athlete picks a number.

     Minutes trained are now asked beside it (postSessionMinutesDraft) and
     stored on the session; nothing is sent to SHADOW from here. */
  const [postSessionEffort, setPostSessionEffort] = useState<{ sessionId: string; value: number } | null>(null);
  // The minutes box, keyed to the session like the effort answer above so a
  // draft can never drift onto a later session.
  const [postSessionMinutesDraft, setPostSessionMinutesDraft] = useState<{ sessionId: string; draft: string } | null>(null);
  // The session-type tag (Jason 2026-10-18), keyed to the session the same way.
  const [postSessionType, setPostSessionType] = useState<{ sessionId: string; value: SessionType } | null>(null);
  // The enjoyment tap (OD-2026-10-17-026 (a)), keyed to the session the same way.
  const [postSessionEnjoyment, setPostSessionEnjoyment] = useState<{ sessionId: string; value: EnjoymentLevel } | null>(null);
  // The after-training notes (NUTRI-1 PR 5b): a 1-5 tap and two short texts, all optional, keyed to the session the same way.
  // They are only ANSWERS here; the check-out hands them over after it has saved and useEndedSessionLogs sends them.
  const [postSessionQuality, setPostSessionQuality] = useState<{ sessionId: string; value: number } | null>(null);
  const [postSessionFirstSlip, setPostSessionFirstSlip] = useState<{ sessionId: string; value: string } | null>(null);
  const [postSessionNextTime, setPostSessionNextTime] = useState<{ sessionId: string; value: string } | null>(null);
  const endedLogs = useEndedSessionLogs();
  // A refused End training, said under the button too (lane U3 B4, Q2 A):
  // it sits far from the foot-of-page message now. Keyed the same way.
  const [checkOutFailure, setCheckOutFailure] = useState<{ sessionId: string; text: string } | null>(null);
  // True after a check-out of a session tagged Sparring, so the after-sparring
  // symptom check asks even if its status read fails. After a refresh the
  // server's after_sparring_due brings it back until it is answered.
  const [afterSparringCheck, setAfterSparringCheck] = useState(false);
  // After a successful end, bring the "Training ended ..." line into view
  // (lane U3 B4, Overwatch Q-CONFIRM A): the questions just closed under the
  // athlete's thumb. My Corner's line on How I feel today and the Dashboard,
  // the rail's elsewhere.
  const [endedAt, setEndedAt] = useState(0);
  const cornerLineRef = useRef<HTMLParagraphElement>(null);
  const railLineRef = useRef<HTMLParagraphElement>(null);
  // "Gym today" on How I feel today (ARRIVAL-1 PR b): closed at first, and
  // kept as the athlete left it while the workspace is open.
  const [gymTodayOpen, setGymTodayOpen] = useState(false);
  const gymTodayId = React.useId();
  // Who is on the floor: one read for the page, drawn beside I'm here or in Gym today.
  const [floorRevision, setFloorRevision] = useState(0);
  const onTheFloorRead = useOnTheFloorRead('athlete', Boolean(backendAthleteId), floorRevision);

  /* ONE SESSION WRITE AT A TIME. A note publication and check-out both send
     the WHOLE session row to /api/pilot/sessions/update, and the server applies
     each one as it arrives with no ordering check -- so a publication already
     in flight when check-out is pressed could land after it and put back
     completed_flag false and the old rpe, reopening a session the athlete had
     just closed and erasing their effort answer. Nothing on this side can
     recall a request that has already left.

     So every session write joins ONE chain. A publication does not leave until
     every earlier one has landed, and check-out waits for the whole chain
     before it sends -- remembering only the latest is not enough, since two
     publications can overlap and the older one could still arrive last. A
     publication still queued when check-out starts is dropped: check-out
     replays what was last PUBLISHED, so what a coach can read is never
     something the athlete did not finish sending. From the moment check-out
     starts no new publication may join -- publishSessionNote refuses while
     isCheckingOut, and checkingOutRef makes that refusal independent of render
     timing, because a queued write may not run for several renders. */
  const sessionWriteChainRef = useRef<Promise<void>>(Promise.resolve());
  const checkingOutRef = useRef(false);
  const checkingInRef = useRef(false);
  /* ONE START, ONE SESSION (P3, OD-2026-11-19-009 "Failed saves"; lane
     SAVEFAIL-P3). The session id is the start's key: the sessions route answers
     a POST of an id it already holds by writing that row again, not by opening a
     second session. So the start a press makes -- its id and gym day -- is kept
     here, in page memory only, and a later press sends that same start until it
     is known to have landed: a stored answer, or a session read that lists it.
     Another athlete or another gym day makes a new one. */
  const pendingStartRef = useRef<{ athleteId: string; sessionId: string; date: string } | null>(null);
  /* End training held once for a typed note that is not shared (ENDTRAIN-1,
     31A-F3, Overwatch Q2 A on #2704): the session id and the note text it held
     for. The hold writes nothing; the next press ends training without the
     note, unless the note changed since the hold (32A-F3), which holds once
     more for the new words. */
  const [checkOutHold, setCheckOutHold] = useState<{ sessionId: string; note: string } | null>(null);
  /* The last note the athlete pressed to share and whether it is still on
     its way or failed. End training pressed while that very text is on the
     wire does not hold (the athlete did share it); if the write then fails,
     the words are still unshared and End training holds after all. */
  /* Moves when a note write is queued and when it lands, and when a start or
     an End training begins and ends, so a background re-read that was out
     across any of them is discarded rather than painting an
     older note state over it (3B-F2). */
  const noteWriteEpochRef = useRef(0);
  const noteShareRef = useRef<{ value: string; state: 'pending' | 'failed' } | null>(null);

  /* The gym's own noises, off unless this browser opted in. play() is safe to
     call unconditionally: it returns false and does nothing when sound is off,
     which is the default and is what a loud floor kiosk stays on. Every call
     below sits beside a visible change that already carries the whole message,
     so the volume being down costs nothing. */
  const { play } = useGymSound();

  const checkInTime = activeSessionRecord ? formatGymStamp(activeSessionRecord.createdAt) : null;

  /* Which group is open is DERIVED from the open tab, never stored alongside
     it. Two sources of truth for one selection is how a nav starts lying: the
     tab is the truth, the group is a read of it. */
  const activeGroup = groupForTab(activeTab, tabGroups);
  const activeGroupTabs = tabGroups.find((group) => group.id === activeGroup)?.tabs ?? [];
  /* The masthead names where you actually are, the way the approved board
     does: the open group as the title, the open surface underneath it. It
     used to read "My Training Dashboard" no matter which of the eleven
     surfaces was showing, so the one line on the page that claimed to say
     where you were was wrong nine times out of eleven. Both fall out of
     activeTab, so neither can drift from the nav. */
  const activeGroupLabel = tabGroups.find((group) => group.id === activeGroup)?.label ?? 'Today';
  const activeTabLabel = activeGroupTabs.find((tab) => tab.id === activeTab)?.label ?? activeGroupLabel;

  /* Where a group opens when its button is pressed: its first surface. For
     Today that is How I feel today, which is also where the workspace opens. */
  const openingTabFor = (group: GroupID): TabID => {
    /* Today opens on Check In, because that is the first thing a visit is
       (owner decision 2026-08-28: "wellness and bios should be the first
       screen that opens, to encourage use").

       This comment used to claim Today always opened on the dashboard. It was
       false the whole time it stood: tabs[0] was Bio Check-In, and this
       function returns tabs[0]. The intention lived here while the behaviour
       lived in TAB_GROUPS, and only one of them decided anything. So this is
       deliberately a DESCRIPTION of what the list does, not a second opinion
       about what it should do -- change the list, not this. */
    return tabGroups.find((entry) => entry.id === group)?.tabs[0]?.id ?? 'my-dashboard';
  };
  const notesDraft = checkInNotes.trim();
  /* WHAT A COACH CAN ACTUALLY SEE RIGHT NOW. The stored note, unless it is the
     system's sentinel -- which is what an unshared or withdrawn session holds,
     and means nothing was shared. Not the same thing as the box: the box is a
     private draft until the athlete shares it. */
  /* THIS PREDICATE MUST MATCH THE SERVER'S. getTodaySessionNote treats an
     empty or whitespace-only note as no note, on top of the two system forms
     -- the column is `text not null` but nothing forbids '' , and the CSV
     seeder writes around the validator that would reject it. If this screen
     filtered only the system forms, a whitespace-only row would have the
     athlete told "your coach can read this" while the coach's read reports
     nothing there. Two screens disagreeing about whether a child said
     something is worse than either answer. */
  const rawStoredNote = activeSessionRecord ? activeSessionRecord.checkInNote : '';
  const sharedNote = rawStoredNote.trim() !== '' && !isSystemCheckInNote(rawStoredNote)
    ? rawStoredNote
    : '';
  const notesStored = notesDraft.length > 0 && notesDraft === sharedNote;
  /* The box holds words the coach cannot read: End training's hold is about
     these (ENDTRAIN-1, Overwatch Q2 A on #2704). */
  const unsharedNoteDraft = notesDraft.length > 0 && !notesStored;
  /* The single deliberate action the box offers, or null when there is nothing
     to do. Emptying the box does NOT withdraw on its own -- it offers the
     withdrawal, which is what keeps an accidental clear from erasing what a
     coach can see while still letting an athlete take it back. */
  const noteAction: 'share' | 'update' | 'withdraw' | null = !activeSessionRecord
    ? null
    : notesDraft.length > 0
      ? (notesDraft === sharedNote ? null : (sharedNote ? 'update' : 'share'))
      : (sharedNote ? 'withdraw' : null);
  /* THE OTHER SESSIONS WHOSE NOTES THE COACH CAN READ RIGHT NOW (SESSNOTE-1
     PR c): every one of this athlete's sessions created on today's gym day
     holding a human note (the same predicate as sharedNote above), newest
     first, except the open session, which has its own box -- exactly the
     notes the coach's reads return, which ignore completion. An older session
     still open (two devices, a staff-created row) gets a box too, so no note a
     coach can read is left without a way to withdraw it. A withdrawal
     or the gym day changing each remove one, which is when it leaves the
     coach's view. Shown whether or not a later session is open: a later
     session no longer hides an earlier note from the coach, so it may not
     hide it from the athlete either (Overwatch decision on #2663, condition 2). */
  const endedNoteSessions = (() => {
    if (storedSessionLoad !== 'loaded' || !backendAthleteId) return [];
    const today = gymDayIso(new Date());
    return storedSessions
      .filter((session) => session.athleteId === backendAthleteId
        && gymDayIso(session.createdAt) === today
        && session.sessionId !== activeSessionRecord?.sessionId
        && session.notes.trim() !== ''
        && !isSystemCheckInNote(session.notes))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  })();
  /* One ended note's box: its draft, what was shared, the one action on offer
     and whether a failed send is still true of the box. The shared note is
     compared trimmed: older rows may carry spaces at the ends (the validator
     trims new writes), and an untouched box must not read as an edit. */
  const endedNoteBox = (session: StoredSession) => {
    const shared = session.notes.trim();
    const draft = endedNoteDrafts[session.sessionId] ?? shared;
    const trimmed = draft.trim();
    const save = endedNoteSaves[session.sessionId] ?? null;
    const action: 'update' | 'withdraw' | null = trimmed.length > 0
      ? (trimmed === shared ? null : 'update')
      : 'withdraw';
    const failed = save !== null && save.state === 'failed' && save.failedDraft === trimmed && action !== null;
    return { shared, draft, trimmed, save, action, failed };
  };
  /* THE SEND ERROR, shown only while it is both TRUE of what is in the box and
     RETRYABLE: the draft it was sent for is still there, and the action that
     failed is still on offer. The state alone is not enough for either -- it
     used to be permanent, so an athlete who cleared the box after a failed
     Share was told to try again with no button left to try with, and an
     athlete whose second publication failed was told only "try again" while
     their coach could still read the version shared before. That last one is
     the screen misstating what a coach can see, which is the defect this whole
     slice exists to end. So: what the coach can read is said first and on its
     own line, and this is added under it, never in place of it. */
  const noteSendFailed = notesSaveState === 'failed'
    && notesFailedDraft === notesDraft
    && noteAction !== null;
  const completedSessions = storedSessions.filter((session) => session.completed);
  const recentSessions = completedSessions.slice(0, 5);
  // The answer for the session that is open now, or null. See postSessionEffort.
  const answeredEffort = postSessionEffort !== null && activeSessionRecord !== null
    && postSessionEffort.sessionId === activeSessionRecord.sessionId
    ? postSessionEffort.value
    : null;
  const answeredSessionType = postSessionType !== null && activeSessionRecord !== null
    && postSessionType.sessionId === activeSessionRecord.sessionId
    ? postSessionType.value
    : null;
  const answeredEnjoyment = postSessionEnjoyment !== null && activeSessionRecord !== null
    && postSessionEnjoyment.sessionId === activeSessionRecord.sessionId
    ? postSessionEnjoyment.value
    : null;
  const answeredQuality = postSessionQuality !== null && activeSessionRecord !== null
    && postSessionQuality.sessionId === activeSessionRecord.sessionId
    ? postSessionQuality.value
    : null;
  const answeredFirstSlip = postSessionFirstSlip !== null && activeSessionRecord !== null
    && postSessionFirstSlip.sessionId === activeSessionRecord.sessionId
    ? postSessionFirstSlip.value
    : '';
  const answeredNextTime = postSessionNextTime !== null && activeSessionRecord !== null
    && postSessionNextTime.sessionId === activeSessionRecord.sessionId
    ? postSessionNextTime.value
    : '';
  const minutesDraft = postSessionMinutesDraft !== null && activeSessionRecord !== null
    && postSessionMinutesDraft.sessionId === activeSessionRecord.sessionId
    ? postSessionMinutesDraft.draft
    : '';
  const parsedMinutes = parsePostSessionMinutes(minutesDraft);
  // "0" or "04" may be "045" mid-typing: check-out stays held, but the error
  // is not announced until the entry cannot become a valid answer.
  const showMinutesError = parsedMinutes.status === 'invalid' && !/^0+$/.test(minutesDraft.trim());
  const shownCheckOutFailure = checkOutFailure !== null && activeSessionRecord !== null
    && checkOutFailure.sessionId === activeSessionRecord.sessionId
    ? checkOutFailure.text
    : null;
  const shownCheckOutHold = activeSessionRecord !== null && checkOutHold?.sessionId === activeSessionRecord.sessionId
    && checkOutHold.note === notesDraft
    && unsharedNoteDraft
    ? (() => {
      /* The note box is in the Dashboard's Session Log; End training is also
         on How I feel today and the Floor, so there the line says where. */
      const where = activeTab === 'my-dashboard' ? '' : ' in the Session Log on the Dashboard';
      return noteAction === 'update'
        ? `Your changed note${where} is not shared yet. Press Update coach to send it to your coach, or press End training again to end without the change.`
        : `Your note${where} is not shared yet. Press Share with coach to send it to your coach, or press End training again to end without it.`;
    })()
    : null;
  // Only a successful read is a number. See AthleteCountRead.
  const openCoachWorkRead: AthleteCountRead = assignedWorkError
    ? { status: 'unavailable' }
    : assignedWorkLoading
      ? { status: 'loading' }
      : { status: 'read', count: openCoachWork.length };
  /* Whether today's wellness check is on record, from the one read that knows:
     the same todayCheckIn / checkInLoading / checkInLoadError the Wellness tab
     and the Floor gate below use, so the summary tile cannot disagree with
     either. Only a read that answered may say "not recorded"; one in flight is
     loading and one that failed is unavailable. A state, never a score -- see
     AthleteWellnessTodayRead. */
  const wellnessTodayRead: AthleteWellnessTodayRead = checkInLoadError !== null
    ? { status: 'unavailable' }
    : checkInLoading
      ? { status: 'loading' }
      : todayCheckIn
        ? { status: 'recorded' }
        : { status: 'not_recorded' };
  /* The day's workout and tasks open once the athlete has checked in (owner
     decision 2026-08-28: they have to do it to see that day's workout and
     tasks, and it must not block any other tool or capability).

     So this gates the FLOOR AND NOTHING ELSE. Dashboard, Goals, Drills,
     Rabbit Holes, Schedule and SHADOW (Ask SHADOW with it) stay open all day, checked in
     or not -- including the pain report, which a child must be able to reach
     without first filling in a form.

     IT FAILS OPEN, deliberately. While the record is still loading, and if it
     could not be read at all, the gate lifts. A child who checked in this
     morning must never be told to do it again because a fetch failed, and a
     floor locked by an error is worse than an ungated one. This is an
     encouragement, not a security boundary: it protects no data, and the
     server decides what it will serve regardless of what this renders. */
  const floorLockedPendingCheckIn = !checkInLoading && checkInLoadError === null && todayCheckIn === null;
  // The check-in line telling the athlete to do wellness next is about the
  // visit as a whole (tab null), so it stays on every tab. Once today's
  // wellness is recorded it is no longer true (F-042): say what is. Derived
  // at render, so a wellness record that lands at any moment is reflected.
  const shownSyncMessage = backendSyncMessage === CHECKED_IN_WELLNESS_NEXT && todayCheckIn !== null
    ? CHECKED_IN_FLOOR_OPEN
    : backendSyncMessage;
  const goalsActive = smartGoals.filter(g => g.status === 'Active').length + ownWordsActive;
  const todaySchedule = useTodaySchedulerRead(athleteIdentityState === 'resolved' && backendAthleteId !== null);
  const { reload: reloadTodaySchedule } = todaySchedule;
  // I'm here's own state (a press in flight, its answer), held here: the card
  // is drawn in My Corner on How I feel today and before the rail on the
  // other Today tabs (ARRIVAL-1 PR b), and a tab change must not drop it.
  const imHereState = useImHere({
    athleteId: backendAthleteId,
    schedule: todaySchedule.read,
    onReload: reloadTodaySchedule,
    onMarked: () => setFloorRevision((current) => current + 1),
  });
  // Back on Today, the I'm here card reads afresh, as it did when it held its
  // own read; the first visit is the read above.
  const wasOnToday = useRef(activeGroup === 'today');
  useEffect(() => {
    const onToday = activeGroup === 'today';
    if (onToday && !wasOnToday.current) void reloadTodaySchedule();
    wasOnToday.current = onToday;
  }, [activeGroup, reloadTodaySchedule]);
  // The tile judges "next" by a ticking clock too, so a class that has started
  // leaves it without a re-read (R1 C-F6).
  const [tileClockMs, setTileClockMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setTileClockMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const nextSessionRead = nextSessionLineFrom(todaySchedule.read, tileClockMs);
  const nextSessionLine = athleteIdentityState === 'unavailable'
    || (athleteIdentityState === 'resolved' && backendAthleteId === null)
    ? 'Unavailable'
    : nextSessionRead;

  /* The gym, account and athlete this page was loaded for, from the session
     answer. A goal save is bound to it (A-013b). */
  const sessionKeyRef = useRef<string | null>(null);

  const loadIdentity = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include' });
      const payload = (await response.json()) as SessionIdentity;
      if (response.ok && payload.authenticated && payload.athlete_id) {
        sessionKeyRef.current = sessionKeyOf(payload);
        setBackendAthleteId(payload.athlete_id);
        setAthleteIdentityState('resolved');
        return;
      }
      setAthleteIdentityState('unavailable');
    } catch {
      // Keep workspace usable in local-only mode when backend session is
      // unavailable. Nothing about a session can be read or written in that
      // state, so the session panel says so rather than offering buttons.
      setAthleteIdentityState('unavailable');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadIdentity();
  }, [loadIdentity]);

  // The reference library is gym-wide coaching content, so it loads once and
  // does not depend on which athlete is signed in. The SERVER decides what is
  // in it: this request carries no promotion filter and no field list, because
  // a filter the client applies is a filter the client can also drop.
  useEffect(() => {
    const controller = new AbortController();

    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/drill-library`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('The reference library did not load.');

        // `drills`, not `items` -- this route answers under a different key
        // from /api/pilot/drills, and reading the wrong one renders an empty
        // library instead of failing.
        const payload = (await response.json()) as {
          drills?: Array<{
            drill_id: string;
            name: string;
            purpose: string;
            setup: string;
            execution: string;
            contact_level: string;
            requires_coach_authorization: boolean;
            cues: string[];
          }>;
        };
        if (controller.signal.aborted) return;

        setDrills((payload.drills ?? []).map((drill) => ({
          id: drill.drill_id,
          name: drill.name,
          purpose: drill.purpose,
          setup: drill.setup,
          execution: drill.execution,
          contactLevel: drill.contact_level,
          requiresCoachAuthorization: drill.requires_coach_authorization,
          cues: drill.cues ?? [],
        })));
        setDrillsError(null);
      } catch (error) {
        if (controller.signal.aborted) return;
        setDrills([]);
        setDrillsError(error instanceof Error ? error.message : 'The reference library did not load.');
      } finally {
        if (!controller.signal.aborted) setDrillsLoading(false);
      }
    })();

    return () => controller.abort();
  }, [drillsReadAttempt]);

  // The opened drill's full detail. Keyed to the drill id and abortable, so a
  // slow answer for a drill the athlete has already left cannot land on the
  // one they opened next. GET only: opening a drill is reading.
  useEffect(() => {
    if (!openDrillId) return;
    const controller = new AbortController();

    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/drill-library?drill_id=${encodeURIComponent(openDrillId)}`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        // 404 is an answer, not a failure: the drill was retired or its
        // reference withdrawn after the list loaded. Trying again cannot help,
        // so it is not described as a load failure.
        if (response.status === 404) throw new Error(DRILL_WITHDRAWN);
        if (!response.ok) throw new Error('This drill did not load.');
        const payload = (await response.json()) as { drill?: AthleteDrillDetail };
        if (controller.signal.aborted) return;
        if (!payload.drill) throw new Error('This drill did not load.');
        setOpenDrill(fromAthleteDrillDetail(payload.drill));
      } catch (error) {
        if (controller.signal.aborted) return;
        setOpenDrillError(error instanceof Error ? error.message : 'This drill did not load.');
      } finally {
        if (!controller.signal.aborted) setOpenDrillLoading(false);
      }
    })();

    return () => controller.abort();
  }, [openDrillId]);

  // State is reset here, in the handler, rather than at the top of the effect:
  // a synchronous setState inside an effect cascades a render before the
  // request has even left.
  const openReferenceDrill = (drillId: string) => {
    setOpenDrill(null);
    setOpenDrillError(null);
    setOpenDrillLoading(true);
    setOpenDrillId(drillId);
  };

  // Back returns focus to the card that opened the drill: the Back button is
  // about to disappear, and focus would otherwise fall to <body>.
  const closeReferenceDrill = () => {
    const openerId = openDrillId;
    setOpenDrillId(null);
    setOpenDrill(null);
    setOpenDrillError(null);
    setOpenDrillLoading(false);
    if (openerId && typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const opener = document.getElementById(learnOpenButtonId(openerId));
        opener?.scrollIntoView?.({ block: 'center' });
        opener?.focus();
      });
    }
  };

  // Fetch goals when athlete ID is set
  // Ids of the cards this page saved, reconciled or reported progress on, in
  // order: a board read that started before is older than those cards.
  const changedGoalIdsRef = useRef<string[]>([]);
  // The newest board read: an older one that answers late changes nothing.
  const latestBoardReadRef = useRef(0);

  /* Another sign-in was positively named: nothing of the earlier athlete's goals
     stays on screen, and nothing puts it back before a reload. */
  const [goalSignInChanged, setGoalSignInChanged] = useState(false);
  const goalSignInChangedRef = useRef(false);
  const dropEarlierGoals = useCallback(() => {
    goalSignInChangedRef.current = true;
    latestBoardReadRef.current += 1;
    setGoalSignInChanged(true);
    setSmartGoals([]);
    setOwnWordsActive(0);
    setOwnWordsCount(0);
    setShowGoalForm(false);
    setNewGoalTitle('');
    setNewGoalTargetDate('');
    setNewGoalSuccessMetric('');
    setGoalsLoading(false);
    setGoalsError('The sign-in on this screen changed. Reload the page.');
    setGoalSyncMessage(GOAL_SIGN_IN_CHANGED);
  }, [setGoalSyncMessage]);

  // `boundKey`: apply the answers only if that sign-in is still the one.
  const loadGoals = useCallback(async (boundKey?: string | null) => {
    // Identity is still resolving: "Loading..." is telling the truth.
    if (athleteIdentityState === 'loading') return;
    if (goalSignInChangedRef.current) return;

    if (!backendAthleteId) {
      // Identity did not resolve, so the goals read is never going to be made.
      // A bare return left this on "Loading your goals..." for the rest of the
      // visit; a failed read says so, with the retry the panel already has.
      setGoalsLoading(false);
      setGoalsError('Your goals did not load. Try again.');
      return;
    }

    const changedBeforeRead = changedGoalIdsRef.current.length;
    const read = ++latestBoardReadRef.current;

    try {
      setGoalsLoading(true);
      setGoalsError(null);
      const athleteParam = `athlete_id=${encodeURIComponent(backendAthleteId)}`;
      // The SMART goals are read on their own (smart_only) and paged, so an
      // older SMART goal is never pushed out by own-words rows or by the
      // 200-row page (ATHWORK-1, 21B-F1). A page that fails fails the load.
      const GOALS_PAGE = 200;
      const smartRows: GoalRow[] = [];
      for (let offset = 0; ; offset += GOALS_PAGE) {
        const pageResponse = await fetch(
          `${apiBase()}/api/pilot/goals/list?${athleteParam}&smart_only=1&limit=${GOALS_PAGE}&offset=${offset}`,
          { method: 'GET', credentials: 'include' }
        );
        if (!pageResponse.ok) throw new Error('Your goals did not load. Try again.');
        // An answer without the list is a failed read, not an empty board.
        const page = ((await pageResponse.json()) as { items?: GoalRow[] } | null)?.items;
        if (!Array.isArray(page)) throw new Error('Your goals did not load. Try again.');
        smartRows.push(...page);
        if (page.length < GOALS_PAGE) break;
      }
      // Own-words goals live on PersonalGoalBoard, never as a SMART card; only
      // their numbers are needed here, and the server counts them, so one older
      // than a page of the list still counts (28C-F6).
      const response = await fetch(
        `${apiBase()}/api/pilot/goals/active-count?${athleteParam}`,
        { method: 'GET', credentials: 'include' }
      );
      if (!response.ok) throw new Error('Your goals did not load. Try again.');
      const counts = (await response.json()) as { own_words_active?: unknown; own_words_total?: unknown };
      // An answer without the numbers is a failed read, not "0 goals".
      if (typeof counts.own_words_active !== 'number' || typeof counts.own_words_total !== 'number') {
        throw new Error('Your goals did not load. Try again.');
      }
      // Pages are separate reads, so a goal created between them can shift a
      // row onto two pages: one card per goal id.
      const seenGoalIds = new Set<string>();
      const items = smartRows.filter((item) => {
        if (item?.goal_kind === 'own_words') return false;
        // A blank id is a failed read, not a card.
        if (isBlank(item?.goal_id)) throw new Error('Your goals did not load. Try again.');
        if (seenGoalIds.has(item.goal_id)) return false;
        seenGoalIds.add(item.goal_id);
        return true;
      });

      const goals = items.map(goalCard);
      const who = boundKey === undefined ? 'same' : await checkSignIn(boundKey);
      // Somebody else is acted on even by a read that has been overtaken: the
      // newer one may never answer, and the earlier goals must not stay up.
      if (who === 'other') {
        dropEarlierGoals();
        return;
      }
      if (read !== latestBoardReadRef.current) return;
      if (who !== 'same') {
        // Nothing was applied: say so, never leave an unread board looking empty.
        setGoalsError('Your goals did not load. Try again.');
        return;
      }
      const changedSince = new Set(changedGoalIdsRef.current.slice(changedBeforeRead));
      setSmartGoals((current) => {
        // Such a card stays as it is, whether or not this older read names it.
        const newer = new Map(current.filter((card) => changedSince.has(card.id)).map((card) => [card.id, card]));
        const merged = goals.map((goal) => {
          const kept = newer.get(goal.id);
          newer.delete(goal.id);
          return kept ?? goal;
        });
        return [...merged, ...newer.values()];
      });
      setOwnWordsActive(counts.own_words_active);
      setOwnWordsCount(counts.own_words_total);
    } catch (error) {
      if (read !== latestBoardReadRef.current) return;
      setGoalsError(error instanceof Error ? error.message : 'Your goals did not load. Try again.');
    } finally {
      if (read === latestBoardReadRef.current) setGoalsLoading(false);
    }
  }, [backendAthleteId, athleteIdentityState, dropEarlierGoals]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadGoals();
  }, [loadGoals]);

  /**
   * The coach-assigned work that is still open -- what the Floor shows.
   *
   * This is the one thing on the athlete's screen that a person put there by
   * hand, and it was the hardest thing on the screen to find: the drills a
   * coach assigned live at /athlete/progression-intelligence, which was then
   * reachable from here only through a collapsed "More in your workspace" at
   * the foot of the page (since lane AS-8 it is a card at the top of every
   * Progress tab). Today states the day back to the athlete, so it has to include the
   * part of the day somebody else set.
   *
   * Every open item, in the order the API returned it. No "due today" window:
   * nothing on the record says which day a coach meant work for beyond its
   * due date, and a window would hide work a coach did assign. 'assigned' and
   * 'in_progress' are the two statuses that mean "still to do"; 'completed',
   * 'incomplete' and 'cancelled' are record, not today -- the Progression page
   * keeps that history.
   *
   * The route derives nothing from this id beyond the athlete named: it runs
   * assertActorCanAccessAthlete, which refuses an athlete any record but their
   * own. The value sent is the one the session handed back.
   */
  const loadAssignedWork = useCallback(async (signal?: AbortSignal) => {
    // Identity is still resolving: "Checking..." is telling the truth.
    if (athleteIdentityState === 'loading') return;

    if (!backendAthleteId) {
      /* Identity RESOLVED with no athlete record -- the same case loadCheckIn
         handles below. A bare return would leave the Floor on "Loading your
         coach's work..." for the rest of the session, describing a request
         that is never going to be made. */
      setAssignedWorkLoading(false);
      setAssignedWorkError("This account is not linked to an athlete record, so there is no coach's work to show.");
      return;
    }

    try {
      // A re-read on return does not flash "loading" over work already shown.
      if (assignedWorkReadOnceRef.current !== backendAthleteId) {
        setAssignedWorkLoading(true);
        setAssignedWorkError(null);
      }
      const response = await fetch(
        `${apiBase()}/api/pilot/progression/assignments?athlete_id=${encodeURIComponent(backendAthleteId)}`,
        { method: 'GET', credentials: 'include', signal },
      );
      if (!response.ok) throw new Error('Your assigned work did not load.');

      const data = (await response.json()) as { items?: CoachWorkItem[]; workouts?: unknown } & Record<string, unknown>;
      // A late answer for an earlier read or another athlete is dropped.
      if (signal?.aborted) return;
      // Read before either is set. Workouts the Floor cannot read are a failed
      // load, in the Floor's own words: drawing their steps as loose work would
      // show a workout out of its order and call it the whole list.
      let workouts: IssuedWorkoutView[];
      try {
        workouts = readIssuedWorkouts(data.workouts);
      } catch (error) {
        console.error({ event: 'athlete-floor-workouts-unreadable', error });
        throw new Error('Your assigned work did not load.', { cause: error });
      }
      setOpenCoachWork((data.items ?? []).filter((item) => isOpenCoachWork(item.status)));
      setCoachWorkouts(workouts);
      setCoachClosedCards(closedCardsFrom(data.closed_cards));
      setAssignedWorkError(null);
      assignedWorkReadOnceRef.current = backendAthleteId;
    } catch (error) {
      if (signal?.aborted) return;
      assignedWorkReadOnceRef.current = null;
      // A failed read is not an empty list: the error is what renders, and
      // nothing from an earlier read is left standing as if it were current.
      setOpenCoachWork([]);
      setCoachWorkouts([]);
      setAssignedWorkError(error instanceof Error ? error.message : 'Your assigned work did not load.');
    } finally {
      if (!signal?.aborted) setAssignedWorkLoading(false);
    }
  }, [backendAthleteId, athleteIdentityState]);

  // On mount, and again when the athlete comes back to the screen, so work a
  // coach assigned meanwhile appears (ATHWORK-1, 3B-F3).
  const rereadAssignedWork = useRereadOnReturn(loadAssignedWork);

  /**
   * Today's check-in, and the athlete's own recent history.
   *
   * SELF-SCOPED WITH NO PARAMETER, unlike every other loader here: the route
   * takes the athlete id from the session principal and there is no
   * athlete_id to send. backendAthleteId is still awaited, because an account
   * not yet linked to an athlete record would only earn a 400.
   *
   * Failure is NOT silent, and does not fall back to "not checked in". The
   * Floor tab is gated on todayCheckIn, so a swallowed error would lock a
   * child out of their own workout and tell them to do something they had
   * already done. checkInLoadError opens the gate instead -- see the Floor
   * panel.
   */
  const loadCheckIn = useCallback(async () => {
    // Identity is still resolving: the spinner is telling the truth, so leave
    // it alone rather than deciding anything yet.
    if (athleteIdentityState === 'loading') return;

    if (!backendAthleteId) {
      /* Identity RESOLVED and this account has no athlete record. An early
         `return` alone -- which is what the sibling loaders above do -- would
         leave checkInLoading true forever, and this one is rendered: the
         Wellness tab would sit on "Loading your check-in..." for the rest of
         the session, which is a lie about a request that is never going to be
         made. The route would only answer 400 here, so say so instead.

         This also lifts the floor gate, which is correct: nothing here knows
         whether this person checked in, and a floor locked on an unknown is
         the failure mode the gate is written to avoid. */
      setCheckInLoading(false);
      setCheckInLoadError('This account is not linked to an athlete record, so there is nothing saved to show.');
      return;
    }

    try {
      setCheckInLoading(true);
      setCheckInLoadError(null);
      const response = await fetch(`${apiBase()}/api/pilot/athlete/check-in`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('How you feel today did not load.');

      const data = (await response.json()) as {
        today?: AthleteCheckInRecord | null;
        recent?: AthleteCheckInRecord[];
      };
      setTodayCheckIn(data.today ?? null);
      setRecentCheckIns(data.recent ?? []);
    } catch (error) {
      setCheckInLoadError(error instanceof Error ? error.message : 'How you feel today did not load.');
    } finally {
      setCheckInLoading(false);
    }
  }, [backendAthleteId, athleteIdentityState]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadCheckIn();
  }, [loadCheckIn]);

  /**
   * The training card's rows. Read-only and honest: one stamp per session row,
   * so the card cannot show progress the ledger does not have. Failure is silent
   * on purpose -- an athlete's card is an encouragement, not an operational
   * surface, and an error banner over it would be louder than the thing itself.
   * Quiet is not the same as false, though: a failed read flags the card, which
   * says in one line that it could not load instead of "No sessions yet".
   */
  const loadTrainingCard = useCallback(async () => {
    if (athleteIdentityState === 'loading') return;
    if (!backendAthleteId) {
      // No identity, so no read can be made: flag the card rather than let it
      // say "No sessions yet" about a ledger nobody looked at.
      setTrainingSessions([]);
      setTrainingSummary(null);
      setTrainingCardUnavailable(true);
      return;
    }
    try {
      // CAPS-1 (19E-F1): the card draws at most 60 stamps, so it asks for 60
      // rows and takes its count and first date from the server's totals.
      const response = await fetch(
        `${apiBase()}/api/pilot/sessions/list?athlete_id=${encodeURIComponent(backendAthleteId)}&limit=60&summary=1`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) { setTrainingSessions([]); setTrainingSummary(null); setTrainingCardUnavailable(true); return; }
      const data = (await response.json()) as {
        items?: TrainingSession[];
        summary?: { completed_count?: unknown; total_count?: unknown; first_session_date?: unknown } | null;
      };
      // A summary that is not whole numbers is no summary: the card then reads
      // its rows alone, as it did before.
      const totals = data.summary;
      setTrainingSummary(
        totals
          && Number.isInteger(totals.completed_count) && (totals.completed_count as number) >= 0
          && Number.isInteger(totals.total_count) && (totals.total_count as number) >= 0
          && (totals.first_session_date === null || typeof totals.first_session_date === 'string')
          ? {
              completedCount: totals.completed_count as number,
              totalCount: totals.total_count as number,
              firstSessionDate: totals.first_session_date as string | null,
            }
          : null,
      );
      setTrainingSessions(
        (data.items ?? []).map((s) => ({
          session_id: s.session_id,
          date: s.date,
          // `Number(s.rpe) || 0` stood here and it fabricated a reading twice
          // over: Number(null) is 0, and `|| 0` then swallowed a genuine 0 as
          // well. pilot.sessions.rpe is nullable, so an un-checked-out session
          // arrives as null and must reach the card as null -- the card draws
          // "not recorded" for it. Absence is tested before the coercion, and
          // a value that will not parse stays absent rather than becoming 0.
          rpe: normalizeCardRpe(s.rpe),
          completed_flag: Boolean(s.completed_flag),
        })),
      );
      setTrainingCardUnavailable(false);
    } catch {
      setTrainingSessions([]);
      setTrainingSummary(null);
      setTrainingCardUnavailable(true);
    }
  }, [backendAthleteId, athleteIdentityState]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadTrainingCard();
  }, [loadTrainingCard]);

  const loadShadowObservations = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/observation-projection`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 20 }),
      });

      if (!response.ok) {
        throw new Error("SHADOW's notes did not load.");
      }

      const payload = (await response.json()) as { items?: ShadowObservationItem[] };
      setShadowObservations(payload.items ?? []);
      setShadowObservationError('');
    } catch (error) {
      setShadowObservationError(error instanceof Error ? error.message : "SHADOW's notes did not load.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadShadowObservations();
  }, [loadShadowObservations]);

  /**
   * Read this athlete's sessions and recover the one still open.
   *
   * pilot.sessions is the only durable record of a check-in, so it is also the
   * only thing that can answer "am I still checked in" after a reload. The
   * list route orders by date alone, which cannot separate two sessions on the
   * same day, so ordering is redone here on created_at.
   */
  /* `quiet` is the background re-read (3B-F2): same read, but it never shows
     "loading", never refills the notes box (an athlete who emptied it meant
     it, and End training stopped sending that note, #2704), says nothing when
     it fails, and gives way to a start or an End training in flight. */
  const loadStoredSessions = useCallback(async (options?: { quiet?: boolean }): Promise<StoredSession[] | null> => {
    if (!backendAthleteId) {
      return null;
    }
    const quiet = options?.quiet === true;
    const actionInFlight = () => (
      checkingOutRef.current || checkingInRef.current || pendingStartRef.current !== null
    );
    if (quiet && actionInFlight()) return null;
    const writeEpoch = noteWriteEpochRef.current;

    if (!quiet) setStoredSessionLoad('loading');

    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/sessions/list?athlete_id=${encodeURIComponent(backendAthleteId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('Session history could not be read.');

      const payload = (await response.json()) as { items?: unknown[] };
      const sessions = (payload.items ?? [])
        .map(normalizeStoredSession)
        .filter((session): session is StoredSession => session !== null)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));

      // An action the athlete took while this read was out has the newer word.
      if (quiet && (actionInFlight() || noteWriteEpochRef.current !== writeEpoch)) return null;

      // A kept start these list has landed: the next press is a new one.
      if (sessions.some((session) => session.sessionId === pendingStartRef.current?.sessionId)) {
        pendingStartRef.current = null;
      }

      /* AN UNCOMPLETED SESSION FROM A PREVIOUS GYM DAY IS NOT TODAY'S.
         Nothing closes a session the athlete never checked out of, so this
         used to pick up Tuesday's row on Wednesday and present it as "Session
         active". Everything typed then wrote through to Tuesday -- including,
         once a coach can read these, a note the athlete believed they were
         sending about today. The coach's read asks for today and finds
         nothing, so the athlete is told their coach can see it and the coach
         is told there is nothing there.

         Compared in the GYM's day, the same reduction the coach read uses:
         created_at is an instant, and after about 8pm the UTC date is already
         tomorrow. Stale rows are left exactly as they are -- not closed, not
         rewritten -- they simply stop being mistaken for the session the
         athlete is standing in. */
      const gymToday = gymDayIso(new Date());
      const open = sessions.find((session) => (
        !session.completed && gymDayIso(session.createdAt) === gymToday
      )) ?? null;

      /* THE APP CLOSED THE HELD SESSION (33D-F1). Any read of this list runs
         the 20-minute close, so a quiet read can find the session the athlete
         is still in already closed by the app. Dropping it would take the End
         training form, and every answer picked, away from someone who trained
         for 25 minutes. It stays held, marked, and the server takes the
         answers on a closed session without changing how or when it closed.
         Closed any other way (another device, staff) or gone, it goes as before. */
      const held = activeSessionRef.current;
      const heldRow = quiet && !open && held
        ? sessions.find((session) => session.sessionId === held.sessionId) ?? null
        : null;
      if (heldRow && heldRow.completed && heldRow.closedByApp && gymDayIso(heldRow.createdAt) === gymToday) {
        setStoredSessions(sessions);
        setClosedByAppId(heldRow.sessionId);
        /* The shared note as this read has it (35A-F2): one withdrawn on
           another device must stop reading "Your coach can read this". Only
           the note: the box (typed, not shared) and every answer picked for
           End training are left exactly as they are. */
        setActiveSessionRecord((current) => (
          current && current.sessionId === heldRow.sessionId && current.checkInNote !== heldRow.notes
            ? { ...current, checkInNote: heldRow.notes }
            : current
        ));
        return sessions;
      }
      setClosedByAppId(null);

      setStoredSessions(sessions);
      setActiveSessionRecord(open
        ? {
            sessionId: open.sessionId,
            athleteId: open.athleteId,
            date: open.date,
            rpe: open.rpe,
            rpeMethod: open.rpeMethod,
            checkInNote: open.notes,
            createdAt: open.createdAt,
          }
        : null);

      if (!quiet && open && !isSystemCheckInNote(open.notes)) {
        // Put back what the athlete had written -- and only that: the
        // no-note placeholder and the old readiness marker are the system's
        // words, and in this box they would read as the athlete's. A draft
        // already in the box wins: this read also runs on a manual retry and
        // after a check-out failure, where overwriting would destroy the
        // notes it exists to protect.
        setCheckInNotes((current) => current || open.notes);
      }

      if (!quiet) setStoredSessionLoad('loaded');
      return sessions;
    } catch {
      // A failed background read leaves the screen exactly as it was.
      if (quiet) return null;
      // "No open session" and "could not ask" have to stay distinguishable:
      // the first offers a check-in, the second must not claim the athlete is
      // checked out when nobody knows.
      setStoredSessionLoad('unavailable');
      return null;
    }
  }, [backendAthleteId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadStoredSessions();
  }, [loadStoredSessions]);

  /**
   * THE GYM DAY CHANGES UNDER AN OPEN WORKSPACE (F-075). The check-in and the
   * session list are read once per identity load, so a tablet left open past
   * gym midnight kept showing yesterday's wellness record and yesterday's
   * sessions as today's, and the Floor could open on yesterday's check-in.
   * Once a minute, and whenever the tab becomes visible or focused again (a
   * sleeping tablet pauses timers), compare today's gym day with the one the
   * reads belong to; when it moved, read all three again. The day is state so
   * the day-derived values below (gymToday) re-render with the new day.
   */
  const [, setGymDay] = useState<string | null>(() => gymDayIso(new Date()));
  const hasActiveSession = activeSessionRecord !== null;
  // The day the reads belong to lives outside the effect, so re-running the
  // effect (it depends on hasActiveSession) cannot swallow a day change.
  const gymDayRef = useRef<string | null>(gymDayIso(new Date()));
  useEffect(() => {
    const check = () => {
      const next = gymDayIso(new Date());
      if (next === gymDayRef.current) {
        // Same day: a session the app closed meanwhile must stop showing as
        // active (3B-F2). Only while one is held; the read is quiet.
        if (hasActiveSession) void loadStoredSessions({ quiet: true });
        return;
      }
      gymDayRef.current = next;
      setGymDay(next);
      void loadCheckIn();
      void loadTrainingCard();
      void loadStoredSessions();
    };
    const timer = window.setInterval(check, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
    };
  }, [loadCheckIn, loadTrainingCard, loadStoredSessions, hasActiveSession]);

  /* The uncertain-answer re-read (28C-F8): true only when the existing
     session read answers and its stored note is exactly what was sent (the
     route stores the trimmed text the page sends). Never throws: a read
     that fails is "not known to have landed". */
  const sessionNoteIsStored = async (sessionId: string, value: string): Promise<boolean> => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/sessions/get`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId }),
      });
      if (!response.ok) return false;
      const data = (await response.json()) as { found?: boolean; session?: { notes?: unknown } };
      return data.found === true && typeof data.session?.notes === 'string' && data.session.notes === value;
    } catch {
      return false;
    }
  };

  /**
   * Publish the notes box to the open session -- or withdraw what was
   * published -- only when the athlete says so.
   *
   * This used to write through every 1200ms, which was harmless while nothing
   * read the column: the box and the stored note were the same thing, and the
   * only reader was the athlete. A-FIN-08 gives it a coach, and a
   * continuously saved box would put half-typed sentences in front of one --
   * a child thinking out loud, read as something they meant to say.
   *
   * So the box is now a DRAFT, and the stored note is what was SHARED. The
   * two are reconciled only by a deliberate action:
   *
   *   nothing shared, box has text  ->  Share with coach
   *   shared, box changed           ->  Update coach
   *   shared, box emptied           ->  Withdraw from coach
   *
   * Backspacing to empty still writes nothing. The rule the old comment
   * protected -- "an emptied box is not a write" -- is kept exactly: an
   * accidental clear must not erase what a coach can already see. What is new
   * is that the athlete now has a way to MEAN it, which is what the owner
   * decision (Jason, 2026-09-25: retractable) requires.
   *
   * Withdrawal stores the existing no-note sentinel rather than an empty
   * string: pilot.sessions.notes is `text not null`, and every reader already
   * reads that sentence as "no note" (src/shared/sessionNoteSemantics.ts), so
   * the coach's view empties with no schema change.
   */
  /* One note write to one session: the whole row, completed_flag false (the
     server keeps a closed session closed, with its effort; SESSNOTE-1 PR a).
     Answers whether the note landed. OK says yes; a 4xx is the server
     refusing, so no. A 5xx or a thrown fetch (a reply lost on the way) is
     UNCERTAIN: the write may have committed, so the page re-reads the session
     before saying it failed (28C-F8). A note the coach can read is never
     reported as lost; a re-read that fails too still says it did not reach the
     coach, as before. */
  const writeSessionNote = async (
    record: { sessionId: string; athleteId: string; date: string; rpe: number | null; rpeMethod: SessionRpeMethod; createdAt: string },
    value: string,
  ): Promise<boolean> => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/sessions/update`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: record.sessionId,
          athlete_id: record.athleteId,
          date: record.date,
          // Replayed unchanged: this is a note write, not a rating. For an
          // open session both are still null/UNKNOWN; for an ended one the
          // server keeps the stored effort whatever is sent here.
          rpe: record.rpe,
          rpe_method: record.rpeMethod,
          notes: value,
          completed_flag: false,
          created_at: record.createdAt,
          updated_at: new Date().toISOString(),
        }),
      });
      return response.ok || (response.status >= 500 && await sessionNoteIsStored(record.sessionId, value));
    } catch {
      return sessionNoteIsStored(record.sessionId, value);
    }
  };

  const publishSessionNote = async (value: string) => {
    const record = activeSessionRecord;
    if (!record || isCheckingOut || checkingOutRef.current) return;

    // The draft this attempt is for, so a failure can be tied to it rather
    // than left standing over whatever the athlete types next.
    const attemptedDraft = notesDraft;
    setNotesSaveState('saving');
    setNotesFailedDraft(null);

    noteShareRef.current = { value, state: 'pending' };
    const write = async () => {
      // Queued behind an earlier publish, and check-out began meanwhile.
      if (checkingOutRef.current) {
        if (noteShareRef.current?.value === value) noteShareRef.current = { value, state: 'failed' };
        // Said, and the button given back: a check-out that then holds for
        // this note leaves it on screen, unsent, and sharable again.
        setNotesSaveState('failed');
        setNotesFailedDraft(attemptedDraft);
        return;
      }
      const landed = await writeSessionNote(record, value);
      if (noteShareRef.current?.value === value) {
        noteShareRef.current = landed ? null : { value, state: 'failed' };
      }

      if (landed) {
        // Shared: the hold, if any, is over (a later unshared change gets
        // its own first press).
        setCheckOutHold(null);
        setActiveSessionRecord((current) => (
          current && current.sessionId === record.sessionId
            ? { ...current, checkInNote: value }
            : current
        ));
        setNotesSaveState('saved');
      } else {
        /* Only the UI state fails here. activeSessionRecord still holds what
           the server took last, which is what a coach can
           read, and nothing in this state machine may overwrite that. */
        setNotesSaveState('failed');
        setNotesFailedDraft(attemptedDraft);
      }
    };

    // Chained, never raced: this write leaves only after every earlier one has
    // landed, so check-out cannot overwrite it with an older value. write()
    // records its own failure, so the chain never rejects.
    noteWriteEpochRef.current += 1;
    sessionWriteChainRef.current = sessionWriteChainRef.current.then(write).finally(() => {
      noteWriteEpochRef.current += 1;
    });
    await sessionWriteChainRef.current;
  };

  const handleShareNote = () => publishSessionNote(checkInNotes.trim());
  const handleWithdrawNote = () => publishSessionNote(NO_ATHLETE_NOTE_PLACEHOLDER);

  /* Update or withdraw the note of one session ended today (28C-F1; PR c:
     each on its own). Same write, same chain; what lands is written into the
     session list, so a withdrawal takes that box away at once, as it leaves
     the coach's view, and leaves the others as they are. */
  const publishEndedNote = async (session: StoredSession, value: string) => {
    const attemptedDraft = endedNoteBox(session).trimmed;
    const setSave = (save: { state: NotesSaveState; failedDraft: string | null }) => (
      setEndedNoteSaves((current) => ({ ...current, [session.sessionId]: save }))
    );
    setSave({ state: 'saving', failedDraft: null });

    const write = async () => {
      const landed = await writeSessionNote(session, value);
      if (landed) {
        setStoredSessions((current) => current.map((row) => (
          row.sessionId === session.sessionId ? { ...row, notes: value } : row
        )));
        // Words typed while it was sending stay: only a draft that still says
        // what was sent goes back to following the stored note.
        setEndedNoteDrafts((current) => {
          const typed = current[session.sessionId];
          if (typed === undefined || typed.trim() !== value) return current;
          const next = { ...current };
          delete next[session.sessionId];
          return next;
        });
        setSave({ state: 'saved', failedDraft: null });
        if (value === NO_ATHLETE_NOTE_PLACEHOLDER) {
          /* The box goes with the note, so the confirmation goes where the
             check-out line is -- and replaces it, because "What you shared is
             on the session for your coach to read" is no longer true. */
          setBackendSyncMessage('Withdrawn. Your coach can no longer read that note.');
        }
      } else {
        setSave({ state: 'failed', failedDraft: attemptedDraft });
      }
    };
    noteWriteEpochRef.current += 1;
    sessionWriteChainRef.current = sessionWriteChainRef.current.then(write).finally(() => {
      noteWriteEpochRef.current += 1;
    });
    await sessionWriteChainRef.current;
  };

  /* A goal save that got no usable answer (A-013b). The server picks the id
     (A-013) but stores the page's own created_at, so that stamp and the
     other fields sent are how a goal that did land is known again in the list. */
  const unconfirmedGoalRef = useRef<{
    athleteId: string;
    sessionKey: string | null;
    title: string;
    targetDate: string;
    metric: string;
    category: SMARTCategory;
    createdAt: string;
  } | null>(null);

  // Counts Cancel presses, so a retry still reading the list sends nothing after one.
  const goalCancelsRef = useRef(0);

  /* The stored goal; null when the whole list was read and it is not in it;
     'unknown' when the list could not be read, holds a row that cannot be
     checked, or holds the title and stamp on a goal that is not certainly this
     one (another field differs, or there are two: A-013b-2); `refused` when the
     server would not show it to this sign-in. Never throws. */
  const findSentGoal = async (
    sent: NonNullable<typeof unconfirmedGoalRef.current>
  ): Promise<{ goal: SMARTGoal } | { refused: string } | 'unknown' | null> => {
    try {
      const PAGE = 200;
      // Every row with this title and stamp, by id: one row can be on two pages.
      const alike = new Map<string, SMARTGoal>();
      for (let offset = 0; ; offset += PAGE) {
        const response = await fetch(
          `${apiBase()}/api/pilot/goals/list?athlete_id=${encodeURIComponent(sent.athleteId)}&smart_only=1&limit=${PAGE}&offset=${offset}`,
          { method: 'GET', credentials: 'include' }
        );
        if (response.status === 401 || response.status === 403) {
          const refusal = (await response.json().catch(() => null)) as { error?: string } | null;
          return {
            refused: refusal?.error || (response.status === 401
              ? 'You are signed out. Sign in again, then check your goal list.'
              : 'This sign-in is not allowed to see those goals. Check who is signed in, then check your goal list.'),
          };
        }
        if (!response.ok) return 'unknown';
        const { items } = (await response.json()) as {
          items?: Array<{ [field in keyof GoalRow]?: unknown } | null>;
        };
        // An answer without the list is a failed read, not "not there".
        if (!Array.isArray(items)) return 'unknown';
        for (const item of items) {
          // One row that cannot be checked: neither there nor not there.
          if (
            typeof item?.goal_id !== 'string' || isBlank(item.goal_id)
            || typeof item.title !== 'string' || isBlank(item.title)
            || typeof item.created_at !== 'string' || Number.isNaN(Date.parse(item.created_at))
          ) return 'unknown';
          if (item.title === sent.title.trim() && Date.parse(item.created_at) === Date.parse(sent.createdAt)) {
            // As the server stores them: trimmed, and active when created.
            if (
              item.category !== sent.category || item.target_date !== sent.targetDate
              || item.metric !== sent.metric.trim() || item.status !== 'active'
            ) return 'unknown';
            alike.set(item.goal_id, goalCard(item as GoalRow));
          }
        }
        if (items.length < PAGE) break;
      }
      if (alike.size > 1) return 'unknown';
      const [goal] = alike.values();
      return goal ? { goal } : null;
    } catch {
      return 'unknown';
    }
  };

  const handleCreateGoal = async () => {
    if (isCreatingGoal) return;
    if (!newGoalTitle || !newGoalTargetDate || !newGoalSuccessMetric) return;
    if (!backendAthleteId) {
      // There is no local goal store -- goals exist only in pilot.goals -- so
      // without a backend session nothing is written anywhere.
      setGoalSyncMessage("That goal did not save. You are not signed in right now -- sign in again and put it back up.");
      return;
    }

    const sessionKey = sessionKeyRef.current;
    const held = unconfirmedGoalRef.current;
    const unconfirmed = held?.athleteId === backendAthleteId && isSameSender(held.sessionKey, sessionKey) ? held : null;
    const sameGoalAgain = unconfirmed !== null
      // Trimmed, as the server stores them: a stray space is not a new goal.
      && unconfirmed.title.trim() === newGoalTitle.trim()
      && unconfirmed.targetDate === newGoalTargetDate
      && unconfirmed.metric.trim() === newGoalSuccessMetric.trim()
      && unconfirmed.category === newGoalCategory;
    // The same goal sent again keeps its stamp, so whichever send landed is found.
    const sent = sameGoalAgain ? unconfirmed : {
      athleteId: backendAthleteId,
      sessionKey,
      title: newGoalTitle,
      targetDate: newGoalTargetDate,
      metric: newGoalSuccessMetric,
      category: newGoalCategory,
      createdAt: new Date().toISOString(),
    };
    const notKnown = 'It is not known whether that goal saved. Check your goal list before trying again.';
    // Cancel closes the form: no line after it may invite a retry.
    const cancels = goalCancelsRef.current;
    const cancelled = () => goalCancelsRef.current !== cancels;

    const showOnBoard = (card: SMARTGoal) => {
      changedGoalIdsRef.current.push(card.id);
      // A re-read of the board may have put it up already: that card is kept, as
      // it may carry progress reported since.
      setSmartGoals((current) => (current.some((item) => item.id === card.id) ? current : [...current, card]));
    };

    const saved = (card: SMARTGoal) => {
      unconfirmedGoalRef.current = null;
      showOnBoard(card);
      setNewGoalTitle('');
      setNewGoalTargetDate('');
      setNewGoalSuccessMetric('');
      setShowGoalForm(false);
      setGoalSyncMessage("Goal's on the board. Now go work it.");
    };

    // A goal may be stored that the board does not show: it must not read as empty.
    // Board reads still out are overtaken too: they were asked before this.
    const boardUnread = () => {
      if (goalSignInChangedRef.current) return;
      latestBoardReadRef.current += 1;
      setGoalsLoading(false);
      setGoalsError('Your goals did not load. Try again.');
    };

    /* True when an answer may not be applied, having said why. `pending` is
       the send still unanswered, if any: it is kept unless somebody else is
       now signed in. */
    const notMine = async (key: string | null, pending: typeof sent | null) => {
      const who = await checkSignIn(key);
      if (who === 'same') return false;
      if (who === 'other') {
        unconfirmedGoalRef.current = null;
        dropEarlierGoals();
      } else {
        boardUnread();
        unconfirmedGoalRef.current = pending;
        setGoalSyncMessage(cancelled()
          ? 'It is not known whether that goal saved. Reload the page and check your goal list.'
          : 'It is not known whether that goal saved. Reload the page and check your goal list before trying again.');
      }
      return true;
    };

    /* A refusal shows nothing of anybody's, so it is said even when the
       sign-in cannot be confirmed (a 401 never can be). Not to somebody
       else, though. */
    const sayRefusal = async (words: string) => {
      if ((await checkSignIn(sent.sessionKey)) === 'other') {
        unconfirmedGoalRef.current = null;
        dropEarlierGoals();
        return;
      }
      setGoalSyncMessage(words);
    };

    /* No usable answer is not "nothing was saved". Read the list before
       inviting a retry, so a retry never makes a second goal (A-013b). */
    const readBack = async () => {
      unconfirmedGoalRef.current = sent;
      const found = await findSentGoal(sent);
      if (found !== null && typeof found === 'object' && 'refused' in found) {
        boardUnread();
        await sayRefusal(found.refused);
        return;
      }
      if (await notMine(sent.sessionKey, sent)) return;
      if (found === 'unknown') {
        setGoalSyncMessage(cancelled()
          ? 'It is not known whether that goal saved. Check your goal list.'
          : notKnown);
        // The board on screen is older than this send: read it again, so the
        // list they are told to check is current or says it did not load.
        // Waited for: a slow one must not land on top of a later save's card.
        await loadGoals(sent.sessionKey);
      } else if (found === null) {
        // Only what was read: a send still on its way could yet land.
        setGoalSyncMessage(cancelled()
          ? 'That goal is not on your list.'
          : 'That goal is not on your list. Press Create Goal to try again.');
      } else {
        saved(found.goal);
      }
    };

    setIsCreatingGoal(true);

    try {
      // An earlier send with no answer may have landed since: look before sending.
      if (unconfirmed) {
        const earlier = await findSentGoal(unconfirmed);
        // Cancelled while reading: nothing is sent and nothing more is said. But
        // anything short of "not there" may mean a stored goal the board lacks.
        if (cancelled()) {
          if (earlier !== null) boardUnread();
          return;
        }
        if (earlier !== null && typeof earlier === 'object' && 'refused' in earlier) {
          boardUnread();
          await sayRefusal(earlier.refused);
          return;
        }
        // This also confirms the sign-in just before a retry is sent.
        if (await notMine(sent.sessionKey, unconfirmed)) return;
        // Cancel may have been pressed while that check was out.
        if (cancelled()) {
          if (earlier !== null) boardUnread();
          return;
        }
        if (earlier === 'unknown') {
          boardUnread();
          setGoalSyncMessage(notKnown);
          return;
        }
        if (earlier !== null) {
          if (sameGoalAgain) {
            saved(earlier.goal);
          } else {
            // The form holds a different goal now: keep it, and send nothing.
            unconfirmedGoalRef.current = null;
            showOnBoard(earlier.goal);
            setGoalSyncMessage('Your earlier goal did save. Press Create Goal again to add this one.');
          }
          return;
        }
      } else {
        // Nothing is sent unless this is still the sign-in the form was loaded for.
        const who = await checkSignIn(sent.sessionKey);
        if (who === 'other') {
          dropEarlierGoals();
          return;
        }
        if (cancelled()) return;
        if (who !== 'same') {
          setGoalSyncMessage(
            'The screen could not check who is signed in, so that goal was not sent. Reload the page before you save a goal.');
          return;
        }
      }
      if (cancelled()) return;

      const response = await fetch(`${apiBase()}/api/pilot/goals`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: backendAthleteId,
          title: newGoalTitle,
          target_date: newGoalTargetDate,
          metric: newGoalSuccessMetric,
          status: 'active',
          // The chosen category now actually leaves the browser. It was held in
          // React state and never sent, and could not have been: the payload
          // validator rejects unknown fields, so a `category` key would have
          // 400'd. progress_percent is deliberately absent rather than 0 -- a
          // goal created a second ago has no progress report, and 0 would be a
          // report saying no progress has been made.
          category: newGoalCategory,
          created_at: sent.createdAt,
          updated_at: sent.createdAt,
        }),
      });

      // A 5xx may come after the goal was stored: not known, never "refused".
      if (response.status >= 500) {
        await readBack();
        return;
      }
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        if (response.status === 401 || response.status === 403) {
          await sayRefusal(payload?.error || (response.status === 401
            ? 'That goal did not save. You are signed out. Sign in again.'
            : 'That goal did not save. This sign-in is not allowed to add it.'));
          return;
        }
        if (await notMine(sent.sessionKey, sent)) return;
        setGoalSyncMessage(cancelled()
          ? 'That goal did not save.'
          : payload?.error || "That goal did not take. Try it again.");
        return;
      }

      // The server picks the id; a progress report on this card names it.
      const created = (await response.json()) as { goal_id?: unknown };
      if (typeof created.goal_id !== 'string' || isBlank(created.goal_id)) {
        await readBack();
        return;
      }
      // Unconfirmed, the send stays held: a later press reads before sending.
      if (await notMine(sent.sessionKey, sent)) return;
      saved(goalCard({
        goal_id: created.goal_id,
        title: sent.title,
        category: sent.category,
        target_date: sent.targetDate,
        metric: sent.metric,
        status: 'active',
        created_at: sent.createdAt,
      }));
    } catch {
      // The send or its answer was lost. The browser's own error text is not shown.
      await readBack();
    } finally {
      setIsCreatingGoal(false);
    }
  };

  /**
   * Report progress against a goal, or withdraw the report.
   *
   * Until this existed the progress bar was decoration: no column held a
   * percentage, nothing wrote one, and the width came from `|| 0`. A bar an
   * athlete cannot move is worse than no bar, because it reads as a measurement
   * of them rather than as an empty control.
   *
   * `percent` of null clears the report and returns the goal to untracked,
   * which is not the same as reporting 0. The whole goal goes back on every
   * call because /api/pilot/goals/update writes the record it is handed.
   */
  const handleUpdateGoalProgress = async (goalId: string, percent: number | null) => {
    const goal = smartGoals.find((candidate) => candidate.id === goalId);
    if (!goal || !backendAthleteId || savingGoalProgressId) {
      return;
    }

    const previous = goal.progressPercent;
    setSavingGoalProgressId(goalId);
    changedGoalIdsRef.current.push(goalId);
    // Optimistic, then reverted on failure -- the alternative is a control that
    // appears not to respond until the round trip lands.
    setSmartGoals((current) => current.map(
      (candidate) => (candidate.id === goalId ? { ...candidate, progressPercent: percent } : candidate),
    ));

    try {
      const response = await fetch(`${apiBase()}/api/pilot/goals/update`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal_id: goal.id,
          athlete_id: backendAthleteId,
          title: goal.title,
          target_date: goal.targetDate,
          metric: goal.successMetric,
          status: goal.statusRaw,
          category: goal.category,
          progress_percent: percent,
          created_at: goal.createdAt,
          updated_at: new Date().toISOString(),
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({ error: 'Progress update failed' }))) as { error?: string };
        setSmartGoals((current) => current.map(
          (candidate) => (candidate.id === goalId ? { ...candidate, progressPercent: previous } : candidate),
        ));
        setGoalSyncMessage(payload.error || 'Progress update failed');
        return;
      }

      // Confirmed: a board read that began before this is older than the card,
      // and one that has already answered is put right.
      changedGoalIdsRef.current.push(goalId);
      setSmartGoals((current) => current.map(
        (candidate) => (candidate.id === goalId ? { ...candidate, progressPercent: percent } : candidate),
      ));
      setGoalSyncMessage(
        percent === null ? 'Progress report cleared.' : `Progress saved: ${percent}%.`,
      );
    } catch (error) {
      setSmartGoals((current) => current.map(
        (candidate) => (candidate.id === goalId ? { ...candidate, progressPercent: previous } : candidate),
      ));
      setGoalSyncMessage(error instanceof Error ? error.message : 'Progress update failed');
    } finally {
      setSavingGoalProgressId(null);
    }
  };

  const handleCheckIn = async () => {
    // A second check-in over an open session would leave the first one open
    // forever, which is the state this screen exists to get out of. The ref
    // catches two presses in one tick, which both read the same isCheckingIn
    // (#1529, as checkingOutRef does for Check Out).
    if (checkingInRef.current || isCheckingIn || activeSessionRecord) {
      return;
    }

    const now = new Date();

    // Check-in builds nothing. It used to generate a plan -- the same three
    // items for everyone -- and POST it to /api/pilot/floor-plans as today's
    // floor. The Floor is now the work a coach assigned (A-FIN-04), so the only
    // thing this writes is the session.
    if (!backendAthleteId) {
      setBackendSyncMessage("Training did not start -- you are not signed in, so nothing was saved. "
        + "There is no training to end, so tell a coach you are here.");
      setCheckInFailed(true);
      return;
    }

    setCheckInFailed(false);
    checkingInRef.current = true;
    noteWriteEpochRef.current += 1; // a start or an end moves the session state: an older background read is discarded
    setIsCheckingIn(true);

    // The gym's day, not UTC's: from about 8 pm Eastern the UTC day is already
    // tomorrow, which filed an evening check-in under a date the athlete's own
    // screen (gymDayIso above) does not call today.
    const sessionDate = gymDayIso(now) ?? now.toISOString().slice(0, 10);
    const kept = pendingStartRef.current;
    const resend = kept !== null && kept.athleteId === backendAthleteId && kept.date === sessionDate;
    const sessionId = resend ? kept.sessionId : `session_${Date.now()}`;
    pendingStartRef.current = { athleteId: backendAthleteId, sessionId, date: sessionDate };
    // What this write stores is the fixed system placeholder, always -- see
    // CHECK-IN SHARES NOTHING below. It exists only because pilot.sessions
    // requires a non-empty note. Until A-FIN-01 the empty case stored "Auto
    // check-in readiness <band>" from a slider that started at 8, which put an
    // answer on the session that nobody had given. Nothing the athlete did not
    // write may stand in for their note: not a wellness answer, not an effort
    // rating, not a guess at how they feel -- and since A-FIN-08, not their own
    // unshared draft either.
    /* CHECK-IN SHARES NOTHING. Arriving is not sending: the session is
       created holding the no-note sentinel, and whatever is already in the
       box stays a draft until the athlete deliberately shares it. It used to
       publish the box's contents here, which under the old always-saving
       model was invisible -- now it would put text in front of a coach that
       the athlete had not chosen to send. */
    const checkInNote = NO_ATHLETE_NOTE_PLACEHOLDER;

    /* Whether the athlete's sessions list this start, read again rather than
       assumed (SAVEFAIL-2 P2): 'unknown' when the read itself fails. */
    const readStart = async (): Promise<'saved' | 'not_saved' | 'unknown'> => {
      try {
        const reread = await fetch(
          `${apiBase()}/api/pilot/sessions/list?athlete_id=${encodeURIComponent(backendAthleteId)}`,
          { method: 'GET', credentials: 'include' },
        );
        const listed = reread.ok ? ((await reread.json()) as { items?: unknown[] } | null) : null;
        if (listed && Array.isArray(listed.items)) {
          return listed.items.some((item) => (item as { session_id?: unknown } | null)?.session_id === sessionId)
            ? 'saved'
            : 'not_saved';
        }
      } catch {
        // Could not check.
      }
      return 'unknown';
    };
    const startSaved = () => {
      pendingStartRef.current = null;
      setBackendSyncMessage('The connection dropped, and the screen checked again: your training start saved.');
      setCheckInFailed(false);
      void loadStoredSessions();
      void loadTrainingCard();
    };
    /* Listed: it landed, and this press is answered with that. The read
       failed: nothing is sent, and My Corner says it could not tell, as when
       the sessions cannot be read on load (its Try again reads them). */
    const answeredByRead = async (): Promise<boolean> => {
      const outcome = await readStart();
      if (outcome === 'saved') startSaved();
      if (outcome === 'unknown') setStoredSessionLoad('unavailable');
      return outcome !== 'not_saved';
    };

    try {
      /* A kept start is checked before it is sent again. It may have landed
         and been closed since (the inactivity sweep, or End training on
         another device), and the route would write the start over that
         session: open again, its note and close record gone. Only a read
         that does not list it lets the same start go again. */
      if (resend && (await answeredByRead())) {
        return;
      }

      const sessionResponse = await fetch(`${apiBase()}/api/pilot/sessions`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          athlete_id: backendAthleteId,
          date: sessionDate,
          // No RPE at check-in. The session has not happened, so there is no
          // exertion to rate; `rpe` stays null until check-out collects a real
          // one. This field used to carry `readinessToTrain` -- a pre-session
          // readiness self-report stored in the column named for session RPE,
          // which is the defect this change exists to end.
          rpe: null,
          rpe_method: 'UNKNOWN',
          notes: checkInNote,
          completed_flag: false,
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
        }),
      });

      if (sessionResponse.ok) {
        pendingStartRef.current = null;
        // Only a stored session becomes the active one. An athlete offered a
        // check-out for a session the app never wrote would lose everything
        // they typed into it at the moment they tried to hand it over.
        setActiveSessionRecord({
          sessionId,
          athleteId: backendAthleteId,
          date: sessionDate,
          rpe: null,
          rpeMethod: 'UNKNOWN',
          checkInNote,
          createdAt: now.toISOString(),
        });
        // Nothing has been shared with a coach yet, whatever is in the box.
        setNotesSaveState('idle');
        // Where a stored check-in takes the athlete depends on the one gate
        // this screen has (floorLockedPendingCheckIn): with today's wellness
        // recorded, straight to their coach's work; without it, to Wellness,
        // which is what opens that work. A check-in that did not store goes
        // nowhere -- the message is the whole answer, and moving the athlete
        // off the screen they pressed it on would bury it.
        // On a gym tablet's How I feel today the athlete stays there (ARRIVAL-1
        // PR d): arrival mode does not draw the Floor's menus, and Done stays.
        const stayForArrival = tabletMarked && currentTabRef.current === 'bio-checkin';
        setActiveTab(floorLockedPendingCheckIn || stayForArrival ? 'bio-checkin' : 'athlete-floor');
        setBackendSyncMessage(floorLockedPendingCheckIn ? CHECKED_IN_WELLNESS_NEXT : CHECKED_IN_FLOOR_OPEN);
        // Accepted — two notes rising a fifth. It confirms the line above; it
        // never carries anything that line does not.
        play('accept');
        // The card gains an open box for the session just started. Without
        // this it still showed yesterday's card until the next page load.
        void loadTrainingCard();
      } else {
        // Refused as already there (409): the first send may have landed meanwhile.
        if (resend && sessionResponse.status === 409 && (await answeredByRead())) {
          return;
        }
        const payload = (await sessionResponse.json().catch(() => ({ error: 'Training did not start.' }))) as { error?: string };
        setBackendSyncMessage(`${payload.error || 'Training did not start.'} `
          + "Nothing was saved, so there is no training to end. Tell a coach you are here.");
        setCheckInFailed(true);
      }
    } catch (error) {
      /* No answer is not "nothing was saved": that is not known. The plain
         line is shown, never error.message (the browser's own text). Read the
         sessions again BEFORE inviting a retry (SAVEFAIL-2 P2); a retry sends
         this same start again (ONE START, ONE SESSION). */
      if (isConnectionDrop(error)) {
        const outcome = await readStart();
        if (outcome === 'saved') {
          startSaved();
          return;
        }
        setBackendSyncMessage(outcome === 'not_saved'
          ? 'The connection dropped, and the screen checked again: training did not start. Press Start training again, and tell a coach you are here.'
          : 'The connection dropped. It is not known whether training started, and the screen could not check. Look at your card before you press Start training again, and tell a coach you are here.');
        setCheckInFailed(true);
        return;
      }
      setBackendSyncMessage(`${error instanceof Error ? error.message : 'Training did not start.'} `
        + "Nothing was saved, so there is no training to end. Tell a coach you are here.");
      setCheckInFailed(true);
    } finally {
      checkingInRef.current = false;
      noteWriteEpochRef.current += 1; // a start or an end moves the session state: an older background read is discarded
      setIsCheckingIn(false);
    }

    // Nothing is sent to SHADOW here any more. Check-in used to post the
    // readiness slider as `session_rpe` and the planned-duration box as
    // `duration` -- two pre-session numbers submitted as observations of a
    // session that had not started. Both now come from check-out, from what
    // the athlete actually reports afterwards.
  };

  const handleCheckOut = async () => {
    // Only ever reachable with a stored session behind it, so there is no
    // longer a path where check-out is offered and the notes go nowhere.
    if (!activeSessionRecord || isCheckingOut || checkingOutRef.current) {
      return;
    }

    const record = activeSessionRecord;
    const now = new Date();
    /* The DRAFT is deliberately not read here any more. Check-out used to
       send `notes || storedNote`, which promoted whatever was sitting in the
       box into the stored note -- and once a coach reads that column, an
       unshared draft would be published by the act of checking out. What is
       stored is what the athlete shared, and check-out preserves it. */
    // Read once, so the value and its method cannot disagree in the body.
    const rpe = answeredEffort;
    const sessionType = answeredSessionType;
    const enjoyment = answeredEnjoyment;
    // The after-training notes are captured at the press too, like the answers above, never read from state after the awaits.
    const afterTrainingAnswers = { quality: answeredQuality, firstSlip: answeredFirstSlip, nextTime: answeredNextTime };
    // An invalid minutes entry holds check-out (the button is disabled too);
    // a typed answer is never thrown away in favour of "not recorded".
    if (parsedMinutes.status === 'invalid') {
      return;
    }
    /* A typed note that is not shared (ENDTRAIN-1, Overwatch Q2 A on #2704).
       Check-out never sends the box, so ending now would clear it unsaid. The
       first press holds: nothing is written and the box keeps its text. The
       next press ends without it. Shared or emptied in between, nothing is
       left to hold for, and the press ends at once. */
    const holdDue = unsharedNoteDraft
      && !(checkOutHold?.sessionId === record.sessionId && checkOutHold.note === notesDraft);
    const shareOnWire = noteShareRef.current?.state === 'pending' && noteShareRef.current.value === notesDraft;
    if (holdDue && !shareOnWire) {
      setCheckOutHold({ sessionId: record.sessionId, note: notesDraft });
      return;
    }
    const durationMinutes = parsedMinutes.status === 'valid' ? parsedMinutes.minutes : null;

    checkingOutRef.current = true;
    noteWriteEpochRef.current += 1; // a start or an end moves the session state: an older background read is discarded
    setIsCheckingOut(true);
    setCheckOutFailure(null);

    try {
      // Every publication already on the wire, or queued, lands first, so none
      // can land after this write and undo it. The chain never rejects -- each
      // publication records its own failure in notesSaveState -- so this only
      // waits.
      await sessionWriteChainRef.current;
      // The share this press waited for did not land: the typed note is
      // still unshared, so this press holds after all (nothing is written) --
      // also on a second press, since the share was the athlete's last word.
      // Only a share that was on its way when THIS press came: an older
      // failure was already said, and the next press ends without it.
      if (shareOnWire && noteShareRef.current?.state === 'failed' && noteShareRef.current.value === notesDraft) {
        setCheckOutHold({ sessionId: record.sessionId, note: notesDraft });
        return;
      }

      const response = await fetch(`${apiBase()}/api/pilot/sessions/update`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: record.sessionId,
          athlete_id: record.athleteId,
          date: record.date,
          // Check-out is the first and only point at which a session RPE can
          // exist, and the athlete's own answer to the effort question is its
          // only source. Answered: that number, attributed to the athlete's
          // post-session self-report. Unanswered: null with an UNKNOWN method,
          // "not recorded" -- never a default. The test is `=== null`, not
          // truthiness, because 0 is a real answer. The stored record.rpe is
          // deliberately NOT a fallback: on a pre-migration row it holds the
          // readiness slider, and promoting it here is the old defect.
          rpe,
          rpe_method: rpe === null ? ('UNKNOWN' as const) : ('athlete_post_session_self_report' as const),
          // The athlete's own minutes, or null for "not given" -- sent
          // explicitly so check-out is the one write that sets it.
          duration_minutes: durationMinutes,
          // The athlete's tag, or null for "not said" -- sent explicitly so
          // check-out is the one write that sets it, like the minutes.
          session_type: sessionType,
          // The athlete's 1-5 enjoyment, or null for "not answered" -- sent
          // explicitly so check-out is the one write that sets it.
          enjoyment,
          // No `notes` key (ENDTRAIN-1, 31A-F3). The update route leaves the
          // stored note exactly as it is when the key is absent, so checking
          // out neither publishes the box nor sends back a note this tab last
          // knew -- one withdrawn on another device stays withdrawn
          // (OD-2026-09-25-001).
          completed_flag: true,
          created_at: record.createdAt,
          updated_at: now.toISOString(),
        }),
      });

      if (!response.ok) {
        // A 5xx may have committed before the reply was lost: not known, never
        // "did not take" (ATHEND-1 review; saveFailureWords.ts). Only a 4xx is
        // the server refusing.
        if (response.status >= 500) throw new Error('no usable answer');
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new SaveRefusal(payload.error || '');
      }

      // NUTRI-1 PR 5b: the check-out has saved. Hand the after-training notes over, FIRST and synchronously (nothing
      // awaited, nothing that can throw): the re-reads below sit in the same try as the "did not take" catch, and a
      // throw there must neither skip the notes nor make a saved check-out look unsaved. The hook sends them.
      endedLogs.handOver(record.sessionId, afterTrainingAnswers);
      setActiveSessionRecord(null);
      setCheckInNotes('');
      setNotesSaveState('idle');
      // Cleared only now, after the server took it -- a refused check-out
      // keeps the answer on screen for the retry (see the catch below).
      setPostSessionEffort(null);
      setPostSessionType(null);
      setPostSessionEnjoyment(null);
      setPostSessionQuality(null);
      setPostSessionFirstSlip(null);
      setPostSessionNextTime(null);
      setAfterSparringCheck(sessionType === 'sparring');
      setPostSessionMinutesDraft(null);
      const effortLine = rpe === null ? '' : ` Your effort, ${rpe} of 10, is on it too.`;
      const minutesLine = durationMinutes === null ? '' : ` So are your ${durationMinutes} minutes.`;
      // Said back, because no session read sends the tag to the athlete yet.
      const typeLine = sessionType === null
        ? ''
        : ` Tagged: ${SESSION_TYPES.find((type) => type.key === sessionType)?.label ?? sessionType}.`;
      // Said back too: no session read sends enjoyment to the athlete.
      const enjoymentLine = enjoyment === null ? '' : ` Enjoyment: ${enjoymentLabel(enjoyment)} (${enjoyment} of 5).`;
      // Session load is shown only when both of the athlete's own answers are
      // there, and labelled for what it is: arithmetic, not a verdict.
      const loadLine = rpe === null || durationMinutes === null
        ? ''
        : ` Session load: ${rpe} × ${durationMinutes} = ${rpe * durationMinutes} (effort × minutes; not validated for boxing).`;
      // Re-read rather than trust the write: the recent list below and the
      // "are you still checked in" question are both answered from the server.
      const reread = await loadStoredSessions();
      // Says what is true of the SHARED note as the server now holds it, not
      // of the box and not of what this tab last knew: a note withdrawn on
      // another device is not "on the session for your coach" (31A-F3). The
      // same predicate as sharedNote. A failed re-read says nothing about it.
      const endedRow = reread?.find((session) => session.sessionId === record.sessionId) ?? null;
      const noteLine = endedRow === null
        ? 'Logged.'
        : endedRow.notes.trim() !== '' && !isSystemCheckInNote(endedRow.notes)
          ? 'Logged. What you shared is on the session for your coach to read.'
          : 'Logged. That one is on your card.';
      setBackendSyncMessage(noteLine + effortLine + minutesLine + typeLine + enjoymentLine + loadLine);
      setEndedAt((count) => count + 1);
      // And the card, which is where a completed session actually lands. This
      // was missing, so the count only moved on the next page load — which is
      // also why crossing a milestone could never produce a moment: the card
      // was never looking when it happened.
      await loadTrainingCard();
    } catch (error) {
      // Nothing is cleared on a failure. The session is still open, and the
      // notes and the effort answer are still on screen, so the athlete can
      // try again instead of watching the screen empty itself.
      // The app already closed the held session (35A-F3): it is not "still
      // going"; what is not known, or not taken, is the answers.
      const closedByApp = closedByAppId === record.sessionId;
      const reason = error instanceof Error && error.message ? `: ${error.message}` : '.';
      const failure = closedByApp
        ? (isConnectionDrop(error)
          ? connectionDroppedLine('your answers were saved', 'The app closed this session. Press End training again, and tell a coach anything they need to know.')
          : `That did not take${reason}${/[.!?]$/.test(reason) ? '' : '.'} The app closed this session, and your answers are still here. `
            + 'Press End training again, and tell a coach anything they need to know.')
        : isConnectionDrop(error)
          ? connectionDroppedLine('your training was ended', 'It may still be going. Press End training again, and tell a coach anything they need to know.')
          : `That did not take and your training is still going${reason} `
            + "Press End training again, and tell a coach anything they need to know.";
      setBackendSyncMessage(failure);
      setCheckOutFailure({ sessionId: record.sessionId, text: failure });
    } finally {
      checkingOutRef.current = false;
      noteWriteEpochRef.current += 1; // a start or an end moves the session state: an older background read is discarded
      setIsCheckingOut(false);
    }

    /* No Session Load feed here. It used to sit at the end of check-IN and pass
       the readiness slider as `session_rpe` and the PLANNED duration as
       `duration`, so SHADOW multiplied two numbers that had measured nothing
       yet. Check-out now carries both real inputs -- the post-session RPE
       and the minutes trained -- but records them only on the session itself;
       nothing is sent to SHADOW from here. */
  };

  /* One pain report, one save (#1529). The ref stops a second press in the
     same tick. The pending report -- its id and the moment it was made --
     lives until it is confirmed saved, so a retry of the SAME answers sends a
     byte-identical observation: the observations route treats an identical
     payload under one idempotency key as the same report, and anything that
     differs under that key as a conflict (repository.ts), so the moment has
     to be kept as well as the id. Changed answers, or Cancel, start a new
     report. */
  const painSavingRef = useRef(false);
  const pendingPainReportRef = useRef<{
    id: string;
    observedAt: string;
    location: string;
    type: string;
    severity: number;
    note: string;
  } | null>(null);

  const handleSavePainReport = async () => {
    /* A-FIN-07. An incomplete pain report is not a quiet partial save: it is
       no write at all. Location, type and severity must each be the athlete's
       own answer before anything leaves this browser -- no fetch, no painLog
       entry, no injury flag, no observation, no coach alert. The Save button
       is disabled in the same condition, so this guard is the second lock
       rather than the only one. */
    if (!selectedPainLocation || currentPainType === null || currentPainSeverity === null || painNoteTooLong) {
      return;
    }
    if (painSavingRef.current) {
      return;
    }
    painSavingRef.current = true;

    const pending = pendingPainReportRef.current;
    const painNote = currentPainNote.trim();
    const report = pending
      && pending.location === selectedPainLocation
      && pending.type === currentPainType
      && pending.severity === currentPainSeverity
      && pending.note === painNote
      ? pending
      : {
        id: `pain_${Date.now()}`,
        observedAt: new Date().toISOString(),
        location: selectedPainLocation,
        type: currentPainType,
        severity: currentPainSeverity,
        note: painNote,
      };
    pendingPainReportRef.current = report;
    const newPainLogEntry: PainLogEntry = {
      id: report.id,
      location: selectedPainLocation,
      type: currentPainType,
      severity: currentPainSeverity,
      capturedAt: report.observedAt,
    };

    setIsSavingPain(true);
    setPainSaveMessage('');

    try {
      /* NOTHING IS RECORDED UNTIL THE SERVER SAYS SO. These three state
         writes used to sit here, before the guard and the fetch, and the
         catch below never reverted them -- so a FAILED save still lit the
         "Pain reported this session. A coach has been told." indicator and
         the "Last report:" line, directly above the honest failure message.
         On a safety card the optimistic line wins: a child who reads "a
         coach has been told" stops looking for another way to tell someone.
         The local record now follows the server's answer, never precedes
         it. */
      if (!backendAthleteId) {
        // Nothing outside this browser tab holds a pain report, so a missing
        // session means it reached no one at all.
        setPainSaveMessage('Pain report was not saved and no coach was told. Sign in again and report it, '
          + 'and tell a coach in person.');
        return;
      }

      const response = await fetch(`${apiBase()}/api/pilot/shadow/formulas/observations`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athleteId: backendAthleteId,
          contextId: newPainLogEntry.id,
          kind: 'pain_report',
          value: currentPainSeverity,
          unit: 'severity_1_10',
          dimensions: {
            location: selectedPainLocation,
            painType: currentPainType,
            injuryFlag: true,
          },
          observedAt: report.observedAt,
          idempotencyKey: `${newPainLogEntry.id}-pain_report`,
          // DR-25: the note travels on its own, never in dimensions; none is sent when it is empty.
          ...(report.note ? { note: report.note } : {}),
        }),
      });

      if (!response.ok) {
        // The server answered with an error status: known not to have saved.
        // But the coach may already have it (OBS-1, 19A-F2): the server says
        // so with painReport.coachNotified, and pressing Save again with the
        // same answers raises no second alert.
        const refused = (await response.json().catch(() => ({}))) as {
          painReport?: { coachNotified?: boolean };
        };
        setPainSaveMessage(refused.painReport?.coachNotified === true
          ? 'A coach has been told about this pain, but it did not save to your record. Press Save to try again.'
          : PAIN_REPORT_DID_NOT_SAVE_LINE);
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as {
        painReport?: { coachNotified?: boolean };
      };

      /* A-FIN-07 R1. THE SUCCESS STATE IS THE SERVER'S WORD, NOT THE STATUS
         CODE.

         `setInjuryFlag(true)` ran on any 2xx, before this was read. The body
         is parsed with `.catch(() => ({}))`, so a 200 whose body did not parse
         produced BOTH "Pain reported this session. A coach has been told." on
         the card and "No coach was flagged for it" underneath it. Two claims
         that cannot both be true, and a child believes the reassuring one.

         The server settles it and says so in that same comment on its own
         response: it raises the coach alert BEFORE storing the observation and
         returns `painReport.coachNotified: true` when it did. Anything else --
         unparseable, missing `painReport`, or `coachNotified` absent -- is a
         response this client cannot read, so it claims nothing.

         Fail closed, but do NOT overclaim in the other direction either: "not
         saved" is not established here, because the server returned 2xx and
         the observation may well be stored. The honest statement is that the
         app could not confirm, and the action that follows from it is the same
         one either way -- tell a coach in person. */
      if (payload.painReport?.coachNotified !== true) {
        setPainSaveMessage('The app could not confirm that a coach was told. Tell a coach in person.');
        return;
      }

      setPainLog((current) => [newPainLogEntry, ...current]);
      setInjuryFlag(true);
      /* `setSoreness((current) => Math.max(current, currentPainSeverity))`
         stood here and is deliberately NOT carried forward.

         It raised the Bio Check-In soreness slider to match a pain report.
         That was harmless while the slider persisted nothing. It is not
         harmless now: soreness is a stored 1-5 SELF-report, and this would
         write a number the athlete never chose into their own account of how
         they feel -- from a 1-10 severity scale into a 1-5 one, on a record
         the check-in API deliberately makes one-per-day and does not update.
         A pain report and a wellness self-report are different claims by
         different rules; the pain report already has its own escalating path
         above, which is where that severity belongs. */

      /* Only one success sentence survives. The old second branch -- "Logged
         on your record. No coach was flagged for it" -- described a state the
         server does not produce for a valid 1-10 report: `raised: false` comes
         back only when the value is null or at or below zero, and this form
         can no longer send either. Keeping it meant a message whose only
         reachable cause was an unreadable response, printed as though it were
         a known outcome. */
      setPainSaveMessage('Logged, and flagged for a coach to look at.');

      setShowPainModal(false);
      // Saved and confirmed: the next report is a new one.
      pendingPainReportRef.current = null;
      /* A-FIN-07. The stored answers go with the modal. Leaving them set made
         the NEXT report open pre-filled with the last one -- a different way
         of putting words in the athlete's mouth, and a harder one to notice
         because the numbers were genuinely theirs once. */
      setCurrentPainType(null);
      setCurrentPainSeverity(null);
      setCurrentPainNote('');
    } catch {
      /* A-FIN-07. The modal deliberately stays open. This message renders
         inside it (role="alert"); it used to render only in the card behind
         the modal's own fixed overlay, so a failed pain report looked to the
         athlete exactly like nothing happening at all. The answers stay on
         screen so the retry costs one tap, not the whole form again. */
      /* Network drop, timeout or no answer: not known either way. The plain
         line is shown, never error.message (the browser's own text). */
      setPainSaveMessage(PAIN_REPORT_MAY_NOT_HAVE_SAVED_LINE);
    } finally {
      painSavingRef.current = false;
      setIsSavingPain(false);
    }
  };

  const handleSendCoachMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const sentBody = coachMessageBody;
    const message = sentBody.trim();
    if (!message) {
      setCoachMessageStatus('Write a message before sending.');
      return;
    }

    setIsSendingCoachMessage(true);
    setCoachMessageStatus('');

    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/chat`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        // 'individual_support' is not one of the session types the canonical
        // chat validator accepts, and an unrecognized sessionType is rejected
        // outright rather than ignored -- so this form answered 400 ("Enter a
        // question for SHADOW.") on every submission and the success message
        // below was unreachable. Omitting it lets the request classify normally.
        body: JSON.stringify({
          message,
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({ error: 'That message did not send. Try it again.' }))) as { error?: string };
        throw new Error(payload.error || 'That message did not send. Try it again.');
      }

      // Saved is a claim about the server's database, so it is read from the
      // server's answer, not inferred from the request succeeding. A 200 with
      // state 'degraded' (the AI provider was down) stores nothing and carries
      // no conversationId; ok, filtered and queued all store the question.
      // The same test app/shadow/page.tsx uses for feedbackEligible.
      const result = (await response.json().catch(() => ({}))) as { state?: string; conversationId?: string };
      const stored = Boolean(result.conversationId)
        && (result.state === 'ok' || result.state === 'filtered' || result.state === 'queued');
      if (!stored) {
        // The draft stays in the box so the athlete can send it again.
        setCoachMessageStatus('That message was not saved -- SHADOW could not answer right now. Try it again.');
        return;
      }

      // Only what was sent goes: words typed while it was sending stay (3B-F12).
      setCoachMessageBody((current) => (current === sentBody ? '' : current));
      // The old copy promised a coach reply. This posts to SHADOW, not to a
      // person: it is recorded in the athlete's own conversation and answered
      // by SHADOW. A coach or the gym office is alerted only when the message
      // sounds like someone may not be safe (shadowDisclosure.ts); the line
      // says so, because the old "no coach" line was false then (HF2).
      //
      // The coach's name is gone from this string along with the picker that
      // produced it. Naming a person beside "saved" invited exactly the reading
      // the rest of this copy spends its time denying.
      setCoachMessageStatus(ASK_SHADOW_SENT_LINE);
    } catch (error) {
      setCoachMessageStatus(error instanceof Error ? error.message : 'That message did not send. Try it again.');
    } finally {
      setIsSendingCoachMessage(false);
    }
  };

  const painLocations = ['Neck', 'Shoulders', 'Upper back', 'Lower back', 'Core', 'Hips', 'Quads', 'Hamstrings', 'Knees', 'Calves', 'Ankles/Feet', 'Elbows', 'Hands/Wrists', 'Somewhere else'];
  // "Why is my readiness score low?" stood second in this list until A-FIN-01.
  // The only readiness score this screen ever gave the athlete was the check-in
  // slider's -- defaulted to 8 -- and that slider is gone, so the question
  // pointed at a number they no longer have and never chose.
  const suggestedQuestions = [
    'What workout is scheduled for today?',
    'What SMART goal am I working on this week?',
    'Do I have any outstanding tasks?',
    'What does soreness score mean for my training?'
  ];

  /* MY CORNER's goals line reads the same state the goals tab does: only an
     answered read is a number. */
  const goalsRead: AthleteCountRead = goalsError
    ? { status: 'unavailable' }
    : goalsLoading
      ? { status: 'loading' }
      : { status: 'read', count: goalsActive };

  /* "Report pain or soreness" in My Corner. The pain report needs a body
     location before its form can open, so this takes the athlete to the
     existing report's location picker rather than opening a second report.
     The card below, its form and its endpoint are unchanged. */
  /* A session from today that the athlete already checked out of. Read off the
     sessions the workspace already holds (re-read after every check-out), so
     the corner can say "checked out" instead of "not checked in" -- which was
     false after a check-out. */
  const gymToday = gymDayIso(new Date());
  const checkedOutToday = storedSessions.some((session) => session.completed && gymDayIso(session.createdAt) === gymToday);
  /* The floor line's "Start training does not count you here" sentence (U-08), after a start today. */
  const trainingStartedToday = storedSessions.some((session) => gymDayIso(session.createdAt) === gymToday);
  /* When the latest of today's check-outs happened: checked_out_at, the same
     stamp the session details show. updated_at is not it -- an auto-close
     writes updated_at at the sweep time. A session with no checked_out_at
     contributes no time (never a guess from updated_at). */
  const endedToday = storedSessions
    .filter((session) => session.completed && gymDayIso(session.createdAt) === gymToday)
    .map((session) => ({ ms: Date.parse(session.checkedOutAt), closedByApp: session.closedByApp }))
    .filter((ended) => Number.isFinite(ended.ms));
  const latestEnded = endedToday.length > 0
    ? endedToday.reduce((latest, ended) => (ended.ms > latest.ms ? ended : latest))
    : null;
  const checkedOutAt = latestEnded ? formatGymStamp(new Date(latestEnded.ms).toISOString()) : null;
  /* The app closed it after 20 minutes with nothing saved (31A-F1): said, in
     the coach's picker's words, so a later End training that finds it closed
     does not read as an ordinary end. The sweep always stamps
     checked_out_at (sessionAutoClose.ts), so the session the line's time
     comes from is the one it speaks for. */
  const closedByAppLine = latestEnded?.closedByApp ? ', closed by the app' : '';
  /* The rail's line. Until the session read has landed nothing here is known,
     so it says nothing: "Not checked in yet" over a failed read would tell an
     athlete who did check in that they did not.

     "Checked in" on this line means a TRAINING SESSION (the Check In button on
     the Dashboard). The daily wellness check is a different thing, and the
     athlete who has just filled it in -- the page says "Recorded today", the
     Floor has opened -- was reading "Not checked in yet" as if it had not
     counted (F-050). So when the wellness check is on record and no session is
     open, the line says both facts. */
  const railCheckInLine = checkInTime && !heldClosedByApp
    ? `Training started ${checkInTime}`
    : storedSessionLoad !== 'loaded'
      ? null
      : checkedOutToday
        ? (checkedOutAt ? `Training ended ${checkedOutAt}${closedByAppLine}` : 'Training ended today')
        : checkInLoading || checkInLoadError !== null
          ? null
          : todayCheckIn
            ? "How you feel today is saved. Training not started yet."
            : 'Training not started yet';

  // The scroll itself, once per successful end, after the re-read has written
  // the line. Read through refs, so a later tab change does not scroll again.
  useEffect(() => {
    if (endedAt === 0) return;
    const line = cornerShownOn(currentTabRef.current) ? cornerLineRef.current : railLineRef.current;
    const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    line?.scrollIntoView?.({ behavior: still ? 'auto' : 'smooth', block: 'center' });
  }, [endedAt]);

  /* Report pain takes the athlete to the Pain/Soreness Report card and puts
     the cursor in its location. The card is on the Dashboard; My Corner is
     also on How I feel today (lane AS-8), so from there the jump opens the
     Dashboard first and lands once the card is drawn. A JS scroll with an
     explicit behavior ignores the CSS reduced-motion rule, so the check is
     made here (scrub ATH-23), as the end-of-training scroll above does. */
  const painJumpPendingRef = useRef(false);
  const landOnPainReport = useCallback((): boolean => {
    const picker = document.getElementById('pain-location-select');
    if (!picker) return false;
    const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    picker.scrollIntoView?.({ behavior: still ? 'auto' : 'smooth', block: 'center' });
    picker.focus({ preventScroll: true });
    return true;
  }, []);
  const goToPainReport = () => {
    if (landOnPainReport()) return;
    painJumpPendingRef.current = true;
    setActiveTab('my-dashboard');
  };
  useEffect(() => {
    if (!painJumpPendingRef.current || activeTab !== 'my-dashboard') return;
    painJumpPendingRef.current = false;
    landOnPainReport();
  }, [activeTab, landOnPainReport]);
  /* "Tell my coach" on the SHADOW page lands on the same card. The link opens
     the Dashboard (`?tab=`) and carries a mark, taken out of the address before
     anything else, so it lands once (painReportLink.ts). The page is still
     being read then, and each card that arrives above pushes the report down,
     out of sight on a phone: so it is held in view until the athlete touches
     anything or the cursor leaves it. */
  useEffect(() => {
    const here = new URL(window.location.href);
    if (!here.searchParams.has(PAIN_REPORT_MARK)) return;
    here.searchParams.delete(PAIN_REPORT_MARK);
    replaceAddress(here.href);
    if (!landOnPainReport() || typeof ResizeObserver === 'undefined') return;
    const picker = document.activeElement;
    const touches = ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const;
    const held = new ResizeObserver(() => {
      if (picker && document.activeElement === picker) picker.scrollIntoView({ behavior: 'instant', block: 'center' });
      else letGo();
    });
    const letGo = () => {
      held.disconnect();
      touches.forEach((touch) => window.removeEventListener(touch, letGo));
    };
    touches.forEach((touch) => window.addEventListener(touch, letGo, { passive: true }));
    held.observe(document.body);
  }, [landOnPainReport]);

  /* END TRAINING WHERE THE ATHLETE IS (lane U3 B4, #2006). The Session Log's
     own check-out questions and End training, moved, not copied: same answers,
     same handleCheckOut, same request. They sit where "Training started" is
     said (My Corner on How I feel today and the Dashboard, the top of the
     Floor); one tab is drawn
     at a time, so a screen holds one End training. Built under the Session
     Log's conditions: athlete sign-in, an answered session read, an open
     session. */
  /* The after-sparring symptom check (OD-2026-10-17-023 item 1, -029) moves
     with End training (Overwatch Q-SPAR A on #2006): where the athlete ends,
     once no session is open, under the Session Log's old conditions. By its
     own rule it draws nothing unless a sparring end is due or was answered
     today (the answer, and "Something else now?", stay for the gym day). One
     mount per tab, so its read moves rather than doubles. */
  const afterSparring = athleteIdentityState === 'resolved' && storedSessionLoad === 'loaded' && !activeSessionRecord
    ? <SparringSymptomCheck context="after_sparring" justCheckedOut={afterSparringCheck} showLogLink={!tabletMarked} />
    : null;
  // The after-training notes of sessions already ended (NUTRI-1 PR 5b). Rendered from the hook's entries, so a tab
  // switch or a new check-in never loses a card or its words; the cards are only views.
  const afterTrainingCards = endedLogs.entries.length > 0 ? (
    <div className="space-y-[var(--s4)]">
      {endedLogs.entries.map((entry) => (
        <AfterTrainingLog
          key={entry.sessionId}
          entry={entry}
          onEdit={endedLogs.edit}
          onSend={endedLogs.send}
          onClose={endedLogs.close}
          showSeenByLine={recoverySeenByLineShows(isAdultAthlete)}
        />
      ))}
    </div>
  ) : null;
  const endTraining = athleteIdentityState === 'resolved' && storedSessionLoad === 'loaded' && activeSessionRecord ? (
    <EndTrainingControl failure={shownCheckOutFailure ?? shownCheckOutHold} note={heldClosedByApp ? CLOSED_BY_APP_LINE : null}>
      {/* POST-SESSION EFFORT (A-FIN-05). Eleven choices, 0 to 10,
          rather than a slider, for the reason the Wellness panel
          gives: a range input always has a position, so it
          records an answer nobody gave. Nothing is selected until
          the athlete selects it, skipping is said out loud, and
          only Check Out writes it -- the note publication above
          never carries it. */}
      <fieldset className="space-y-[var(--s2)]">
        <legend className="t-label mb-[var(--s2)]">{POST_SESSION_EFFORT_QUESTION}</legend>
        <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
          0 means not hard at all. 10 means as hard as you could go. It goes on the session when you check out.
        </p>
        <div className="grid grid-cols-4 sm:grid-cols-6 gap-[var(--s2)]">
          {POST_SESSION_EFFORT_VALUES.map((value) => {
            const selected = answeredEffort === value;
            return (
              <button
                key={value}
                type="button"
                aria-label={`${POST_SESSION_EFFORT_QUESTION} ${value}`}
                aria-pressed={selected}
                disabled={isCheckingOut}
                onClick={() => setPostSessionEffort({ sessionId: activeSessionRecord.sessionId, value })}
                className={`btn btn--kiosk ${selected ? '' : 'btn--ghost'}`}
              >
                <span className="t-data" style={{ fontSize: 'var(--t-md)' }}>{value}</span>
              </button>
            );
          })}
        </div>
        {answeredEffort === null ? (
          <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
            Not answered — you can skip this. Ending training without it records no effort.
          </p>
        ) : (
          <button
            type="button"
            onClick={() => setPostSessionEffort(null)}
            disabled={isCheckingOut}
            className="btn btn--ghost"
          >
            Clear my answer
          </button>
        )}
      </fieldset>
      {/* ENJOYMENT (OD-2026-10-17-026 (a)). Five choices, nothing
          selected until the athlete taps; skippable; only Check
          Out writes it. Copy PROPOSED. */}
      <fieldset className="space-y-[var(--s2)]">
        <legend className="t-label mb-[var(--s2)]">{ENJOYMENT_QUESTION}</legend>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-[var(--s2)]">
          {ENJOYMENT_LEVELS.map((level) => {
            const selected = answeredEnjoyment === level.value;
            return (
              <button
                key={level.value}
                type="button"
                aria-label={`${ENJOYMENT_QUESTION} ${level.value}, ${level.label}`}
                aria-pressed={selected}
                disabled={isCheckingOut}
                onClick={() => setPostSessionEnjoyment({ sessionId: activeSessionRecord.sessionId, value: level.value })}
                className={`btn btn--kiosk ${selected ? '' : 'btn--ghost'}`}
              >
                {/* No inline size: the kiosk type floor (--t-md) sets it on the floor. */}
                <span className="t-data">{level.value}</span> {level.label}
              </button>
            );
          })}
        </div>
        {answeredEnjoyment === null ? (
          <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
            Not tapped — you can skip this. It goes on the session when you check out, and your coach sees it.
          </p>
        ) : (
          <button
            type="button"
            onClick={() => setPostSessionEnjoyment(null)}
            disabled={isCheckingOut}
            className="btn btn--ghost"
          >
            Clear enjoyment
          </button>
        )}
      </fieldset>
      {/* AFTER-TRAINING NOTES (NUTRI-1 PR 5b; docs/current/NUTRI1_PR5B_PLAN.md). One 1-5 tap and two short texts, all
          optional. Only the answers are here: Check Out saves first, then hands them over, and they are sent after it
          (useEndedSessionLogs). Nothing scores or judges an answer. Copy PROPOSED. */}
      <div className="space-y-[var(--s2)]" data-after-training-group>
        {recoverySeenByLineShows(isAdultAthlete) ? <p className="t-data" data-seen-by-line="check_out">{RECOVERY_SEEN_BY_CHECKOUT_LINE}</p> : null}
        <fieldset className="space-y-[var(--s2)]">
          <legend className="t-label mb-[var(--s2)]">{SESSION_QUALITY_QUESTION}</legend>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-[var(--s2)]">
            {SESSION_QUALITY_LEVELS.map((level) => {
              const selected = answeredQuality === level.value;
              return (
                <button
                  key={level.value}
                  type="button"
                  aria-label={`${SESSION_QUALITY_QUESTION} ${level.value}, ${level.label}`}
                  aria-pressed={selected}
                  disabled={isCheckingOut}
                  onClick={() => setPostSessionQuality(selected ? null : { sessionId: activeSessionRecord.sessionId, value: level.value })}
                  className={`btn btn--kiosk ${selected ? '' : 'btn--ghost'}`}
                >
                  <span className="t-data">{level.value}</span> {level.label}
                </button>
              );
            })}
          </div>
        </fieldset>
        <label className="field block">
          <span className="t-label">{FIRST_SLIP_QUESTION}</span>
          <textarea
            className="input"
            value={answeredFirstSlip}
            maxLength={SESSION_LOG_TEXT_MAX}
            disabled={isCheckingOut}
            onChange={(event) => setPostSessionFirstSlip({ sessionId: activeSessionRecord.sessionId, value: event.target.value })}
          />
        </label>
        <label className="field block">
          <span className="t-label">{NEXT_TIME_QUESTION}</span>
          <textarea
            className="input"
            value={answeredNextTime}
            maxLength={SESSION_LOG_TEXT_MAX}
            disabled={isCheckingOut}
            onChange={(event) => setPostSessionNextTime({ sessionId: activeSessionRecord.sessionId, value: event.target.value })}
          />
        </label>
      </div>
      {/* SESSION TYPE (Jason 2026-10-18). Optional, nothing
          selected until the athlete picks; only Check Out
          writes it. Copy PROPOSED. */}
      <fieldset className="space-y-[var(--s2)]">
        <legend className="t-label mb-[var(--s2)]">{SESSION_TYPE_QUESTION}</legend>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-[var(--s2)]">
          {SESSION_TYPES.map((type) => {
            const selected = answeredSessionType === type.key;
            return (
              <button
                key={type.key}
                type="button"
                aria-label={`${SESSION_TYPE_QUESTION} ${type.label}`}
                aria-pressed={selected}
                disabled={isCheckingOut}
                onClick={() => setPostSessionType({ sessionId: activeSessionRecord.sessionId, value: type.key })}
                className={`btn btn--kiosk ${selected ? '' : 'btn--ghost'}`}
              >
                {type.label}
              </button>
            );
          })}
        </div>
        {answeredSessionType === null ? (
          <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
            Not picked — you can skip this. It goes on the session when you check out.
          </p>
        ) : (
          <button
            type="button"
            onClick={() => setPostSessionType(null)}
            disabled={isCheckingOut}
            className="btn btn--ghost"
          >
            Clear session type
          </button>
        )}
      </fieldset>
      {/* POST-SESSION MINUTES. Optional and empty until typed,
          like the effort question; only Check Out writes it. A
          number box, not a slider or a prefill, because a
          control that already holds a value records an answer
          nobody gave. */}
      <div className="space-y-[var(--s2)]">
        <label htmlFor="athlete-post-session-minutes" className="t-label block">{POST_SESSION_MINUTES_QUESTION}</label>
        <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
          Whole minutes, {POST_SESSION_MINUTES_MIN} to {POST_SESSION_MINUTES_MAX}. You can skip this. It goes on the session when you check out.
        </p>
        <input
          id="athlete-post-session-minutes"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={minutesDraft}
          disabled={isCheckingOut}
          aria-invalid={showMinutesError}
          aria-describedby={showMinutesError ? 'athlete-post-session-minutes-error' : undefined}
          onChange={(event) => setPostSessionMinutesDraft({ sessionId: activeSessionRecord.sessionId, draft: event.target.value })}
          className="input input--kiosk w-[8rem]"
        />
        {showMinutesError ? (
          <p id="athlete-post-session-minutes-error" role="alert" style={{ fontSize: 'var(--t-md)', color: 'var(--bone-100)' }}>
            Minutes must be a whole number from {POST_SESSION_MINUTES_MIN} to {POST_SESSION_MINUTES_MAX}. Fix it or clear the box to check out.
          </p>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => void handleCheckOut()}
        disabled={isCheckingOut || parsedMinutes.status === 'invalid'}
        className="btn btn--main btn--kiosk disabled:opacity-50 disabled:grayscale"
      >
        {isCheckingOut ? 'Ending…' : 'End training'}
      </button>
    </EndTrainingControl>
  ) : null;

  /* ARRIVAL ORDER (ARRIVAL-1 PR b; owner, 2026-12-15, "Yes, as mocked"). On
     How I feel today, where the workspace opens, the page reads in the order
     an athlete comes through the door: Report pain (and any hold), the
     arrival steps (PR c), I'm here,
     How I feel today, Start training, then the rest of My Corner, the rail,
     the fight card, and "Gym today" folded. The Dashboard, the Floor and every
     other group keep their order, except that on Today the rail comes after
     I'm here. */
  const arrivalOrder = activeTab === 'bio-checkin';
  // The new corner opens with the page's own first words, so the old header gives way to it there.
  const newCorner = cornerLook === 'new' && cornerShownOn(activeTab);
  /* ARRIVAL MODE ON A GYM TABLET (ARRIVAL-1 PR d; the mock's "Shared door
     tablet"). On How I feel today, on a device the gym admin marked a gym
     tablet, the page is only the arrival steps: Report pain and any hold, the
     steps, I'm here, How I feel today, Start and End training, the next-day
     sparring check (a safety step stays), the athlete's name with "Not you?",
     and "Done, sign me out" pinned to the bottom. Not drawn on that device:
     coach's work, goals, Schedule and Ask SHADOW, the rail, the fight card
     (still read, for the name), Gym today, injuries, the cycle card and the
     page foot. Start training keeps the athlete here (handleCheckIn).
     "ALWAYS ON SCREEN" (the mock's words): the name with "Not you?" and Done
     stay on every tab of a marked tablet, so a tab change -- Report pain opens
     the Dashboard -- never leaves this athlete's page without a way out. Every
     other tab is otherwise unchanged, and an unmarked device entirely. */
  const tabletArrival = tabletMarked && arrivalOrder;
  // The shell's "OPEN SHADOW CHAT" is left out while arrival mode is on screen.
  useShowArrival(tabletArrival);
  const imHere = <ImHereCard {...imHereState} />;
  /* The arrival steps' marks (ARRIVAL-1 PR c), each from a read this page
     already makes, and only from a record in hand: a read still loading or
     failed marks nothing. I'm here: marked present for one of today's classes
     that is not cancelled (what the card says "You are marked here" for).
     How I feel: today's check-in is on record. Training: the session read
     has landed and training started today, open now or ended (what the
     corner's line says).
     TODAY ONLY (ROUND-61, 61-N1): a page left open past gym midnight keeps
     yesterday's reads, so I'm here and How I feel count only a read and a
     check-in from today's gym day, judged on the page's 15-second clock. */
  const hereRead = imHereState.read;
  const scheduleRead = todaySchedule.read;
  const stripDay = gymDayIso(tileClockMs);
  const arrivalDone: ArrivalStepsDone = {
    here: hereRead.state === 'read'
      && scheduleRead.state === 'read' && gymDayIso(scheduleRead.readAt) === stripDay
      && hereRead.classes.some((klass) => klass.status !== 'cancelled' && hereRead.marks.get(klass.class_id) === 'present'),
    feel: todayCheckIn !== null && todayCheckIn.checked_in_on === stripDay,
    training: athleteIdentityState === 'resolved' && storedSessionLoad === 'loaded' && (Boolean(checkInTime) || checkedOutToday),
  };
  /* THE NEW LOOK'S FOUR STEPS (issue #3131). The marks above, and "Done" for training ended today, by the athlete or by the
     app. A read still loading or failed is 'unknown', so it never reads as "not yet"; so are a class read and a check-in from
     an earlier gym day. "Not yet" for I'm here needs a class today that nobody has marked. */
  const mark = (known: boolean, done: boolean): StepMark => (!known ? 'unknown' : done ? 'done' : 'open');
  const hereKnown = hereRead.state === 'read' && scheduleRead.state === 'read' && gymDayIso(scheduleRead.readAt) === stripDay;
  const hereOpen = hereRead.state === 'read' && hereRead.classes.some((klass) => klass.status !== 'cancelled' && !hereRead.marks.has(klass.class_id));
  const feelKnown = !checkInLoading && checkInLoadError === null && (todayCheckIn === null || todayCheckIn.checked_in_on === stripDay);
  const trainingKnown = athleteIdentityState === 'resolved' && storedSessionLoad === 'loaded';
  const cornerSteps: CornerSteps = {
    here: hereKnown && !arrivalDone.here && !hereOpen ? 'none' : mark(hereKnown, arrivalDone.here),
    feel: mark(feelKnown, arrivalDone.feel),
    train: mark(trainingKnown, arrivalDone.training),
    done: mark(trainingKnown, heldClosedByApp || (!checkInTime && checkedOutToday)),
  };
  /* CHECK IN -- the athlete's own arrival record.

     The ~70 lines of sliders that stood here wrote to local React state and
     persisted nothing; that is why the tab was pulled on 2026-08-21. The panel
     now writes to /api/pilot/athlete/check-in. It lives in its own file because
     a surface a child uses every day should be readable without scrolling
     through three thousand lines of everything else. */
  const checkInPanel = (
    <AthleteCheckInPanel
      today={todayCheckIn}
      recent={recentCheckIns}
      loading={checkInLoading}
      loadError={checkInLoadError}
      onRetry={backendAthleteId ? () => void loadCheckIn() : undefined}
      showSeenByLine={recoverySeenByLineShows(isAdultAthlete)}
      readDraft={readCheckInDraft}
      onDraftChange={rememberCheckInDraft}
      onSaved={(row) => {
        // Saved: nothing is left unsaved.
        checkInDraftRef.current = null;
        // The server has answered with today's check-in: the failed read is no longer the news.
        setCheckInLoadError(null);
        setTodayCheckIn(row);
        setRecentCheckIns((current) =>
          current.some((entry) => entry.check_in_id === row.check_in_id)
            ? current
            : [row, ...current]);
      }}
    />
  );

  /* FOOD AND SUPPLEMENTS (NUTRI-1 PR 9, docs/current/NUTRI1_PLAN.md 4.3): beside the check-in, in its own file. It reads and writes the athlete's own routes; the youth
     "who can see this" line shows when the athlete is not known to be an adult, the same rule as the check-in's lines. */
  const nutritionLogCard = <AthleteNutritionLog isAdult={isAdultAthlete} isAdultKnown={isAdultKnown} />;

  /* My Corner in either look (issue #3131): the same props, so the same reads, words and presses. */
  const cornerProps: AthleteCornerProps = {
    sessionState: storedSessionLoad,
    identityState: athleteIdentityState,
    checkedInAt: checkInTime,
    closedByApp: heldClosedByApp,
    checkingIn: isCheckingIn,
    onCheckIn: () => void handleCheckIn(),
    onRetrySession: () => void loadStoredSessions(),
    coachWork: openCoachWorkRead,
    onOpenFloor: () => setActiveTab('athlete-floor'),
    goals: goalsRead,
    onOpenGoals: () => setActiveTab('smart-goals'),
    onReportPain: goToPainReport,
    onAskShadow: () => setActiveTab('message-coach'),
    checkedOutToday: checkedOutToday,
    checkInFailed: checkInFailed,
    afterPain: <><TrainingHoldBanner onRead={setHoldRead} /><MedicalRestrictionNotice hold={holdRead} /></>,
    beforeTraining: arrivalOrder ? <>{newCorner ? null : <AthleteArrivalSteps done={arrivalDone} />}{imHere}{checkInPanel}{nutritionLogCard}</> : undefined,
    endTraining: endTraining,
    afterEnd: afterTrainingCards ? <>{afterSparring}{afterTrainingCards}</> : afterSparring,
    checkInLineRef: cornerLineRef,
    tabletArrival,
  };

  return (
    /* Gym-floor kiosk surface: ink ground with the floor room's brick wall
       (PAGE_MAP), the same room pattern /schedule uses. Law 5 applies to
       everything inside — targets at var(--tap), working type at var(--t-md). */
    <div ref={roomRef} className="room room--floor min-h-screen rounded-[var(--r-lg)] bg-[var(--hide-950)] text-[color:var(--bone-200)] font-sans">
      <div className="max-w-7xl mx-auto p-[var(--s4)] space-y-[var(--s6)]">
        {/* HEADER */}
        {(!newCorner || tabletMarked) && (
        <div className="border-b-2 border-[color:var(--brass-700)] pb-[var(--s5)] space-y-[var(--s4)]">
          {tabletMarked && <TabletWho name={fightCard?.displayName ?? null} />}
          {!newCorner && (
          <div>
            {/* Coach in the corner, not a product manager. "Athlete
                Development Workspace" and "execute daily work... achieve SMART
                goals" is the voice of a spec, on the one screen a kid thinks
                of as theirs. Same information, said the way it would be said
                across the floor. */}
            <p className="t-eyebrow">Your Floor</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-2xl)' }}>{activeGroupLabel}</h1>
            <p className="t-label mt-[var(--s3)] text-[color:var(--bone-400)]">
              Athlete workspace · {activeTabLabel}
            </p>
            {/* The standing description of the workspace, kept on Today only.
                Under "SHADOW" or "Schedule" it would be describing a screen
                the athlete is not looking at. */}
            {activeGroup === 'today' && !tabletArrival && (
              <p className="mt-[var(--s3)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">{WORKSPACE_LEAD}</p>
            )}
            {/* The motto strip is gone from here, from the coach workspace, from
                the parent hub and from the funding centre -- the same six words
                at --t-xs, four times, always directly above the fold.

                It is the gym's voice, and the gym already has one on this page:
                the chalkboard, a few hundred pixels down, where a person writes
                a line by hand and rubs it out when they feel like it. A motto
                hardcoded into four component headers is not that. Law 5 also
                asks for 19.1px on anything an athlete reads on the floor, and
                this was rendering at roughly half of it. */}
          </div>
          )}
        </div>
        )}

        {/* #82: an active training hold, in the athlete's own language.
            Same self-contained contract as ProfileHeader -- renders nothing
            when there is no hold. Where My Corner is drawn (How I feel today
            and the Dashboard) it sits inside My Corner, directly after the
            pain report (so a hold can never push Report pain off the first
            screen); on every other tab it stands here, first. */}
        {!cornerShownOn(activeTab) && <TrainingHoldBanner onRead={setHoldRead} />}
        {/* A USA Boxing medical restriction in force (lane P22c, OW25-06 A),
            beside the hold in both places; one neutral "could not be checked"
            line when the read fails (OD-2026-11-17-009 ruling 3); nothing
            otherwise. One message (RESTRICT-1, 20G-F4): the notice says
            training below sparring is fine only when the hold read found no
            hold. */}
        {!cornerShownOn(activeTab) && <MedicalRestrictionNotice hold={holdRead} />}

        {/* MY CORNER: the day's actions -- report pain, start and end
            training, coach work, goals -- on How I feel today and the
            Dashboard (lane AS-8, Overwatch Q1 A on #2020). First under the
            header, above the tab rail, so Report pain stays on a phone's
            opening screen (Overwatch Q-PHONE A on #2036; measured there). The
            same handlers, the same reads. See AthleteCorner.tsx. */}
        {cornerShownOn(activeTab) && (
          newCorner ? (
            <AthleteCornerRoom
              {...cornerProps}
              group={activeGroupLabel}
              tab={activeTabLabel}
              lead={tabletArrival ? null : WORKSPACE_LEAD}
              name={tabletMarked ? null : fightCard?.displayName ?? null}
              clock={formatGymTimeOfDay(new Date(tileClockMs).toISOString())}
              next={tabletArrival ? null : nextSessionLine}
              steps={cornerSteps}
            />
          ) : <AthleteCorner {...cornerProps} />
        )}

        {/* Attendance where the athlete already is (lane U2, audit UX-A A-4;
            Jason 2026-10-17, "A: Rename + I'm here on Today"): one "I'm here"
            for today's class on every Today tab. On How I feel today it is in
            My Corner, after Report pain; on the Dashboard and the Floor it is
            here, before the rail. */}
        {activeGroup === 'today' && !arrivalOrder && imHere}

        {/* WHO IS ON THE FLOOR NOW (lane W4-3, FN-2; Jason Q3.4 A): the athlete's own status, beside I'm
            here on Today, drawn on Today only; not drawn or read without the athlete's own record (FN-0
            check 8). On How I feel today it is in "Gym today" below instead (ARRIVAL-1 PR b). Read once,
            by the workspace, so neither a tab change nor that move reads it again (FN0-Q2 A). */}
        {backendAthleteId && !arrivalOrder ? <OnTheFloorLine reader="athlete" visible={activeGroup === 'today'} trainingStartedToday={trainingStartedToday} read={onTheFloorRead} /> : null}

        {/* GROUP NAVIGATION — floor-sized targets (Law 5), two levels. Under
            My Corner where it is drawn, else under the header and the hold and
            restriction notices. On the Today group it comes after the day's
            steps (I'm here, and on How I feel today the check-in), and on
            every tab above the fight card, notices and chalkboard, so the way
            on is not below them (lane AS-8, scrub ATH-02; Q-PHONE A on #2036:
            My Corner first).
            OWNER'S ORDER, NOT Q2 A: Overwatch Q2 A on #2020 put I'm here after
            the rail. On Today it yields to the owner's "Yes, as mocked"
            (2026-12-15, ARRIVAL-1): the steps come first, the rail after
            them. Do not put I'm here back under the rail.
            Five groups an athlete can hold in their head, each opening onto the
            surfaces it owns. A group with one surface has no second row: there
            is nothing to choose between, so nothing is drawn. */}
        {!tabletArrival && (
        <div className="mat-leather rounded-[var(--r-md)]">
          <div className="flex flex-wrap gap-[var(--s2)] p-[var(--s3)]">
            {tabGroups.map(group => (
              <button
                key={group.id}
                onClick={() => setActiveTab(openingTabFor(group.id))}
                aria-current={activeGroup === group.id ? 'page' : undefined}
                className={cx(
                  KIOSK_TAB_BASE,
                  activeGroup === group.id ? KIOSK_TAB_ACTIVE : KIOSK_TAB_INACTIVE,
                )}
              >
                {group.label}
              </button>
            ))}
          </div>

          {/* Second row: the surfaces inside the open group. */}
          {activeGroupTabs.length > 1 && (
            <div className="flex flex-wrap items-center gap-[var(--s2)] border-t border-[color:var(--hide-800)] px-[var(--s3)] pb-[var(--s3)] pt-[var(--s2)]">
              {activeGroupTabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={activeTab === tab.id ? 'page' : undefined}
                  className={cx(
                    KIOSK_TAB_BASE,
                    activeTab === tab.id ? KIOSK_TAB_ACTIVE : KIOSK_TAB_INACTIVE,
                  )}
                >
                  {tab.label}
                </button>
              ))}

              {/* The check-in gateway, and the reason Today leads with it.
                  This is a statement of fact about the athlete's own record,
                  not a lock: every group above stays reachable whether or not
                  they have checked in. Gating a minor's access to their own
                  data behind a daily action would be compulsion, which the
                  engagement direction forbids outright. So Today OPENS on
                  check-in until it is done, and says so plainly -- nothing
                  more. */}
              {activeGroup === 'today' && railCheckInLine && (
                <p ref={railLineRef} className="t-label ml-[var(--s2)] text-[color:var(--bone-400)]">
                  {railCheckInLine}
                </p>
              )}
            </div>
          )}
        </div>
        )}

        {/* The athlete's own fight card. Self-contained: it fetches its own
            data and renders nothing until it has some, so this is the single
            insertion the profile layer makes into this file. */}
        <ProfileHeader hidden={tabletArrival} onCard={setFightCard} />

        {/* GYM TODAY (ARRIVAL-1 PR b; owner, "Yes, as mocked"). On How I feel
            today, who is on the floor, the Gym Notices and the chalkboard fold
            away under one "Gym today" button, closed at first, so the steps
            above are the screen. A notice is seen there only when it is
            opened: that cost was said once and the owner chose the mock. On
            every other tab nothing is folded. The notices and the chalkboard
            hold the same place in every case, so a tab change never reads
            them again. */}
        {!tabletArrival && (
        <div>
          {arrivalOrder && (
            <button
              type="button"
              aria-expanded={gymTodayOpen}
              aria-controls={gymTodayId}
              onClick={() => setGymTodayOpen((open) => !open)}
              className="btn btn--kiosk btn--ghost"
            >
              Gym today <span aria-hidden="true">{gymTodayOpen ? '▴' : '▾'}</span>
            </button>
          )}
          <div
            id={gymTodayId}
            hidden={arrivalOrder && !gymTodayOpen}
            className={cx('space-y-[var(--s6)]', arrivalOrder && 'mt-[var(--s4)]')}
          >
            {backendAthleteId && arrivalOrder ? <OnTheFloorLine reader="athlete" trainingStartedToday={trainingStartedToday} read={onTheFloorRead} /> : null}

            {/* Notices are posted paper on the leather wall. */}
            <AnnouncementBanner
              placement="athlete_workspace"
              kind="notice"
              heading="Gym Notices"
              className="mat-paper rounded-[var(--r-lg)] p-[var(--s4)]"
            />

            {/* The chalkboard REPLACES the paper "From the Gym" card that used to
                sit here. Same table, same placement, same kind ('motivation') --
                what changed is the object. A line somebody wrote by hand was being
                rendered as a clean UI card with a heading on it; it is slate and
                chalk now, and it shows one line rather than a list, because that is
                what a board by the door holds. See Chalkboard.tsx. */}
            <Chalkboard placement="athlete_workspace" />
          </div>
        </div>
        )}

        {/* The role summary, the training card, achievements, "Off the
            screen", and "What's Coming" all moved to the foot of the
            page, below the tab content -- same reasoning already applied to
            the gym wall (see its comment below): these are ambient/summary
            content, not something an athlete opens this dashboard to act on,
            and they used to sit between the header and Quick Actions, pushing
            Quick Actions -- including Check-In -- below the fold. */}
        {/* TAB CONTENT */}
        <div className="space-y-6">
          {/* THE PROGRESS PAGES (lane AS-8, ATH-04; Overwatch Q6 A on #2020).
              One open row at the top of each Progress tab. My Film, My
              Progression and the Sparring Log were three cards in a collapsed
              "More in your workspace" at the foot of every tab; they moved
              here unchanged, and that disclosure is gone. My Development Plan
              and Mental Skills had no link from this workspace (their doors
              were only in the building map); each card is titled with its page
              title and described by the first sentence of its page's own
              intro, so nothing here is new wording.

              The film and progression cards were once headed "What's Coming"
              and described both pages as "Not Built Yet", one of them as "The
              screens are drawn. Nothing behind them works yet." Both shipped
              since that copy was written: /athlete/video-analysis reads
              pilot.video via /api/pilot/video/list and the SHADOW observation
              projection, and /athlete/progression-intelligence reads real gaps
              and drill assignments and writes completions back. Telling an
              athlete a working feature does not exist is the same class of
              error as claiming one that does not -- it just fails in the
              direction that hides their own record from them. What stays "not
              built" is narrower and named: automatic scoring, which is PARKED
              by owner decision and which those pages already label for
              themselves. */}
          {activeGroup === 'development' && (
            <div data-progress-pages="" className="grid gap-[var(--s4)] sm:grid-cols-2 lg:grid-cols-3">
              <article className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">My Film</p>
                <p className="t-muted mt-[var(--s2)]">Your own film, and what SHADOW noticed in it. Nothing scores your technique automatically -- that part is not built.</p>
                <Link href="/athlete/video-analysis" className="btn btn--ghost mt-[var(--s3)] min-h-[var(--tap)]">
                  Open My Film
                </Link>
              </article>
              <article className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">My Progression</p>
                <p className="t-muted mt-[var(--s2)]">The gaps your coach identified and the drills they assigned, where you can log what you finished. Your coach still decides what comes next.</p>
                <Link href="/athlete/progression-intelligence" className="btn btn--ghost mt-[var(--s3)] min-h-[var(--tap)]">
                  Open My Progression
                </Link>
              </article>
              {/* /athlete/dashboard/sparring existed with a real, tested,
                  API-backed form (rounds, contact, punch output feeding the
                  same SHADOW formulas this tab is named for) and no link to it
                  anywhere in the app -- reachable only by typing the URL or
                  using site search. This card is the only thing that changed;
                  the page itself and its own naming are untouched. */}
              <article data-kept="" className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">Sparring Log</p>
                <p className="t-muted mt-[var(--s2)]">Write down a sparring session -- rounds, contact, what you threw and what landed. Your coach reads it.</p>
                <Link href="/athlete/dashboard/sparring" className="btn btn--ghost mt-[var(--s3)] min-h-[var(--tap)]">
                  Open Sparring Log
                </Link>
              </article>
              {/* Title and line: app/athlete/development-blocks/page.tsx's own
                  h1 and the first sentence of its intro. */}
              <article className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">My Development Plan</p>
                <p className="t-muted mt-[var(--s2)]">What your coach is working on with you over the next several weeks, in their words.</p>
                <Link href="/athlete/development-blocks" className="btn btn--ghost mt-[var(--s3)] min-h-[var(--tap)]">
                  Open My Development Plan
                </Link>
              </article>
              {/* Title and line: app/athlete/mental-skills/page.tsx's own h1
                  and the first sentence of its intro. */}
              <article className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">Mental Skills</p>
                <p className="t-muted mt-[var(--s2)]">Your self-talk cue and your imagery sessions.</p>
                <Link href="/athlete/mental-skills" className="btn btn--ghost mt-[var(--s3)] min-h-[var(--tap)]">
                  Open Mental Skills
                </Link>
              </article>
              {/* Title and line: app/athlete/locker/page.tsx's own h1 and intro (lane
                  FLOORCARD, FC-1b; plan section 2, "door from the Athlete Workspace").
                  app/athlete/locker/page.test.tsx holds the title to EARNED_PAGE_NAME. */}
              <article className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">Locker</p>
                <p className="t-muted mt-[var(--s2)]">What you have earned here, and what earned it.</p>
                <Link href="/athlete/locker" className="btn btn--ghost mt-[var(--s3)] min-h-[var(--tap)]">
                  Open Locker
                </Link>
              </article>
            </div>
          )}

          {/* MY DASHBOARD */}
          {activeTab === 'my-dashboard' && (
            <div className="space-y-6 panel-settle">
              {/* What the athlete's coaches wrote to them (#1542, FC-06): first
                  on the Dashboard, so a message is not below the fold. */}
              <FromYourCoach />

              {/* The before/after frame from the Phase 2 roadmap, built from
                  the record rather than photographs -- see ThenAndNow.tsx for
                  why photographs cannot do this here. Renders nothing until
                  the athlete's identity resolves and history exists. */}
              <ThenAndNow athleteId={backendAthleteId} />

              {/* TODAY moved to MY CORNER at the top of the workspace (above the
                  fight card), restyled, with the same handlers and reads. See
                  AthleteCorner.tsx. */}

              {/* This help copy predated #597 and kept promising what #597
                  removed: it told the athlete to "check your readiness status"
                  as if the slider were a gate, warned against "ignoring LOW
                  readiness scores before intense training" when no reading
                  gates anything, and sent them to "complete biological
                  check-in" -- a surface deliberately unreachable because it
                  persists nothing (see the TAB_GROUPS note at the top of this
                  file). Instructions may only name things this screen actually
                  does.

                  "Say how you feel" went the same way in A-FIN-01. It was
                  written (#603) for the check-in slider, and with the slider
                  gone this screen asks nothing about how the athlete feels:
                  that is the Wellness check, on its own tab. What the
                  Dashboard does is check in, show assigned work, take a pain
                  report and track goals, so that is all the description says.
                  The Today header above still says it, and truthfully -- Today
                  holds Wellness. */}
              <HelpPanel
                title="My Dashboard"
                description="Your daily command center. Start training, see assigned work, report pain, and monitor your progress toward goals."
                usage={[
                  'Start training to open your session',
                  'See how much work your coach has assigned you',
                  'Monitor active SMART goals',
                  'Note any pain or injury concerns'
                ]}
                /* "Assuming academic status is still current" stood third here.
                   The platform keeps no academic status on an athlete -- no
                   column, no read, no gate -- so it warned a child about a
                   record that does not exist. */
                mistakes={[
                  'Not reporting pain to your coach',
                  'Skipping How I feel today'
                ]}
              />

              {/* One column now: the card that shared this row is gone. */}
              <div className="grid grid-cols-1 gap-[var(--s5)]">
                {/* THE PRE-SESSION SELF-REPORT CARD IS GONE (A-FIN-01). It held
                    one control, "How ready do you feel today? (1-10)" -- an
                    HTML range that started at 8, so before the athlete touched
                    anything the screen claimed they had answered 8/10, the
                    summary tile read it back as "8/10 · GREEN", and check-in
                    wrote "Auto check-in readiness GREEN" on their session. A
                    range always has a position, which is an answer nobody gave
                    -- the same reason the Wellness panel and the post-session
                    effort question use described choices that start empty.

                    It is not replaced by another readiness control, because
                    nothing authoritative stores a pre-session readiness answer
                    from an athlete: the durable pre-training self-report is the
                    wellness check (Today -> Wellness). What the Session Log
                    offers before check-in instead is an optional note for the
                    coach, which starts empty and goes on the session.

                    Its history, kept: it was headed "Current Readiness" over a
                    "Readiness to Train" slider until 2026-08-24, when #597
                    ended the number's authority over the work. Sleep and Energy
                    Level stood on it until 2026-08-23 and recorded nothing;
                    Session Duration followed on 2026-08-25, after the
                    rework that stopped posting it to SHADOW as an observed
                    duration left the box asking for a number no code read. */}

                {/* Pain/Injury Card. My Corner's "Report pain or soreness"
                    brings the athlete here (to the location picker). */}
                <div data-kept="" id="athlete-pain-report" className={PANEL_RAISED}>
                  <h3 className="t-label mb-[var(--s4)]">Pain/Soreness Report</h3>
                  <div className="space-y-[var(--s4)]">
                    {/* THIS WAS A TICKBOX, AND TICKING IT DID NOTHING.

                        The flag is written in one place -- setInjuryFlag(true)
                        when a pain report is filed -- so as an INDICATOR it
                        tells the truth. As a CONTROL it did not: an athlete
                        could tick it by hand, and that hand-set value reached
                        nobody. Its only transport was a dimension on the
                        check-in `session_rpe` observation, and that observation
                        was the readiness slider mislabelled as session RPE.
                        Removing the fabricated measurement removed the
                        transport with it.

                        So the affordance is gone and the signal is kept. A
                        control that silently records nothing on a safety card
                        is worse than no control: an athlete who ticks it stops
                        looking for another way to tell someone. Re-wiring it
                        onto a measurement observation is what produced this in
                        the first place and is not done here; giving it a signal
                        of its own would be a separate safety change.

                        A Soreness Level slider stood here too. It never
                        recorded anything and is not reinstated.

                        The pain report below -- location, type, severity -- is
                        the path that actually reaches a coach. It raises a near
                        miss and a pending-review shadow event, and it says so
                        in plain words when it fails. */}
                    {injuryFlag ? (
                      <p className="text-[length:var(--t-md)]" data-testid="pain-reported-indicator">
                        Pain reported this session. A coach has been told.
                      </p>
                    ) : null}
                    {/* Every location, not just the first 3 -- a dropdown
                        scales to the list where a row of buttons did not, and
                        the others were previously unreachable from this
                        screen entirely. */}
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-[var(--s3)] pt-[var(--s2)] items-end">
                      <div className="field">
                        <label className="t-label block mb-[var(--s2)]" htmlFor="pain-location-select">Body location</label>
                        <select
                          id="pain-location-select"
                          value={selectedPainLocation ?? ''}
                          onChange={(e) => setSelectedPainLocation(e.target.value || null)}
                          className="select input--kiosk"
                        >
                          <option value="">Select a location...</option>
                          {painLocations.map(loc => (
                            <option key={loc} value={loc}>{loc}</option>
                          ))}
                        </select>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          /* A-FIN-07. Every report starts unanswered, including
                             the second one. Clearing here rather than on Cancel
                             covers both ways out of the modal. */
                          setCurrentPainType(null);
                          setCurrentPainSeverity(null);
                          setCurrentPainNote('');
                          setPainSaveMessage('');
                          setShowPainModal(true);
                        }}
                        disabled={!selectedPainLocation}
                        className="btn btn--ghost min-h-[var(--tap)] px-[var(--s3)] disabled:opacity-50 disabled:grayscale"
                      >
                        Report Pain
                      </button>
                    </div>
                    {/* A-FIN-07. Only while the modal is CLOSED. This line is
                        the success path's home; the failure path keeps the
                        modal open and says so inside it, because this element
                        sits behind that modal's fixed overlay and a message
                        nobody can see is the same as no message. */}
                    {painSaveMessage && !showPainModal ? (
                      <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-200)]" role="status">{painSaveMessage}</p>
                    ) : null}
                    {painLog[0] ? (
                      <p className="t-muted">
                        Last report: {painLog[0].location} ({painLog[0].type}, {painLog[0].severity}/10)
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>

              {/* Session Check-In/Out. The open session comes from the server
                  on every load, so a reload, a new tab, or a different device
                  all find the same session still open. */}
              <div role="region" aria-label="Session log" className={`${PANEL_RAISED} space-y-[var(--s4)]`}>
                <h3 className="t-label">Session Log</h3>

                {athleteIdentityState === 'loading' ? (
                  <span className="working">Checking your sign-in...</span>
                ) : athleteIdentityState === 'unavailable' ? (
                  <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                    You are not signed in as an athlete right now, so a session cannot be started or saved here.
                    Sign in again, and tell a coach you are on the floor.
                  </p>
                ) : storedSessionLoad === 'loading' ? (
                  <span className="working">Checking whether your training is still going...</span>
                ) : storedSessionLoad === 'unavailable' ? (
                  <div className="space-y-[var(--s4)]">
                    <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                      Your sessions could not be read, so nobody can tell right now whether your training has already started.
                      That is a problem reaching the app, not a sign that you have no session open.
                    </p>
                    <button
                      type="button"
                      onClick={() => void loadStoredSessions()}
                      className="btn btn--kiosk btn--ghost"
                    >
                      Try Again
                    </button>
                  </div>
                ) : activeSessionRecord ? (
                  <div className="space-y-[var(--s4)]">
                    {heldClosedByApp ? null : (
                      <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">Session active since {checkInTime}</p>
                    )}
                    {/* Held while check-out is in progress: check-out sends no
                        note, and no publication may start now, so anything
                        typed here could not be shared before the session
                        closed. A refused check-out releases it again. */}
                    <textarea
                      value={checkInNotes}
                      onChange={(e) => {
                        setCheckInNotes(e.target.value);
                        // Emptied: nothing is left to hold End training for,
                        // so a note typed later gets its own first press.
                        if (e.target.value.trim() === '') setCheckOutHold(null);
                        /* THE FAILURE BELONGS TO THE DRAFT IT WAS SENT FOR.
                           Change the draft and that attempt cannot be retried,
                           so its message goes. Only this flag is reset: what
                           the coach can read lives in the session record, and
                           no UI state may erase it. */
                        if (notesSaveState === 'failed' && e.target.value.trim() !== notesFailedDraft) {
                          setNotesSaveState('idle');
                        }
                      }}
                      disabled={isCheckingOut}
                      placeholder="Session notes for your coach..."
                      aria-label="Session notes for your coach"
                      className="textarea input--kiosk h-[89px] disabled:opacity-60"
                    />
                    {/* WHAT THE COACH CAN READ COMES FIRST, always, and a send
                        error is added under it rather than replacing it: after
                        a failed Update the coach can still read the version
                        shared before, and a screen saying only "try again"
                        hides that. 'Sending...' does replace the line, because
                        it is this tab's own momentary state and the athlete is
                        watching the button they just pressed; a failure
                        persists until something is done about it, so it may
                        not. One live region, so both lines are announced
                        together in this order. */}
                    <div role="status" className="space-y-[var(--s2)]">
                      <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                        {notesSaveState === 'saving'
                          ? 'Sending...'
                          : sharedNote
                            ? (notesStored
                                ? 'Your coach can read this.'
                                : 'Your coach can still read what you shared before. This change is not shared yet.')
                            : 'Only you can see this until you share it.'}
                      </p>
                      {/* Rendered only while the action button below is still
                          on screen (noteSendFailed requires noteAction), so
                          "try again" always names something pressable. */}
                      {noteSendFailed ? (
                        <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          That did not reach your coach -- try again.
                        </p>
                      ) : null}
                    </div>
                    {/* One action at a time, and only when there is something
                        to do. Sharing is deliberate because a coach reads the
                        result: a box that published itself would hand a coach
                        half-formed sentences. Withdrawing is deliberate for
                        the same reason in reverse -- an athlete who changes
                        their mind can take it back (owner decision, Jason
                        2026-09-25), but a stray backspace cannot. */}
                    {noteAction ? (
                      <button
                        type="button"
                        onClick={() => void (noteAction === 'withdraw' ? handleWithdrawNote() : handleShareNote())}
                        disabled={isCheckingOut || notesSaveState === 'saving'}
                        className="btn btn--kiosk disabled:opacity-50 disabled:grayscale"
                      >
                        {noteAction === 'share'
                          ? 'Share with coach'
                          : noteAction === 'update'
                            ? 'Update coach'
                            : 'Withdraw from coach'}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div className="space-y-[var(--s4)]">
                    <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">Your training has not started.</p>
                    {/* THE PRE-CHECK-IN NOTE (A-FIN-01), where the defaulted
                        readiness slider used to be the only pre-session input.
                        Optional and empty until the athlete writes in it.

                        A-FIN-08 changed what happens to it. The session is
                        always created holding the fixed no-note placeholder,
                        which no screen shows back as theirs; whatever is in
                        this box carries over into the open session's notes box
                        as a DRAFT, and is shared with a coach only when the
                        athlete chooses to share it. Nothing typed here is
                        lost at check-in, and nothing typed here is sent by
                        checking in. */}
                    <div className="field">
                      <label className="t-label block mb-[var(--s2)]" htmlFor="pre-check-in-note">
                        Anything your coach should know before you start?
                      </label>
                      <textarea
                        id="pre-check-in-note"
                        value={checkInNotes}
                        onChange={(e) => setCheckInNotes(e.target.value)}
                        aria-describedby="pre-check-in-note-help"
                        className="textarea input--kiosk h-[89px]"
                      />
                      <p id="pre-check-in-note-help" className="mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                        Optional. You can leave it empty. Nobody sees this until you start training and press Share with coach.
                      </p>
                    </div>
                    {/* One Start training (lane AS-8, scrub ATH-24, Overwatch Q3 A
                        on #2020): My Corner's, beside End training. It is drawn
                        under the same conditions this branch is (athlete sign-in,
                        an answered session read, no session open) and calls the
                        same handleCheckIn, so the note above still carries into
                        the session. This button is removed, not moved. */}
                  </div>
                )}

                {/* TODAY'S ENDED SESSIONS' NOTES (SESSNOTE-1, 28C-F1; PR c: one
                    box per note). Shown only while the coach can read each one
                    (endedNoteSessions), also while a later session is open,
                    with the open-session box's words and one action at a time. */}
                {endedNoteSessions.map((session) => {
                  const box = endedNoteBox(session);
                  const boxId = `ended-session-note-${session.sessionId}`;
                  const startedAt = formatGymTimeOfDay(session.createdAt);
                  return (
                    <div key={session.sessionId} className="field space-y-[var(--s2)]">
                      <label className="t-label block" htmlFor={boxId}>
                        {startedAt
                          ? `Your note from the session you started at ${startedAt}`
                          : 'Your note from another session today'}
                      </label>
                      <textarea
                        id={boxId}
                        value={box.draft}
                        onChange={(e) => setEndedNoteDrafts((current) => ({ ...current, [session.sessionId]: e.target.value }))}
                        className="textarea input--kiosk h-[89px]"
                      />
                      <div role="status" className="space-y-[var(--s2)]">
                        <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          {box.save?.state === 'saving'
                            ? 'Sending...'
                            : box.trimmed === box.shared
                              ? 'Your coach can read this.'
                              : 'Your coach can still read what you shared before. This change is not shared yet.'}
                        </p>
                        {box.failed ? (
                          <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                            That did not reach your coach -- try again.
                          </p>
                        ) : null}
                      </div>
                      {box.action ? (
                        <button
                          type="button"
                          onClick={() => void publishEndedNote(session, box.action === 'withdraw' ? NO_ATHLETE_NOTE_PLACEHOLDER : box.trimmed)}
                          disabled={box.save?.state === 'saving'}
                          className="btn btn--kiosk disabled:opacity-50 disabled:grayscale"
                        >
                          {box.action === 'update' ? 'Update coach' : 'Withdraw from coach'}
                        </button>
                      ) : null}
                    </div>
                  );
                })}

                {/* Read back from the server, so "my notes were saved" is
                    something the athlete can see rather than be told. */}
                {storedSessionLoad === 'loaded' && recentSessions.length > 0 ? (
                  <div className="space-y-[var(--s3)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s4)]">
                    <p className="t-label">
                      Your Last Sessions
                    </p>
                    <ul className="space-y-[var(--s3)]">
                      {recentSessions.map((session) => (
                        <li key={session.sessionId} className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          <span className="t-data">{formatCalendarDay(session.date)}</span>
                          {' - '}
                          {/* The system's words -- the no-note placeholder,
                              or the old readiness marker on an older row --
                              read as no note, never as a sentence the
                              athlete wrote. */}
                          {isSystemCheckInNote(session.notes)
                            ? 'No notes on this one.'
                            : session.notes}
                          {backendAthleteId ? (
                            <>
                              <button
                                type="button"
                                className="btn btn--ghost btn--tap mt-[var(--s2)] block"
                                aria-expanded={openPastSession === session.sessionId}
                                aria-controls={`past-session-${session.sessionId}`}
                                onClick={() => setOpenPastSession(openPastSession === session.sessionId ? null : session.sessionId)}
                              >
                                {openPastSession === session.sessionId ? 'Hide details' : 'Details'}
                                <span className="sr-only">{` for ${formatCalendarDay(session.date)}`}</span>
                              </button>
                              {openPastSession === session.sessionId ? (
                                <div id={`past-session-${session.sessionId}`} className="mt-[var(--s2)] text-[color:var(--bone-100)]">
                                  <SessionDetail key={session.sessionId} sessionId={session.sessionId} athleteId={backendAthleteId} reader="athlete" />
                                </div>
                              ) : null}
                            </>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    {backendAthleteId ? (
                      <AthleteCoachReviews
                        athleteId={backendAthleteId}
                        sessions={completedSessions.map((session) => ({ sessionId: session.sessionId, label: formatCalendarDay(session.date) }))}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {/* End training at the top of the Floor, in both of its states, under
              the rail's "Training started" (lane U3 B4, Overwatch Q3 A); once
              ended, the after-sparring check in its place. The same elements
              My Corner draws; see endTraining and afterSparring. */}
          {activeTab === 'athlete-floor' && endTraining ? (
            <div className={`${PANEL_RAISED} panel-settle`} data-section="end-training">
              {endTraining}
            </div>
          ) : null}
          {activeTab === 'athlete-floor' && afterSparring ? (
            <div data-kept="" className={`${PANEL_RAISED} panel-settle empty:hidden`} data-section="after-sparring">
              {afterSparring}
            </div>
          ) : null}
          {activeTab === 'athlete-floor' && afterTrainingCards ? (
            <div className={`${PANEL_RAISED} panel-settle`} data-section="after-training">
              {afterTrainingCards}
            </div>
          ) : null}

          {/* ATHLETE FLOOR -- gated on today's check-in, and only this. */}
          {activeTab === 'athlete-floor' && floorLockedPendingCheckIn && (
            <div className="space-y-6 panel-settle">
              <div data-kept="" className={`${PANEL_RAISED} space-y-[var(--s4)]`}>
                <h3 className="t-label">How I feel today, first</h3>
                <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                  Your work for today opens once you have said how you feel. It takes a few
                  seconds, and every question is optional.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('bio-checkin')}
                  className="btn btn--kiosk"
                >
                  Go to How I feel today
                </button>
                <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
                  Everything else stays open — goals, drills, messages, and telling a
                  coach about pain.
                </p>
              </div>
            </div>
          )}

          {activeTab === 'athlete-floor' && !floorLockedPendingCheckIn && (
            <div className="space-y-6 panel-settle">
              <HelpPanel
                title="Athlete Floor"
                description="The work your coach assigned you that is still open. Open a drill to read how it is done, and log it once you have done it."
                usage={[
                  'See every piece of open work your coach assigned',
                  'Open a drill to read how it is done -- reading it records nothing',
                  'Log completion when you have done the work',
                  'Check the due date your coach set'
                ]}
                mistakes={[
                  'Finishing work and not logging it, so your coach cannot see it',
                  'Missing a due date by not checking the floor'
                ]}
              />

              {assignedWorkLoading && (
                <div className={`${PANEL} text-center`}>
                  <span className="working">Loading your coach&apos;s work...</span>
                </div>
              )}

              {/* A failed read is never drawn as an empty floor: "nobody has
                  assigned you anything" is a claim about a coach, and a
                  network failure is not evidence for it. */}
              {assignedWorkError && !assignedWorkLoading && (
                <div className="alert alert--warning" role="alert">
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-title">Could not load your coach&apos;s work</p>
                    <p className="alert-msg">{assignedWorkError}</p>
                    <div className="alert-action">
                      <button
                        onClick={() => rereadAssignedWork()}
                        className="btn btn--ghost min-h-[var(--tap)]"
                        aria-label="Try loading your coach's work again"
                      >
                        Try again
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* One card per piece of open work. Work that is a step of no
                  workout is drawn where the API listed it; an issued workout
                  is drawn whole at the place of its first open step
                  (sectionAssignedWork). Every figure is the coach's, drawn
                  only when they set it -- an absent dose is left absent, never
                  filled with a default that would read as an instruction.

                  The two actions are LINKS to the Progression page's own
                  controls, not copies of them (see the deep-link there): one
                  drill opener, one log form, one place a completion is
                  written. Open drill writes nothing; Log completion opens the
                  form, and only its Save writes. */}
              {!assignedWorkLoading && !assignedWorkError && openCoachWork.length > 0 && backendAthleteId && (
                <FloorWorkList key={backendAthleteId} athleteId={backendAthleteId} work={openCoachWork} workouts={coachWorkouts} closed={coachClosedCards} />
              )}

              {/* AN EMPTY FLOOR IS THE HERO, not a footnote. On the day an
                  athlete opens this tab to nothing, this IS the screen. It
                  says the true thing -- no coach has assigned open work -- and
                  offers nothing to press that would pretend otherwise. It used
                  to promise that checking in would build the day's work, and
                  checking in no longer builds anything. */}
              {!assignedWorkLoading && !assignedWorkError && openCoachWork.length === 0 && (
                <div className={`${PANEL} px-[var(--s5)] py-[var(--s7)] text-center`}>
                  <span
                    aria-hidden="true"
                    className="mx-auto grid h-[var(--s7)] w-[var(--s7)] place-items-center rounded-full border-2 border-[color:var(--brass-600)] text-[color:var(--brass-300)]"
                    style={{ fontSize: 'var(--t-lg)' }}
                  >
                    ☑
                  </span>
                  <h3 className="t-command mt-[var(--s5)]" style={{ fontSize: 'var(--t-xl)' }}>
                    No open work from your coach.
                  </h3>
                  <p className="mt-[var(--s3)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                    When a coach assigns you a drill, it shows up here.
                  </p>
                </div>
              )}

              {/* The richer record -- finished work, completion history, what
                  each drill was assigned for -- stays on the Progression page. */}
              <Link href="/athlete/progression-intelligence" className="btn btn--kiosk btn--ghost">
                Open your progression
              </Link>
            </div>
          )}

          {/* SMART GOALS */}
          {activeTab === 'smart-goals' && (
            <div className="space-y-6 panel-settle">
              <div className="flex justify-between items-start">
                <HelpPanel
                  title="SMART Goals"
                  description="Create and track measurable goals using SMART framework. Monitor progress and connect workouts/tasks."
                  usage={[
                    'Create specific, measurable goals',
                    'Set realistic target dates',
                    'Track progress regularly',
                    'Link workouts and tasks to goals'
                  ]}
                  mistakes={[
                    'Vague goals without specific metrics',
                    'Unrealistic timeframes',
                    'Not reviewing progress weekly'
                  ]}
                />
              </div>

              {/* YOUR OWN WORDS FIRST, THE SMART FORM SECOND.
                  The form below asks for a category from a picklist of boxing
                  metrics, a deadline, and a success metric -- four required
                  fields before somebody is allowed to want something. "Show up
                  on the days I don't want to" cannot be typed into it. This
                  board asks for a sentence, and it extends the same pilot.goals
                  table rather than replacing it, so the measurable conditioning
                  target a coach wants still has its form. */}
              {!goalSignInChanged && (
                <PersonalGoalBoard athleteId={backendAthleteId} onChanged={() => void loadGoals()} />
              )}

              <button
                onClick={() => setShowGoalForm(!showGoalForm)}
                className="btn min-h-[var(--tap)]"
              >
                + New SMART Goal
              </button>

              {showGoalForm && (
                <div data-kept="" className={`${PANEL_RAISED} space-y-[var(--s4)]`}>
                  <h3 className="t-label">Create SMART Goal</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-[var(--s4)]">
                    <input
                      type="text"
                      value={newGoalTitle}
                      onChange={(e) => setNewGoalTitle(e.target.value)}
                      placeholder="Goal title"
                      aria-label="Goal title"
                      className="input input--kiosk"
                    />
                    <select
                      value={newGoalCategory}
                      onChange={(e) => setNewGoalCategory(e.target.value as SMARTCategory)}
                      aria-label="Goal category"
                      className="select input--kiosk"
                    >
                      {SMART_GOAL_CATEGORIES.map(cat => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>
                    <input
                      type="date"
                      value={newGoalTargetDate}
                      onChange={(e) => setNewGoalTargetDate(e.target.value)}
                      aria-label="Goal target date"
                      className="input input--kiosk"
                    />
                    <input
                      type="text"
                      value={newGoalSuccessMetric}
                      onChange={(e) => setNewGoalSuccessMetric(e.target.value)}
                      placeholder="Success metric"
                      aria-label="Success metric"
                      className="input input--kiosk"
                    />
                  </div>
                  {/* Kept from when these two categories were withheld, and now
                      shown only when one is chosen. The categories are real
                      choices since 2026-08-28; the guidance beside them is not
                      deleted, because the owner principle recorded 2026-08-03
                      is that the stop carries the lesson -- and the lesson
                      (a weight goal is built with a coach and a guardian, not
                      set alone) outlived the stop. Unconditional, it would be
                      noise on a jab goal; absent, a minor would file a weight
                      goal with no route to the people who should be in it. */}
                  {WEIGHT_GOAL_CATEGORIES.includes(newGoalCategory) && (
                    <p className="t-muted">
                      Making weight is a plan you build with your coach — bring this to them and
                      they will set it up{isAdultAthlete ? '.' : ' with your guardian.'}
                    </p>
                  )}
                  <div className="flex gap-[var(--s3)]">
                    <button
                      onClick={handleCreateGoal}
                      disabled={isCreatingGoal}
                      className="btn btn--kiosk flex-1 disabled:opacity-50 disabled:grayscale"
                    >
                      {isCreatingGoal ? 'Creating...' : 'Create Goal'}
                    </button>
                    <button
                      onClick={() => {
                        goalCancelsRef.current += 1;
                        // A retry line must not stand beside a closed form.
                        setGoalSyncMessage('');
                        // An unanswered send is given up on: forget it and empty
                        // the form, so only a goal typed again is sent again.
                        if (unconfirmedGoalRef.current) {
                          unconfirmedGoalRef.current = null;
                          setNewGoalTitle('');
                          setNewGoalTargetDate('');
                          setNewGoalSuccessMetric('');
                        }
                        setShowGoalForm(false);
                      }}
                      className="btn btn--kiosk btn--ghost flex-1"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {goalsLoading && (
                <div className={`${PANEL} text-center`}>
                  <span className="working">Loading your goals...</span>
                </div>
              )}

              {goalsError && !goalsLoading && (
                <div className="alert alert--warning" role="alert">
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-title">Could not load your goals</p>
                    <p className="alert-msg">{goalsError}</p>
                    {!goalSignInChanged && (
                      <div className="alert-action">
                        <button
                          onClick={() => {
                            setGoalsError(null);
                            if (athleteIdentityState === 'unavailable') {
                              // The sign-in read failed, so a goals read has no
                              // athlete to ask about: read who this is again.
                              // loadGoals runs once that answers.
                              setGoalsLoading(true);
                              setAthleteIdentityState('loading');
                              void loadIdentity();
                              return;
                            }
                            void loadGoals();
                          }}
                          className="btn btn--ghost min-h-[var(--tap)]"
                          aria-label="Try loading your goals again"
                        >
                          Try again
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Nor while a save is out: the goal may be stored already. */}
              {!goalsLoading && !isCreatingGoal && smartGoals.length === 0 && ownWordsCount === 0 && !goalsError && (
                <div className={`${PANEL} text-center`}>
                  <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">Nothing on the board yet. Put up one goal and we&apos;ll track it.</p>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-[var(--s4)]">
                {smartGoals.map(goal => {
                  const statusBadge = getGoalStatusBadge(goal.status);
                  return (
                    <div key={goal.id} className={`${PANEL_RAISED} space-y-[var(--s4)]`}>
                      <div className="flex justify-between items-start gap-[var(--s3)]">
                        <div>
                          {/* Goals created before 2026-08-03 carry no category,
                              because there was no column to carry it in. Saying so
                              is honest; the 'Boxing' this used to print was not. */}
                          <span className="t-label mb-[var(--s3)] inline-block rounded-[var(--r-sm)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s2)]">{goal.category ?? 'No category'}</span>
                          <h4 className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{goal.title}</h4>
                        </div>
                        <span className={statusBadge.className}><i>{statusBadge.glyph}</i>{goal.status}</span>
                      </div>
                      <div className="space-y-[var(--s2)]">
                        <div className="flex justify-between">
                          <span className="t-label">Progress</span>
                          <span className="t-data" style={{ fontSize: 'var(--t-md)' }} data-testid={`goal-progress-value-${goal.id}`}>
                            {goal.progressPercent === null ? 'Not reported yet' : `${goal.progressPercent}%`}
                          </span>
                        </div>
                        {/* No track at all when nothing has been reported. An empty
                            bar and a 0% bar look identical, and one of them is a
                            statement about how the athlete is doing. Progress is
                            chrome — a brass fill, never a status hue. */}
                        {goal.progressPercent !== null && (
                          <div className="h-[8px] w-full rounded-[var(--r-pill)] bg-[rgba(0,0,0,.4)]" data-testid={`goal-progress-bar-${goal.id}`}>
                            <div className="h-full rounded-[var(--r-pill)] bg-[var(--brass-500)]" style={{width: `${goal.progressPercent}%`}}></div>
                          </div>
                        )}
                        <label className="flex items-center gap-[var(--s2)] t-label">
                          <span>Report progress</span>
                          <select
                            value={goal.progressPercent === null ? '' : String(goal.progressPercent)}
                            // Every goal's control waits while any save runs, so a change is never
                            // dropped by the early return in handleUpdateGoalProgress (ATHWORK-1).
                            disabled={savingGoalProgressId !== null}
                            onChange={(e) => void handleUpdateGoalProgress(
                              goal.id,
                              e.target.value === '' ? null : Number(e.target.value),
                            )}
                            aria-label={`Report progress for ${goal.title}`}
                            className="select input--kiosk"
                          >
                            <option value="">Not reported yet</option>
                            {[0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((step) => (
                              <option key={step} value={step}>{step}%</option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">Target: {formatCalendarDay(goal.targetDate)}</p>
                      <p className="t-muted">{goal.successMetric}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ATTEMPTS - BASE-05: the athlete's own log over the training-attempts ledger. */}
          {activeTab === 'attempt-log' && (
            <div className={`${PANEL} space-y-[var(--s4)] panel-settle`}>
              <AthleteAttemptLog athleteId={backendAthleteId} />
            </div>
          )}

          {/* TRACKS - the athlete's own assigned tracks (OD-2026-10-07-010 ruling 3). */}
          {activeTab === 'tracks' && (
            <div className={`${PANEL} space-y-[var(--s4)] panel-settle`}>
              <AthleteTracksPanel />
            </div>
          )}

          {/* ASSESSMENTS - an adult's own results, read only (20D-F1 A). The tab
              is drawn only when the route answered for an adult, so this
              branch is the one an adult reaches; the placeholder below is
              unchanged for everyone else (OD-2026-10-13-019). */}
          {activeTab === 'assessments' && assessmentsRead.state === 'readable' && (
            <div className={`${PANEL} space-y-[var(--s4)] panel-settle`}>
              <AthleteAssessmentResults data={assessmentsRead.data} refreshFailed={assessmentsRead.refreshFailed} />
            </div>
          )}

          {/* ASSESSMENTS - Placeholder */}
          {activeTab === 'assessments' && assessmentsRead.state !== 'readable' && (
            <div className={`${PANEL} space-y-[var(--s4)] panel-settle`}>
              <h3 className="t-label">Assessments</h3>
              <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">Complete personality tests, surveys, and skill assessments.</p>
              {/* Not-built-yet is a statement of fact, not a refusal or a safety
                  state — the label voice, never the safety gate's red (Law 2). */}
              <p className="t-label">
                NOT BUILT YET -- there is nothing behind this tab, so nothing here can start or score anything.
              </p>
              {/* The card here advertised an "MBTI Personality Test" that would
                  "Discover your personality type and learning style." Both
                  halves promise something this platform will not do: MBTI sorts
                  a person into a fixed type, and learning styles are a contested
                  construct with no instrument here to measure them. Advertised
                  to a child, on their own screen, it says the gym is going to
                  decide what kind of person they are.

                  Nothing was ever built behind it, so this is copy removal
                  rather than a feature removal -- but the copy had to go BEFORE
                  the tab could ever be re-enabled, because whoever turns it on
                  would have built what the card promised. What replaces it
                  names the one thing an assessment tab could honestly hold. */}
              <div className="space-y-[var(--s4)]">
                <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                  <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">Skill checks</p>
                  <p className="mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                    If this is ever built, it records what you did on a given day — not what kind of person you are.
                  </p>
                  <button
                    type="button"
                    disabled
                    className="btn btn--ghost mt-[var(--s4)] min-h-[var(--tap)] cursor-not-allowed opacity-50"
                  >
                    Start Assessment
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* The check-in panel is in My Corner on this tab (ARRIVAL-1 PR b),
              not drawn here a second time. */}
          {activeTab === 'bio-checkin' && !tabletArrival && <MyInjuries />}
          {/* The next-day sparring symptom check: renders nothing unless the
              athlete sparred on the previous gym day. */}
          {activeTab === 'bio-checkin' && <SparringSymptomCheck context="next_day" />}
          {/* The athlete's private cycle card (OD-2026-10-17-023 item 4): only
              the athlete's own route feeds it, and nothing else shows it. */}
          {activeTab === 'bio-checkin' && !tabletArrival && (
            <div data-kept="" className={PANEL}>
              <AthleteCyclePanel />
            </div>
          )}
          {/* The adult athlete's own photo and video consent (OD-2026-10-08-015):
              only the athlete's own route feeds it. */}
          {activeTab === 'my-dashboard' && (
            <div data-kept="" className={PANEL}>
              <AthleteMediaConsentPanel />
            </div>
          )}


          {/* DRILL LIBRARY */}
          {activeTab === 'drill-library' && (
            <div className="space-y-6 panel-settle">
              <HelpPanel
                title="Reference Library"
                /* THE COPY MAY ONLY NAME WHAT THIS SCREEN ACTUALLY RENDERS.
                   Before W-D4 the cards showed no stop rules and this copy was
                   narrowed to say so. Opening a drill now renders its stop
                   rules and scaling (OD-2026-09-19-001), so the copy names them
                   -- and names them as one click away, because that is where
                   they are. */
                description="Reference material for the drills your gym has adopted. Open a drill to see what it is for, what it needs, how it runs, how to make it easier or harder, and when to stop."
                usage={[
                  'Open a drill before or after you train it',
                  'Check the contact level, whether a coach has to be there, and the stop rules',
                  'Bring a question to your coach about anything here'
                ]}
                mistakes={[
                  'Skipping the coaching cues',
                  'Treating a drill you read here as work your coach has given you'
                ]}
              />

              <div className={PANEL}>
                <p className="t-label">Reference · Learning</p>
                <p className="mt-[var(--s2)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                  This is reading material, not training your coach has given you. Opening a drill here does not assign
                  it to you, does not log it, and does not count toward anything. Your assigned work lives on the
                  progression page.
                </p>
              </div>

              {drillsLoading && (
                <span className="working">Loading the reference library...</span>
              )}

              {!drillsLoading && drillsError && (
                <div className="alert alert--warning" role="alert">
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-title">Could not load the reference library</p>
                    <p className="alert-msg">{drillsError}</p>
                    <p className="alert-msg mt-[var(--s2)]">The gym&apos;s reference material is still there. This screen just could not reach them.</p>
                    <div className="alert-action">
                      <button
                        type="button"
                        onClick={() => {
                          setDrillsError(null);
                          setDrillsLoading(true);
                          setDrillsReadAttempt((n) => n + 1);
                        }}
                        className="btn btn--ghost min-h-[var(--tap)]"
                      >
                        Try again
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* An empty list here means something specific and narrow: the gym
                  has not adopted any reference drills yet. It does NOT mean the
                  reference corpus is empty -- the whole corpus exists, and a
                  coach chooses which of it this gym teaches. Saying "your
                  coaches have not added any drills yet" would describe the
                  operational library this panel no longer reads. */}
              {!drillsLoading && !drillsError && drills.length === 0 && (
                <div className={`${PANEL} text-center`}>
                  <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                    Your coaches have not added any reference drills to this gym&apos;s library yet.
                  </p>
                </div>
              )}

              {/* LEVEL 2: one opened drill, in full. The list is replaced rather
                  than stacked under it, and "Back to drills" returns to it. */}
              {openDrillId && (
                <div className="space-y-[var(--s4)]">
                  <button type="button" className="btn btn--ghost" onClick={closeReferenceDrill}>
                    Back to drills
                  </button>
                  {openDrillLoading && <span className="working">Loading the drill...</span>}
                  {!openDrillLoading && openDrillError && (
                    <div className={PANEL}>
                      <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{openDrillError}</p>
                      {openDrillError !== DRILL_WITHDRAWN && (
                        <p className="mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          This is a failure to load the drill, not a sign it was removed. Go back and try again.
                        </p>
                      )}
                    </div>
                  )}
                  {!openDrillLoading && openDrill && <DrillDetail view={openDrill} audience="athlete" focusOnMount />}
                </div>
              )}

              {/* LEVEL 1: concise cards. Name, what it is for, and the two safety
                  facts an athlete should see before opening anything. */}
              <div className={cx('grid grid-cols-1 md:grid-cols-2 gap-[var(--s4)]', openDrillId && 'hidden')}>
                {drills.map(drill => (
                  <div key={drill.id} className={`${PANEL_RAISED} space-y-[var(--s3)]`}>
                    <div className="flex justify-between items-start gap-[var(--s3)]">
                      <h4 className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{drill.name}</h4>
                      {drill.requiresCoachAuthorization && (
                        <span data-kept="" className="t-data">Coach authorization required</span>
                      )}
                    </div>
                    <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">{drill.purpose}</p>
                    <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                      <span className="font-semibold text-[color:var(--bone-200)]">Contact:</span> {humanizeContactLevel(drill.contactLevel)}
                    </p>
                    <button
                      type="button"
                      id={learnOpenButtonId(drill.id)}
                      className="btn btn--ghost"
                      aria-label={`Open drill: ${drill.name}`}
                      onClick={() => openReferenceDrill(drill.id)}
                    >
                      Open drill
                    </button>
                    {/* NO COMPLETION CONTROL HERE, AND THAT IS THE DESIGN.
                        "Mark Complete" stood here once and set a React flag.
                        There is no row anywhere for "this athlete practised this
                        library drill": pilot.assignment_completions is keyed on
                        an assignment_id, which only a coach's assignment
                        creates, and no table is keyed on (athlete, drill_id).
                        So the button recorded a completion that reloading
                        erased. It was removed rather than wired, and W-D2 keeps
                        it removed for a second and stronger reason: this panel
                        is Reference, and the owner rule holds that reading
                        reference material creates no assignment, completion or
                        progression state. The completions that ARE stored are
                        logged against ASSIGNED drills on the progression page. */}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* RABBIT HOLES / LEARNING */}
          {activeTab === 'rabbit-holes' && (
            <div className="space-y-6 panel-settle">
              <HelpPanel
                title="Rabbit Holes - Deep Learning"
                description="Deep-dive lessons your coaches wrote, each one a concept to understand and something to go and do with it."
                usage={[
                  'Read concept breakdowns carefully',
                  'Complete homework to internalize learning',
                  'Apply learnings to your training',
                  'Ask a coach for clarification'
                ]}
                mistakes={[
                  'Reading but not doing homework',
                  'Not applying concepts to actual training'
                ]}
              />

              {/* The honesty line the whole tab depends on. A rabbit hole is a
                  person's coaching, so it makes no evidence claim and carries
                  no SHADOW evidence tier. */}
              <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                Everything here is this gym&apos;s own coaching, written by a coach and published under their name. It
                is not research and it is not SHADOW evidence.
              </p>

              <AthleteRabbitHoleLibrary />
            </div>
          )}

          {/* ASK SHADOW.
              Named for what it does. The copy said SHADOW answers and no
              coach is notified -- false whenever a safety alert is filed, so
              it now says when a coach or the gym office can be alerted
              (askShadowWords.ts, HF2). The surface around the copy had said
              something else too: it was
              titled "Message Coach", its form said "Send Message to Coach",
              and it opened with a coach picker. Structure outranks body text,
              so an athlete reasonably read all that as "a coach will see this".
              The naming now matches the behaviour, and the picker is gone. */}
          {activeTab === 'message-coach' && (
            <div className="space-y-6 panel-settle">
              <HelpPanel
                title="Ask SHADOW"
                description={ASK_SHADOW_HELP_LINE}
                usage={[
                  'Be clear and specific in questions',
                  'Everything you send here is kept',
                  'Open SHADOW Chat to read the response',
                  'Speak to a coach in person for anything urgent'
                ]}
                mistakes={[
                  'Vague questions without context',
                  'Assuming a coach has read what you sent here'
                ]}
              />

              {/* No parent notification exists anywhere in the messaging path --
                  no recipient, address, or delivery step is stored or sent --
                  so this surface cannot claim parent CC is in force. A missing
                  safeguard is a caution, not a Layer 11 lock, so it takes the
                  warning rung with its glyph (Laws 2 + 3). Its "Not Built Yet"
                  title stood over a form that works (it posts to
                  /api/pilot/athlete/chat), so the title is gone and the
                  SafeSport sentence stays word for word (lane AS-8, ATH-05;
                  Overwatch Q10 A on #2020). */}
              <div className="alert alert--warning">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-msg"><strong>SafeSport:</strong> {ASK_SHADOW_SAFESPORT_LINE}</p>
                </div>
              </div>

              <div className={`${PANEL_RAISED} space-y-[var(--s4)]`}>
                <h3 className="t-label">Ask SHADOW</h3>
                {/* The coach picker that stood here offered two hardcoded names
                    ("Coach Jason (Head Coach)", "Coach Danielle (Fitness
                    Director)") -- invented data on an athlete surface, and a
                    control that changed nothing, since every message goes to
                    the same place regardless of who was chosen. It is removed
                    rather than wired to the real roster: no athlete-scoped
                    coach roster endpoint exists yet, and a picker only earns
                    its place once choosing actually does something. */}
                <form onSubmit={handleSendCoachMessage} className="space-y-[var(--s4)]">
                  <div className="field">
                    <label className="t-label" htmlFor="message-coach-body">Your Question</label>
                    <textarea
                      id="message-coach-body"
                      value={coachMessageBody}
                      onChange={(event) => setCoachMessageBody(event.target.value)}
                      placeholder="Type your question..."
                      className="textarea input--kiosk h-24 resize-none"
                    />
                  </div>
                  {coachMessageStatus ? <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]" role="status">{coachMessageStatus}</p> : null}
                  <button
                    type="submit"
                    disabled={isSendingCoachMessage}
                    className="btn btn--kiosk disabled:opacity-50 disabled:grayscale"
                  >
                    {isSendingCoachMessage ? 'Sending...' : 'Ask SHADOW'}
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* SCHEDULE SESSION */}
          {activeTab === 'schedule-session' && (
            <div className="space-y-6 panel-settle">
              <div className="flex flex-wrap gap-[var(--s3)]">
                <Link href="/schedule" className="btn min-h-[var(--tap)]">
                  Open Schedule
                </Link>
              </div>
              {/* The athlete's classes and bookings, read in place (WO-N5-01).
                  Booking stays in the unified scheduler above (N5-01-Q1 A). */}
              <AthleteScheduleView />
              {/* This tab was a "NOT BUILT YET" wrapper around a link to a
                  scheduler that IS built. It now also lists the athlete's
                  classes and bookings in place (AthleteScheduleView, below),
                  read from the same route; the scheduler still owns booking
                  and eligibility, and nothing here duplicates them. */}
              <HelpPanel
                title="Schedule Session"
                description="Your classes and bookings are listed here. Sign-ups happen in the unified scheduler."
                usage={[
                  'Open the unified scheduler to sign up for a class'
                ]}
                /* "Readiness RED may limit contact work" and "Booking contact
                   work with RED readiness" stood in these two lists until
                   A-FIN-01. The RED on this screen was the band of the
                   check-in slider -- a self-report that started at 8 and
                   decided nothing -- and the scheduler reads no readiness at
                   all, so the copy claimed a restriction nothing applies, on
                   an answer the athlete may never have given. Nothing
                   readiness-based replaces them: the scheduler owns booking
                   and eligibility.

                   "Check your academic status first" and "Booking while on
                   academic hold" went for the same reason: no academic status
                   or academic hold exists anywhere on the platform, and the
                   rule that DOES refuse a sign-up was never mentioned. That
                   rule is an active training hold that pauses all training
                   (schedulerDb.registerForClassTransactionally); holds lift
                   when a coach or admin lifts them or when they expire, and
                   the refusal on /schedule prints the hold's own explanation
                   and lift condition. */
                mistakes={[
                  'Signing up while your training is paused — sign-up is refused until the hold is lifted or ends, and the message shows why and how to get it lifted'
                ]}
              />
            </div>
          )}

          {/* SHADOW AI */}
          {activeTab === 'shadow' && (
            <div className="space-y-6 panel-settle">
              <RoleSpecificShadow
                role="athlete"
                description="Ask SHADOW about your next workout, goals, or progress. Open the real SHADOW chat to get a response -- this workspace does not answer questions inline."
                chatContext="Athlete Workspace"
              />

              {/* This panel used to render a hardcoded three-message exchange --
                  including a fabricated athlete utterance -- above a text input
                  whose Send button had no handler at all, under a description
                  claiming "nothing here is a canned example". Nothing shown to an
                  athlete may be a static transcript that could be mistaken for
                  their own conversation, and a control that cannot send must not
                  look like one. Route to the real chat instead; see the same
                  correction in RoleSummaryPanels.tsx. */}
              <div className={`${PANEL_RAISED} space-y-[var(--s4)]`}>
                <div>
                  <p className="t-label">SHADOW Chat</p>
                  <p className="mt-[var(--s2)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
                    You cannot chat with SHADOW from this screen yet. Open the full SHADOW chat to ask a
                    question and get a real answer.
                  </p>
                </div>

                <ShadowChatButton context="Athlete Workspace" />

                <div className="space-y-[var(--s3)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s4)]">
                  <p className="t-label">Things you can ask SHADOW:</p>
                  <ul className="list-disc space-y-[var(--s2)] pl-[var(--s5)]">
                    {suggestedQuestions.map((q) => (
                      <li key={q} className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">{q}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* A scope note, not a caution state — plain leather, no rung. */}
              <div data-kept="" className={PANEL}>
                <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-200)]"><strong>Note:</strong> SHADOW cannot answer questions about other athletes, board operations, financial data, or provide medical/legal advice.</p>
              </div>

              <div data-kept="" className={PANEL}>
                <h3 className="t-label">What SHADOW Has Noticed</h3>
                {shadowObservationError ? (
                  <div className="alert alert--warning" role="alert">
                    <span className="alert-icon" aria-hidden="true">▲</span>
                    <div className="alert-body">
                      <p className="alert-title">Could not load SHADOW&apos;s notes</p>
                      <p className="alert-msg">{shadowObservationError}</p>
                      <div className="alert-action">
                        <button
                          onClick={() => {
                            setShadowObservationError('');
                            void loadShadowObservations();
                          }}
                          className="btn btn--ghost min-h-[var(--tap)]"
                          aria-label="Try loading SHADOW's notes again"
                        >
                          Try again
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
                {/* Bare event names (SHADOW_AUDIT_LOGIN_ACCOUNT) are the system's
                    own log, not something SHADOW noticed: they are left off, and
                    the state is said in words (F-005). */}
                {!shadowObservationError && observationsForAthlete(shadowObservations).length === 0 ? (
                  <p className="t-muted mt-[var(--s3)]">SHADOW has not noticed anything yet. Keep training and saying how you feel.</p>
                ) : null}
                <div className="mt-[var(--s3)] space-y-[var(--s3)]">
                  {observationsForAthlete(shadowObservations).slice(0, 6).map((item) => (
                    <div key={item.id} className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                      <p className="font-semibold text-[color:var(--bone-100)]">{item.label}</p>
                      <p>{reviewStateLine(item.review_state)}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* THE ANTI-EGG IS GONE. This box was headed "Daily Reminder" and held
            a permanent, unattributed line -- "Show up. Do the hard rounds. Own
            the details. Progress is earned through consistent grit and
            disciplined effort." -- on the screen every single time an athlete
            opened it. That is precisely the wallpaper gymSayings.ts exists to
            forbid: nobody at this gym said it, nobody's name is under it, and
            it is a flatter rewrite of the owner's own line #4, "SHOW UP. DO
            THE WORK. GO HOME BETTER.", which is attributed and which appears
            at a moment instead of forever. The gym's voice on this page is the
            chalkboard a few hundred pixels up, where a person writes a line by
            hand and rubs it out when they feel like it.

            What is left is the one true thing the box carried: the last word
            from the backend about what just saved. It appears when there is
            one and the box is not there when there is not -- an empty panel
            reserved for a message is still furniture. Read at --t-md rather
            than the --t-xs it used to sit at, because an athlete reads this
            standing up on the floor (Law 5). */}
        {shownSyncMessage ? (
          <div className={PANEL}>
            <p className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-200)]" role="status">
              {tabletArrival && shownSyncMessage === CHECKED_IN_FLOOR_OPEN ? CHECKED_IN_ARRIVAL : shownSyncMessage}
            </p>
          </div>
        ) : null}

        {!tabletArrival && (<>
        {/* ROLE SUMMARY PANEL. Next Session comes from the scheduler read the
            Schedule tab makes (UXB-17): a booked class, "Nothing booked." on an
            answered empty read, "Unavailable" on a failed one. */}
        <AthleteSummaryPanel
          wellnessToday={wellnessTodayRead}
          openCoachWork={openCoachWorkRead}
          goalsActive={goalsRead}
          upcomingSession={nextSessionLine}
        />

        {/* The training card. One stamp per session row from the ledger -- a
            record the athlete accumulates, so there is something to come back
            to. Cumulative, never a streak: see TrainingCard.tsx.

            The athlete id scopes the ceremony's record of which seals have
            already been pressed. This is a shared gym tablet: without it, the
            first athlete to open their card on one would silence the next
            athlete's first milestone. */}
        <TrainingCard
          sessions={trainingSessions}
          athleteId={backendAthleteId ?? undefined}
          unavailable={trainingCardUnavailable}
          summary={trainingSummary}
        />

        {/* Everything the card cannot count. The card measures attendance, and
            attendance is one of four programmes this gym runs -- a fitness-only
            member and a kid here for the mentorship both had a progression
            system that was measuring somebody else's sport. This panel carries
            what a coach said, the conditioning / craft / community path, and
            who mentors whom. Complete for every programme: what somebody's
            programme does not include is absent, never greyed out. */}
        <AthleteAchievements athleteId={backendAthleteId} />
        <IndependentSkills key={backendAthleteId ?? ''} athleteId={backendAthleteId} />

        {/* Two things that leave the screen. A route nobody can reach is a dead
            feature, and neither of these has a home anywhere else. */}
        <div className={PANEL}>
          <p className="t-eyebrow">Off the screen</p>
          <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
            <Link href="/print" className="btn btn--ghost min-h-[var(--tap)]">
              Print your card
            </Link>
            <Link href="/names" className="btn btn--ghost min-h-[var(--tap)]">
              The Wall of Names
            </Link>
          </div>
        </div>
        </>)}

        {/* PAIN MODAL */}
        {showPainModal && selectedPainLocation && aboveTheHeader(
          <div className="fixed inset-0 bg-[var(--hide-950)]/80 backdrop-blur-sm flex items-start justify-center overflow-y-auto z-[60] p-[var(--s4)] text-[color:var(--bone-200)] font-sans">
            <div data-kept="" className="mat-leather--raised w-full max-w-md space-y-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]">
              <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>Soreness Details: {selectedPainLocation}</h3>
              <div className="space-y-[var(--s4)]">
                <div className="field">
                  <label className="t-label" htmlFor="pain-type-select">Pain Type</label>
                  {/* A-FIN-07. The empty option is the point: the select used
                      to open on 'Dull' because a bare <select> shows its first
                      option, which makes the most common answer the one the
                      app supplies. The prompt below never serialises as a
                      PainType -- it maps back to null. */}
                  <select
                    id="pain-type-select"
                    value={currentPainType ?? ''}
                    onChange={(e) => setCurrentPainType(e.target.value === '' ? null : (e.target.value as PainType))}
                    className="select input--kiosk"
                  >
                    <option value="">Select a pain type...</option>
                    {(['Sharp', 'Dull', 'Burning', 'Tight', 'Pulling', 'Throbbing', 'Swollen', 'Numbness/Tingling', 'Instability', 'Other'] as PainType[]).map(t => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                {/* A-FIN-07. Ten choices rather than a range, for the reason
                    the post-session effort control gives: a range input always
                    holds a position, so it reports an answer nobody gave. This
                    one held 3 and printed "3/10" over it. No 0 option -- the
                    server's pain model is 1-10 and zero is not a pain report
                    (painReportAlert.ts). */}
                <fieldset className="space-y-[var(--s2)]">
                  <legend className="t-label mb-[var(--s2)]">Severity (1-10)</legend>
                  <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
                    Choose the number that matches what you feel.
                  </p>
                  <div className="grid grid-cols-5 gap-[var(--s2)]">
                    {PAIN_SEVERITY_VALUES.map((value) => {
                      const selected = currentPainSeverity === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-label={`Severity ${value}`}
                          aria-pressed={selected}
                          disabled={isSavingPain}
                          onClick={() => setCurrentPainSeverity(value)}
                          className={`btn btn--kiosk ${selected ? '' : 'btn--ghost'}`}
                        >
                          <span className="t-data" style={{ fontSize: 'var(--t-md)' }}>{value}</span>
                        </button>
                      );
                    })}
                  </div>
                  {currentPainSeverity === null ? (
                    <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
                      Not answered yet.
                    </p>
                  ) : null}
                </fieldset>
                {/* DR-25 (Jason 2026-11-23, DR-25 A; words approved by
                    Overwatch on #2133). Optional and empty until the athlete
                    writes in it. The help line says "the gym staff", not "your
                    coaches": a note the safety check holds for admins is not
                    shown to coaches, and the box must not promise otherwise. */}
                <div className="field">
                  <label className="t-label block mb-[var(--s2)]" htmlFor="pain-note">
                    Anything else your coach should know? (optional)
                  </label>
                  <textarea
                    id="pain-note"
                    value={currentPainNote}
                    // A NUL cannot be stored (the server refuses it); it never enters the box.
                    onChange={(event) => setCurrentPainNote(event.target.value.split('\u0000').join(''))}
                    disabled={isSavingPain}
                    aria-describedby={painNoteTooLong ? 'pain-note-help pain-note-count pain-note-too-long' : 'pain-note-help pain-note-count'}
                    className="textarea input--kiosk h-[89px]"
                  />
                  <p id="pain-note-help" className="mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                    Optional. You can leave it empty. It goes to the gym staff with your pain report.
                  </p>
                  <p id="pain-note-count" className="text-[length:var(--t-md)] text-[color:var(--bone-400)]">
                    {painNoteLength} of {PAIN_NOTE_MAX}
                  </p>
                  {painNoteTooLong ? (
                    <p id="pain-note-too-long" role="status" className="text-[length:var(--t-md)] text-[color:var(--restricted-ink)]">
                      Your note is too long. Shorten it to {PAIN_NOTE_MAX} characters or fewer to save.
                    </p>
                  ) : null}
                </div>
              </div>
              {/* A-FIN-07. The failure lives here now, inside the overlay,
                  and assertively -- role="alert" rather than the card's
                  role="status", because "no coach was told" is not a passive
                  update. Success closes the modal and reports in the card. */}
              {painSaveMessage ? (
                <p
                  className="text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-200)]"
                  role="alert"
                  data-testid="pain-modal-alert"
                >
                  {painSaveMessage}
                </p>
              ) : null}
              {painReportIncomplete ? (
                <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
                  Choose a pain type and severity before saving.
                </p>
              ) : null}
              <div className="flex gap-[var(--s3)]">
                <button
                  onClick={() => void handleSavePainReport()}
                  disabled={isSavingPain || painReportIncomplete || painNoteTooLong}
                  className="btn btn--kiosk flex-1 disabled:opacity-50 disabled:grayscale"
                >
                  {isSavingPain ? 'Saving...' : 'Save'}
                </button>
                <button
                  onClick={() => {
                    // A cancelled report is over; the next Save is a new one (#1529).
                    pendingPainReportRef.current = null;
                    setShowPainModal(false);
                  }}
                  className="btn btn--kiosk btn--ghost flex-1"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {!tabletArrival && (<>
        {/* The gym wall, at the foot of the page where ambient furniture
            belongs. See the note where it used to hang, above the daily
            reminder. */}
        <GymWallModule className="mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)]" />

        {/* The four words, at the foot of the page. See WorkAxis for why this
            is not the motto strip that was taken out of this header. */}
        <WorkAxis />
        </>)}

        {tabletMarked && <TabletDoneBar />}
      </div>
    </div>
  );
}

