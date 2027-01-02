'use client';

import Link from 'next/link';
import { PASSBOOK_PAGE } from './athleteRecordPages';
import { handOffArrivalAthlete, isPlainClick } from './decisionLoopArrival';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AnnouncementBanner from './AnnouncementBanner';
import ArmedButton from './ArmedButton';
import { buildStepsBoard, type StepsTarget } from '@/src/lib/coachBoardSteps';
import { BOARD_WORDS, boardDayView, buildBoardDay, buildClassBoard, classesToday, nextBoardMoment, type ClassBoardView } from '@/src/lib/coachBoardClasses';
import { boardSaying } from './class-board/saying';
import type { LibraryQuote } from './gymSayings';
import CoachFloorFocus, { type CoachFloorFocusProps, type FocusFeed, type FocusItem, type RegisterMark, type RegisterRead, type ShownClass } from './CoachFloorFocus';
import CoachHomeBoard, { needsWords } from './CoachHomeBoard';
import CoachHomeRoom from './CoachHomeRoom';
import CoachNeedsYouStrip, { type NeedsYouCount } from './CoachNeedsYouStrip';
import OnTheFloorStaffLine from './OnTheFloorStaffLine';
import PainReportsPanel, {
  PAIN_PROVENANCE,
  painDetailAbsent,
  painObservedLabel,
  painReportTime,
  painSeverityTone,
} from './PainReportsPanel';
import { COACH_TILES_REFRESH_MS } from './CoachLiveTiles';
import { useCardsToVerify } from './useCardsToVerify';
import { PAIN_READ_FAILED, usePainReports } from './usePainReports';
import { useCoachBoardSteps } from './useCoachBoardSteps';
import { useCoachFloorRead } from './useCoachFloorRead';
import { useGymSafetyTags } from './useSafetyTags';
import { useRereadOnReturn } from './useRereadOnReturn';
import AthleteGoalsReadOnly from './AthleteGoalsReadOnly';
import GoalOverlapPanel from './GoalOverlapPanel';
import CapacityNotesPanel from './CapacityNotesPanel';
import GymTvPanel from './GymTvPanel';
import ProfilePortrait from './ProfilePortrait';
import SessionStaffNotesPanel from './SessionStaffNotesPanel';
import WorkAxis from './WorkAxis';
import { CoachSummaryPanel, HelpPanel, RoleSpecificShadow } from './RoleSummaryPanels';
import { useRoomLook } from './look/roomLook';
import { playGymSound } from './useGymSound';
import { cx, ui } from './uiStyles';
import { apiBase } from '@/lib/apiBase';
import { refusalWords } from '@/src/lib/serverRefusalWords';
import {
  READINESS_UNVALIDATED_CAVEAT,
  isReadinessMethodValidated,
} from '@/src/server/pilot/readinessProvenance';
// The lock the takedown applies, imported rather than typed as 72 here. A
// coach is told how long the field stays shut before they confirm, so the
// sentence they read and the lock the server applies have to be the same
// number -- a second copy on this screen is a promise that can go stale
// without anything failing. profileIdentity.ts is a pure module with no
// imports of its own; SignInPanel already reads DEFAULT_PIN_LENGTH the same
// way.
import { NICKNAME_LOCK_HOURS } from '@/src/server/pilot/profileIdentity';
import {
  addGymDays,
  formatGymDateNumeric,
  formatGymDateShort,
  formatGymDateTime,
  formatGymDateTimeShort,
  formatGymDay,
  formatGymTimeOfDay,
  gymDayIso,
} from '@/src/lib/gymTime';
import { formatCalendarDay } from '@/lib/calendarDay';
import {
  COACH_DEVELOPMENT_GOAL_STATUS_LABEL,
  COACH_DEVELOPMENT_TOPIC_PROMPTS,
  coachDevelopmentGoalStatusLabel,
  type CoachDevelopmentActivityRow,
  type CoachDevelopmentGoalRow,
  type CoachDevelopmentGoalStatus,
} from '@/src/shared/coachDevelopment';
// The words for each 1-5 wellness answer, imported rather than restated. The
// athlete picks a number by these anchors on their own screen, so the coach
// reading that number back has to see the same words -- a second vocabulary
// here would be a second scale.
import {
  WELLNESS_SCALES,
  WELLNESS_SCALE_KEYS,
  wellnessAnchor,
  type WellnessScaleKey,
} from '@/src/shared/wellnessScales';
// Which stored session notes are the system's rather than a person's.
// getTodaySessionNote already turns both system forms into note: null before
// the response leaves the server; this screen is where a server regression
// would land as "Auto check-in readiness GREEN" read to a coach as something
// a child said about themselves, so it recognises them too -- from the same
// definition, not a second one.
import { isSystemCheckInNote } from '@/src/shared/sessionNoteSemantics';
import { PAIN_ESCALATION_LABEL, isPainReportEscalation, painScoreLabel } from '@/src/shared/painScoreLabel';
import { isEnjoymentLevel } from '@/src/shared/enjoyment';
import { REVIEW_DECISION_LABEL } from '@/src/shared/reviewDecisionWords';

import { CoachAthleteHistory } from './CoachAthleteRecords';
import AthleteAttendancePanel from './AthleteAttendancePanel';
import AthleteGrowthPanel from './AthleteGrowthPanel';
import { BodyMassEntryList, parseBodyMassEntries, postBodyMassCorrection, type BodyMassEntryView } from './BodyMassCorrection';
import { BUILDING } from './buildingMap';
import { jobBarFor, type JobItem } from './jobBars';

/* THE COACH'S FOUR JOBS (lane 6C7, AS-7 step 7a-2). The approved stage 2 coach
   home (section 3.9 sketch, quoted by Overwatch on #2043) puts four buttons in
   a 2 by 2 grid -- RUN TONIGHT'S CLASS, ATHLETES, PLAN, SAFETY -- and a More
   line under them. Their pages are the coach job bar's (components/jobBars.ts,
   #2029), so the home and the bar cannot disagree about what a job holds, and
   a page the coach cannot open is not offered (jobBarFor keeps only doors
   visibleDoors gives the coach).
   Quick Actions (row 21) and the Clinic row (row 22) moved into these jobs.
   Today's Floor (/coach/floor-groups) was a Quick Action and is not in the
   bar (jobBars.ts: "Groups and pathways" has no page yet), so the Class job
   keeps it as one extra page rather than drop a link a coach used. */
/* `shown`: pages kept in view under the job's button, not behind its "more"
   list. The Safety job keeps the old Clinic row's three other pages in view, so
   placing a limit, a sparring cap or reading a safety record stays one tap from
   home, as the Clinic row made it (lane U2, audit UX-A A-3); the Clearance Board
   is the job's own button. */
const HOME_JOBS: ReadonlyArray<{ section: string; title: string; extra?: readonly string[]; shown?: readonly string[] }> = [
  { section: 'Class', title: "Run tonight's class", extra: ['/coach/floor-groups'] },
  { section: 'Athletes', title: 'Athletes' },
  { section: 'Plan', title: 'Plan' },
  { section: 'Safety', title: 'Safety', shown: ['/coach/athlete-safety', '/coach/sparring-exposure'] },
];

// A case whose answer was lost, when the queue could not be read again to check.
// The same case once a queue read that started after the loss has come back.
const INTAKE_READ_AGAIN_WORDS = 'It is not known whether this went through. The queue has been read again: check the status above before acting again.';
const INTAKE_HOLD_FAILED_WORDS = 'The queue could not be read again, so it is not known whether this went through. Press Retry below, or reload the page, before acting on this case.';

const doorLabel = (href: string): string | null => BUILDING.find((door) => door.href === href)?.label ?? null;

/** A page with a door label; one with none is left out rather than shown as a bare address. */
function labelled(items: readonly JobItem[]): Array<{ href: string; label: string }> {
  return items.flatMap((item) => {
    const label = doorLabel(item.href);
    return label ? [{ href: item.href, label }] : [];
  });
}

/** The pages Safety keeps in view, on the new home. "Every page, by job" is a closed drawer there, and these stay one press away. */
function SafetyPages() {
  const job = HOME_JOBS.find((one) => one.section === 'Safety');
  const pages = labelled(jobBarFor('coach')?.sections.find((one) => one.label === 'Safety')?.items ?? []);
  const inView = pages.filter((page, i) => i === 0 || job?.shown?.includes(page.href));
  if (inView.length === 0) return null;
  return (
    <nav aria-label="Safety pages" className="flex flex-wrap gap-[var(--s2)]">
      {inView.map((page) => <Link key={page.href} href={page.href} className="btn btn--ghost">{page.label}</Link>)}
    </nav>
  );
}

/** The "Not known whether ..." lines setBarrierReportHandled shows after a lost reply or a server error. */
function isBarrierNotKnownLine(line: string): boolean {
  return line.startsWith('Not known whether ');
}

/**
 * The four jobs and More on the coach home. Display only, like every menu: it
 * decides no gate, and each page keeps its own.
 */
function CoachHomeJobs() {
  const bar = jobBarFor('coach');
  if (!bar) return null;
  const sections = new Map(bar.sections.map((section) => [section.label, section.items]));
  const more = labelled(bar.more);
  return (
    <section aria-labelledby="coach-home-jobs" className="space-y-[var(--s3)]">
      <h2 id="coach-home-jobs" className="sr-only">Your jobs</h2>
      <div className="grid grid-cols-1 gap-[var(--s3)] sm:grid-cols-2">
        {HOME_JOBS.map((job) => {
          const extra = (job.extra ?? []).filter((href) => BUILDING.some((door) => door.href === href));
          const pages = labelled([...(sections.get(job.section) ?? []), ...extra.map((href) => ({ href }))]);
          if (pages.length === 0) return null;
          const [first, ...others] = pages;
          const inView = others.filter((page) => job.shown?.includes(page.href));
          const rest = others.filter((page) => !job.shown?.includes(page.href));
          return (
            <div
              key={job.section}
              role="group"
              aria-label={job.section}
              className="mat-leather--raised rounded-[var(--r-lg)] p-[var(--s4)] space-y-[var(--s2)]"
            >
              <Link
                href={first.href}
                data-job={job.section}
                aria-describedby={`coach-home-job-${job.section}`}
                className="btn w-full justify-center"
              >
                {job.title}
              </Link>
              <p id={`coach-home-job-${job.section}`} className="t-data text-[color:var(--bone-400)]">Opens {first.label}</p>
              {inView.length > 0 && (
                <ul className="grid gap-[var(--s2)]">
                  {inView.map((page) => (
                    <li key={page.href}>
                      <Link href={page.href} className="btn btn--ghost w-full justify-start">
                        {page.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              {rest.length > 0 && (
                <details className="group">
                  {/* .btn is inline-flex, which hides the native marker, so the
                      open state is drawn as a glyph (closed ▸, open ▾); screen
                      readers get it from <summary> itself. */}
                  <summary className="btn btn--ghost w-full justify-center cursor-pointer">
                    <span aria-hidden="true" className="group-open:hidden">▸</span>
                    <span aria-hidden="true" className="hidden group-open:inline">▾</span>
                    {rest.length} more in {job.section}
                  </summary>
                  <ul className="mt-[var(--s2)] grid gap-[var(--s2)]">
                    {rest.map((page) => (
                      <li key={page.href}>
                        <Link href={page.href} className="btn btn--ghost w-full justify-start">
                          {page.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          );
        })}
      </div>
      {more.length > 0 && (
        <div role="group" aria-label="More" className="mat-leather rounded-[var(--r-lg)] p-[var(--s3)]">
          <details className="group">
            <summary className="btn btn--ghost cursor-pointer">
              <span aria-hidden="true" className="group-open:hidden">▸</span>
              <span aria-hidden="true" className="hidden group-open:inline">▾</span>
              More: {more.length} pages
            </summary>
            <ul className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
              {more.map((page) => (
                <li key={page.href}>
                  <Link href={page.href} className="btn btn--ghost">
                    {page.label}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </section>
  );
}

type TabID = 'dashboard' | 'development' | 'goals' | 'tasks' | 'assessments' | 'film-study' | 'athlete-reviews' | 'shadow';

/**
 * An explicit element type for the tab-bar array, rather than letting it
 * infer one from the object literals. Without this, TypeScript's inference
 * for an array of objects with differing optional keys silently widens every
 * element to carry every key as optional-undefined -- so a typo'd `id` or
 * `badge` property type-checks fine and just never renders, with no compiler
 * signal pointing at the cause.
 */
/** One read of the readiness board (REREAD-3): what to show, or that the read failed. */
type ReadinessBoardRead =
  | {
    state: 'ok';
    checkedIn: ReadonlySet<string>;
    statusByAthlete: ReadonlyMap<string, 'GREEN' | 'YELLOW' | 'RED'>;
    contextual: Array<{ athleteId: string; band: 'GREEN' | 'YELLOW' | 'RED'; score: number | null }>;
  }
  | { state: 'error' };

interface CoachTabBadge {
  readonly tone: BadgeTone;
  readonly label: string;
}
interface CoachTab {
  readonly id: TabID;
  readonly label: string;
  readonly badge?: CoachTabBadge;
}

/**
 * The coach workspace's eight surfaces, in the order the tab row draws them.
 *
 * Hoisted out of the JSX so the masthead can name the open one without a
 * second copy of the labels standing next to the first: two lists of the same
 * tabs is how a heading starts disagreeing with the nav underneath it. Badges
 * are deliberately NOT here -- they are live counts read per render, not part
 * of the registry, and freezing one into a constant would be a lie the moment
 * the queue changed.
 *
 * 'Athlete Floor Plans' stood between Floor and Development until 2026-08-24,
 * and 'Floor' itself stood second until lane 6C7's 7a-1 (app scrub CF-06). See
 * the comments where their panels used to render for why each is gone.
 */
const COACH_TABS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'development', label: 'Your Growth' },
  { id: 'goals', label: 'Goals' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'assessments', label: 'Assessments' },
  { id: 'film-study', label: 'Film Study' },
  { id: 'athlete-reviews', label: 'Athlete Reviews' },
  { id: 'shadow', label: 'SHADOW Intel' },
] as const satisfies readonly CoachTab[];

/**
 * Both of these badge the same value by construction -- coachTasks is derived
 * entirely from shadowQueue's pending_review items (see the comment above
 * coachTasks) -- so Tasks and SHADOW Intel show the same underlying work seen
 * from two angles, not two counts that could disagree.
 */
const REVIEW_BADGED_TABS: ReadonlySet<TabID> = new Set<TabID>(['tasks', 'shadow']);

interface Athlete {
  id: string;
  name: string;
  track: string;
  /** An admin marked this athlete inactive. Still listed, still the coach's to read. */
  inactive?: boolean;
  // 'UNKNOWN' / null / 'Unknown' below are real states, not placeholders.
  // Readiness now has a backend feed (/api/pilot/coach/readiness-board:
  // latest fresh check-in only), but injury status and today's attendance
  // still do not. A prior version fabricated these (round-robin
  // GREEN/YELLOW/RED, injuryFlag always false, attendance always 'Present')
  // and attached them to real athlete names, which is a false-reassurance
  // safety bug, not a cosmetic one -- a coach could read "no injury flag" as
  // a real clearance signal. Never default these to a reassuring value: an
  // athlete absent from the readiness feed stays UNKNOWN, and a failed feed
  // leaves everyone UNKNOWN.
  readiness: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  injuryFlag: boolean | null;
  /* THREE THINGS THIS UNION SAYS, AND THEY ARE NOT INTERCHANGEABLE.
     'Present' | 'Absent' | 'Excused' are marks that exist on record.
     'Unknown' means the platform looked and this athlete has no mark today --
     which, before the register is taken, is everyone.
     'Unavailable' means nobody could look. A read that failed must never
     settle into 'Unknown' beside athletes who genuinely have no mark yet.
     'NotCovered' means nobody asked. This roster lists every athlete in the
     organization; the register is only read for the ones the access contract
     clears this coach for, so the rest were never part of the question. A
     third kind of not-knowing, and it must not wear the second's words.

     'Late' IS GONE, deliberately. pilot.attendance_reconciled normalises a
     late arrival to 'present' on the way out -- a late arrival is a day
     attended -- so nothing can ever produce it. A value in a union that no
     feed can emit is an invitation to make one emit it. */
  attendance: 'Present' | 'Absent' | 'Excused' | 'Unknown' | 'Unavailable' | 'NotCovered';

  /* Identity, from /api/pilot/profile/roster. Optional because the roster
     renders correctly without it -- the profile read is a second request and a
     coach whose profile table has not been migrated yet still gets their list,
     with a plate for every face.

     THE CORNER IS DELIBERATELY NOT HERE. A member's corner tints their OWN
     surfaces and nothing else. On a roster it would sit inches from a readiness
     dot and an injury badge, which is exactly where a personal preference
     starts being read as a safety state (Law 2) -- the failure the corner
     tokens were designed around. Faces and names, yes. Dye, no. */
  accountId?: string | null;
  initials?: string;
  ringName?: string | null;
  photoAvailable?: boolean;
  /* Whether this coach is the coach OF RECORD for this athlete, straight from
     the roster route's `is_mine`. It does NOT gate the ring-name takedown:
     resolveRelationship answers 'coach_of_subject' for every coach of the
     athlete's gym (issue #1480 C2; OD-2026-10-11-007, OD-2026-10-12-016 "Any
     coach all coaches coach all athletes"), and that is the standing the clear
     route admits. "My athlete" is a different question from "may I act". */
  isMine?: boolean;
}

interface CoachTask {
  id: string;
  title: string;
  // Full sentence, worded by the producer ("In review queue since 2026-07-30"):
  // derived tasks have no real due date, and rendering a fabricated one is the
  // exact defect this list used to have.
  when: string;
  priority: 'High' | 'Normal' | 'Low';
  status: 'Open' | 'In Progress' | 'Completed';
  relatedAthlete?: string;
}

/**
 * One of this coach's own development goals, as GET /api/pilot/coach/development
 * returns it. Mirrors CoachDevelopmentGoalRow in src/server/pilot/coachDevelopment.ts.
 *
 * WHAT THIS TYPE NO LONGER HAS IS THE POINT. It used to carry `progress:
 * number`, `category` and `dueDate`, and the tab rendered a bar and a "68%"
 * from them -- for three hardcoded goals shown identically to every coach who
 * logged in. There is no progress column in the table this now reads, so
 * there is nothing to render a bar from: the fake figure was removed at the
 * schema, not just at the surface.
 */
type CoachDevelopmentGoal = Pick<
  CoachDevelopmentGoalRow,
  'goal_id' | 'title' | 'development_focus' | 'target_on' | 'status'
>;

/**
 * Development work this coach recorded doing. SELF-ENTERED AND UNVERIFIED --
 * it is not a credential, and the panel that shows it says so. The verified
 * record is pilot.person_clearances, which the Current Certifications panel
 * above reads.
 */
type CoachDevelopmentActivity = Pick<
  CoachDevelopmentActivityRow,
  'activity_id' | 'title' | 'provider' | 'occurred_on' | 'duration_minutes'
>;

/** The TONE for each development-goal state. A personal planning state, never
 *  a safety one: nothing here wears a saturated safety rung. The words come
 *  from the shared vocabulary so this hub and /coach/development call each
 *  state the same thing. */
const GOAL_STATUS_TONE: Record<CoachDevelopmentGoalStatus, BadgeTone> = {
  draft: 'neutral',
  active: 'cleared',
  completed: 'monitor',
  cancelled: 'neutral',
};

const GOAL_STATUS_BADGE: Record<CoachDevelopmentGoalStatus, { readonly tone: BadgeTone; readonly label: string }> = {
  draft: { tone: GOAL_STATUS_TONE.draft, label: COACH_DEVELOPMENT_GOAL_STATUS_LABEL.draft },
  active: { tone: GOAL_STATUS_TONE.active, label: COACH_DEVELOPMENT_GOAL_STATUS_LABEL.active },
  completed: { tone: GOAL_STATUS_TONE.completed, label: COACH_DEVELOPMENT_GOAL_STATUS_LABEL.completed },
  cancelled: { tone: GOAL_STATUS_TONE.cancelled, label: COACH_DEVELOPMENT_GOAL_STATUS_LABEL.cancelled },
};

/**
 * The coach's own session in progress, as GET /api/pilot/session-scripts/runs
 * returns it. Mirrors LiveSessionScriptRun in
 * src/server/pilot/sessionScriptRuns.ts, trimmed to the fields this hub shows.
 *
 * THE SERVER OWNS THE CLOCK: elapsed_seconds is computed there from
 * started_at, paused_seconds and paused_at, so a coach whose tab reloaded sees
 * the same reading as one whose did not. Nothing here counts time.
 */
interface CoachLiveRun {
  run_id: string;
  /** Null on a plain session (no workout). */
  script_id: string | null;
  script_version: number;
  started_at: string;
  elapsed_seconds: number;
  is_paused: boolean;
  athletes_present: number | null;
  delivered_on: string;
  /** The coach's Show on TV switch (S1 of the gym TV work). Server state; off by default. */
  show_on_wall: boolean;
  /** The class this session runs, or null (open gym). The run read already returns it. */
  class_id?: string | null;
  /** The step the session is on (sessionScriptRuns.ts); the board shows it as last read. */
  current_block_id?: string | null;
}

/**
 * A scheduled class, as GET /api/pilot/scheduler returns it in `classes`.
 * Mirrors SchedulerClass in src/server/pilot/schedulerDb.ts, trimmed to the
 * fields the dashboard names. The route already filters to the classes this
 * coach teaches, scheduled, or covers -- this component does no scoping of
 * its own and must not start.
 */
interface CoachScheduledClass {
  class_id: string;
  title: string;
  start_at: string;
  end_at: string;
  location: string;
  status: 'open' | 'full' | 'cancelled';
  /** Set on a private session booked by approving a coaching request (SCHED-1 22B-F1). */
  coaching_request_id?: string | null;
  /** The newest name of the plan the class runs, or null (schedulerDb.ts listSchedulerStore). */
  plan_name?: string | null;
  /** The newest version's id of that plan (BOARDCLASS-1 PR b). */
  plan_script_id?: string | null;
  /** Seats, for the board's Seats dial (schedulerDb.ts; registered_count from the scheduler route). */
  capacity?: number;
  registered_count?: number;
  /** Who runs it: the coach board marks a class that is not this coach's (BOARDCLASS-1). */
  coach_account_id?: string | null;
  covering_coach_account_id?: string | null;
  scheduled_by_account_id?: string | null;
}

/**
 * One of this coach's own staff credentials, as GET /api/pilot/coach/credentials
 * returns it. `band` is derived server-side by deriveCredentialBand, which
 * re-checks expires_on against today on every read -- so a certificate that
 * aged out since it was last written reads as expired here without a cron job.
 *
 * The band is displayed, never recomputed. A second derivation on the client
 * is a second answer to "is this coach current", and the two would drift.
 */
interface CoachCredentialItem {
  clearance_type_id: string;
  name: string;
  issuing_authority: string;
  status: string;
  band: string;
  issued_on: string | null;
  expires_on: string | null;
  has_document: boolean;
}

/**
 * The wording for each credential band. Same vocabulary as
 * app/coach/credentials/page.tsx's BAND_BADGE, deliberately: the hub and the
 * upload page describe one record, and two labels for one state is how a coach
 * comes to believe they have two.
 *
 * An unrecognised band falls to 'missing' rather than rendering the raw token,
 * because "Not on file" is the safe reading of a state this build does not
 * know -- never "Current".
 */
const CREDENTIAL_BAND_LABEL: Record<string, { readonly tone: BadgeTone; readonly label: string }> = {
  current: { tone: 'cleared', label: 'Current' },
  expiring_soon: { tone: 'monitor', label: 'Expiring soon' },
  expired: { tone: 'restricted', label: 'Expired' },
  submitted: { tone: 'monitor', label: 'Awaiting review' },
  revoked: { tone: 'restricted', label: 'Revoked' },
  not_required: { tone: 'neutral', label: 'Not required' },
  missing: { tone: 'restricted', label: 'Not on file' },
};

function credentialBandBadge(band: string): { readonly tone: BadgeTone; readonly label: string } {
  return CREDENTIAL_BAND_LABEL[band] ?? CREDENTIAL_BAND_LABEL.missing;
}

/**
 * "1h 04m" / "12m 30s" from the server's own elapsed count. Whole seconds
 * only, because that is what the server sends; this never interpolates
 * between reads, which would show a clock that is running while the page is
 * not being told anything.
 */
function formatElapsed(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

interface ShadowReviewQueueItem {
  intake_case_id: string;
  /** The case's own status (the projection's case_status, read in its place): shown, and sent back as expected_status. */
  status: 'pending_review' | 'approved' | 'rejected' | 'promoted';
  case_status?: 'pending_review' | 'approved' | 'rejected' | 'promoted';
  summary: string;
  document_count: number;
  updated_at: string;
}

/* What the observation feed carries is system bookkeeping: event names such as
   "shadow.audit.login" or "SHADOW_AUDIT_CREATE_DRILL", a source of "event" or
   "telemetry", a state of "unknown". A coach reads it as words (LC-04); the
   values themselves are not changed. */
const SHADOW_OBSERVATION_SOURCE_LABEL: Record<string, string> = {
  event: 'a recorded event',
  telemetry: 'system activity',
};

function shadowObservationLabel(raw: string): string {
  // Only a bare event name is reworded. A sentence the feed built (a pain
  // report naming an athlete and a body location) is left exactly as it is.
  if (!/^[A-Za-z0-9._]+$/.test(raw)) return raw;
  const spoken = raw.replace(/[._]+/g, ' ').trim().toLowerCase();
  return spoken ? spoken.charAt(0).toUpperCase() + spoken.slice(1) : raw;
}

function shadowObservationStateLabel(state: string): string {
  if (state === 'unknown') return 'not reviewed';
  if (state === 'pending_review') return 'waiting for review';
  return state.replace(/_/g, ' ');
}

interface ShadowObservationItem {
  id: string;
  source: 'event' | 'telemetry';
  label: string;
  review_state: 'pending_review' | 'approved' | 'rejected' | 'promoted' | 'unknown';
  created_at: string;
}

interface CoachBarrierReport {
  note_id: string;
  athlete_id: string;
  athlete_name: string;
  reporter_role: string;
  note_type: string;
  note_text: string;
  created_at: string;
  /** ADULTWORDS-2 (OD-2026-10-07-008): the server's answer, from the stored dob; the guardian link is dormant at 18.
   *  Only an explicit true hides the family-page wording; missing or false keeps it (unknown age is a minor). */
  athlete_is_adult?: boolean;
  /** COACHNEED-1 PR c (23B-F5): the report's current "handled" mark, or null while it is open. The
   *  marker by staff name (null when they cannot be named) and the role it was made in; never an id. */
  handled?: { by_name: string | null; by_role: 'coach' | 'office'; at: string } | null;
}

/** Open: no current "handled" mark. Only open reports are counted and paged in Needs you now. */
function barrierReportOpen(report: CoachBarrierReport): boolean {
  return !report.handled;
}

/** Who marked a report handled, in words: the staff name, else the role, never an account id. */
function barrierHandledBy(handled: NonNullable<CoachBarrierReport['handled']>): string {
  if (handled.by_name) return handled.by_name;
  return handled.by_role === 'coach' ? 'a coach' : 'the gym office';
}

/** One shared session note for the needs-you list (COACHNEED-1, 23B-F4):
 *  GET /api/pilot/coach/shared-session-notes, the readers of the one-athlete
 *  note read, asked per athlete. */
interface CoachSharedSessionNote {
  athlete_id: string;
  athlete_name: string;
  note: string;
  session_started_at: string;
}

/** A shared-notes body this screen can draw, or null (read as a failed read, never as "none"). */
function parseSharedSessionNotes(payload: unknown): { notes: CoachSharedSessionNote[]; truncated: boolean } | null {
  if (!payload || typeof payload !== 'object') return null;
  const { sharedNotes, truncated } = payload as { sharedNotes?: unknown; truncated?: unknown };
  if (!Array.isArray(sharedNotes)) return null;
  const notes: CoachSharedSessionNote[] = [];
  for (const row of sharedNotes) {
    if (!row || typeof row !== 'object') return null;
    const { athlete_id, athlete_name, note, session_started_at } = row as Record<string, unknown>;
    if (typeof athlete_id !== 'string' || typeof athlete_name !== 'string' || typeof note !== 'string'
      || typeof session_started_at !== 'string') return null;
    notes.push({ athlete_id, athlete_name, note, session_started_at });
  }
  return { notes, truncated: truncated === true };
}

const BARRIER_TYPE_LABEL: Record<string, string> = {
  home_barrier: 'Something at home',
  transportation_barrier: 'Getting to the gym',
};

/**
 * A row of pilot.safety_escalations as GET /api/pilot/escalations returns it
 * to a coach: already scoped server-side to their assigned and covered
 * athletes, with athlete_voice rows excluded entirely (a disclosure-driven
 * escalation may be about the coach). This pull surface is where a coach
 * reads the alarm -- no email says what happened, and a coach who switches
 * email alerts on gets only "open the app" (lane W4-1) -- so it has to reach
 * them on the workspace they already have open.
 */
interface CoachEscalation {
  escalation_id: string;
  athlete_id: string;
  source_type: string;
  severity: 'low' | 'moderate' | 'high' | 'critical';
  reason: string;
  status: 'open' | 'acknowledged' | 'resolved';
  created_at: string;
  // Read only to tell an escalation filed from a pain report (#1528).
  metadata?: Record<string, unknown> | null;
}

/* #1528 (owner ruling 2026-10-12): an escalation filed from a pain report
   reads "Pain report", not a severity word. Its stored rung still sets the
   tone and the order. */
function escalationBadgeLabel(escalation: CoachEscalation): string {
  if (isPainReportEscalation(escalation.metadata)) return PAIN_ESCALATION_LABEL;
  // F-069, same ruling as pain: the hold a coach placed is not graded to them.
  if (escalation.source_type === 'training_hold') return 'Training hold';
  return escalation.severity;
}

// athlete_voice is deliberately absent: the server never sends it to a coach.
const ESCALATION_SOURCE_LABEL: Record<string, string> = {
  near_miss: 'Near miss',
  pain_report: 'Pain report',
  safety_gate_evaluation: 'Safety gate',
  repeated_pattern: 'Repeated pattern',
  training_hold: 'Training hold',
  incident: 'Incident',
  // The athlete's sparring symptom flag (OD-2026-10-17-029: to their coach).
  sparring_symptom: 'Sparring symptoms',
};

/**
 * A row of pilot.sessions as GET /api/pilot/sessions/list returns it, cut to
 * the fields the review picker labels an option with. Every field is a real
 * stored value; a row missing a usable session_id or date is dropped rather
 * than rendered as a blank or guessed-at option.
 */
interface ReviewableSession {
  sessionId: string;
  date: string;
  rpe: number | null;
  /** The athlete's own 1-5 enjoyment answer at check-out; null when not answered. */
  enjoyment: number | null;
  completed: boolean;
  createdAt: string;
  /** True when the app closed it for inactivity (close_method auto_inactivity). */
  closedByApp: boolean;
  /** The stored close time; '' when absent. */
  checkedOutAt: string;
}

function normalizeReviewableSession(row: unknown): ReviewableSession | null {
  if (!row || typeof row !== 'object') {
    return null;
  }

  const record = row as Record<string, unknown>;
  const sessionId = typeof record.session_id === 'string' ? record.session_id.trim() : '';
  // Sliced to the day and shown verbatim, matching the athlete workspace's
  // treatment of the same column: pilot.sessions.date can be date-only, and
  // pushing a date-only value through a timezone formatter invents a time of
  // day (and sometimes the wrong day) that the record does not contain.
  const date = typeof record.date === 'string' ? record.date.slice(0, 10) : '';
  const createdAt = typeof record.created_at === 'string' ? record.created_at : '';
  if (!sessionId || !date) {
    return null;
  }

  // Absence is checked BEFORE Number(), because Number(null) is 0, 0 is a
  // legitimate RPE, and Number.isFinite(0) is true -- so the previous
  // `Number(record.rpe)` turned every unrated session into one the athlete
  // had rated zero effort, and the label said so. pilot.sessions.rpe is
  // nullable as of pilot_slice_postgres_session_rpe_semantics_migration.sql,
  // and an open check-in is exactly the row that arrives here as null.
  const rpeIsAbsent = record.rpe === null || record.rpe === undefined;
  const rpe = rpeIsAbsent ? null : Number(record.rpe);
  return {
    sessionId,
    date,
    // null, not 0: an RPE that is absent or unreadable is omitted from the
    // label rather than shown as a fabricated zero-effort session.
    rpe: rpe !== null && Number.isFinite(rpe) ? rpe : null,
    // Only a whole 1-5 is an answer; anything else reads as not answered.
    enjoyment: isEnjoymentLevel(record.enjoyment) ? record.enjoyment : null,
    completed: Boolean(record.completed_flag),
    createdAt,
    closedByApp: record.close_method === 'auto_inactivity',
    checkedOutAt: typeof record.checked_out_at === 'string' ? record.checked_out_at : '',
  };
}

/** Real stored fields only: the day, whether it was completed (or closed by the app, and when), its RPE and the athlete's enjoyment. */
function reviewSessionLabel(session: ReviewableSession): string {
  const closedAt = session.closedByApp ? formatGymDateTimeShort(session.checkedOutAt) : null;
  const status = session.closedByApp
    ? (closedAt ? `closed by the app at ${closedAt}` : 'closed by the app')
    : session.completed ? 'completed' : 'open';
  const rpe = session.rpe === null ? '' : ` - RPE ${session.rpe}`;
  const enjoyment = session.enjoyment === null ? '' : ` - enjoyed ${session.enjoyment} of 5`;
  return `${formatCalendarDay(session.date.slice(0, 10))} - ${status}${rpe}${enjoyment}`;
}

/**
 * A row of pilot.coach_reviews as GET /api/pilot/coach-reviews/list returns
 * it, cut to what the panel shows. Rows without a usable review_id are
 * dropped rather than rendered blank.
 */
interface SessionReview {
  reviewId: string;
  coachId: string;
  decision: string;
  notes: string;
  createdAt: string;
}

function normalizeSessionReview(row: unknown): SessionReview | null {
  if (!row || typeof row !== 'object') {
    return null;
  }
  const record = row as Record<string, unknown>;
  const reviewId = typeof record.review_id === 'string' ? record.review_id.trim() : '';
  if (!reviewId) {
    return null;
  }
  return {
    reviewId,
    coachId: typeof record.coach_id === 'string' ? record.coach_id : '',
    decision: typeof record.decision === 'string' ? record.decision : '',
    notes: typeof record.notes === 'string' ? record.notes : '',
    createdAt: typeof record.created_at === 'string' ? record.created_at : '',
  };
}

/**
 * One athlete's wellness check-in for today, as GET
 * /api/pilot/coach/athlete-check-in returns it in `today`. Mirrors
 * AthleteCheckInRow in src/server/pilot/athleteCheckIns.ts, cut to what the
 * panel shows.
 *
 * Every answer is `number | null`, and null is the athlete skipping the
 * question: it renders as "Not reported", never as 0, 3 or any other stand-in.
 * "Not reported" and not "Not answered" (owner wording, 2026-09-22): it says
 * what the record holds -- no value for this measure -- without asserting what
 * the athlete did with the question.
 * sleepHours and sleepOpportunityHours (hours set aside for sleep, NUTRI-1)
 * are hours -- quantities, not ratings -- and the 1-5 measures, fatigue
 * included, take their meaning from src/shared/wellnessScales.ts.
 *
 * NOTHING IS DERIVED FROM THESE. No band, no average, no "ready" -- the shared
 * scales module says in terms that these self-reports are not a readiness
 * score, and this panel is a read-back of what the athlete said, not a verdict
 * on it.
 */
interface CoachAthleteCheckIn {
  readonly athleteId: string;
  readonly checkedInOn: string;
  readonly sleepHours: number | null;
  readonly sleepOpportunityHours: number | null;
  readonly note: string;
  readonly measures: Readonly<Record<WellnessScaleKey, number | null>>;
}

/**
 * The read of the selected athlete's check-in. Four outcomes, and none of them
 * may borrow another's words:
 *
 *   loaded + today null  the server looked and there is no check-in today
 *   no_access            the server refused THIS coach for THIS athlete (403)
 *   unavailable          nobody could look -- network, server, or a response
 *                        this screen could not read
 *
 * "No check-in today" rendered for a failed read would tell a coach a child
 * did not check in when nobody knows, and rendered for a refusal would tell
 * them something about a child they are not cleared to be told anything about.
 *
 * Every state carries the athlete it was asked about, so the panel can refuse
 * to draw a result under any other athlete's name.
 */
/* The training hold on the athlete, as GET /api/pilot/coach/athlete-check-in
   returns it in `hold_warning` (OD-2026-10-06-024 ruling 1, "Warn only, both
   places"). A warning beside the check-in and nothing more: the check-in is read
   exactly as before. Absent means not held; 'unreadable' means the server could
   not look, which is not "not held". The staff-only reason text is never in it. */
interface CoachHoldWarning {
  readonly scope: 'all_training' | 'contact_only' | 'conditioning_only';
  readonly reasonCategory: string;
  readonly athleteExplanation: string;
  readonly liftConditionText: string;
}

const COACH_HOLD_SCOPE_LABEL: Record<CoachHoldWarning['scope'], string> = {
  all_training: 'ALL TRAINING',
  contact_only: 'CONTACT WORK',
  conditioning_only: 'CONDITIONING',
};

/** A `hold_warning` that is not exactly this is not drawn as a hold. */
function parseCoachHoldWarning(value: unknown): CoachHoldWarning | 'unreadable' | null {
  // Absent is "not held". Anything PRESENT that this panel cannot read as a
  // hold is not drawn as one, and is not "not held" either: it is unknown.
  if (value === undefined || value === null) return null;
  if (value === 'unreadable' || typeof value !== 'object') return 'unreadable';
  const hold = value as Record<string, unknown>;
  if (
    typeof hold.scope !== 'string' || !Object.hasOwn(COACH_HOLD_SCOPE_LABEL, hold.scope)
    || typeof hold.reason_category !== 'string'
    || typeof hold.athlete_explanation !== 'string'
  ) {
    return 'unreadable';
  }
  return {
    scope: hold.scope as CoachHoldWarning['scope'],
    reasonCategory: hold.reason_category,
    athleteExplanation: hold.athlete_explanation,
    liftConditionText: typeof hold.lift_condition_text === 'string' ? hold.lift_condition_text.trim() : '',
  };
}

type WellnessCheckInRead =
  | { readonly status: 'loading'; readonly athleteId: string }
  | {
    readonly status: 'loaded';
    readonly athleteId: string;
    readonly today: CoachAthleteCheckIn | null;
    readonly bodyMass: CoachBodyMass | 'unavailable' | null;
    readonly holdWarning: CoachHoldWarning | 'unreadable' | null;
  }
  | { readonly status: 'no_access'; readonly athleteId: string }
  | { readonly status: 'unavailable'; readonly athleteId: string };

/* Latest weigh-in and seven-day change, as GET
   /api/pilot/coach/athlete-body-mass returns it in `body_mass`
   (src/server/pilot/athleteBodyMass.ts). Null when there is no
   weigh-in in the last month OR when this coach may not see it -- since
   OD-2026-10-12-016 a youth's weight goes to any coach of the athlete's gym
   and the organization admin -- and the screen does not try to tell those
   apart. The flag sentence
   is the server's, shown as written. */
interface CoachBodyMass {
  /* Null when no weigh-in in the last month is in range but one can still be
     corrected (BODYMASS-1, 19A-F5): then only the correction list shows. */
  readonly latest: { readonly pounds: number; readonly observedAt: string } | null;
  readonly flagText: string | null;
  /* The same sentence for a gain a larger loss would hide (D17); null when
     flagText already says it. */
  readonly gainFlagText: string | null;
  /* Shown with "Correct" only when the route answers can_correct: this coach
     is the athlete's own and an entry is inside the correction window. */
  readonly correctable: readonly BodyMassEntryView[];
}

const BODY_MASS_READ_FAILED =
  'Body mass could not be loaded, so a weight-change flag may not be shown. Try again in a minute.';

/* 'none': a well-formed answer with nothing for this reader -- no in-range
   weigh-in, and no entry they may correct (the organization admin, for an
   athlete whose only weight is out of range). Shown as nothing, like a null
   answer; never as a failed read. Null: unreadable. */
function parseCoachBodyMass(value: unknown, canCorrect: unknown): CoachBodyMass | 'none' | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as { latest?: unknown; flag_text?: unknown; gain_flag_text?: unknown; correctable_entries?: unknown };
  const latest = record.latest as { pounds?: unknown; observed_at?: unknown } | null | undefined;
  const correctable = canCorrect === true ? parseBodyMassEntries(record.correctable_entries) : [];
  const shownLatest = latest
    && typeof latest.pounds === 'number'
    && Number.isFinite(latest.pounds)
    && typeof latest.observed_at === 'string'
    ? { pounds: latest.pounds, observedAt: latest.observed_at }
    : null;
  // A malformed latest is not shown, and there is nothing to show without
  // a latest weigh-in or an entry this coach may correct.
  if (latest && !shownLatest) return null;
  if (!shownLatest && correctable.length === 0) return 'none';
  return {
    latest: shownLatest,
    // The flag compares in-range weigh-ins, so it never stands without one.
    flagText: shownLatest && typeof record.flag_text === 'string' ? record.flag_text : null,
    gainFlagText: shownLatest && typeof record.gain_flag_text === 'string' && record.gain_flag_text !== record.flag_text
      ? record.gain_flag_text
      : null,
    correctable,
  };
}

/* The panel's sentences, named once so the component and its tests agree on
   the exact words and so each outcome keeps words no other outcome uses. */
const WELLNESS_NOT_REPORTED = 'Not reported';
const WELLNESS_NO_CHECK_IN_TODAY = 'No wellness check-in recorded today.';
const WELLNESS_READ_FAILED =
  'Today’s wellness check-in could not be loaded. This is not a statement that the athlete did not check in -- try again in a minute.';
/* The refusal sentence names the audience the route enforces: the athlete's
   own coach, a coach covering for them, and organization admins
   (OD-2026-10-05-024 ruling 2, which restored that rule after A-FIN-03R1 had
   widened it to any coach in the organization). The same 403 also covers
   another gym's athlete, a soft-deleted one and an id that names nobody, and
   the panel must not invent a distinction the server withheld. */
const WELLNESS_NO_ACCESS =
  'You don’t have access to this athlete’s wellness check-ins. They are shown to the coaches and organization admins of the athlete’s own gym.';

/* A stored answer is a finite number or null. Anything else -- a missing key,
   a string, NaN -- makes the response unreadable, and it is treated as a
   failed read rather than coerced. Coercing is where this goes wrong quietly:
   `undefined` would slide into "Not reported", which is a claim about the
   stored record that the response never made. */
function isStoredAnswer(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function parseCoachCheckIn(value: unknown, athleteId: string): CoachAthleteCheckIn | null | 'unreadable' {
  if (value === null) {
    return null;
  }
  if (!value || typeof value !== 'object') {
    return 'unreadable';
  }
  const record = value as Record<string, unknown>;
  // Keyed to the athlete that was asked about. A row naming anybody else is
  // never drawn under this athlete's name, whatever produced it.
  if (record.athlete_id !== athleteId) {
    return 'unreadable';
  }
  const checkedInOn = record.checked_in_on;
  const note = record.note;
  const sleepHours = record.sleep_hours;
  const sleepOpportunityHours = record.sleep_opportunity_hours;
  if (
    typeof checkedInOn !== 'string' || typeof note !== 'string'
    || !isStoredAnswer(sleepHours) || !isStoredAnswer(sleepOpportunityHours)
  ) {
    return 'unreadable';
  }
  const measures = {} as Record<WellnessScaleKey, number | null>;
  // Swept from the shared key list, so a measure added there cannot be
  // silently missing here.
  for (const key of WELLNESS_SCALE_KEYS) {
    const answer = record[key];
    if (!isStoredAnswer(answer)) {
      return 'unreadable';
    }
    measures[key] = answer;
  }
  return { athleteId, checkedInOn, sleepHours, sleepOpportunityHours, note, measures };
}

/** "mental_clarity" -> "Mental clarity". Derived from the shared key rather
 *  than kept as a second list of names beside WELLNESS_SCALES. */
function wellnessMeasureLabel(key: WellnessScaleKey): string {
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The stored number and the words the athlete picked it by. A value outside
 *  the scale (the table's check constraint makes that unreachable today) is
 *  shown as the number alone -- never hidden, never given another number's
 *  words. */
function wellnessMeasureText(key: WellnessScaleKey, value: number | null): string {
  if (value === null) {
    return WELLNESS_NOT_REPORTED;
  }
  const anchor = wellnessAnchor(key, value);
  return anchor === null ? String(value) : `${value} — ${anchor}`;
}

/** Sleep is a quantity and reads as one: the stored hours, verbatim. */
function sleepHoursText(value: number | null): string {
  if (value === null) {
    return WELLNESS_NOT_REPORTED;
  }
  return `${value} ${value === 1 ? 'hour' : 'hours'}`;
}

/**
 * Today's session notes for the selected athlete, as GET
 * /api/pilot/coach/athlete-session-note returns it in `today`. Mirrors
 * TodaySessionNote in src/server/pilot/sessionNotes.ts.
 *
 * THREE ANSWERS, NOT TWO, and the difference is a different thing to say to
 * someone standing in front of a child:
 *
 *   today null                      no session was started during the gym's day
 *   today { note: null, notes: [] } sessions exist, none carries a human note
 *   today { note, notes: [...] }    every note shared that gym day, newest
 *                                   session first, exactly as stored (PR c)
 *
 * The server draws that distinction deliberately and says so; collapsing it
 * here would undo it on the only screen that shows it.
 */
interface TodaySessionNote {
  readonly note: string | null;
  /** Every shared note of the gym day, newest session first (SESSNOTE-1 PR c). */
  readonly notes: readonly { readonly note: string; readonly sessionStartedAt: string }[];
}

/**
 * The read of the selected athlete's session note.
 *
 * KEPT WHOLLY APART FROM WellnessCheckInRead, on its own state and its own
 * request, because the two subsections of this panel are two independent
 * facts about one day. A wellness read that failed says nothing about whether
 * a note was written, and a note read that failed says nothing about whether
 * the athlete checked in. One shared status would make either failure speak
 * for both, which is the same class of defect the wellness statuses were
 * split up to avoid.
 *
 * `unavailable` is every way the read did not land, INCLUDING a 403. The
 * wellness read gives a refusal its own sentence; this one does not, because
 * the refusal is the same refusal -- both routes gate on
 * assertActorCanAccessAthlete (OD-2026-10-05-024 ruling 2) -- and the wellness block in this same panel already carries the
 * sentence that names the audience. A second wording for one server answer
 * would be this screen inventing copy nobody ruled, and the failure sentence
 * is true of a refusal: the note could not be loaded, and nothing is claimed
 * about whether one exists.
 *
 * Every state carries the athlete it was asked about. It has to be carried
 * here rather than read back off the response: the body is {note} alone, with
 * no athlete id in it, so the identity of the child a note belongs to exists
 * only in the request that asked for it.
 */
type SessionNoteRead =
  | { readonly status: 'loading'; readonly athleteId: string }
  | {
    readonly status: 'loaded';
    readonly athleteId: string;
    readonly today: TodaySessionNote | null;
    /* A coach's run is under way for this athlete on the gym's day (F-067).
       Read only when `today` is null; false when the server does not say. */
    readonly sessionRunning: boolean;
  }
  | { readonly status: 'unavailable'; readonly athleteId: string };

/* The subsection's sentences, named once so the component and its tests agree
   on the exact words and so no outcome borrows another's.

   THE HEADING IS "Session note" AND NOTHING MORE. pilot.sessions.notes records
   no author and no last editor, and a coach or an organization_admin can write
   the column through /api/pilot/sessions/update -- so "Athlete's note",
   "Written by the athlete" or "Self-reported by the athlete" would be this
   screen asserting an authorship the database cannot establish. The wellness
   record above IS athlete-owned and keeps its own caption; this one does not
   borrow it. */
const SESSION_NOTE_HEADING = 'Session note';
/* One empty state for the whole panel, naming both things a pick reveals. The
   wellness-only sentence it replaces would have stood beside a second "select
   an athlete" line once the note arrived -- one panel telling a coach the same
   thing twice, in two wordings, about one roster. */
const SESSION_NOTE_NO_SELECTION =
  'Select an athlete in the roster to see today’s wellness check-in and session note.';
const SESSION_NOTE_LOADING = 'Loading today’s session note...';
/* "No session started today" and "no session note written today" are two
   different facts about a child's day and neither may wear the other's words:
   the first says nobody has begun a session, the second that a session is
   under way and carries no message. */
const SESSION_NOTE_NO_SESSION_TODAY = 'No session started today.';
/* No session row of the athlete's own, but a coach's run is live in the gym
   with this athlete in it (or nobody marked yet): "No session started today"
   would be false on the floor (F-067). */
const SESSION_NOTE_RUN_NO_NOTE = 'A session is running today. No session note written for this athlete yet.';
const SESSION_NOTE_NONE_WRITTEN = 'No session note written today.';
const SESSION_NOTE_READ_FAILED =
  'Today’s session note could not be loaded. This is not a statement that no note was written -- try again.';
/* Where the text lives, and the limit of what is known about it. Both halves
   are load-bearing: a coach acting on a note needs to know it is on the
   session record, and needs NOT to be told a person wrote it when the row
   cannot say who did. */
const SESSION_NOTE_ATTRIBUTION =
  'Recorded on this session. The session row does not record who wrote or last edited this text.';

/**
 * `today` must be PRESENT to mean anything, and so must `note` inside it.
 * `payload.today ?? null` would turn a body this screen cannot read into "no
 * session started today", which is a claim about a child's day that nothing
 * made -- the same trap parseCoachCheckIn documents above.
 */
function parseSessionNote(value: unknown): TodaySessionNote | null | 'unreadable' {
  if (value === null) {
    return null;
  }
  if (!value || typeof value !== 'object') {
    return 'unreadable';
  }
  const record = value as Record<string, unknown>;
  const note = record.note;
  if (note !== null && typeof note !== 'string') {
    return 'unreadable';
  }
  /* THE SECOND GATE ON TEXT NOBODY WROTE. getTodaySessionNote already drops
     the A-FIN-01 placeholder, the historical "Auto check-in readiness GREEN"
     rows and an empty note. Repeated here because this is the surface where a
     server regression stops being a data bug and becomes a coach reading
     system text as a child's own words -- and that cannot be undone by fixing
     the server afterwards. Same imported definition, so the two gates cannot
     drift apart. Each note is kept exactly as stored: the spacing and the line
     breaks are the writer's own. */
  const human = (text: unknown): text is string => typeof text === 'string'
    && text.trim() !== '' && !isSystemCheckInNote(text);
  let notes: { note: string; sessionStartedAt: string }[];
  if (Array.isArray(record.notes)) {
    notes = [];
    for (const entry of record.notes) {
      if (!entry || typeof entry !== 'object') return 'unreadable';
      const { note: text, session_started_at: startedAt } = entry as Record<string, unknown>;
      if (typeof text !== 'string') return 'unreadable';
      if (human(text)) notes.push({ note: text, sessionStartedAt: typeof startedAt === 'string' ? startedAt : '' });
    }
  } else if (record.notes === undefined) {
    // An older server answers `note` alone: one note, start time not given.
    notes = human(note) ? [{ note, sessionStartedAt: '' }] : [];
  } else {
    return 'unreadable';
  }
  return { note: notes[0]?.note ?? null, notes };
}

/* READINESS RED IS NOT THE LOCKED RUNG.
   readinessBoard defines its own bands as operational triage and says so:
   "GREEN = train as planned, YELLOW = check in with the athlete first,
   RED = adjust the plan", explicitly "not clinical judgments". --locked is
   reserved by Jason's locked decision of 2026-08-19 for MEDICALLY_NOT_ALLOWED
   -- a clinician saying no. "Adjust tonight's plan" wearing the same red as
   "a doctor has barred this child" spends the colour that has to mean the
   second thing, on a number a staff member typed at intake.

   The ladder shifts down one rung and keeps three distinct, ordered steps:
   cleared / monitor / restricted. No token is invented and none is added --
   all three already exist and already carry this order. */
/* The band in readinessBoard's own words, beside the dot (UXB-29). PROPOSED. */
function readinessWords(readiness: Athlete['readiness']): string {
  if (readiness === 'GREEN') return 'Train as planned';
  if (readiness === 'YELLOW') return 'Check in first';
  if (readiness === 'RED') return 'Adjust the plan';
  return 'Not tracked';
}

function readinessDotClass(readiness: Athlete['readiness']): string {
  if (readiness === 'GREEN') return 'bg-[var(--cleared)]';
  if (readiness === 'YELLOW') return 'bg-[var(--monitor)]';
  if (readiness === 'RED') return 'bg-[var(--restricted)]';
  return 'bg-[var(--hide-600)]';
}

/* Status vocabulary (Law 2 + Law 3): every state maps onto the design system's
   four-rung ladder and renders as a `.badge` -- glyph + uppercase label, never
   colour alone. 'neutral' is for values that are genuinely NOT a safety state
   or queue outcome (unknown readiness, low priority), which Law 2 forbids from
   wearing a saturated rung. */
type BadgeTone = 'cleared' | 'monitor' | 'restricted' | 'neutral';

const BADGE_GLYPH: Record<Exclude<BadgeTone, 'neutral'>, string> = {
  cleared: '✓',
  monitor: '◉',
  restricted: '▲',
};

function StatusBadge({ tone, label }: { readonly tone: BadgeTone; readonly label: string }) {
  if (tone === 'neutral') {
    return (
      <span className="badge badge--filed">
        <i>◌</i>
        {label}
      </span>
    );
  }
  return (
    <span className={`badge badge--${tone}`}>
      <i>{BADGE_GLYPH[tone]}</i>
      {label}
    </span>
  );
}

function priorityTone(priority: CoachTask['priority']): BadgeTone {
  if (priority === 'High') return 'restricted';
  if (priority === 'Normal') return 'monitor';
  return 'neutral';
}

function taskStatusTone(status: CoachTask['status']): BadgeTone {
  if (status === 'Open') return 'restricted';
  if (status === 'In Progress') return 'monitor';
  return 'cleared';
}

// WRONGREC-1: a coach review that failed after the coach moved to another
// session or athlete. The ruled words, OD-2026-10-01-003 item 3 (A).
const PREVIOUS_ATHLETE_SEND_FAILED =
  'Something you submitted for the athlete you were on before did not go through. Go back to them and check.';

export default function CoachWorkspace() {
  const newLook = useRoomLook('coachHome') === 'new';
  const [activeTab, setActiveTab] = useState<TabID>('dashboard');
  const activeTabLabel = COACH_TABS.find((tab) => tab.id === activeTab)?.label ?? 'Dashboard';
  const [coachAccountId, setCoachAccountId] = useState('');
  // Whose classes are whose waits on this read: the board says "No class" only once it answered.
  const [accountRead, setAccountRead] = useState<'loading' | 'loaded' | 'failed'>('loading');
  // Try again on a failed account read: the strip stays, its button saying so, until the read answers.
  const [accountRetrying, setAccountRetrying] = useState(false);
  const [reviewSessionId, setReviewSessionId] = useState('');
  // The review picker: which athlete's sessions are listed, and the list
  // itself. 'idle' (no athlete chosen), 'loading', 'loaded' (possibly empty),
  // and 'unavailable' (the read failed) are distinct states on purpose -- an
  // error rendered as an empty list would read as "this athlete has no
  // sessions", which is the fabrication this workspace's tests exist to catch.
  const [reviewAthleteId, setReviewAthleteId] = useState('');
  const [reviewSessions, setReviewSessions] = useState<ReviewableSession[]>([]);
  const [reviewSessionsState, setReviewSessionsState] = useState<'idle' | 'loading' | 'loaded' | 'unavailable'>('idle');
  const [reviewSessionsError, setReviewSessionsError] = useState('');
  // Guards the async session load against athlete switches: a slow response
  // for the previously selected athlete must never render under the current
  // one -- that would attach real sessions to the wrong child's name.
  const reviewAthleteRef = useRef('');
  // The reviews already written on the selected session, read back through
  // /api/pilot/coach-reviews/list before the coach writes another. Same
  // four-state honesty as the session list, and the same stale-response guard:
  // one session's reviews must never render under another session's name.
  const [sessionReviews, setSessionReviews] = useState<SessionReview[]>([]);
  const [sessionReviewsState, setSessionReviewsState] = useState<'idle' | 'loading' | 'loaded' | 'unavailable'>('idle');
  const reviewSessionRef = useRef('');
  const [reviewDecision, setReviewDecision] = useState('approved');
  const [reviewNotes, setReviewNotes] = useState('');
  // The review form as it stands now, read when a save returns (WRONGREC-1).
  const reviewFormRef = useRef({ decision: 'approved', notes: '' });
  // LOSTREPLY-1 (23B-F7): the id of the review send in progress, reused on a retry.
  const reviewSendKeyRef = useRef<{ id: string; session: string; decision: string; notes: string } | null>(null);
  useEffect(() => {
    reviewFormRef.current = { decision: reviewDecision, notes: reviewNotes };
  }, [reviewDecision, reviewNotes]);
  const [reviewSyncMessage, setReviewSyncMessage] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [shadowQueue, setShadowQueue] = useState<ShadowReviewQueueItem[]>([]);
  const [shadowObservations, setShadowObservations] = useState<ShadowObservationItem[]>([]);
  const [shadowQueueUnavailable, setShadowQueueUnavailable] = useState(false);
  // Its own flag for the same reason the queue has one: the combined
  // shadowReadError cannot tell the observation panel that IT is the one
  // that failed, and without this the panel printed "No ... items returned".
  const [shadowObservationsUnavailable, setShadowObservationsUnavailable] = useState(false);
  const [shadowQueueTotal, setShadowQueueTotal] = useState<number | null>(null);
  const shadowReadError = shadowQueueUnavailable || shadowObservationsUnavailable
    ? `SHADOW's ${[shadowQueueUnavailable && 'review queue', shadowObservationsUnavailable && 'notes'].filter(Boolean).join(' and ')} could not be loaded.`
    : '';
  // Queue reads are numbered: an older answer never repaints a newer one.
  const queueReadSeq = useRef(0);
  const queueSettledSeq = useRef(0);
  const notesReadSeq = useRef(0);
  const notesSettledSeq = useRef(0);
  // Cases whose answer was lost: no buttons until a queue read that started
  // after the loss (number above `after`) comes back. `failed`: one did not.
  type IntakeHold = { after: number; failed: boolean };
  const [intakeHeld, setIntakeHeldState] = useState<Record<string, IntakeHold>>({});
  const intakeHeldRef = useRef<Record<string, IntakeHold>>({});
  const updateIntakeHeld = useCallback((next: (current: Record<string, IntakeHold>) => Record<string, IntakeHold>) => {
    intakeHeldRef.current = next(intakeHeldRef.current);
    setIntakeHeldState(intakeHeldRef.current);
  }, []);
  const intakeBusyRef = useRef<string | null>(null);
  // Cases answered 2xx: the status the answer gave, and the number of the last
  // queue read started before it. A read at or below that number says nothing
  // about the case; one that started after the answer wins.
  const intakeAnsweredRef = useRef<Record<string, { at: number; status: ShadowReviewQueueItem['status'] }>>({});
  // Per-item, not a single shared flag: a coach can be resolving one case
  // while a different one's error is still on screen.
  const [intakeActionBusyId, setIntakeActionBusyId] = useState<string | null>(null);
  const [intakeActionErrors, setIntakeActionErrors] = useState<Record<string, string>>({});
  // Athlete pain reports: the one read the list and the floor board share (lane U2-6b-2).
  // Reads every two minutes while the tab is in view, and again on return (REREAD-1).
  const painRead = usePainReports({ refreshMs: COACH_TILES_REFRESH_MS });
  const painReports = painRead.reports;
  // The escalation inbox. Loading, failed, and empty are distinct: a failed
  // read rendered as "no escalations" would tell a coach their athletes are
  // clear when nobody knows.
  const [escalations, setEscalations] = useState<CoachEscalation[]>([]);
  const [escalationsLoading, setEscalationsLoading] = useState(true);
  const [escalationsError, setEscalationsError] = useState('');
  const [escalationAckBusyId, setEscalationAckBusyId] = useState<string | null>(null);
  const [escalationAckErrors, setEscalationAckErrors] = useState<Record<string, string>>({});
  /* Marking a family barrier report handled, or taking the mark back (COACHNEED-1 PR c): one write
     at a time, and a refused or failed one says so beside its report. */
  const [barrierHandledBusyId, setBarrierHandledBusyId] = useState<string | null>(null);
  const [barrierHandledErrors, setBarrierHandledErrors] = useState<Record<string, string>>({});
  const [barrierReports, setBarrierReports] = useState<CoachBarrierReport[]>([]);
  const [barrierReportsTruncated, setBarrierReportsTruncated] = useState(false);
  /* CARDS TO VERIFY (app scrub CF-12; lane 6C7 7b): completions an athlete
     logged on a card this coach issued, waiting for the coach to verify them on
     Cards. One read of the route Cards itself uses (GET /api/pilot/coach/cards:
     a coach gets the cards they issued, inside their own gym). A failed or
     refused read is "error", shown as "?" and "not checked", never as 0. */
  const cardsToVerify = useCardsToVerify();
  const [barrierReportsLoading, setBarrierReportsLoading] = useState(true);
  const [barrierReportsError, setBarrierReportsError] = useState('');
  /* 32B-F5: when the last good read of the family barrier reports was, kept while a later read fails
     so the list stays and says how old it is. Null until a read has succeeded. */
  const [barrierReportsReadAt, setBarrierReportsReadAt] = useState<string | null>(null);
  const [barrierReportsStale, setBarrierReportsStale] = useState(false);
  /* SHARED SESSION NOTES (COACHNEED-1, 23B-F4): today's notes athletes shared
     with their coach, for the needs-you strip. Loading, failed and empty are
     distinct, as for every feed there. */
  const [sharedNotesRead, setSharedNotesRead] = useState<{
    state: 'loading' | 'error' | 'loaded';
    notes: CoachSharedSessionNote[];
    truncated: boolean;
    error: string;
  }>({ state: 'loading', notes: [], truncated: false, error: '' });

  /* The coach's session in progress, from /api/pilot/session-scripts/runs.
     Four states, not two: 'loading' and 'unavailable' must never collapse into
     the same rendering as 'loaded with no run'. "You have nothing running" and
     "nobody could tell whether you have anything running" are opposite answers
     to a coach deciding whether to start a second session over a live one --
     which is exactly why /coach/session-scripts disables its own start button
     while this read is failing. */
  const [liveRun, setLiveRun] = useState<CoachLiveRun | null>(null);
  const [liveRunState, setLiveRunState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  /* The running session is read on mount, on return, and every two minutes while in view
     (BOARDCLASS-1 PR b): `liveRunLastWasNone` = the last good read found none; `liveRunMayBeOld` =
     a later read failed and what shows is the last good answer; `liveReading` = a read is running. */
  const [liveRunLastWasNone, setLiveRunLastWasNone] = useState(false);
  const [liveRunMayBeOld, setLiveRunMayBeOld] = useState(false);
  const [liveReading, setLiveReading] = useState(false);
  // When the run was last read, and how many good reads: the here marks are read again with each.
  const [liveReadAt, setLiveReadAt] = useState('');
  const [liveReadCount, setLiveReadCount] = useState(0);
  // Numbers the reads (an older answer is dropped) and, apart, the TV switch's answers: a read begun
  // before a switch answered still applies, but keeps the switch value the screen has now.
  const liveReadSeq = useRef(0);
  const liveSwitchSeq = useRef(0);
  const liveKnownRunning = useRef(false);
  const [showOnWallBusy, setShowOnWallBusy] = useState(false);
  const [showOnWallError, setShowOnWallError] = useState('');
  /* How many athletes the coach has marked here in that live session (F-067):
     the marks themselves, from /runs/[runId]/athletes. athletes_present is a
     number the coach STATED (at start, or at End Session), shown beside it as
     what it is, never as the marks. */
  const [liveRunMarksRead, setLiveRunMarksRead] = useState<
    | { runId: string; state: 'unavailable' }
    | { runId: string; state: 'loaded'; count: number; old?: boolean }
    | null
  >(null);

  /* Today's classes, from /api/pilot/scheduler. The route filters to the
     classes this coach teaches, scheduled, or covers; nothing is re-scoped
     here. Same three states and the same reason: an empty schedule and an
     unreadable one are different facts about a coach's evening. */
  // Whose each private session is: request id -> athlete id, from the coaching requests the same
  // scheduler read already returns to a coach (SCHED-2 31B-F2). Nothing new is read.
  const [privateSessionAthletes, setPrivateSessionAthletes] = useState<Map<string, string>>(new Map());
  const [todayClassesState, setTodayClassesState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  /* The coach board's classes (BOARDCLASS-1): every class the last good read returned, not only
     today's, so that "today" and "ended" are decided when the board draws and a tablet left open
     overnight does not show yesterday's class. `boardNowMs` is that draw's clock; it moves on a
     good read, on coming back to the front, and on one timeout set for the next moment that
     matters (a class end, or midnight at the gym). */
  const [scheduleClasses, setScheduleClasses] = useState<CoachScheduledClass[]>([]);
  // Who is registered for which class, from the same read (a coach gets them for the classes they run).
  const [scheduleRegistrations, setScheduleRegistrations] = useState<ReadonlyArray<{ class_id: string; athlete_id: string; status: string }>>([]);
  // Each class's register marks, from the same read (a coach gets them for the classes they run; CHALKBOARD-1 PR b3).
  const [scheduleMarks, setScheduleMarks] = useState<ReadonlyArray<{ class_id: string; athlete_id: string; status: RegisterMark }>>([]);
  const [scheduleMayBeOld, setScheduleMayBeOld] = useState(false);
  const [boardNowMs, setBoardNowMs] = useState(() => Date.now());
  // Numbers the reads: an older answer never replaces a newer one.
  const scheduleReadSeq = useRef(0);
  const scheduleLoadedOnce = useRef(false);
  const [scheduleReading, setScheduleReading] = useState(false);

  /* This coach's own staff credentials, from /api/pilot/coach/credentials.
     Read-only here -- uploading is /coach/credentials' job and this hub does
     not duplicate it. A failed read renders as UNAVAILABLE and never as "no
     credentials on file", which a coach would read as "I have none recorded"
     rather than "the platform could not look". */
  const [credentials, setCredentials] = useState<CoachCredentialItem[]>([]);
  const [credentialsState, setCredentialsState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');

  // Dashboard data - Real API
  const [athletes, setAthletes] = useState<Athlete[]>([]);
  const [athletesLoading, setAthletesLoading] = useState(true);
  const [athletesError, setAthletesError] = useState<string | null>(null);
  // Whether ANY reading on the readiness board came from an established
  // method. Starts false so the caveat is present from first paint rather than
  // appearing a moment after the colours do -- the disclaimer must never lag
  // the number it qualifies.
  /* Readings that exist but may not be presented as measurements. Kept so a
     coach sees the judgement and its caveat rather than having it vanish --
     "not a measurement" is not "not written down". */
  const [contextualReadiness, setContextualReadiness] = useState<
    ReadonlyArray<{ athleteId: string; band: string; score: number | null }>
  >([]);
  /* Whether the readiness feed answered. The roster tolerates a failed feed
     by leaving everyone UNKNOWN; the floor's readings gauge must not, or a
     read that never happened shows as "0 of N". */
  const [readinessFeedState, setReadinessFeedState] = useState<'loading' | 'loaded' | 'error'>('loading');
  /* Athletes with their own check-in for the gym's today (F-040). A self-report
     is a reading for the floor's count and chip, never a band. */
  const [checkedInToday, setCheckedInToday] = useState<ReadonlySet<string>>(new Set());

  const [selectedAthleteId, setSelectedAthleteId] = useState<string | null>(null);
  /* Whether the coach PICKED this athlete, as opposed to the roster having
     seeded the first row when it loaded (see loadAthletes). Every other panel
     is happy with the seeded selection -- it is what stops the detail column
     rendering empty on arrival -- but the ring-name takedown below is gated on
     a deliberate act, and a selection nobody made is not one. Without this,
     exactly one child per gym, the alphabetically first with a ring name,
     would carry a live takedown control on every coach's dashboard from first
     paint, for no reason a coach could be told. */
  const [athleteChosenByCoach, setAthleteChosenByCoach] = useState(false);

  /* THE RING-NAME TAKEDOWN, coach side.
     POST /api/pilot/profile/nickname/clear has existed since ring names
     shipped, and until now nothing on any screen called it. A safeguarding
     control with no door is a control this gym does not have: the route's own
     header calls a takedown "an instant undo" for the adults who know the
     child, and the instant part was missing.

     Three pieces of state, all keyed by athlete rather than global, because a
     roster is a list and a coach may be part-way through one row while another
     row is still showing why its attempt failed.

     `nicknameClearArmedId` is the confirm step. A clear is immediate, has no
     undo, and locks the field for NICKNAME_LOCK_HOURS -- a single click on a
     scrolling list of children, on a tablet, in a gym, is the wrong shape for
     that. It is deliberately NOT window.confirm: the sentence a coach needs to
     read names the child and says what the lock does, and a browser dialog
     cannot say either. */
  const [nicknameClearArmedId, setNicknameClearArmedId] = useState<string | null>(null);
  const [nicknameClearBusyId, setNicknameClearBusyId] = useState<string | null>(null);
  const [nicknameClearErrors, setNicknameClearErrors] = useState<Record<string, string>>({});
  /* What the coach is told AFTER it happened, and where the number comes from.
     The row's ring name disappears on success, and a name quietly vanishing is
     not an acknowledgement -- a coach who looked away has no way to tell a
     completed takedown from a row that never had one. This holds the lock the
     SERVER reported (`locked_for_hours` off the response), not the constant
     above: the pre-confirm warning is a prediction and this is a record, and
     the two are allowed to be sourced differently for that reason. */
  const [nicknameClearedHours, setNicknameClearedHours] = useState<Record<string, number | null>>({});

  /* THE SELECTED ATHLETE'S WELLNESS CHECK-IN (A-FIN-03).
     Read only when the coach PICKS an athlete, never for the roster's seeded
     first row: the owner's user for this read is a coach deliberately looking
     at one athlete, and the roster lists the whole gym -- reading the first
     child's wellness on every dashboard load, whether or not anyone looked,
     would be reading a minor's self-report for nobody.

     TWO GUARDS AGAINST THE WRONG CHILD, because one is not enough. The
     AbortController cancels the previous athlete's request the moment another
     is picked; the ref is the check after every await, which still holds when
     a response has already arrived and only its body is left to read (the
     same second suspension point loadReviewSessions documents). And the
     render only draws a read whose athleteId matches the current selection,
     so a stale state can never be painted under a new name. */
  const [wellnessRead, setWellnessRead] = useState<WellnessCheckInRead | null>(null);
  const wellnessAthleteRef = useRef('');
  const wellnessAbortRef = useRef<AbortController | null>(null);

  /* THE SELECTED ATHLETE'S SESSION NOTE (A-FIN-08).
     The athlete has been answering "Anything your coach should know before
     you start?" since A-FIN-01 and no coach screen has ever shown the answer.
     This is that read.

     SAME TRIGGER AS THE WELLNESS READ, FOR THE SAME REASON: a coach's actual
     click on a roster row, never the seeded `selectedAthleteId`. The roster is
     the whole gym, so reading the first child's note on every dashboard load
     would be opening a message a child addressed to a coach, for nobody.

     SEPARATE STATE, SEPARATE CONTROLLER, SEPARATE REF -- not a second field on
     the wellness state. The two reads hit two routes and either can fail on
     its own; sharing a status would let a wellness outage report a note as
     unreadable, and a note outage report a check-in as missing. */
  const [sessionNoteRead, setSessionNoteRead] = useState<SessionNoteRead | null>(null);
  const sessionNoteAthleteRef = useRef('');
  const sessionNoteAbortRef = useRef<AbortController | null>(null);

  /* This coach's own development record: what they said they are working on,
     and what they did about it.

     This used to be `useState<CoachGoal[]>([])` with a comment reading "there
     is no backend feed for coach development goals yet" -- true when it was
     written, and it stopped being true when /api/pilot/coach/development
     shipped. Before that it was three hardcoded goals with invented progress
     percentages, identical for every coach. The list is now the coach's own
     rows and the percentages have nowhere to come from.

     Self-scoped like the credential read beside it: the route takes no
     account id and answers for the caller, so nothing here can widen to a
     colleague's goals. */
  const [coachGoals, setCoachGoals] = useState<CoachDevelopmentGoal[]>([]);
  const [coachActivities, setCoachActivities] = useState<CoachDevelopmentActivity[]>([]);
  const [developmentState, setDevelopmentState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');

  /* One sentence under the KPI row saying whether a session is running.
     Said as a sentence rather than as a tile because a tile is the shape of a
     measurement; this is a state.

     This read used to say "Live session tracking is not built yet." It was
     wrong: pilot.session_script_runs, /api/pilot/session-scripts/runs and
     /coach/session-scripts have carried real server-clocked delivery since the
     run-state migration. A hub telling a coach a capability does not exist is
     the same class of defect as a hub inventing one -- the coach acts on the
     claim either way, and here they would go on working around a feature they
     already have. */
  const sessionStatus = useMemo(() => {
    if (liveRunState === 'loading') {
      return 'Checking whether you have a session in progress...';
    }
    if (liveRunState === 'unavailable') {
      return 'Whether you have a session in progress could not be checked. A live session may be running that is not shown here.';
    }
    if (liveRun) {
      return liveRun.is_paused
        ? `Session in progress, paused at ${formatElapsed(liveRun.elapsed_seconds)}.`
        : `Session in progress -- running ${formatElapsed(liveRun.elapsed_seconds)}.`;
    }
    return 'No session in progress. Session Plans is where a live delivery starts.';
  }, [liveRun, liveRunState]);

  // Attendance/injury/readiness are currently always 'Unknown'/null/'UNKNOWN'
  // (see loadAthletes) -- these counts are real aggregations, but over data
  // that isn't tracked yet, so every stat derived from them below is
  // rendered with an explicit "not tracked" state instead of a bare number.
  // A bare 0 here would read as "confirmed zero injuries," which is false.
  /* trackedAttendanceCount stood here and fed the old "Today's Session"
     panel's Athletes Present row. That row now reads the athletes the coach
     marked here in the live session (F-067, liveRunMarks), so the
     roster-derived count has no reader left.

     A count over the attendance column stood here after it too, and is gone
     with this change rather than repointed at the real feed. It had no
     reader: the summary panel takes the roster size. Now that today's marks
     ARE loaded, such a count would be a NEW claim on the dashboard -- "how
     many of your athletes are in today" -- and one whose denominator invites
     the percentage this lane keeps refusing. The per-athlete mark on each
     roster row is the feature; a gym-wide tally is a decision somebody should
     make deliberately, not a side effect of wiring a feed.

     activeAthletes went the same way and one step earlier, which #898
     recorded: it counted the roster minus Absent and Unknown, over a column
     that was 'Unknown' for everyone, so it counted nobody and told a coach
     with a full roster that none were assigned to them. The panel takes
     athletes.length instead. That reasoning survives this PR; the sentence
     explaining it does not, because it turned on the column having no feed
     and this is the change that gives it one. */
  const injuryFlags = athletes.filter(a => a.injuryFlag).length;
  const injuryTrackingAvailable = athletes.some(a => a.injuryFlag !== null);
  const redReadinessCount = athletes.filter((athlete) => athlete.readiness === 'RED').length;
  const yellowReadinessCount = athletes.filter((athlete) => athlete.readiness === 'YELLOW').length;
  const unknownReadinessCount = athletes.filter((athlete) => athlete.readiness === 'UNKNOWN').length;
  /* "The feed told us something", NOT "somebody has a band".
     This was `athletes.some(a => a.readiness !== 'UNKNOWN')`, which was the
     same question while every reading became a band. Once unvalidated readings
     stopped being promoted, an organization whose scores are ALL staff
     judgements -- which is every organization today -- had no athlete with a
     band, so the tile fell to "No signal": it called a working feed a dead one
     AND took the provenance caveat down with it, since the caveat renders
     inside this branch. "No signal" has to keep meaning no signal. */
  const readinessTrackingAvailable = readinessFeedState !== 'error' && (
    athletes.some((athlete) => athlete.readiness !== 'UNKNOWN')
    || contextualReadiness.length > 0
    // F-040: an athlete's own check-in today is a working feed too; without it
    // the tile said "No fresh readiness check-ins" beside a floor counting them.
    || checkedInToday.size > 0);
  /* How many readings the feed returned, and how many of those may not be
     presented as measurements.
     Counted from the two sources SEPARATELY, because an unvalidated reading no
     longer becomes a band: it leaves the athlete UNKNOWN and lands in
     contextualReadiness instead. Deriving "unvalidated" from the roster the way
     an earlier draft did returned 0 for exactly the rows it was meant to count,
     so the caveat silently stopped rendering the moment the gate started
     working -- the opposite of the intent, and invisible without a test. */
  const bandedReadinessCount = athletes.filter((athlete) => athlete.readiness !== 'UNKNOWN').length;
  const unvalidatedReadinessCount = contextualReadiness.length;
  const trackedReadinessCount = bandedReadinessCount + unvalidatedReadinessCount;
  // The task list is DERIVED from real pending work, not stored: the platform
  // has no coach-task store, and the fabricated five-item list this replaced
  // showed every coach the same stale to-dos with due dates that had already
  // passed (behavioral-audit backlog item). The SHADOW review queue is loaded
  // on mount by loadShadowData; when a real task store exists, this memo is
  // the seam to swap it in.
  const coachTasks = useMemo<CoachTask[]>(
    () => shadowQueue
      .filter((item) => item.status === 'pending_review')
      .map((item) => ({
        id: item.intake_case_id,
        title: `Review intake case: ${item.summary}`,
        when: `In review queue since ${formatGymDateShort(item.updated_at) ?? item.updated_at}`,
        priority: 'High' as const,
        status: 'Open' as const,
      })),
    [shadowQueue],
  );
  /* A task card is read-only (the work is acted on in one place, SHADOW
     Intel; app scrub CF-21): this opens that tab and scrolls to the item. */
  const openShadowIntelItem = (intakeCaseId: string) => {
    setActiveTab('shadow');
    window.setTimeout(() => {
      const el = document.getElementById(`shadow-intel-${intakeCaseId}`);
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
    }, 0);
  };
  const reviewsNeeded = coachTasks.filter(t => t.status === 'Open' && t.title.includes('Review')).length;
  const assignmentsDue = coachTasks.filter(t => t.status === 'Open').length;
  // A missing badge must mean "genuinely nothing pending", never "the queue
  // failed to load" -- assignmentsDue is 0 in both cases, and the Tasks tab's
  // own body already distinguishes them (the "Unable to load" box above).
  // Collapsing that distinction back to silence one UI element up would
  // reproduce the exact false-reassurance failure this file guards against
  // elsewhere (see the readiness/injuryFlag handling).
  const reviewQueueBadge: CoachTabBadge | undefined = shadowQueueUnavailable
    ? { tone: 'restricted', label: 'unavailable' }
    : assignmentsDue > 0
      ? { tone: 'monitor', label: `${assignmentsDue} pending` }
      : undefined;

  /* The wellness read the panel may draw: only one the coach asked for, and
     only for the athlete selected NOW. The loader's guards already keep a
     stale response out of state; this is the last check, at the point where a
     name and a child's answers meet on screen. */
  const wellnessShown = athleteChosenByCoach && wellnessRead && wellnessRead.athleteId === selectedAthleteId
    ? wellnessRead
    : null;
  const wellnessAthleteName = wellnessShown
    ? athletes.find((athlete) => athlete.id === wellnessShown.athleteId)?.name ?? 'this athlete'
    : '';

  /* The session note the panel may draw: its own check, on its own state. The
     note subsection must not go blank because the wellness read happens to be
     for somebody else, and must not draw because the wellness read happens to
     be current -- so the two are never derived from one another. This is the
     last of the three guards, at the point where a child's message to their
     coach and a name meet on screen. */
  const sessionNoteShown = athleteChosenByCoach && sessionNoteRead && sessionNoteRead.athleteId === selectedAthleteId
    ? sessionNoteRead
    : null;

  // Guardian barrier reports. The parent form's copy is "Sent to your
  // child's coach" -- this panel is what makes that true. The server filters
  // to the athletes this coach is authorized for.

  /* Numbered reads (COACHNEED-1 PR c): a Refresh pressed while a "handled" write's re-read is out,
     or the other way round, must not let the older answer land last and show a report as open
     again. Only the newest read sets state. */
  const barrierReportsReadSeq = useRef(0);
  const barrierReportsReadAtRef = useRef<string | null>(null);
  /* COACHHOME-1 (31B-F8): read again on return and every COACH_TILES_REFRESH_MS, as the lists beside
     it are, so a report another coach handled leaves this coach's needs-you count without Refresh.
     A background read (it carries a signal) does not flash "checking" and does not clear a row's
     failure line: a refusal or a "not known" the coach has not read yet stays until the coach acts
     on that row or presses Refresh. */
  const loadBarrierReports = useCallback(async (signal?: AbortSignal) => {
    const mine = ++barrierReportsReadSeq.current;
    const superseded = () => signal?.aborted === true || mine !== barrierReportsReadSeq.current;
    if (!signal) setBarrierReportsLoading(true);
    let refused = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/barrier-reports`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (!response.ok) {
        // A refused read (sign-in ended, access changed) never keeps a list on screen (32B-F5).
        if (response.status === 401 || response.status === 403) refused = true;
        throw new Error('Unable to load family barrier reports');
      }

      const payload = (await response.json()) as {
        barrierReports?: CoachBarrierReport[];
        truncated?: boolean;
      };
      if (superseded()) return;
      setBarrierReports(payload.barrierReports ?? []);
      setBarrierReportsTruncated(payload.truncated === true);
      setBarrierReportsError('');
      setBarrierReportsStale(false);
      const readAt = new Date().toISOString();
      barrierReportsReadAtRef.current = readAt;
      setBarrierReportsReadAt(readAt);
      // A write's failure line belongs to the state it failed against; a fresh read replaces it.
      if (!signal) setBarrierHandledErrors({});
      // 34C-F2: a "not known" line is answered once the list is read; the row now shows what the
      // server stored. A background read still leaves a refusal the coach has not read.
      else setBarrierHandledErrors((prev) => (Object.values(prev).some(isBarrierNotKnownLine)
        ? Object.fromEntries(Object.entries(prev).map(([id, line]) => [id, isBarrierNotKnownLine(line) ? '' : line]))
        : prev));
    } catch (error) {
      if (superseded()) return;
      // Never fall through to the "no reports" line: a coach reading that
      // after a failed read would believe no family had asked for help.
      if (barrierReportsReadAtRef.current && !refused) {
        // A good list was read earlier: keep it and say when (32B-F5, as MedicalRestrictionsPanel does).
        setBarrierReportsStale(true);
      } else {
        barrierReportsReadAtRef.current = null;
        setBarrierReportsStale(false);
        setBarrierReportsReadAt(null);
        setBarrierReportsError(error instanceof Error ? error.message : 'Unable to load family barrier reports');
        setBarrierReports([]);
        setBarrierReportsTruncated(false);
      }
    } finally {
      if (!superseded()) setBarrierReportsLoading(false);
    }
  }, []);

  useRereadOnReturn(loadBarrierReports, { everyMs: COACH_TILES_REFRESH_MS });

  /* Read again on return to the screen and every COACH_TILES_REFRESH_MS, as
     the escalations are (REREAD-1): a note shared, or withdrawn, while the home
     is open shows without a reload, and a tablet left open past gym midnight
     drops yesterday's. A background read (it carries the hook's signal) does
     not flash "checking"; an older answer never lands over a newer one. */
  const sharedNotesReadSeq = useRef(0);
  const loadSharedSessionNotes = useCallback(async (signal?: AbortSignal) => {
    const mine = ++sharedNotesReadSeq.current;
    const superseded = () => signal?.aborted || mine !== sharedNotesReadSeq.current;
    if (!signal) setSharedNotesRead((current) => ({ ...current, state: 'loading' }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/shared-session-notes`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (!response.ok) throw new Error('Unable to load shared session notes');
      const parsed = parseSharedSessionNotes(await response.json());
      if (superseded()) return;
      if (!parsed) throw new Error('Unable to load shared session notes');
      setSharedNotesRead({ state: 'loaded', notes: parsed.notes, truncated: parsed.truncated, error: '' });
    } catch {
      if (superseded()) return;
      // Never "none shared": the strip shows "?" and the failed feed instead.
      setSharedNotesRead({ state: 'error', notes: [], truncated: false, error: 'Unable to load shared session notes' });
    }
  }, []);
  useRereadOnReturn(loadSharedSessionNotes, { everyMs: COACH_TILES_REFRESH_MS });

  /* Whether this coach has a session on the floor right now. Same contract as
     /coach/session-scripts' own check -- { run: null } is a successful answer,
     not a missing resource -- so a null run here means "checked, nothing
     running" and only a thrown read means "unknown". */
  const loadLiveRun = useCallback(async (signal?: AbortSignal) => {
    const seq = ++liveReadSeq.current;
    const switchAtStart = liveSwitchSeq.current;
    setLiveReading(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (!response.ok) {
        throw new Error('live-run');
      }
      const payload = (await response.json()) as { run?: CoachLiveRun | null };
      if (signal?.aborted || seq !== liveReadSeq.current) return;
      const read = payload.run ?? null;
      // The switch answered while this read was out: keep the value on screen, not the read's old one.
      const switchedSince = liveSwitchSeq.current !== switchAtStart;
      setLiveRun((current) => (
        read && switchedSince && current && current.run_id === read.run_id
          ? { ...read, show_on_wall: current.show_on_wall }
          : read
      ));
      setLiveRunState('loaded');
      setLiveReadAt(new Date().toISOString());
      setLiveReadCount((count) => count + 1);
      liveKnownRunning.current = Boolean(payload.run);
      setLiveRunLastWasNone(!payload.run);
      setLiveRunMayBeOld(false);
    } catch {
      if (signal?.aborted || seq !== liveReadSeq.current) return;
      setLiveRunMayBeOld(true);
      // A session already known to be running stays on screen, with its buttons: a failed
      // re-read is not a reason to take them away.
      if (liveKnownRunning.current) return;
      // Never fall through to "no session in progress": a coach reading that
      // after a failed check could start a second delivery over a live one.
      setLiveRun(null);
      setLiveRunState('unavailable');
    } finally {
      if (seq === liveReadSeq.current) setLiveReading(false);
    }
  }, []);

  /* On mount, on return and focus, and every two minutes while in view (CHALKBOARD-1 PR b: the board
     shows the step it is on, so it is at most two minutes old): a session ended or started on another
     device reaches a tablet left on. */
  const reloadLiveRun = useRereadOnReturn(loadLiveRun, { everyMs: COACH_TILES_REFRESH_MS });

  const liveRunId = liveRun?.run_id ?? null;
  useEffect(() => {
    if (!liveRunId) return;
    let current = true;
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(liveRunId)}/athletes`,
          { method: 'GET', credentials: 'include' },
        );
        const payload = (await response.json().catch(() => null)) as { present?: unknown } | null;
        if (!response.ok || !payload || !Array.isArray(payload.present)) throw new Error('marks');
        if (current) setLiveRunMarksRead({ runId: liveRunId, state: 'loaded', count: payload.present.length });
      } catch {
        // Unknown is shown as unknown, never as "nobody here". A re-read of the same run that fails
        // keeps the last good marks, marked old.
        if (current) {
          setLiveRunMarksRead((prior) => (
            prior && prior.runId === liveRunId && prior.state === 'loaded' ? { ...prior, old: true } : { runId: liveRunId, state: 'unavailable' }
          ));
        }
      }
    })();
    return () => {
      current = false;
    };
    // Read again with each good read of the run (every two minutes), so the count below is no older.
  }, [liveRunId, liveReadCount]);
  // A read of another run (or none yet) is still loading for this one.
  // The panel below says "could not be read" for kept marks, as it did before they were read again.
  const liveRunMarks = liveRunMarksRead && liveRunMarksRead.runId === liveRunId
    ? (liveRunMarksRead.state === 'loaded' && liveRunMarksRead.old ? { state: 'unavailable' as const } : liveRunMarksRead)
    : { state: 'loading' as const };

  /* The dashboard's copy of the live screen's Show on TV switch (Jason, Q3:
     "it should be a capability in the coaches dashboard"). Same contract as
     SessionScriptLiveDelivery: the button sends the value it wants, never
     "toggle", so a retried tap cannot flip it back; the state shown is the
     server's, from the response. A run that is no longer live on the server
     is re-read rather than guessed at. */
  const setShowOnWall = useCallback(
    async (show: boolean): Promise<void> => {
      if (!liveRun || showOnWallBusy) return;
      setShowOnWallBusy(true);
      setShowOnWallError('');
      try {
        let response: Response;
        try {
          response = await fetch(
            `${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(liveRun.run_id)}`,
            {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'show_on_wall', show }),
            },
          );
        } catch {
          setShowOnWallError('Network error -- could not confirm the TV switch. Reload to see its real state.');
          return;
        }
        const payload = (await response.json().catch(() => ({}))) as {
          run?: Partial<CoachLiveRun>;
          error?: string;
        };
        if (!response.ok) {
          if (payload.error === 'SESSION_RUN_NOT_LIVE' || payload.error === 'SESSION_RUN_NOT_FOUND') {
            await loadLiveRun();
            return;
          }
          setShowOnWallError(refusalWords({ error: payload.error, status: response.status }));
          return;
        }
        if (payload.run && typeof payload.run.show_on_wall === 'boolean') {
          // A session read begun before this answered carries the old switch: it keeps this value.
          liveSwitchSeq.current += 1;
          setLiveRun((current) => (current ? { ...current, show_on_wall: payload.run!.show_on_wall as boolean } : current));
        }
      } finally {
        setShowOnWallBusy(false);
      }
    },
    [liveRun, showOnWallBusy, loadLiveRun],
  );

  /* Today's classes for this coach. The scheduler route returns the visible
     classes that end after yesterday began (from=, SCHEDWIN-1); the gym-day filter below is presentation, and the gym's zone
     is the one the rest of this platform names dates in (see src/lib/gymTime).
     Comparing with the viewer's local day would put a 7pm class on tomorrow
     for anyone reading from further east. */
  /* A private session is stored as "Private session" (SCHED-1 22B-F1), so two on one day read the
     same. As on the Schedule page (app/schedule/page.tsx, classTitle; SCHED-2 31B-F2), the coach
     reads whose it is and when: "Private session: <athlete>, <time>", the name from the roster
     this page already holds. A name not on it is never shown as an id. This page is coach-only. */
  const scheduledClassTitle = (item: CoachScheduledClass): string => {
    if (!item.coaching_request_id) return item.title;
    const athleteId = privateSessionAthletes.get(item.coaching_request_id);
    const name = (athleteId && athletes.find((athlete) => athlete.id === athleteId)?.name) || 'athlete name not available';
    const time = formatGymTimeOfDay(item.start_at);
    return time ? `${item.title}: ${name}, ${time}` : `${item.title}: ${name}`;
  };

  const loadTodayClasses = useCallback(async (signal?: AbortSignal) => {
    const seq = ++scheduleReadSeq.current;
    setScheduleReading(true);
    try {
      // From the gym day before today (SCHEDWIN-1; Overwatch on #2791): a live session's class is
      // looked up in this answer (stepsTarget, shownClass), and a session tied to an evening class
      // can still run after gym midnight, when its class ended before today began. A session kept
      // busy past the next gym midnight too (only three idle hours close one) loses its class here:
      // the board then names no class for it. Worked out at each read with gym days, never minus
      // 24 hours; no limit if the day cannot be told.
      const day = gymDayIso(addGymDays(new Date(), -1));
      const response = await fetch(`${apiBase()}/api/pilot/scheduler${day ? `?from=${day}` : ''}`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (!response.ok) {
        throw new Error('scheduler');
      }
      const payload = (await response.json()) as {
        classes?: CoachScheduledClass[];
        coaching_requests?: Array<{ request_id: string; athlete_id: string }>;
        registrations?: Array<{ class_id: string; athlete_id: string; status: string }>;
        attendance?: Array<{ class_id: string; athlete_id: string; status: string }>;
      };
      if (signal?.aborted || seq !== scheduleReadSeq.current) return;
      /* Every class the read returned is kept; which are today's, and which have ended, is decided
         when each list draws (classesToday), so a failed read past midnight cannot keep yesterday's
         classes as today's. */
      setScheduleClasses((payload.classes ?? []).filter((item) => item && typeof item.start_at === 'string'));
      setScheduleRegistrations((payload.registrations ?? []).filter((row) => row && typeof row.class_id === 'string' && typeof row.athlete_id === 'string'));
      setScheduleMarks((payload.attendance ?? []).filter((row): row is { class_id: string; athlete_id: string; status: RegisterMark } => (
        !!row && typeof row.class_id === 'string' && typeof row.athlete_id === 'string' && ['present', 'absent', 'excused'].includes(row.status)
      )));
      setScheduleMayBeOld(false);
      setBoardNowMs(Date.now());
      setPrivateSessionAthletes(new Map((payload.coaching_requests ?? []).map((row) => [row.request_id, row.athlete_id])));
      setTodayClassesState('loaded');
      scheduleLoadedOnce.current = true;
    } catch {
      if (signal?.aborted || seq !== scheduleReadSeq.current) return;
      /* A read after a good one keeps the list and says it may be old (BOARDCLASS-1); the first
         read that fails keeps nothing: an empty list would read as "nothing is on tonight", which
         is a scheduling claim this read did not earn. */
      if (scheduleLoadedOnce.current) {
        setScheduleMayBeOld(true);
        setBoardNowMs(Date.now());
        return;
      }
      setTodayClassesState('unavailable');
    } finally {
      if (seq === scheduleReadSeq.current) setScheduleReading(false);
    }
  }, []);

  /* The schedule is read on mount, on return and on focus, and every ten minutes while the page is
     in view (an office cancelling a class at 3 pm must reach a tablet left on); never while hidden.
     Ten, not the two of the lists beside it: this read returns every class from yesterday on. The hook
     drops the older read; the numbering above is kept for the "Try again" button and the timer.
     `reloadClasses` is also what "Try again" calls (BOARDCLASS-1). */
  const reloadClasses = useRereadOnReturn(loadTodayClasses, { everyMs: 10 * 60_000 });
  // Today's classes for the list lower down, decided with the board's clock from the same read.
  /* Worked out once per read or clock change, not on every draw: this page redraws on each letter
     typed in its forms, and `scheduleClasses` holds every class from yesterday on. The short list goes
     to the lower list, the board and the timer. */
  const todayClasses = useMemo(() => classesToday(scheduleClasses, boardNowMs), [scheduleClasses, boardNowMs]);

  // What the board lists and says (src/lib/coachBoardClasses.ts), decided at this draw's clock.
  const classBoard: ClassBoardView = buildClassBoard({
    state: todayClassesState === 'unavailable' ? 'error' : todayClassesState,
    classes: todayClasses,
    accountId: coachAccountId,
    nowMs: boardNowMs,
    titleOf: (item) => scheduledClassTitle(item as CoachScheduledClass),
    mayBeOld: scheduleMayBeOld,
  });

  /* THE STEPS ON THE BOARD (BOARDCLASS-1 PR b). While this coach has a live session the steps are
     that session's (its plan, or none), with or without a class; otherwise the next class this coach
     runs. Until the live-run read has answered nothing is guessed. One plan is read, for that
     choice only (useCoachBoardSteps); the words are src/lib/coachBoardSteps.ts. */
  const stepsTarget: StepsTarget = (() => {
    // After a good read that found no session, a failed one leaves the next class's steps, marked as
    // possibly old; if no read has ever answered, nothing is guessed.
    if (liveRunState === 'unavailable' && !liveRunLastWasNone) return { kind: 'unknown' };
    if (liveRunState === 'loading') return { kind: 'none' };
    if (liveRun) {
      const ran = liveRun.class_id ? scheduleClasses.find((item) => item.class_id === liveRun.class_id) : undefined;
      return { kind: 'live', scriptId: liveRun.script_id, classTitle: ran ? scheduledClassTitle(ran) : null };
    }
    // Whose class it is cannot be told until the account id is known (the lines are then all
    // unmarked): no plan is read for a class that may be another coach's.
    if (coachAccountId.trim() === '') return { kind: 'none' };
    const next = classBoard.lines.find((line) => !line.otherCoach && !line.cancelled);
    return next ? { kind: 'class', scriptId: next.scriptId, classTitle: next.title } : { kind: 'none' };
  })();
  const stepsRead = useCoachBoardSteps(stepsTarget.kind === 'live' || stepsTarget.kind === 'class' ? stepsTarget.scriptId : null);
  const stepsBoard = buildStepsBoard(stepsTarget, stepsRead.read, { sessionMayBeOld: liveRunMayBeOld });
  const retryStepsBoard = () => {
    if (stepsBoard?.retrySession) reloadLiveRun();
    if (stepsBoard?.retrySteps) stepsRead.reload();
  };

  /* THE CLASS THE BOARD SHOWS (CHALKBOARD-1 PR b): the live session's class, or the coach's next
     class today, the same one whose steps are read above. Its seats and who is registered come
     from the same schedule read; nothing new is read. */
  const shownClass: ShownClass | null = (() => {
    const fromLive = liveRun?.class_id ? scheduleClasses.find((item) => item.class_id === liveRun.class_id) : undefined;
    const lineId = liveRun ? fromLive?.class_id : stepsTarget.kind === 'class'
      ? classBoard.lines.find((line) => !line.otherCoach && !line.cancelled)?.id
      : undefined;
    const item = lineId ? scheduleClasses.find((entry) => entry.class_id === lineId) : undefined;
    if (!item) return null;
    const line = classBoard.lines.find((entry) => entry.id === item.class_id);
    const count = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null);
    return {
      id: item.class_id,
      title: line?.title ?? scheduledClassTitle(item),
      time: line?.time ?? '',
      startAt: item.start_at,
      href: line?.href ?? null,
      capacity: count(item.capacity),
      registeredCount: count(item.registered_count),
      // Sent to a coach for the classes they run; for another's, the schedule says nothing.
      // Whose class it is is known only with the account id; until then nobody is taken as registered or not.
      registered: line && !line.otherCoach && coachAccountId.trim() !== ''
        ? new Set(scheduleRegistrations.filter((row) => row.class_id === item.class_id && row.status === 'registered').map((row) => row.athlete_id))
        : null,
      // Its own marks, on the same terms: the schedule says them only for a class this coach runs.
      marks: line && !line.otherCoach && coachAccountId.trim() !== ''
        ? new Map(scheduleMarks.filter((row) => row.class_id === item.class_id).map((row) => [row.athlete_id, row.status] as const))
        : null,
    };
  })();

  /* WHO IS ON THE FLOOR (CHALKBOARD-1 PR b3): one read for the board and the line below it. A present mark
     the schedule reply holds on one of today's classes, not cancelled, with its start: before the start the
     board's tag says "Checked in, class not started" (a family's check-in counts from then). */
  const floorRead = useCoachFloorRead();
  /* WHO IS ON A HOLD OR A RESTRICTION, for a tag on everyone the board draws: the roster, and whoever the floor
     read names who is not on it. The server asks about its own roster; this list only says when somebody is new. */
  const floorNames = floorRead.names.last;
  const safetyTags = useGymSafetyTags(useMemo(
    () => [...athletes.map((athlete) => athlete.id), ...(floorNames ?? []).map((athlete) => athlete.athlete_id)],
    [athletes, floorNames],
  ));
  const todayPresent = useMemo(() => {
    const starts = new Map(todayClasses.filter((item) => item.status !== 'cancelled').map((item) => [item.class_id, item.start_at]));
    return scheduleMarks.flatMap((row) => {
      const startAt = starts.get(row.class_id);
      return row.status === 'present' && startAt ? [{ athleteId: row.athlete_id, startAt }] : [];
    });
  }, [todayClasses, scheduleMarks]);

  /* AFTER CLASS AND NO CLASS (CHALKBOARD-1 PR b2): the day from the same schedule read, nothing new:
     today's classes as worked out above, and the whole list only for the next class (no formatting).
     On a day with no class for this coach the board shows a saying (ruling 8): the quotes library is
     read once, only when the board, drawn on the dashboard tab, first needs it, as components/Chalkboard.tsx reads it; a failed
     read leaves the gym's own sayings. The line is picked once it has settled, with the gym's day in
     the seed, so it changes by the day and not between two looks. */
  const boardDay = buildBoardDay({
    today: todayClasses,
    classes: scheduleClasses,
    accountId: coachAccountId,
    nowMs: boardNowMs,
    titleOf: (item) => scheduledClassTitle(item as CoachScheduledClass),
  });
  const boardView = boardDayView({
    sessionLoaded: liveRunState === 'loaded',
    sessionLive: liveRunState === 'loaded' && liveRun !== null,
    scheduleLoaded: classBoard.state === 'loaded',
    accountLoaded: accountRead === 'loaded',
    day: boardDay,
  });
  const [quotesRead, setQuotesRead] = useState<{ settled: boolean; quotes: LibraryQuote[] | null }>({ settled: false, quotes: null });
  const quotesAsked = useRef(false);
  useEffect(() => {
    if (boardView !== 'none' || activeTab !== 'dashboard' || quotesAsked.current) return;
    quotesAsked.current = true;
    void (async () => {
      let quotes: LibraryQuote[] | null = null;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/quotes?live=1`, { method: 'GET', credentials: 'include' });
        const payload = (await response.json()) as { ok?: boolean; quotes?: LibraryQuote[] };
        if (response.ok && payload.ok === true && Array.isArray(payload.quotes)) quotes = payload.quotes;
      } catch {
        // Unreadable library: the gym's own sayings stand in, which is what they are for.
      }
      setQuotesRead({ settled: true, quotes });
    })();
  }, [boardView, activeTab]);
  const sayingDay = gymDayIso(new Date(boardNowMs)) ?? '';
  const homeSaying = useMemo(
    () => (quotesRead.settled ? boardSaying(quotesRead.quotes, `coach-home-${sayingDay}`) : null),
    [quotesRead, sayingDay],
  );

  /* This coach's own credential record. The route is self-scoped -- it takes
     no account id and answers for the caller -- so nothing here can widen to
     another person's documents, and no document bytes cross this boundary
     (the list response deliberately withholds document_ref). */
  const loadCredentials = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/credentials`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) {
        throw new Error('credentials');
      }
      const payload = (await response.json()) as { items?: CoachCredentialItem[] };
      setCredentials(payload.items ?? []);
      setCredentialsState('loaded');
    } catch {
      // "Not on file" is a claim about the record; this is a failure to read
      // it. A coach must not conclude either way from a broken request.
      setCredentials([]);
      setCredentialsState('unavailable');
    }
  }, []);

  /* TODAY'S MARKS, from pilot.attendance_reconciled by way of its own route.

     A SEPARATE READ FROM THE ROSTER, deliberately. The two fail differently
     and a coach needs the roster whether or not the register loaded: folding
     this into the athletes call would mean one broken query costs both, and
     the athlete list is the more important half. It also means the failure
     state is per-concern, which is what lets the row say "attendance
     unavailable" against a name it can still show.

     A MARK ARRIVES OR IT DOES NOT. Athletes with no row keep 'Unknown',
     which before the register is taken is everyone -- that is the ordinary
     state of a gym at 4pm, not a finding. Only a FAILED read moves anyone to
     'Unavailable', and it moves everyone, because what failed was the
     question and not any one answer. */
  const attendanceReadSeq = useRef(0);
  /* The board's copy of the register (CHALKBOARD-1 PR b): the last good read, kept when a later one
     fails, so a tag can show its last known side with "Last known". The rows below keep saying
     "Register unavailable" after a failed read, as before. */
  const [registerRead, setRegisterRead] = useState<RegisterRead>({ state: 'loading', last: null });
  const loadAttendanceToday = useCallback(async (signal?: AbortSignal) => {
    // Numbered as it starts: an older answer never replaces a newer one (REREAD-3).
    const readNo = ++attendanceReadSeq.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/attendance-today`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (!response.ok) throw new Error('attendance');
      const payload = (await response.json()) as {
        covered?: string[];
        mine?: string[];
        marks?: Array<{ athlete_id: string; status: 'present' | 'absent' | 'excused' }>;
      };
      // An older answer landing after a newer read (one with no signal, from the roster load) is dropped.
      if (signal?.aborted || readNo !== attendanceReadSeq.current) return;
      const byAthlete = new Map(
        (payload.marks ?? []).map((mark) => [mark.athlete_id, mark.status] as const),
      );
      const covered = new Set(payload.covered ?? []);
      setRegisterRead({ state: 'loaded', last: { marks: byAthlete, covered } });
      /* The coach's own athletes, sent only to a coach. Since issue #1480 a
         coach's register covers the whole gym, so "Not your athlete" comes
         from here rather than from `covered`; it only ever says false. */
      const mine = Array.isArray(payload.mine) ? new Set(payload.mine) : null;
      const LABEL = { present: 'Present', absent: 'Absent', excused: 'Excused' } as const;
      setAthletes((prior) => prior.map((ownedOrNot) => {
        const athlete = mine && !mine.has(ownedOrNot.id) ? { ...ownedOrNot, isMine: false } : ownedOrNot;
        const mark = byAthlete.get(athlete.id);
        if (mark) return { ...athlete, attendance: LABEL[mark] };
        /* An athlete the register did not cover was never asked about. This
           roster lists the whole organization; the register is scoped to the
           athletes this coach is cleared for, so for the others there is no
           answer rather than an empty one. */
        if (!covered.has(athlete.id)) return { ...athlete, attendance: 'NotCovered' as const };
        // Covered and unmarked is 'Unknown', never 'Absent'. The register may
        // simply not have been taken yet, and a child who did not train and a
        // child nobody has ticked off look identical from here.
        return { ...athlete, attendance: 'Unknown' as const };
      }));
    } catch {
      if (signal?.aborted || readNo !== attendanceReadSeq.current) return;
      /* Everyone, not just the ones without a mark: the read that failed
         covered the whole roster, so no athlete's attendance on this screen
         rests on anything. Leaving stale marks up would be worse than saying
         so -- a coach would read yesterday's register as today's. */
      setAthletes((prior) => prior.map((athlete) => ({ ...athlete, attendance: 'Unavailable' })));
      setRegisterRead((prior) => ({ state: 'failed', last: prior.last }));
    }
  }, []);

  /* This coach's own development goals and recorded work. Self-scoped in the
     same way as the credential read above -- the route takes no account id. */
  const loadDevelopment = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) {
        throw new Error('development');
      }
      const payload = (await response.json()) as {
        goals?: CoachDevelopmentGoal[];
        activities?: CoachDevelopmentActivity[];
      };
      setCoachGoals(payload.goals ?? []);
      setCoachActivities(payload.activities ?? []);
      setDevelopmentState('loaded');
    } catch {
      // "You have written nothing down" is a claim about the coach; this is a
      // failure to read. A coach who believed the first would re-write a goal
      // they already had.
      setCoachGoals([]);
      setCoachActivities([]);
      setDevelopmentState('unavailable');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadCredentials();
    void loadDevelopment();
  }, [loadCredentials, loadDevelopment]);

  /* The coach board's clock (BOARDCLASS-1). One timeout, for the next class end or midnight at the
     gym, redrawn then; after midnight the schedule is read again. Cleared on unmount. */
  useEffect(() => {
    const next = nextBoardMoment(todayClasses, boardNowMs);
    const timer = setTimeout(() => {
      setBoardNowMs(Date.now());
      if (next.midnight) reloadClasses();
    }, Math.max(0, next.at - Date.now()));
    return () => clearTimeout(timer);
  }, [todayClasses, boardNowMs, reloadClasses]);

  /* The coach's own account: read on opening, and again by the board's Try again when it failed
     (until it answers, which of today's classes are this coach's is not known). */
  const loadAccount = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include' });
      const payload = (await response.json()) as { authenticated?: boolean; account_id?: string };
      if (response.ok && payload.authenticated && payload.account_id) {
        setCoachAccountId(payload.account_id);
        setAccountRead('loaded');
      } else {
        setAccountRead('failed');
      }
    } catch {
      // coachAccountId stays unset; submitCoachReview reports the failure.
      setAccountRead('failed');
    } finally {
      setAccountRetrying(false);
    }
  }, []);
  useEffect(() => {
    // Its state is set only once the read answers, as the loads beside it do.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadAccount();
  }, [loadAccount]);

  /* The readiness board read, one place for the first load and the re-read on return (REREAD-3).
     It only reads and decides; applyReadinessBoard puts the answer on screen. */
  const readReadinessBoard = useCallback(async (signal?: AbortSignal): Promise<ReadinessBoardRead> => {
    try {
      const readinessResponse = await fetch(`${apiBase()}/api/pilot/coach/readiness-board`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (!readinessResponse.ok) return { state: 'error' };
      const board = (await readinessResponse.json()) as {
        items?: Array<{
          athlete_id: string;
          status: 'GREEN' | 'YELLOW' | 'RED';
          score?: number;
          method?: string;
          reliability_status?: string;
          validity_status?: string;
        }>;
        checked_in_today?: string[];
      };
      const items = board.items ?? [];
      /* ITEM 2: AN UNVALIDATED ROW IS NOT PROMOTED TO A BAND.
         GREEN/YELLOW/RED on this roster is an authoritative reading a coach
         acts on -- it drives the alert count, the dot and the floor-plan
         badge. A score whose method nobody established cannot carry that,
         so it does not become one: the athlete stays UNKNOWN, which this
         tile already refuses to read as "clear", and the raw judgement is
         kept beside it so nothing is lost.
         The stored row is untouched. This decides what may be PRESENTED as
         a measurement, not what is kept. */
      const usable = new Set(items
        .filter((entry) => isReadinessMethodValidated({
          method: entry.method ?? 'UNKNOWN',
          reliability_status: entry.reliability_status ?? '',
          validity_status: entry.validity_status ?? '',
        }))
        .map((entry) => entry.athlete_id));
      return {
        state: 'ok',
        checkedIn: new Set(board.checked_in_today ?? []),
        statusByAthlete: new Map(items
          .filter((entry) => usable.has(entry.athlete_id))
          .map((entry) => [entry.athlete_id, entry.status] as const)),
        /* The contextual judgements, preserved with their raw value so a
           coach can still see a colleague wrote something down -- as an
           opinion, under its caveat, never as a rung. */
        contextual: items
          .filter((entry) => !usable.has(entry.athlete_id))
          .map((entry) => ({
            athleteId: entry.athlete_id,
            band: entry.status,
            score: typeof entry.score === 'number' ? entry.score : null,
          })),
      };
    } catch {
      return { state: 'error' };
    }
  }, []);

  // Board reads (the first load's and every re-read) are numbered as they start; the newest answer
  // seen is kept so a first load overtaken by a re-read shows that one, never an older board.
  const readinessReadSeq = useRef(0);
  const newestBoard = useRef<{ seq: number; board: ReadinessBoardRead } | null>(null);
  const applyReadinessBoard = useCallback((board: ReadinessBoardRead) => {
    if (board.state === 'ok') {
      setCheckedInToday(board.checkedIn);
      setContextualReadiness(board.contextual);
      setReadinessFeedState('loaded');
    } else {
      // A failed re-read must not leave an earlier read's check-ins standing;
      // UNKNOWN across the board -- the tile says so instead of claiming zero flags.
      // The staff judgements of that earlier read go too (24E-F7, 19C-F3): left standing they
      // kept the tile on a "0 alerts" count and the floor roster on a "Not validated" mark.
      setCheckedInToday(new Set());
      setContextualReadiness([]);
      setReadinessFeedState('error');
    }
  }, []);

  /* Back in view, and on the floor timer: the board and today's marks are read again so a
     check-in or a mark made elsewhere reaches a coach who has left this open (REREAD-3, 21F-F3).
     Quiet (no "loading" over a board already shown); a failure shows as the first read's does.
     The first read is loadAthletes', so the hook's mount read is skipped. A superseded read lands
     nothing. */
  const readinessMounted = useRef(false);
  const rereadReadiness = useCallback(async (signal: AbortSignal) => {
    if (!readinessMounted.current) {
      readinessMounted.current = true;
      return;
    }
    const mineSeq = ++readinessReadSeq.current;
    const board = await readReadinessBoard(signal);
    if (signal.aborted || mineSeq !== readinessReadSeq.current) return;
    newestBoard.current = { seq: mineSeq, board };
    applyReadinessBoard(board);
    setAthletes((prior) => prior.map((athlete) => {
      const readiness = board.state === 'ok' ? (board.statusByAthlete.get(athlete.id) ?? 'UNKNOWN') : 'UNKNOWN';
      return athlete.readiness === readiness ? athlete : { ...athlete, readiness };
    }));
    await loadAttendanceToday(signal);
  }, [readReadinessBoard, applyReadinessBoard, loadAttendanceToday]);
  const reloadReadiness = useRereadOnReturn(rereadReadiness, { everyMs: COACH_TILES_REFRESH_MS });

  // Fetch athletes for the organization
  const loadAthletes = useCallback(async () => {
    try {
      setAthletesLoading(true);
      setAthletesError(null);
      setReadinessFeedState('loading');
      const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('Failed to load athletes');

      const data = (await response.json()) as { items?: Array<{ athlete_id: string; full_name?: string; gym_status?: string; active_flag?: boolean }> };
      const items = data.items || [];

      // Convert PilotAthlete to Athlete format. Readiness and injury flag have
      // no backend source yet -- do not fabricate them (see the Athlete
      // interface comment). Attendance now HAS one, read separately below, so
      // it starts Unknown and is filled in from the marks that exist. Do not
      // truncate the roster either; a silent slice(0, 3) here would hide real
      // athletes from the coach with no indication anything was cut.
      const athleteList: Athlete[] = items.map((item) => ({
        id: item.athlete_id,
        name: item.full_name || 'Unknown',
        track: item.gym_status || 'Foundations',
        // Marked inactive by an admin (they stay on the roster, F-057). Absent
        // reads as active: only an explicit false is a statement.
        inactive: item.active_flag === false,
        readiness: 'UNKNOWN',
        injuryFlag: null,
        // Today's mark arrives from its own read, below. 'Unknown' is the
        // correct starting value and stays correct for anyone with no mark.
        attendance: 'Unknown'
      }));

      // Faces, from the profile roster. Best-effort and separate on purpose:
      // this call applies the portrait visibility gate per athlete server-side,
      // and if it fails outright every athlete falls back to a plate, which is
      // a finished object rather than a broken row.
      //
      // `scope=organization` because the list above is the whole gym. Without
      // it the route answers only the coach's assigned and covered athletes,
      // and every other row had no ring name or account id -- so the takedown
      // below could never appear on it, although the clear route admits any
      // coach of the gym (issue #1480 C2). Every coach of the gym is inside a
      // child's photo circle too (OD-2026-10-12-016; OWNER_DECISIONS "Teen
      // staff"), so the wider read shows no face the server would not.
      try {
        const facesResponse = await fetch(`${apiBase()}/api/pilot/profile/roster?scope=organization`, {
          method: 'GET',
          credentials: 'include',
        });
        if (facesResponse.ok) {
          const faces = (await facesResponse.json()) as {
            items?: Array<{
              athlete_id: string;
              account_id: string | null;
              initials: string;
              ring_name: string | null;
              photo_available: boolean;
              is_mine?: boolean;
            }>;
          };
          const byAthlete = new Map((faces.items ?? []).map((face) => [face.athlete_id, face]));
          for (const athlete of athleteList) {
            const face = byAthlete.get(athlete.id);
            if (!face) continue;
            athlete.accountId = face.account_id;
            athlete.initials = face.initials;
            athlete.ringName = face.ring_name;
            athlete.photoAvailable = face.photo_available;
            athlete.isMine = face.is_mine;
          }
        }
      } catch {
        // Plates for everyone. Nothing about the roster is degraded by it.
      }

      // Readiness, from the board feed. Best-effort and separate like the
      // faces read: the server returns only athletes with a FRESH check-in,
      // so everyone else stays UNKNOWN -- and a failed feed leaves the whole
      // roster UNKNOWN rather than inventing a color (see the Athlete
      // interface comment: unknown is never clear). The read and its rules
      // live in readReadinessBoard, which the re-read on return shares.
      const mineSeq = ++readinessReadSeq.current;
      let board = await readReadinessBoard();
      if (newestBoard.current && newestBoard.current.seq > mineSeq) board = newestBoard.current.board;
      else newestBoard.current = { seq: mineSeq, board };
      applyReadinessBoard(board);
      if (board.state === 'ok') {
        for (const athlete of athleteList) {
          const status = board.statusByAthlete.get(athlete.id);
          if (status) athlete.readiness = status;
        }
      }

      setAthletes(athleteList);
      setSelectedAthleteId((current) => current || athleteList[0]?.id || current);
      /* Today's marks, after the roster is in state. Sequenced rather than
         fired alongside because it maps over the athletes that were just set;
         started here rather than in its own effect so a roster REFRESH
         re-reads the register too -- otherwise the retry button would leave
         yesterday's marks standing beside today's names. */
      void loadAttendanceToday();
    } catch (error) {
      setAthletesError(error instanceof Error ? error.message : 'Failed to load athletes');
      // The readiness board is read inside this load, so a roster failure is a
      // readiness failure too; left at 'loading' the tile said "No fresh
      // readiness check-ins" about a feed nobody read.
      setCheckedInToday(new Set());
      setContextualReadiness([]);
      setReadinessFeedState('error');
      // Fallback: set empty list but don't block UI
      setAthletes([]);
    } finally {
      setAthletesLoading(false);
    }
  }, [loadAttendanceToday, readReadinessBoard, applyReadinessBoard]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadAthletes();
  }, [loadAthletes]);

  /** Reads the review queue, with its own 15-second deadline; true when it was read. */
  const readShadowQueue = useCallback(async (): Promise<boolean> => {
    const seq = ++queueReadSeq.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/review-projection`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 20 }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error('review queue');
      const queuePayload = (await response.json()) as { queue?: unknown; total?: unknown };
      // A reply without a list is not a queue of none.
      if (!Array.isArray(queuePayload.queue)) throw new Error('review queue');
      if (seq < queueSettledSeq.current) return true;
      queueSettledSeq.current = seq;
      const held = intakeHeldRef.current;
      const answered = intakeAnsweredRef.current;
      intakeAnsweredRef.current = Object.fromEntries(Object.entries(answered).filter(([, note]) => seq <= note.at));
      // The case's own status, not the one its latest event suggests: a
      // later event would make an approved or imported case read as
      // pending and offer Approve and Reject on it.
      const fresh = (queuePayload.queue as ShadowReviewQueueItem[]).map((item) => ({ ...item, status: item.case_status ?? item.status }));
      // A read that started before an answer was lost says nothing about
      // that case: it keeps what the card showed.
      setShadowQueue((prev) => {
        // Likewise a read from before an answer that came back: the card
        // keeps the status that answer gave.
        const readBefore = (id: string) => (held[id] !== undefined && seq <= held[id].after)
          || (answered[id] !== undefined && seq <= answered[id].at);
        const kept = fresh.map((item) => {
          if (!readBefore(item.intake_case_id)) return item;
          const shown = prev.find((card) => card.intake_case_id === item.intake_case_id);
          if (shown) return shown;
          // Off the screen when the answer came: the status it gave still holds.
          const note = answered[item.intake_case_id];
          return note && seq <= note.at ? { ...item, status: note.status } : item;
        });
        // Nor does it take such a case off the screen.
        const missing = prev.filter((shown) => (
          readBefore(shown.intake_case_id) && !kept.some((item) => item.intake_case_id === shown.intake_case_id)
        ));
        return [...kept, ...missing];
      });
      // The projection reports how many cases exist, not just how many it
      // returned. Kept so the panel can say what it is not showing rather
      // than letting a coach believe the queue ends at the last card.
      setShadowQueueTotal(typeof queuePayload.total === 'number' ? queuePayload.total : null);
      // Tracked apart from the notes because the task board is built from the
      // review queue alone: a notes failure must not flag the board.
      setShadowQueueUnavailable(false);
      const released = Object.keys(held).filter((id) => seq > held[id].after);
      if (released.length > 0) {
        setIntakeActionErrors((prev) => ({
          ...prev,
          ...Object.fromEntries(released.map((id) => [id, INTAKE_READ_AGAIN_WORDS])),
        }));
      }
      updateIntakeHeld((current) => Object.fromEntries(Object.entries(current).filter(([, hold]) => seq <= hold.after)));
      return true;
    } catch {
      if (seq >= queueSettledSeq.current) {
        queueSettledSeq.current = seq;
        setShadowQueueUnavailable(true);
      }
      updateIntakeHeld((current) => Object.fromEntries(Object.entries(current).map(([id, hold]) => [id, seq > hold.after ? { ...hold, failed: true } : hold])));
      return false;
    } finally {
      clearTimeout(timer);
    }
  }, [updateIntakeHeld]);

  const readShadowNotes = useCallback(async () => {
    const seq = ++notesReadSeq.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/observation-projection`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 20 }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error('notes');
      const observationPayload = (await response.json()) as { items?: unknown };
      // A reply without a list is not "no notes".
      if (!Array.isArray(observationPayload.items)) throw new Error('notes');
      if (seq < notesSettledSeq.current) return;
      notesSettledSeq.current = seq;
      setShadowObservations(observationPayload.items as ShadowObservationItem[]);
      setShadowObservationsUnavailable(false);
    } catch {
      if (seq < notesSettledSeq.current) return;
      notesSettledSeq.current = seq;
      setShadowObservationsUnavailable(true);
    } finally {
      clearTimeout(timer);
    }
  }, []);

  /** Both reads; says whether the queue was read, and does not wait for the notes. */
  const loadShadowData = useCallback(async (): Promise<boolean> => {
    void readShadowNotes();
    return readShadowQueue();
  }, [readShadowNotes, readShadowQueue]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadShadowData();
  }, [loadShadowData]);

  // The Tasks tab tells a coach to "use the SHADOW tab to act on
  // review-queue items" -- this is that action. /api/pilot/intake/review-action
  // already authorizes 'organization_admin' AND 'coach' for approve/reject
  // (promote is org-admin-only, and not offered here), so this was a pure UI
  // wiring gap, not a new capability. The route's own assertActorCanAccessAthlete
  // scopes a coach to their assigned athletes server-side -- a case outside
  // that scope returns 403, surfaced below rather than silently retried.
  // The escalation inbox read. /api/pilot/escalations already authorizes the
  // coach role and scopes rows server-side (assigned + actively covered
  // athletes, athlete_voice excluded) -- this is UI wiring over an existing
  // capability, exactly like the intake review-action before it.
  // `signal` is given by the re-read below (mount, back in view, every two minutes while in view):
  // that read is quiet (no "loading" over a list already shown), and a superseded one lands nothing.
  // The Refresh and Retry buttons call it with none, as before. A failure shows the same either way.
  // Reads are numbered as they start (REREAD-3, 21E-F2): an older reply, answer or failure, never
  // replaces a newer one, so a timer read begun before the coach pressed Refresh cannot take back
  // what Refresh just showed.
  const escalationsReadSeq = useRef(0);
  const loadEscalations = useCallback(async (signal?: AbortSignal) => {
    const mine = ++escalationsReadSeq.current;
    const superseded = () => signal?.aborted || mine !== escalationsReadSeq.current;
    if (!signal) setEscalationsLoading(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/escalations?status=open`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (!response.ok) {
        throw new Error('Safety escalations could not be loaded.');
      }
      const payload = (await response.json()) as { escalations?: CoachEscalation[] };
      if (superseded()) return;
      const incoming = payload.escalations ?? [];
      // A background read never takes back an acknowledgement this screen has already shown: one
      // begun before the coach's tap must not put the old row back. Refresh and the first read
      // take the list as the server sent it.
      setEscalations((prev) => (signal
        ? incoming.map((row) => {
          const shown = prev.find((item) => item.escalation_id === row.escalation_id);
          return shown && shown.status !== 'open' && row.status === 'open' ? shown : row;
        })
        : incoming));
      setEscalationsError('');
    } catch (error) {
      if (superseded()) return;
      setEscalations([]);
      setEscalationsError(error instanceof Error ? error.message : 'Safety escalations could not be loaded.');
    } finally {
      if (!superseded()) setEscalationsLoading(false);
    }
  }, []);
  useRereadOnReturn(loadEscalations, { everyMs: COACH_TILES_REFRESH_MS });

  /* COACHNEED-1 PR c (23B-F5): mark a family barrier report handled, or take the mark back. The
     list is then read again from the server, so the panel and the count show what was stored, not
     what this tab believes it sent. */
  async function setBarrierReportHandled(noteId: string, handled: boolean) {
    if (barrierHandledBusyId) return;
    setBarrierHandledBusyId(noteId);
    setBarrierHandledErrors((prev) => ({ ...prev, [noteId]: '' }));
    const failed = handled ? 'It was not marked handled. Try again.' : 'The mark was not taken back. Try again.';
    const unknown = handled
      ? 'Not known whether it was marked handled. Check the list before trying again.'
      : 'Not known whether the mark was taken back. Check the list before trying again.';
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/barrier-reports`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note_id: noteId, handled }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (response.ok && payload === null) throw new Error('reply unreadable');
      // 34C-F1: a server error may have come after the write was stored, so it is a lost reply, not "not marked".
      if (response.status >= 500) throw new Error('server error');
      if (!response.ok || !payload?.ok) {
        setBarrierHandledErrors((prev) => ({ ...prev, [noteId]: refusalWords({ error: payload?.error, status: response.status }, {}, failed) }));
        return;
      }
      await loadBarrierReports();
    } catch {
      // COACHHOME-1 (31B-F6): a lost reply does not say the write failed; it may have been stored.
      // Say it is not known, then read the list again. The read is a background one (it carries a
      // signal), so it keeps this line; the row shows what the server stored beside it.
      setBarrierHandledErrors((prev) => ({ ...prev, [noteId]: unknown }));
      await loadBarrierReports(new AbortController().signal);
    } finally {
      setBarrierHandledBusyId(null);
    }
  }

  // Acknowledging is the coach action the server already grants ("I have seen
  // this"); resolving stays admin-only server-side and is not offered here.
  // The row swaps to whatever the SERVER returns -- never to a local guess.
  async function acknowledgeCoachEscalation(escalationId: string) {
    if (escalationAckBusyId) {
      return;
    }
    setEscalationAckBusyId(escalationId);
    setEscalationAckErrors((prev) => ({ ...prev, [escalationId]: '' }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/escalations`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'acknowledge', escalation_id: escalationId }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        escalation?: CoachEscalation;
        error?: string;
      };
      if (!response.ok || !payload.ok || !payload.escalation) {
        setEscalationAckErrors((prev) => ({
          ...prev,
          [escalationId]: refusalWords({ error: payload.error }, {}, 'The escalation could not be acknowledged. Try again.'),
        }));
        return;
      }
      const acknowledged = payload.escalation;
      setEscalations((prev) => prev.map((item) => (
        item.escalation_id === escalationId ? acknowledged : item
      )));
    } catch {
      setEscalationAckErrors((prev) => ({
        ...prev,
        [escalationId]: 'Network error -- the escalation was not acknowledged. Please try again.',
      }));
    } finally {
      setEscalationAckBusyId(null);
    }
  }

  // Sends the status the card showed (expected_status); the server refuses
  // (409) when the case has moved since. Only a 4xx is a refusal: a dropped
  // connection or a 5xx is not known, and the queue is read again.
  async function actOnIntakeCase(intakeCaseId: string, action: 'approve' | 'reject', shownStatus: ShadowReviewQueueItem['status']) {
    if (intakeBusyRef.current) {
      return;
    }

    intakeBusyRef.current = intakeCaseId;
    setIntakeActionBusyId(intakeCaseId);
    // Only while the mark is still this case's: by the time a re-read lands,
    // another case may be the one being sent.
    // Once per send: the same case may be sent again before this one's
    // re-read lands, and that send's mark is not this one's to clear.
    let released = false;
    const releaseBusy = () => {
      if (released) return;
      released = true;
      if (intakeBusyRef.current !== intakeCaseId) return;
      intakeBusyRef.current = null;
      setIntakeActionBusyId(null);
    };
    setIntakeActionErrors((prev) => ({ ...prev, [intakeCaseId]: '' }));

    // One deadline on the whole request, body included: past it the answer is lost.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      let response: Response | null = null;
      try {
        response = await fetch(`${apiBase()}/api/pilot/intake/review-action`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ intake_case_id: intakeCaseId, action, expected_status: shownStatus }),
          signal: controller.signal,
        });
      } catch {
        response = null;
      }

      if (!response || response.status >= 500) {
        setIntakeActionErrors((prev) => ({ ...prev, [intakeCaseId]: 'It is not known whether this went through. The queue is being read again; check the case before acting again.' }));
        // This case waits for a read that starts from here; the others can be acted on.
        updateIntakeHeld((current) => ({ ...current, [intakeCaseId]: { after: queueReadSeq.current, failed: false } }));
        clearTimeout(timer);
        releaseBusy();
        await loadShadowData();
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; status?: string; error?: string };
      clearTimeout(timer);
      if (!response.ok) {
        const refusedStatus = response.status;
        setIntakeActionErrors((prev) => ({ ...prev, [intakeCaseId]: refusalWords({ error: payload.error, status: refusedStatus }) }));
        // The case moved since this card read it: show what it is now.
        if (response.status === 409) {
          releaseBusy();
          await loadShadowData();
        }
        return;
      }

      // A 2xx is done, whatever its body.
      const nextStatus = payload.status ?? (action === 'approve' ? 'approved' : 'rejected');
      if (nextStatus === 'approved' || nextStatus === 'rejected') {
        intakeAnsweredRef.current = { ...intakeAnsweredRef.current, [intakeCaseId]: { at: queueReadSeq.current, status: nextStatus } };
        setShadowQueue((prev) => prev.map((item) => (
          item.intake_case_id === intakeCaseId ? { ...item, status: nextStatus } : item
        )));
      }
    } finally {
      clearTimeout(timer);
      releaseBusy();
    }
  }

  /**
   * Clear an athlete's ring name.
   *
   * The server decides whether this coach may: POST
   * /api/pilot/profile/nickname/clear runs assertViewerMayReachSubject and
   * then requires organization admin, coach_of_subject or guardian_of_subject,
   * and answers a refusal as a hidden 404. Nothing is re-decided here. What
   * this screen contributes is that the control is only OFFERED where it can
   * work -- the faces read that supplies `ringName` is the coach's own roster,
   * and decideRingName only returns a name to someone the ring name is already
   * visible to -- so a coach is not handed a button whose only outcome is a
   * refusal about a child they cannot see.
   *
   * On success the row's ring name is dropped locally rather than the roster
   * being refetched. The refetch would be honest too, but it is a four-request
   * reload of a list the coach is standing in the middle of, and the one fact
   * that changed is known exactly.
   */
  async function clearRingName(athleteId: string, accountId: string) {
    if (nicknameClearBusyId) return;

    setNicknameClearBusyId(athleteId);
    setNicknameClearErrors((prev) => ({ ...prev, [athleteId]: '' }));

    try {
      const response = await fetch(`${apiBase()}/api/pilot/profile/nickname/clear`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account_id: accountId }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        locked_for_hours?: number;
      };

      if (!response.ok || !payload.ok) {
        /* A 404 here is the route's hidden-not-found, which is what it answers
           BOTH for "no such athlete" and for "you are not allowed to". It is
           deliberately not decoded into either -- guessing would either accuse
           a coach of overreach or tell them a child does not exist, and only
           one of those is true. */
        setNicknameClearErrors((prev) => ({
          ...prev,
          [athleteId]: refusalWords({ error: payload.error }, {}, 'The ring name was not cleared. Ask an organization admin.'),
        }));
        return;
      }

      setAthletes((prev) => prev.map((athlete) => (
        athlete.id === athleteId ? { ...athlete, ringName: null } : athlete
      )));
      /* Number.isFinite, not `?? NICKNAME_LOCK_HOURS`. A response that did not
         carry the lock is a response that did not say how long -- substituting
         the client's own constant would put a duration in front of a coach
         that no server ever stated, which is the whole failure mode this
         platform keeps writing comments about. Absent stays absent, and the
         rendering below says "cleared" without a number. */
      const lockedHours = payload.locked_for_hours;
      setNicknameClearedHours((prev) => ({
        ...prev,
        [athleteId]: typeof lockedHours === 'number' && Number.isFinite(lockedHours) ? lockedHours : null,
      }));
      setNicknameClearArmedId(null);
    } catch {
      setNicknameClearErrors((prev) => ({
        ...prev,
        [athleteId]: 'Network error -- the ring name was NOT cleared. Please try again.',
      }));
    } finally {
      setNicknameClearBusyId(null);
    }
  }

  /* GET /api/pilot/coach/athlete-check-in decides, server-side, whether this
     coach may see this athlete at all: since issue #1480 (OD-2026-10-11-007)
     any coach of the athlete's gym, or an organization admin (that replaced
     OD-2026-10-05-024 ruling 2).

     A 403 is an expected outcome, not a bug -- an athlete outside this
     organization, or one who has been deleted -- so it keeps its own plain
     sentence and is never softened into "no check-in". The status of any
     other failure goes to the console, not to the coach: a bare "500" tells a
     coach nothing they can act on. */
  const loadWellnessCheckIn = useCallback(async (athleteId: string) => {
    wellnessAbortRef.current?.abort();
    const controller = new AbortController();
    wellnessAbortRef.current = controller;
    wellnessAthleteRef.current = athleteId;
    setWellnessRead({ status: 'loading', athleteId });

    const superseded = () => controller.signal.aborted || wellnessAthleteRef.current !== athleteId;

    /* Body mass comes from its own route (coach/athlete-body-mass), which adds
       a youth rule behind the same assigned-coach gate. Fetched beside the
       check-in and never allowed to fail or delay it: any refusal or error is
       simply no weight shown. */
    const bodyMassRead = fetch(
      `${apiBase()}/api/pilot/coach/athlete-body-mass?athlete_id=${encodeURIComponent(athleteId)}`,
      { method: 'GET', credentials: 'include', signal: controller.signal },
    )
      .then(async (response): Promise<CoachBodyMass | 'unavailable' | null> => {
        // A 403 is the athlete-level refusal the check-in read reports on its
        // own; anything else that fails is a weight read that did not happen,
        // which is NOT "no weight" -- a flag may be sitting unread.
        if (response.status === 403) return null;
        if (!response.ok) return 'unavailable';
        const payload = (await response.json()) as { body_mass?: unknown; can_correct?: unknown };
        if (payload.body_mass === null) return null;
        const parsed = parseCoachBodyMass(payload.body_mass, payload.can_correct);
        return parsed === 'none' ? null : parsed ?? 'unavailable';
      })
      .catch((): 'unavailable' | null => (controller.signal.aborted ? null : 'unavailable'));

    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/athlete-check-in?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include', signal: controller.signal },
      );
      if (superseded()) {
        return;
      }
      if (response.status === 403) {
        setWellnessRead({ status: 'no_access', athleteId });
        return;
      }
      if (!response.ok) {
        throw new Error('wellness check-in read failed', { cause: { status: response.status } });
      }
      const payload = (await response.json()) as unknown;
      // The second suspension point: the coach may have picked someone else
      // while the body was being read.
      if (superseded()) {
        return;
      }
      /* `today` must be PRESENT to mean anything. A body without it is not
         "no check-in" -- `payload.today ?? null` would make it one -- it is a
         response this screen does not understand. */
      const parsed = payload && typeof payload === 'object' && 'today' in payload
        ? parseCoachCheckIn((payload as { today: unknown }).today, athleteId)
        : 'unreadable';
      if (parsed === 'unreadable') {
        throw new Error('wellness check-in response unreadable');
      }
      const holdWarning = parseCoachHoldWarning((payload as { hold_warning?: unknown }).hold_warning);
      setWellnessRead({ status: 'loaded', athleteId, today: parsed, bodyMass: null, holdWarning });
      // The weight joins the panel when it arrives; a slow weight read never
      // holds the check-in on "loading".
      const bodyMass = await bodyMassRead;
      if (superseded() || bodyMass === null) {
        return;
      }
      setWellnessRead((current) => (current?.status === 'loaded' && current.athleteId === athleteId
        ? { ...current, bodyMass }
        : current));
    } catch (error) {
      if (superseded()) {
        return;
      }
      console.error({ event: 'coach-wellness-check-in-load-failed', error });
      setWellnessRead({ status: 'unavailable', athleteId });
    }
  }, []);

  // A request still in flight when the workspace goes away is cancelled
  // rather than left to resolve into a component that no longer exists.
  useEffect(() => {
    const aborts = wellnessAbortRef;
    return () => {
      aborts.current?.abort();
    };
  }, []);

  /* GET /api/pilot/coach/athlete-session-note decides, server-side, whether
     this staff member may read this athlete's note at all: the athlete's coach
     of record, a coach with a live coverage grant, or an organization admin
     (OD-2026-10-05-024 ruling 2, superseding OD-2026-09-25-003).

     NOT /api/pilot/sessions/list. That route carries the whole session record
     behind the narrower coach-of-record-or-coverage gate, so widening it for
     one note would have widened RPE and completion state with it. It is
     untouched, and this screen does not ask it for the note.

     EVERY FAILURE IS ONE STATE, including a 403 -- see SessionNoteRead for
     why the refusal is not given a second sentence here. The status goes to
     the console rather than the screen: a bare "500" is nothing a coach on
     the floor can act on, and it is exactly what someone diagnosing the read
     needs. */
  const loadSessionNote = useCallback(async (athleteId: string, options: { background?: boolean } = {}) => {
    sessionNoteAbortRef.current?.abort();
    const controller = new AbortController();
    sessionNoteAbortRef.current = controller;
    sessionNoteAthleteRef.current = athleteId;
    // A background re-read (SESSNOTE-1, 28C-F3) keeps what is on screen until
    // its answer lands: no "loading" flash. Its failure still lands in the
    // unavailable state below, never in "no note" -- a read that did not land
    // is never shown as a withdrawal.
    if (!options.background) setSessionNoteRead({ status: 'loading', athleteId });

    /* THE SECOND CONJUNCT IS REDUNDANT TODAY, AND THAT IS LOAD-BEARING.
       sessionNoteAthleteRef is written in exactly one place -- the line above,
       inside this loader -- and this loader aborts its predecessor before
       reaching it. So the ref cannot move without an abort, and
       signal.aborted is already true wherever the identity check would fire.
       A mutation that removes the identity half alone therefore survives: no
       test can distinguish them, and none should be contrived to.

       It stays as defence in depth, but the redundancy depends entirely on
       that one-writer invariant. If a second writer to the ref ever appears,
       or the abort stops preceding it, this check becomes the only thing
       standing between a late response for one child and another child's name
       on screen -- and it will need a test of its own that day. */
    const superseded = () => controller.signal.aborted || sessionNoteAthleteRef.current !== athleteId;

    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/athlete-session-note?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include', signal: controller.signal },
      );
      if (superseded()) {
        return;
      }
      if (!response.ok) {
        throw new Error('session note read failed', { cause: { status: response.status } });
      }
      const payload = (await response.json()) as unknown;
      // The second suspension point: the coach may have picked someone else
      // while the body was being read, and a note is the one thing on this
      // panel that is addressed to a person rather than measured about one.
      if (superseded()) {
        return;
      }
      const parsed = payload && typeof payload === 'object' && 'today' in payload
        ? parseSessionNote((payload as { today: unknown }).today)
        : 'unreadable';
      if (parsed === 'unreadable') {
        throw new Error('session note response unreadable');
      }
      // Only an explicit true says a run is under way; a body without it is
      // read as before, so an older server keeps the older sentence.
      const sessionRunning = parsed === null && (payload as { session_running?: unknown }).session_running === true;
      setSessionNoteRead({ status: 'loaded', athleteId, today: parsed, sessionRunning });
    } catch (error) {
      if (superseded()) {
        return;
      }
      console.error({ event: 'coach-session-note-load-failed', error });
      setSessionNoteRead({ status: 'unavailable', athleteId });
    }
  }, []);

  // Its own cleanup, because it is its own request.
  useEffect(() => {
    const aborts = sessionNoteAbortRef;
    return () => {
      aborts.current?.abort();
    };
  }, []);

  /* THE PANEL FOLLOWS A WITHDRAWAL (SESSNOTE-1, 28C-F3; OD-2026-09-25-001
     item 6). No timer of its own (Overwatch ruling: no new polling): it
     re-reads in the background when the coach comes back to the page, and
     when the needs-you list's own re-read shows that athlete's shared note
     changed. The pick already read it, so the hook's first call for an
     athlete is skipped rather than doubled. */
  const sessionNoteShownAthleteId = sessionNoteShown ? sessionNoteShown.athleteId : null;
  const sessionNoteRereadFor = useRef<string | null>(null);
  const rereadShownSessionNote = useCallback(async () => {
    if (!sessionNoteShownAthleteId) return;
    if (sessionNoteRereadFor.current !== sessionNoteShownAthleteId) {
      sessionNoteRereadFor.current = sessionNoteShownAthleteId;
      return;
    }
    await loadSessionNote(sessionNoteShownAthleteId, { background: true });
  }, [sessionNoteShownAthleteId, loadSessionNote]);
  useRereadOnReturn(rereadShownSessionNote);

  const sharedNoteSeenFor = useRef<{ athleteId: string | null; key: string | null }>({ athleteId: null, key: null });
  useEffect(() => {
    const key = sharedNotesRead.state === 'loaded'
      ? sharedNotesRead.notes
        .filter((shared) => shared.athlete_id === sessionNoteShownAthleteId)
        .map((shared) => `${shared.session_started_at}\u0000${shared.note}`)
        .join('\u0001')
      : null;
    const seen = sharedNoteSeenFor.current;
    // A failed or loading needs-you read says nothing about the note, so the
    // last LOADED answer is kept to compare the next one with; otherwise one
    // failed read would hide a withdrawal that lands meanwhile.
    if (key === null && seen.athleteId === sessionNoteShownAthleteId) return;
    sharedNoteSeenFor.current = { athleteId: sessionNoteShownAthleteId, key };
    if (!sessionNoteShownAthleteId || key === null) return;
    if (seen.athleteId === sessionNoteShownAthleteId && seen.key !== null && seen.key !== key) {
      void loadSessionNote(sessionNoteShownAthleteId, { background: true });
    }
  }, [sharedNotesRead, sessionNoteShownAthleteId, loadSessionNote]);

  // The review picker's session read. GET /api/pilot/sessions/list is the
  // existing per-athlete session read; its own requireRole +
  // assertActorCanAccessAthlete decide, server-side, whether this coach may
  // see this athlete's sessions at all. The roster select below deliberately
  // offers the whole gym (that is what /api/pilot/athletes/list returns to a
  // coach, by design), so a refusal here is an expected outcome, not an edge
  // case: it is surfaced verbatim rather than softened into an empty list.
  const loadReviewSessions = useCallback(async (athleteId: string) => {
    setReviewSessionsState('loading');
    setReviewSessionsError('');
    setReviewSessions([]);

    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/sessions/list?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' },
      );
      /* THE CHECK IS REPEATED AFTER EVERY await, NOT ONLY AFTER THE FETCH.
         Reading the body is a second suspension point, and a coach who
         changes athlete during it used to get the previous athlete's session
         list rendered under the new athlete's name -- one athlete's training
         record attributed to another, which is the failure this guard exists
         to prevent and the one it did not cover. Every state-setting branch
         below is now downstream of a check that no await follows. */
      if (reviewAthleteRef.current !== athleteId) {
        return;
      }

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        if (reviewAthleteRef.current !== athleteId) {
          return;
        }
        setReviewSessionsError(refusalWords({ error: payload.error }, {}, 'Sessions could not be loaded.'));
        setReviewSessionsState('unavailable');
        return;
      }

      const payload = (await response.json()) as { items?: unknown[] };
      if (reviewAthleteRef.current !== athleteId) {
        return;
      }
      // The list route orders by date alone, which cannot separate two
      // sessions on the same day; the athlete workspace re-orders the same
      // read on created_at for the same reason.
      const sessions = (payload.items ?? [])
        .map(normalizeReviewableSession)
        .filter((session): session is ReviewableSession => session !== null)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      setReviewSessions(sessions);
      setReviewSessionsState('loaded');
    } catch {
      if (reviewAthleteRef.current !== athleteId) {
        return;
      }
      setReviewSessionsError('Network error -- sessions could not be loaded.');
      setReviewSessionsState('unavailable');
    }
  }, []);

  // The read-back: what has already been said about this session, fetched
  // before the coach says more. /api/pilot/coach-reviews/list applies its own
  // session->athlete access check server-side; a refusal or failure here is
  // shown as such, never as "no reviews yet".
  const loadSessionReviews = useCallback(async (sessionId: string) => {
    // A read for a session that is no longer open would raise "Checking..."
    // under whatever is open now and never lower it (16D-F3).
    if (reviewSessionRef.current !== sessionId) return;
    setSessionReviewsState('loading');
    setSessionReviews([]);
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach-reviews/list?session_id=${encodeURIComponent(sessionId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (reviewSessionRef.current !== sessionId) {
        return;
      }
      if (!response.ok) {
        setSessionReviewsState('unavailable');
        return;
      }
      const payload = (await response.json()) as { items?: unknown[] };
      // Same second suspension point, same re-check: reviews written about
      // one session must not appear under another.
      if (reviewSessionRef.current !== sessionId) {
        return;
      }
      setSessionReviews(
        (payload.items ?? [])
          .map(normalizeSessionReview)
          .filter((review): review is SessionReview => review !== null),
      );
      setSessionReviewsState('loaded');
    } catch {
      if (reviewSessionRef.current !== sessionId) {
        return;
      }
      setSessionReviewsState('unavailable');
    }
  }, []);

  function selectReviewSession(sessionId: string) {
    // WRONGREC-1 (4A-F2): notes and a decision written about one session do
    // not ride onto another. Picking the first session keeps what was typed.
    if (reviewSessionRef.current && reviewSessionRef.current !== sessionId) {
      setReviewDecision('approved');
      setReviewNotes('');
      setReviewSyncMessage('');
    }
    setReviewSessionId(sessionId);
    reviewSessionRef.current = sessionId;
    if (sessionId) {
      void loadSessionReviews(sessionId);
    } else {
      setSessionReviews([]);
      setSessionReviewsState('idle');
    }
  }

  function selectReviewAthlete(athleteId: string) {
    // WRONGREC-1 (4A-F2): the review form belongs to the athlete it was
    // written for, so it starts empty for the next one. What was typed
    // before the first athlete was picked stays.
    if (reviewAthleteRef.current && reviewAthleteRef.current !== athleteId) {
      setReviewDecision('approved');
      setReviewNotes('');
    }
    setReviewAthleteId(athleteId);
    reviewAthleteRef.current = athleteId;
    // A session belongs to exactly one athlete: switching athletes always
    // clears the selection so a stale session_id can never be submitted
    // under the newly selected athlete's name. The read-back panel clears
    // with it -- it describes the cleared session, not the new athlete.
    setReviewSessionId('');
    reviewSessionRef.current = '';
    setSessionReviews([]);
    setSessionReviewsState('idle');
    setReviewSyncMessage('');
    if (athleteId) {
      void loadReviewSessions(athleteId);
    } else {
      setReviewSessions([]);
      setReviewSessionsState('idle');
      setReviewSessionsError('');
    }
  }

  async function submitCoachReview() {
    // The endpoint treats a known review_id as the same review (LOSTREPLY-1,
    // 23B-F7), so the id is kept per intended send: made when a send starts,
    // reused on a retry of the same session, decision and notes after a lost
    // reply, and dropped after a confirmed save.
    if (reviewSubmitting) {
      return;
    }

    setReviewSyncMessage('');

    if (!reviewSessionId.trim()) {
      setReviewSyncMessage('Select a session to review.');
      return;
    }

    if (!coachAccountId.trim()) {
      setReviewSyncMessage('Coach account session not found.');
      return;
    }

    const now = new Date().toISOString();
    const submittedSession = reviewSessionId.trim();
    const sentDecision = reviewDecision;
    const sentNotes = reviewNotes;
    const held = reviewSendKeyRef.current;
    const reviewId = held
      && held.session === submittedSession
      && held.decision === sentDecision
      && held.notes === sentNotes
      ? held.id
      : `review_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    reviewSendKeyRef.current = { id: reviewId, session: submittedSession, decision: sentDecision, notes: sentNotes };
    // WRONGREC-1: an answer that lands after the coach moved to another
    // session or athlete is not shown as theirs. A failure says so in the
    // ruled words (OD-2026-10-01-003 item 3, A); a success shows nothing.
    const stillOnSubmitted = () => reviewSessionRef.current === submittedSession;
    const showResult = (text: string, failed: boolean) => {
      if (stillOnSubmitted()) setReviewSyncMessage(text);
      else if (failed) setReviewSyncMessage(PREVIOUS_ATHLETE_SEND_FAILED);
    };

    setReviewSubmitting(true);
    try {
      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/coach-reviews`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            review_id: reviewId,
            session_id: submittedSession,
            coach_id: coachAccountId,
            decision: sentDecision,
            notes: sentNotes || 'Coach review from Coach Workspace',
            approved_flag: sentDecision === 'approved',
            created_at: now,
            updated_at: now,
          }),
        });
      } catch {
        showResult('Network error -- coach review was not saved. Please try again.', true);
        return;
      }

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({ error: 'Coach review was not saved.' }))) as { error?: string };
        showResult(refusalWords({ error: payload.error }, {}, 'Coach review was not saved.'), true);
        return;
      }

      reviewSendKeyRef.current = null;
      // The review's id is the database's business, not the coach's (F-072).
      showResult('Coach review saved.', false);
      // Close the loop: the review just written comes back from the server's
      // own read, so the panel shows what was actually stored, not what this
      // tab believes it sent. Only while that session is still the one open;
      // then the form is emptied too, so a second press does not repeat the
      // same notes (16D-F2). Only while the form still holds what was sent:
      // a decision or notes changed while the save was out stay, both of them
      // (WRONGREC-1 PR b).
      if (stillOnSubmitted()) {
        playGymSound('stamp');
        const current = reviewFormRef.current;
        if (current.decision === sentDecision && current.notes === sentNotes) {
          setReviewDecision('approved');
          setReviewNotes('');
        }
        void loadSessionReviews(submittedSession);
      }
    } finally {
      setReviewSubmitting(false);
    }
  }

  /* THE FLOOR VIEW'S QUEUE, built from what this component already holds.
     Built here, after every loader is declared, so the retry callbacks below
     never reference a loader before its declaration.
     CoachFloorFocus reads nothing itself; everything it shows is derived here
     from the same state the report panels below render, so the two can never
     disagree. Safety first: open escalations, then pain reports (in the
     server's order, highest severity first), then family barrier reports
     (newest first). Acknowledged escalations have been seen and leave the
     queue; they stay listed in the panel below. */
  /* A pain report a coach has marked reviewed (DR-25, OD-2026-11-23-002) is
     not waiting on anyone (RESTRICT-1, 20B-F3): it leaves the Needs You count
     and the pager. The Pain reports panel still lists it, marked reviewed. A
     review made on this page reaches the count at the list's next read.
     A list cut short whose every row read is reviewed cannot say none are
     waiting: rows past the cut were never read. That count and pager feed are
     not checked, never 0. */
  const waitingPainReports = painReports.filter((report) => report.reviewed === null);
  const painUnreadPastCut = painRead.truncated && waitingPainReports.length === 0;
  const PAIN_CUT_ALL_REVIEWED = 'Every pain report read is reviewed, but more matched than were read; those may still be waiting.';
  const floorFocusItems: FocusItem[] = (() => {
    const queue: FocusItem[] = [];
    for (const escalation of escalations) {
      if (escalation.status !== 'open') continue;
      const athleteName = athletes.find((athlete) => athlete.id === escalation.athlete_id)?.name;
      queue.push({
        id: `escalation:${escalation.escalation_id}`,
        kind: 'Safety escalation',
        urgent: true,
        title: athleteName ?? `Athlete ID ${escalation.athlete_id}`,
        meta: `${ESCALATION_SOURCE_LABEL[escalation.source_type] ?? escalation.source_type} · ${painReportTime(escalation.created_at)}`,
        badge: { tone: painSeverityTone(escalation.severity), label: escalationBadgeLabel(escalation) },
        details: [],
        body: escalation.reason,
        note: 'Acknowledging says you have seen it. Closing it out is an admin decision and happens on the admin escalations console.',
        acknowledge: {
          busy: escalationAckBusyId === escalation.escalation_id,
          disabled: escalationAckBusyId !== null,
          onAcknowledge: () => void acknowledgeCoachEscalation(escalation.escalation_id),
          error: escalationAckErrors[escalation.escalation_id],
        },
      });
    }
    for (const report of waitingPainReports) {
      queue.push({
        id: `pain:${report.nearMissId}`,
        kind: 'Pain report',
        urgent: true,
        title: report.athleteName ?? 'Athlete name unavailable',
        meta: `Athlete ID ${report.athleteId} · recorded ${painReportTime(report.recordedAt)}`,
        badge: {
          tone: painSeverityTone(report.severity),
          // The number only (#1528); the stored severity still sets the tone.
          label: painScoreLabel(report.painScore),
        },
        details: [
          { label: 'Body location', value: report.location ?? painDetailAbsent(report.reporter), muted: !report.location },
          { label: 'Pain type', value: report.painType ?? painDetailAbsent(report.reporter), muted: !report.painType },
          { label: painObservedLabel(report.reporter), value: painReportTime(report.observedAt), muted: !report.observedAt },
          { label: 'Recorded', value: painReportTime(report.recordedAt), muted: !report.recordedAt },
        ],
        note: PAIN_PROVENANCE[report.reporter],
        // The Decision Loop opens on this athlete (#1474 item 5); the id is
        // handed over in page memory, not put in the address.
        link: { href: '/coach/decision-loop', label: 'Record what you did', athleteId: report.athleteId },
      });
    }
    // Open reports only: one marked handled leaves the queue and stays listed in the panel below
    // (COACHNEED-1 PR c, 23B-F5).
    for (const report of barrierReports) {
      if (!barrierReportOpen(report)) continue;
      queue.push({
        id: `barrier:${report.note_id}`,
        kind: 'Family barrier report',
        urgent: false,
        title: report.athlete_name,
        meta: `${BARRIER_TYPE_LABEL[report.note_type] ?? report.note_type} · reported by ${report.reporter_role === 'parent' ? 'a guardian' : report.reporter_role} · ${formatGymDateTimeShort(report.created_at) ?? report.created_at}`,
        details: [],
        body: report.note_text,
        // The Decision Loop opens on this report's athlete, as the pain link above does (CS-03).
        // No link for an adult: the family-page form it points at is not offered for them (ADULTWORDS-1).
        link: report.athlete_is_adult === true
          ? undefined
          : { href: '/coach/decision-loop', label: "Open Decision Loop to Post to the Family's Page", athleteId: report.athlete_id },
      });
    }
    /* Shared session notes last (COACHNEED-1, 23B-F4): not safety, and the
       newest session first, as the server orders them. The words are the ones
       the A-FIN-08 panel shows the same reader, with the same caption: the row
       records no writer, so nobody is named. */
    // How many notes with this athlete and start instant came before, so two
    // sessions started at the same instant stay two items.
    const seenSessionNote = new Map<string, number>();
    for (const shared of sharedNotesRead.notes) {
      const base = `session-note:${shared.athlete_id}:${shared.session_started_at}`;
      const occurrence = seenSessionNote.get(base) ?? 0;
      seenSessionNote.set(base, occurrence + 1);
      queue.push({
        // One item per shared note (SESSNOTE-1 PR c): an athlete can have
        // more than one session with a note today. The id is STABLE across
        // re-reads (SESSNOTE-1 PR d): the pager keeps the open item by its id,
        // so it may not depend on where the note sits in the whole feed, or a
        // note shared or withdrawn ahead of it would move the coach off the
        // note they are reading. The occurrence count only separates notes of
        // the same athlete started at the same millisecond; for that rare pair
        // the id is not stable (their order may swap between reads, and a
        // withdrawal of the first shifts the second). No session id leaves
        // the server.
        id: `${base}:${occurrence}`,
        kind: 'Shared session note',
        urgent: false,
        title: shared.athlete_name,
        meta: `Session started ${formatGymTimeOfDay(shared.session_started_at) ?? shared.session_started_at}`,
        details: [],
        body: shared.note,
        note: `${SESSION_NOTE_ATTRIBUTION} It leaves this list if it is withdrawn, or when the gym day ends.`,
      });
    }
    return queue;
  })();

  // 36-F1: a failed re-read keeps the old list on the panel, but the strip must not call it "loaded":
  // a family's report may not have been read. Open reports already on the kept list still count.
  const barrierStaleWords = barrierReportsStale && !barrierReportsError
    ? `Family barrier reports could not be read again. Last read at ${formatGymDateTime(barrierReportsReadAt ?? '') ?? 'an earlier read'}.`
    : '';

  const floorFocusFeeds: FocusFeed[] = [
    {
      name: 'Safety escalations',
      state: escalationsLoading ? 'loading' : escalationsError ? 'error' : 'loaded',
      error: escalationsError,
      failureMeaning: 'Escalations may exist that are not shown here. Do not read this as "all clear".',
      onRetry: () => void loadEscalations(),
    },
    {
      name: 'Pain reports',
      // A read whose rows could not all be drawn is failed here too, never "loaded" (lane U2-6b-2).
      state: painRead.loading ? 'loading' : painRead.error || painRead.unreadRows > 0 || painUnreadPastCut ? 'error' : 'loaded',
      error: painRead.error || (painRead.unreadRows > 0 ? PAIN_READ_FAILED : painUnreadPastCut ? PAIN_CUT_ALL_REVIEWED : ''),
      failureMeaning: 'Pain reports may exist that are not shown here. Do not read this as "no athlete reported pain" -- ask the floor.',
      onRetry: painRead.reload,
      truncatedNote: painRead.truncated
        ? 'More pain reports matched than are listed; the rest are in each athlete\'s near-miss history on the decision loop.'
        : undefined,
    },
    {
      name: 'Family barrier reports',
      state: barrierReportsLoading ? 'loading' : barrierReportsError || barrierStaleWords ? 'error' : 'loaded',
      error: barrierReportsError || barrierStaleWords,
      failureMeaning: 'Reports may exist that are not shown here. Do not read this as "no family asked for help".',
      onRetry: () => void loadBarrierReports(),
      truncatedNote: barrierReportsTruncated ? 'More family barrier reports exist than are listed; open reports are shown first, newest first.' : undefined,
    },
    {
      name: 'Shared session notes',
      state: sharedNotesRead.state,
      error: sharedNotesRead.error,
      failureMeaning: 'Notes may exist that are not shown here. Do not read this as "nobody shared a note".',
      onRetry: () => void loadSharedSessionNotes(),
      truncatedNote: sharedNotesRead.truncated ? 'More shared session notes exist than are listed; the newest sessions are shown first.' : undefined,
    },
  ];

  /* THE STRIP'S COUNTS (lane 6C7 7b). Each is a count this page already holds,
     in the order the pager takes them, and each opens the list that holds those
     items today: the three lists below on this page, and Cards for the
     completions waiting to be verified (CF-12). */
  const needsYouCounts: NeedsYouCount[] = [
    {
      key: 'escalations',
      label: 'Safety escalations',
      state: escalationsLoading ? 'loading' : escalationsError ? 'error' : 'loaded',
      count: escalations.filter((escalation) => escalation.status === 'open').length,
      href: '#coach-safety-escalations',
      safety: true,
      inPager: true,
    },
    {
      key: 'pain',
      label: 'Pain reports',
      // The same rule as the pager's feed: rows that could not all be drawn make the read failed.
      state: painRead.loading ? 'loading' : painRead.error || painRead.unreadRows > 0 || painUnreadPastCut ? 'error' : 'loaded',
      count: waitingPainReports.length,
      floor: painRead.truncated,
      href: '#coach-dashboard-details',
      safety: true,
      inPager: true,
    },
    {
      key: 'barrier',
      label: 'Family barrier reports',
      state: barrierReportsLoading ? 'loading' : barrierReportsError || barrierStaleWords ? 'error' : 'loaded',
      kept: barrierStaleWords !== '',
      // Open reports only (COACHNEED-1 PR c). The server lists open reports first, so a cut-off
      // list holds every open one unless the whole page is open: only then is the count a floor.
      count: barrierReports.filter(barrierReportOpen).length,
      floor: barrierReportsTruncated && barrierReports.every(barrierReportOpen),
      href: '#coach-barrier-reports',
      safety: false,
      inPager: true,
    },
    {
      key: 'session-notes',
      label: 'Shared session notes',
      state: sharedNotesRead.state,
      count: sharedNotesRead.notes.length,
      floor: sharedNotesRead.truncated,
      // No list of them elsewhere on this page: the pager in the strip is it.
      href: '#coach-needs-you-heading',
      safety: false,
      inPager: true,
    },
    {
      key: 'cards',
      label: 'Cards to verify',
      state: cardsToVerify.state,
      count: cardsToVerify.count,
      href: '/coach/cards',
      safety: false,
      inPager: false,
    },
  ];

  /* A medallion on the floor view takes the coach to that athlete's row on
     the roster below and puts focus on it. It opens nothing and reads nothing:
     the row is where a coach deliberately chooses to open a child's
     self-report, and that stays the coach's own tap. */
  /* ONE PLACE PER ACTION (Jason 2026-10-03, option A). On the Dashboard the
     Needs You Now strip at the top of the page carries every report action --
     it pages through every open escalation, pain report and barrier report --
     so the full lists below it stay complete but read-only there, and the old
     panels that repeated the board (summary, mode toggle, session-scripts
     shortcuts) leave this tab. The strip was the floor board's card until lane
     6C7's 7b; the name stays `boardShown` because it still means "the Dashboard,
     where that pager is". On every other tab the pager is absent and the lists
     keep their buttons. */
  const boardShown = activeTab === 'dashboard';

  const showAthleteOnRoster = (athleteId: string) => {
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-roster-athlete-id]'))
      .find((candidate) => candidate.dataset.rosterAthleteId === athleteId);
    if (row) {
      // In the new look the roster is in a drawer, and a row in a closed one cannot take focus.
      row.closest('details')?.setAttribute('open', '');
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.focus({ preventScroll: true });
    }
  };

  /* What the floor board draws, the same for both looks. */
  const floorProps: CoachFloorFocusProps = {
    athletes: athletes.map((athlete) => ({
      id: athlete.id,
      name: athlete.name,
      readiness: athlete.readiness,
      unvalidatedReading: contextualReadiness.some((entry) => entry.athleteId === athlete.id),
      checkedInToday: checkedInToday.has(athlete.id),
      // The roster row says "Not your athlete" from the register's
      // coverage; the floor says it from the same place, or from the
      // faces read when that is all there is.
      isMine: athlete.isMine === false || athlete.attendance === 'NotCovered' ? false : athlete.isMine,
      isInactive: athlete.inactive === true,
    })),
    readinessState: readinessFeedState,
    athletesState: athletesLoading ? 'loading' : athletesError ? 'error' : 'loaded',
    athletesError,
    onSelectAthlete: showAthleteOnRoster,
    sessionState: liveRunState === 'unavailable' ? 'error' : liveRunState,
    sessionLive: liveRunState === 'loaded' && liveRun !== null,
    sessionPaused: liveRun?.is_paused ?? false,
    everythingElseHref: '#coach-dashboard-details',
    classBoard,
    accountRead,
    stepsBoard,
    onRetrySteps: retryStepsBoard,
    stepsReading: stepsRead.reading || liveReading,
    register: registerRead,
    floor: floorRead.names,
    safety: safetyTags,
    todayPresent,
    shownClass,
    day: boardDay,
    saying: homeSaying,
    liveRead: liveRun ? {
      currentBlockId: liveRun.current_block_id ?? null,
      elapsedSeconds: liveRun.elapsed_seconds,
      readAt: liveReadAt,
      mayBeOld: liveRunMayBeOld,
      openGym: !liveRun.class_id,
      planned: liveRun.script_id !== null,
    } : null,
    stepsPlan: stepsRead.read?.state === 'loaded' ? stepsRead.read.plan : null,
    onRetryReads: () => {
      reloadLiveRun();
      reloadReadiness();
      reloadClasses();
      floorRead.reload();
      if (accountRead === 'failed' && !accountRetrying) {
        setAccountRetrying(true);
        void loadAccount();
      }
    },
    readsRetrying: liveReading || scheduleReading || accountRetrying || floorRead.reading,
  };
  /* THE PARTS OF THE PAGE, in the order the old look draws them. Each is drawn once, here; the two looks at the foot
     of this function only put them in different places. */
  const masthead = (
    <>
        {/* HEADER */}
        <div className="border-b-2 border-[color:var(--brass-700)] pb-[var(--s5)] space-y-[var(--s4)]">
          <div>
            <p className="t-eyebrow">Coach home</p>
            {/* The masthead names the open surface, the way the approved
                athlete board does. It read "Live Session Management" on all
                ten tabs, so the one line claiming to say where the coach was
                was wrong nine times out of ten. Derived from activeTab, so it
                cannot drift from the tab row below. */}
            {/* An h2: the page's one h1 is RoleStandaloneView's "Coach
                Workspace", the name the door and every back link use (lane
                U2, audit UX-A A-16: the home rendered two h1s). */}
            <h2 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)] md:text-[length:var(--t-2xl)]">{activeTabLabel}</h2>
            <p className="t-label mt-[var(--s3)] text-[color:var(--bone-400)]">
              Coach workspace · Live session management
            </p>
            {/* The standing description of the workspace, kept on the tab it
                describes. Under "Film Study" it was describing somewhere
                else. */}
            {activeTab === 'dashboard' && (
              <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">Manage your program floor, develop yourself, and track athlete progress with SMART goals and assessments.</p>
            )}
          </div>
          {/* Two SHADOW buttons used to sit here and both were already on the
              page. RoleStandaloneView renders a context-carrying Open SHADOW
              Chat above this component on every standalone route, and the tab
              row below already has a SHADOW Intel tab -- so a coach opening
              this queue was offered the same assistant three times before
              reaching any athlete. Both duplicates are gone; neither
              destination is.

              The motto line went with them. "Old Gauze | Sweat | Grit | Grind
              | Dedication | Motivation" rendered at --t-xs on three separate
              role workspaces, identically, above the fold. Repeated verbatim
              per role it stops being the gym's voice and becomes chrome, and
              at that size on leather it also sat under the contrast floor Law
              3 exists to hold. */}
        </div>
    </>
  );
  const tabRow = (
    <>
        {/* TAB NAVIGATION -- directly under the masthead (app scrub CF-03,
            lane 6C7 7a-2). It sat below the safety lists, the notices and the
            Coach Standard, so the tabs were the last thing on the first screen
            of a gym tablet. The pain, escalation and barrier lists stay outside
            the tab switch and still show on every tab, under this row. */}
        <div className={ui.tabContainer}>
          <div className={ui.tabRow}>
            {COACH_TABS.map(tab => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                /* Which tab is open was carried by colour alone. A coach using
                   a screen reader, or a colour-blind coach on a bright gym
                   floor, got no answer at all -- Law 3, and the athlete
                   workspace's own tab row has said aria-current since it was
                   built. */
                aria-current={activeTab === tab.id ? 'page' : undefined}
                className={cx(
                  ui.tabButtonBase,
                  'gap-2',
                  activeTab === tab.id ? ui.tabButtonActive : ui.tabButtonInactive,
                )}
              >
                {/* The open tab says so in a glyph and a word, not by fill
                    alone (app scrub CF-25; Law 3). The word takes the tab's
                    own kiosk size (19.1px from the foundation sheet's kiosk
                    button rule) instead of --t-xs, and bold, so it is large
                    text on the brass (research finding F-2, 2026-11-22). */}
                {activeTab === tab.id ? <span aria-hidden="true">◉</span> : null}
                {tab.label}
                {activeTab === tab.id ? (
                  <span className="font-bold normal-case">(open)</span>
                ) : null}
                {reviewQueueBadge && REVIEW_BADGED_TABS.has(tab.id) ? (
                  <StatusBadge tone={reviewQueueBadge.tone} label={reviewQueueBadge.label} />
                ) : null}
              </button>
            ))}
          </div>
        </div>
    </>
  );
  const needsYouStrip = (
    <>
        {/* NEEDS YOU NOW, THE HOME'S STRIP (stage 2 section 3.4 row 11; Q6 = A;
            lane 6C7 7b): the board's card, moved to the top of the home and
            widened with a count per list. On the home only, like the card. */}
        {activeTab === 'dashboard' && (
          <CoachNeedsYouStrip
            counts={needsYouCounts}
            items={floorFocusItems}
            feeds={floorFocusFeeds}
            painWindowDays={painRead.windowDays}
          />
        )}
    </>
  );
  const safetyLists = (
    <>
        {/* ATHLETE PAIN REPORTS -- deliberately outside the tab switch and above
            everything else on the page but the tab row and, on the Dashboard,
            the Needs You Now strip and the floor board (the strip pages
            through every pain report; lane 6C7 7a-2 moved the tab row up, 7b
            moved the pager into the strip). A child reporting pain has to reach the
            coach on whatever screen they are already looking at, not on a tab
            they have to know to open. The panel (PainReportsPanel, lane U2-6b-2)
            is drawn --restricted, not --locked: "A pain report is not a medical
            stop at any severity" (OD-2026-10-03-017). */}
        <PainReportsPanel read={painRead} boardShown={boardShown} readsEveryTwoMinutes />

        {/* SAFETY ESCALATIONS -- also outside the tab switch, directly under
            the pain reports: an escalation is what a near miss, pain report,
            or safety-gate flag becomes when it is severe enough to
            auto-escalate, and this pull surface is the platform's only alarm.
            The coach acknowledges ("I have seen this"); resolving stays an
            admin call server-side and is not offered.
            Drawn --restricted, not --locked, at every severity (Jason, card
            OW25-48 A: "Medical-stop mark only for a medical stop"). --locked is
            the medical stop, and no escalation source is one; each card's badge
            still names its severity. */}
        <section data-kept="" id="coach-safety-escalations" aria-live="polite" className="mat-leather rounded-[var(--r-lg)] border-2 border-[color:var(--restricted)] p-[var(--s4)] space-y-[var(--s3)]">
          <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
            <h2 className="font-mono text-[length:var(--t-sm)] font-bold uppercase tracking-[0.12em] text-[var(--restricted-ink)]">
              Safety Escalations
            </h2>
            <button
              type="button"
              onClick={() => void loadEscalations()}
              className="btn btn--ghost"
              aria-label="Refresh safety escalations"
            >
              Refresh
            </button>
          </div>

          {escalationsLoading && (
            <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">Checking for open escalations...</p>
          )}

          {!escalationsLoading && escalationsError && (
            <div className="border-2 border-[var(--restricted)] bg-[color-mix(in_srgb,var(--restricted)_22%,var(--hide-950))]/20 p-3">
              <p className="text-sm font-semibold text-[color:var(--restricted-ink)]">{escalationsError}</p>
              <p className="mt-1 text-[length:var(--t-md)] text-[color:var(--restricted-ink)]">
                Escalations may exist that are not shown here. Do not read this as &quot;all clear&quot;.
              </p>
            </div>
          )}

          {!escalationsLoading && !escalationsError && escalations.length === 0 && (
            <p className="text-[length:var(--t-md)] text-[color:var(--bone-400)]">
              No open escalations for your athletes. One appears here the moment a near miss, pain
              report, or safety-gate flag escalates.
            </p>
          )}

          {!escalationsLoading && !escalationsError && escalations.length > 0 && (
            <div className="space-y-3">
              {escalations.map((escalation) => {
                const athleteName = athletes.find((athlete) => athlete.id === escalation.athlete_id)?.name;
                return (
                  <article
                    key={escalation.escalation_id}
                    className="mat-leather--raised rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s3)] space-y-[var(--s2)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-[var(--s3)]">
                      <div>
                        <p className="text-[length:var(--t-md)] font-black text-[color:var(--bone-100)]">
                          {athleteName ?? `Athlete ID ${escalation.athlete_id}`}
                        </p>
                        <p className="t-data text-[color:var(--bone-400)]">
                          {ESCALATION_SOURCE_LABEL[escalation.source_type] ?? escalation.source_type}
                          {' -- '}
                          {painReportTime(escalation.created_at)}
                        </p>
                      </div>
                      <StatusBadge tone={painSeverityTone(escalation.severity)} label={escalationBadgeLabel(escalation)} />
                    </div>

                    <p className="t-body text-[color:var(--bone-200)]">{escalation.reason}</p>

                    {escalation.status === 'open' && boardShown ? (
                      <p className="t-data text-[color:var(--bone-300)]">
                        Open. Acknowledge it from Needs You Now, above.
                      </p>
                    ) : escalation.status === 'open' ? (
                      // The armed second press, as on the board (#1678, F-129).
                      <ArmedButton
                        className="btn disabled:cursor-not-allowed disabled:opacity-60"
                        armKey={escalation.escalation_id}
                        disabled={escalationAckBusyId !== null && escalationAckBusyId !== escalation.escalation_id}
                        busy={escalationAckBusyId === escalation.escalation_id}
                        busyLabel="Acknowledging..."
                        armedLabel={`Press again: acknowledge ${athleteName ?? `Athlete ID ${escalation.athlete_id}`}`}
                        onConfirm={() => void acknowledgeCoachEscalation(escalation.escalation_id)}
                      >
                        Acknowledge
                      </ArmedButton>
                    ) : (
                      <p className="t-data text-[color:var(--bone-400)]">
                        Acknowledged. Closing it out is an admin decision and happens on the admin
                        escalations console.
                      </p>
                    )}

                    {escalationAckErrors[escalation.escalation_id] && (
                      <p role="alert" className="t-data text-[var(--restricted-ink)]">
                        {escalationAckErrors[escalation.escalation_id]}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* FAMILY BARRIER REPORTS -- also outside the tab switch. A guardian
            who wrote "something at home is in the way of training" was told it
            was sent to their child's coach; this panel is where that promise
            is kept. Lower urgency than pain, so brass trim rather than the
            restricted band the pain and escalation panels wear. */}
        <section id="coach-barrier-reports" aria-live="polite" className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.35)] p-[var(--s4)] space-y-[var(--s3)]">
          <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
            <h2 className="font-mono text-[length:var(--t-sm)] font-bold uppercase tracking-[0.12em] text-[color:var(--brass-300)]">
              Family Barrier Reports
            </h2>
            <button
              type="button"
              onClick={() => void loadBarrierReports()}
              className="btn btn--ghost"
              aria-label="Refresh family barrier reports"
            >
              Refresh
            </button>
          </div>

          {barrierReportsLoading && (
            <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">Checking for family barrier reports...</p>
          )}

          {!barrierReportsLoading && barrierReportsError && (
            <div className="border-2 border-[color:rgb(var(--brass-400-rgb)_/_.5)] p-3">
              <p className="text-sm font-semibold text-[color:var(--brass-300)]">{barrierReportsError}</p>
              <p className="mt-1 text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                Reports may exist that are not shown here. Do not read this as &quot;no family asked for
                help&quot;.
              </p>
              {/* COACHHOME-1: a write's "not known" or refusal line must not vanish with the list it
                  belonged to; a failed read after it shows the line here until a read lands. */}
              {Object.values(barrierHandledErrors).filter(Boolean).map((line) => (
                <p key={line} role="alert" className="mt-1 text-sm font-semibold text-[color:var(--brass-300)]">{line}</p>
              ))}
            </div>
          )}

          {!barrierReportsLoading && !barrierReportsError && barrierReportsStale && (
            <p role="status" className="text-[length:var(--t-md)] text-[color:var(--bone-300)]" data-testid="barrier-reports-stale">
              The list could not be read again. This is the list as last read on {formatGymDateTime(barrierReportsReadAt ?? '') ?? 'an earlier read'}.
            </p>
          )}

          {!barrierReportsLoading && !barrierReportsError && barrierReports.length === 0 && (
            <p className="text-[length:var(--t-md)] text-[color:var(--bone-400)]">
              {/* 36-F3: after a failed re-read the empty list is only what the last read found. */}
              {barrierReportsStale
                ? 'There were no reports when the list was last read.'
                : 'No guardian on your roster has reported a barrier to training. A report appears here as soon as one is sent.'}
            </p>
          )}

          {!barrierReportsLoading && !barrierReportsError && barrierReports.length > 0 && (
            <div className="space-y-3">
              {barrierReportsTruncated && (
                <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                  More reports exist than are listed here; open reports are shown first, newest first.
                </p>
              )}

              {barrierReports.map((report) => (
                <article key={report.note_id} className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s2)]">
                  <div className="flex flex-wrap items-start justify-between gap-[var(--s3)]">
                    <div>
                      <p className="text-[length:var(--t-md)] font-black text-[color:var(--bone-100)]">
                        {report.athlete_name}
                      </p>
                      <p className="t-data text-[color:var(--bone-400)]">
                        {BARRIER_TYPE_LABEL[report.note_type] ?? report.note_type}
                        {' '}&middot; reported by {report.reporter_role === 'parent' ? 'a guardian' : report.reporter_role}
                        {' '}&middot; {formatGymDateTimeShort(report.created_at) ?? report.created_at}
                      </p>
                    </div>
                  </div>
                  <p className="text-sm text-[color:var(--bone-200)]">{report.note_text}</p>
                  {report.athlete_is_adult !== true && (
                    <p className="text-[length:var(--t-md)] text-[color:var(--bone-400)]">
                      Answer the family through Post to the Family&apos;s Page on the Decision Loop.
                    </p>
                  )}
                  {/* HANDLED (COACHNEED-1 PR c, 23B-F5): a mark for the whole gym that takes the
                      report out of Needs you now; it stays listed here. Any staff member who reads
                      it may take the mark back. Families see nothing of this. */}
                  {report.handled ? (
                    <div className="flex flex-wrap items-center gap-[var(--s3)]">
                      <p className="t-data text-[color:var(--bone-300)]" data-barrier-handled={report.note_id}>
                        Handled by {barrierHandledBy(report.handled)} &middot; {formatGymDateTimeShort(report.handled.at) ?? report.handled.at}
                      </p>
                      <button
                        type="button"
                        className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                        disabled={barrierHandledBusyId !== null}
                        onClick={() => void setBarrierReportHandled(report.note_id, false)}
                      >
                        {barrierHandledBusyId === report.note_id ? 'Taking back...' : 'Take back'}
                        <span className="sr-only">: handled mark on {report.athlete_name}&apos;s report</span>
                      </button>
                    </div>
                  ) : (
                    <ArmedButton
                      className="btn disabled:cursor-not-allowed disabled:opacity-60"
                      armKey={`barrier-handled:${report.note_id}`}
                      disabled={barrierHandledBusyId !== null && barrierHandledBusyId !== report.note_id}
                      busy={barrierHandledBusyId === report.note_id}
                      busyLabel="Marking handled..."
                      armedLabel={`Press again: mark ${report.athlete_name}'s report handled`}
                      onConfirm={() => void setBarrierReportHandled(report.note_id, true)}
                    >
                      Mark handled
                    </ArmedButton>
                  )}
                  {barrierHandledErrors[report.note_id] && (
                    <p role="alert" className="t-data text-[var(--restricted-ink)]">
                      {barrierHandledErrors[report.note_id]}
                    </p>
                  )}
                </article>
              ))}

              {!boardShown && !barrierReports.every((report) => report.athlete_is_adult === true) && (
                <Link href="/coach/decision-loop" className="btn btn--ghost">
                  Open Decision Loop to Post to the Family&apos;s Page
                </Link>
              )}
            </div>
          )}
        </section>
    </>
  );
  const jobs = (
    <>
        {/* THE FOUR JOBS AND MORE (stage 2 3.9; lane 6C7 7a-2). On the home
            only, below the safety lists, which keep their place above
            everything but the floor board until 7b's needs-you strip; the
            notices and the Coach Standard follow them. */}
        {activeTab === 'dashboard' && <CoachHomeJobs />}
    </>
  );
  const notices = (
    <>
        {/* Announcements are pinned notes from the office: paper, not another
            leather panel. .mat-paper sets its own dark ink so the text does not
            inherit bone-on-bone (the old bg-[--bone-200] wrapper did exactly
            that). */}
        <AnnouncementBanner
          placement="coach_workspace"
          kind="notice"
          heading="Gym Notices"
          className="mat-paper rounded-[var(--r-lg)] p-[var(--s4)]"
        />
        <AnnouncementBanner
          placement="coach_workspace"
          kind="motivation"
          heading="From the Gym"
          className="mat-paper rounded-[var(--r-lg)] p-[var(--s4)]"
        />
    </>
  );
  const standing = (
    <>
        <div className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
          <p className="t-eyebrow">Coach Standard</p>
          <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">Lead with discipline, protect the culture, and model the grind. The room rises when the coach stays locked in.</p>
        </div>

        {/* WHO IS ON THE FLOOR NOW (lane W4-3, FN-3; Jason Q3.3 A): names only,
            from the page's one floor read, which the board shares (CHALKBOARD-1
            PR b3): read on open, on return and focus and every two minutes. A tab
            change does not read it again; below every safety list, whose places
            above stay as they are; beside the session-status line, which the panel
            below carries on every tab but the Dashboard. */}
        <OnTheFloorStaffLine read={floorRead} />
    </>
  );
  const summary = (
    <>
        {/* ROLE SUMMARY PANEL -- not on the Dashboard, where the floor
            board's gauges and the tiles below already give each count. */}
        {!boardShown && (
        <CoachSummaryPanel
          sessionStatus={sessionStatus}
          /* THE ROSTER SIZE. This was the attendance-derived count, which
             was permanently 0 because nothing fed the attendance column, so
             the panel's empty-floor branch fired for every coach, always. A
             feed exists now -- but the roster is still the right source for
             "is anybody assigned to you", because an empty floor and a floor
             nobody has marked in yet are different questions. null when the
             roster read FAILED: the emptied list is not an empty floor. */
          activeAthletes={athletesError ? null : athletes.length}
          /* null where no feed answered, which the panel renders as a
             disclosure instead of a number. injuryFlag is null for every
             athlete (no feed), and the two queue counts are derived from
             coachTasks, which is empty whenever the review queue could not be
             read -- a 0 there tells a coach their queue is clear when nobody
             could look. */
          injuryFlags={injuryTrackingAvailable ? injuryFlags : null}
          reviewsNeeded={shadowQueueUnavailable ? null : reviewsNeeded}
          assignmentsDue={shadowQueueUnavailable ? null : assignmentsDue}
        />
        )}
    </>
  );
  const readinessTiles = (
    <>
              {/* Quick Actions and the Clinic row left the Dashboard for the
                  four jobs above (stage 2 section 3.4 rows 21 and 22; lane 6C7
                  7a-2): each of their pages is in Class, Plan or Safety. */}

              <section className="grid gap-[var(--s3)] md:grid-cols-3">
                <article data-kept="" className="mat-leather--raised rounded-[var(--r-lg)] px-[var(--s4)] py-[var(--s3)]">
                  <p className="t-eyebrow">Readiness Alerts</p>
                  {readinessTrackingAvailable ? (
                    <>
                      <p className="mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]">{redReadinessCount + yellowReadinessCount}</p>
                      <p className="t-muted">{redReadinessCount} to adjust the plan, {yellowReadinessCount} to check in with{unknownReadinessCount > 0 ? `, ${unknownReadinessCount} not tracked (not tracked is not clear)` : ''}</p>
                      {/* The score's own caveat, shown WITH the count rather
                          than in a help panel a coach may never open. The rule
                          that already governs assessment results -- a value is
                          never read without its measurement properties --
                          applies here too; readiness was simply exempt from it
                          until the provenance columns existed to say so.
                          Disappears on its own if a validated method is ever
                          wired, because the condition is computed from the
                          feed. */}
                      {contextualReadiness.length > 0 && (
                        <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-400)]">
                          {contextualReadiness.length} staff judgement(s) recorded but not counted
                          above — they are written down, not measured, so they are not read as a
                          readiness band.
                        </p>
                      )}
                      {unvalidatedReadinessCount > 0 && (
                        <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-400)]">
                          {unvalidatedReadinessCount === trackedReadinessCount
                            ? READINESS_UNVALIDATED_CAVEAT
                            : `${unvalidatedReadinessCount} of ${trackedReadinessCount} of these `
                              + `readings come from a method nobody has established. `
                              + READINESS_UNVALIDATED_CAVEAT}
                        </p>
                      )}
                    </>
                  ) : readinessFeedState === 'loading' ? (
                    <p className="mt-[var(--s3)] t-muted">Checking...</p>
                  ) : readinessFeedState === 'error' ? (
                    <>
                      <p className="mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-400)]">Unavailable</p>
                      <p className="t-muted">Readiness could not be read -- do not read this as &quot;zero flags&quot;</p>
                    </>
                  ) : (
                    <>
                      <p className="mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-400)]">No signal</p>
                      <p className="t-muted">No fresh readiness check-ins -- do not read this as &quot;zero flags&quot;</p>
                    </>
                  )}
                </article>
                <article data-kept="" className="mat-leather--raised rounded-[var(--r-lg)] px-[var(--s4)] py-[var(--s3)]">
                  <p className="t-eyebrow">Injury Flags</p>
                  {injuryTrackingAvailable ? (
                    <>
                      <p className="mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]">{injuryFlags}</p>
                      <p className="t-muted">Escalate before block progression</p>
                    </>
                  ) : (
                    <>
                      <p className="mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-400)]">Not tracked</p>
                      <p className="t-muted">No backend injury feed yet -- do not read this as &quot;no injuries&quot;</p>
                      <p className="t-muted mt-[var(--s2)]">Pain an athlete reported themselves is a separate feed, higher up this page.</p>
                    </>
                  )}
                </article>
                <article className="mat-leather--raised rounded-[var(--r-lg)] px-[var(--s4)] py-[var(--s3)]">
                  <p className="t-eyebrow">Open Reviews</p>
                  {/* Its two siblings above both guard this exact case and
                      both say so out loud ("do not read this as zero flags",
                      "do not read this as no injuries"). This tile alone
                      rendered the bare count, and coachTasks is empty whenever
                      the queue could not be read -- so it printed a confident
                      0 over an unread queue. */}
                  {shadowQueueUnavailable ? (
                    <>
                      <p className="mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-400)]">Unavailable</p>
                      <p className="t-muted">The review queue could not be read -- do not read this as &quot;no reviews&quot;</p>
                    </>
                  ) : (
                    <>
                      <p className="mt-[var(--s3)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]">{reviewsNeeded}</p>
                      <p className="t-muted">Resolve queue items this session</p>
                    </>
                  )}
                </article>
              </section>
    </>
  );
  const dashboardHelp = (
    <>
              <HelpPanel
                title="Coach Dashboard"
                description="Overview of your session status, athlete roster, and immediate action items."
                usage={[
                  'Check session status and athlete readiness before class',
                  'Review flagged athletes (RED/YELLOW readiness)',
                  'See athletes with injury concerns',
                  'Monitor open tasks and due dates'
                ]}
                mistakes={[
                  'Missing injury flags before session start',
                  'Not reviewing task deadlines',
                  'Overlooking RED readiness athletes'
                ]}
              />
    </>
  );
  const todaysSession = (
    <>
                {/* Session Status.

                    Two real feeds, kept apart on purpose. The live run
                    (/api/pilot/session-scripts/runs) is what is happening on
                    the floor NOW, clocked by the server. The schedule
                    (/api/pilot/scheduler) is what the gym intends today. A
                    scheduled class is not evidence that anyone is in the room,
                    and a live delivery is not evidence that it was the class
                    on the calendar -- so neither is ever rendered as the
                    other, and no third "session status" is synthesised from
                    the pair.

                    This panel used to carry a "Planned — Not Yet Implemented"
                    stamp over three "Unavailable - not yet tracked" rows and
                    the sentence "There is no scheduling backend feed yet".
                    All four claims were false against this build. */}
                <div className={ui.panelSpaced}>
                  <h3 className="t-eyebrow">Today&apos;s Session</h3>

                  {liveRunState === 'loading' && (
                    <p className="t-muted">Checking for a session in progress...</p>
                  )}

                  {/* --restricted, not --locked, on this and the other two
                      "could not be read" boxes added here. --locked means the
                      top of the safety ladder -- a person who may not
                      participate -- and a fetch that failed is not that.
                      (Red itself is not reserved, OD-2026-09-29-001.) */}
                  {liveRunState === 'unavailable' && (
                    <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                      <p className="text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
                        Whether you have a session in progress could not be checked. A live session may be
                        running that is not shown here.
                      </p>
                    </div>
                  )}

                  {liveRunState === 'loaded' && liveRun && (
                    <div className="space-y-[var(--s3)]">
                      <p>
                        <StatusBadge tone={liveRun.is_paused ? 'monitor' : 'cleared'} label={liveRun.is_paused ? 'Paused' : 'In progress'} />
                      </p>
                      <div>
                        <p className="t-label mb-[var(--s2)] block">Started</p>
                        <p className="t-body font-semibold">{formatGymDateTimeShort(liveRun.started_at) ?? liveRun.started_at}</p>
                      </div>
                      <div>
                        <p className="t-label mb-[var(--s2)] block">Time so far</p>
                        <p className="t-data text-[length:var(--t-sm)]">{formatElapsed(liveRun.elapsed_seconds)}</p>
                      </div>
                      <div>
                        <p className="t-label mb-[var(--s2)] block">Athletes Present</p>
                        <p className="t-data text-[length:var(--t-sm)]" data-testid="live-run-marks">
                          {liveRunMarks.state === 'loaded' && liveRunMarks.count > 0 && `${liveRunMarks.count} marked here`}
                          {liveRunMarks.state === 'loaded' && liveRunMarks.count === 0 && (
                            <span className="text-[color:var(--bone-400)]">Nobody marked here yet</span>
                          )}
                          {liveRunMarks.state === 'loading' && <span className="text-[color:var(--bone-400)]">Reading…</span>}
                          {liveRunMarks.state === 'unavailable' && (
                            <span className="text-[color:var(--bone-400)]">Could not be read just now</span>
                          )}
                        </p>
                        {typeof liveRun.athletes_present === 'number' && (
                          <p className="t-body mt-[var(--s1)] text-[color:var(--bone-400)]" style={{ fontSize: 'var(--t-md)' }}>
                            Count stated at start: <span className="t-data">{liveRun.athletes_present}</span>
                          </p>
                        )}
                      </div>
                      {/* The "Allow on a TV" switch, in the class screen's words
                          (SessionScriptLiveDelivery, #2001). Off by default on every run.
                          The switch alone puts nothing on a TV: the coach sends the run
                          from Gym TVs below. So this card says only the switch's state,
                          never "on the TV" (DR-09); it reads no TV status. */}
                      <div className="flex flex-wrap items-center gap-[var(--s3)]">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={liveRun.show_on_wall}
                          onClick={() => void setShowOnWall(!liveRun.show_on_wall)}
                          disabled={showOnWallBusy}
                          className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Allow on a TV
                        </button>
                        <span aria-hidden="true" className="t-body text-[color:var(--bone-200)]">{liveRun.show_on_wall ? 'On' : 'Off'}</span>
                      </div>
                      <p className="t-data text-[color:var(--bone-400)]">
                        With this on, send the session to a gym TV from Gym TVs below.
                      </p>
                      {showOnWallError && (
                        <p role="alert" className="text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
                          {showOnWallError}
                        </p>
                      )}
                      {/* Return to live delivery is the floor board's Run the
                          Room button on this tab; it is not repeated here. */}
                    </div>
                  )}

                  {liveRunState === 'loaded' && !liveRun && (
                    <p className="t-muted">No session in progress.</p>
                  )}

                  <div className="space-y-[var(--s3)]">
                    <p className="t-label mb-[var(--s2)] block">Scheduled today</p>

                    {todayClassesState === 'loading' && (
                      <p className="t-muted">Loading today&apos;s schedule...</p>
                    )}

                    {todayClassesState === 'unavailable' && (
                      <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                        <p className="text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
                          Today&apos;s schedule could not be loaded. This is not a statement that nothing is
                          scheduled -- open the scheduler to see what is on.
                        </p>
                      </div>
                    )}

                    {todayClassesState === 'loaded' && scheduleMayBeOld && (
                      <p role="status" className="t-muted">{BOARD_WORDS.mayBeOld}</p>
                    )}

                    {todayClassesState === 'loaded' && todayClasses.length === 0 && (
                      <p className="t-muted">No class is scheduled for you today.</p>
                    )}

                    {todayClassesState === 'loaded' && todayClasses.length > 0 && (
                      <ul className="space-y-[var(--s2)]">
                        {todayClasses.map((item) => (
                          <li
                            key={item.class_id}
                            className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]"
                          >
                            <p className="t-body font-semibold">{scheduledClassTitle(item)}</p>
                            <p className="t-muted">
                              {formatGymTimeOfDay(item.start_at) ?? item.start_at}
                              {' - '}
                              {formatGymTimeOfDay(item.end_at) ?? item.end_at}
                              {item.location ? ` | ${item.location}` : ''}
                            </p>
                            {/* A cancelled class stays listed and says so.
                                Dropping it would leave a coach who remembers
                                it on the calendar unable to tell a
                                cancellation from a failed read. */}
                            {item.status === 'cancelled' && (
                              <p className="mt-[var(--s2)]"><StatusBadge tone="restricted" label="Cancelled" /></p>
                            )}
                            {/* The class screen, opened on this class (app scrub
                                CF-07; Q8, lane 6C7 7a-2), the same address
                                /schedule's "Open class screen" uses. Not on a
                                cancelled class: there is nothing to run. */}
                            {item.status !== 'cancelled' && (
                              <p className="mt-[var(--s2)]">
                                <Link href={`/coach/class?class=${encodeURIComponent(item.class_id)}`} className="btn btn--ghost">
                                  Open class screen
                                  <span className="sr-only">: {item.title}</span>
                                </Link>
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {/* Gym TVs (lane N1a): pair, list, disconnect, send the live
                    session. Reads nothing until opened. */}
                <GymTvPanel
                  liveRun={liveRunState === 'loaded' && liveRun ? { run_id: liveRun.run_id, show_on_wall: liveRun.show_on_wall } : null}
                  liveRunKnown={liveRunState === 'loaded'}
                  coachAccountId={coachAccountId}
                  onRunStale={loadLiveRun}
                />
    </>
  );
  const rosterAndPicked = (
    <>
                {/* Athlete Roster */}
                <div className={ui.panelSpaced}>
                  <h3 className="t-eyebrow">Athlete Roster</h3>

                  {athletesLoading && (
                    <div className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)] text-center">
                      <p className="t-muted">Loading athletes...</p>
                      <div className="mt-[var(--s3)] flex justify-center">
                        <div className="animate-spin h-5 w-5 border-2 border-[color:var(--brass-300)] border-t-transparent rounded-full"></div>
                      </div>
                    </div>
                  )}

                  {athletesError && !athletesLoading && (
                    <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                      <div className="flex items-center justify-between mb-[var(--s2)] gap-[var(--s3)]">
                        <p className="text-[color:var(--restricted-ink)] text-[length:var(--t-sm)] font-semibold">Error loading athletes</p>
                        <button
                          onClick={() => void loadAthletes()}
                          className="btn btn--ghost"
                          aria-label="Retry loading athletes"
                        >
                          Retry
                        </button>
                      </div>
                      <p className="text-[color:var(--restricted-ink)] text-[length:var(--t-md)]">{athletesError}</p>
                    </div>
                  )}

                  {!athletesLoading && athletes.length === 0 && !athletesError && (
                    <div className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)] text-center">
                      <p className="t-muted">No athletes found</p>
                    </div>
                  )}

                  {/* The roster kept a cap; Open Tasks below did not, and the
                      difference is the grid, not the list. This panel shares a
                      md:grid row with Today's Session, so an uncapped roster
                      stretches that row to whatever the session's enrolment
                      happens to be and leaves the session card floating in a
                      column of empty leather. The list is also genuinely
                      unbounded -- a club-wide roster, not a session's worth.

                      What was wrong was the number. max-h-48 is 192px: four
                      athlete rows, on a desktop with a thousand pixels of room,
                      so a coach with a twenty-athlete session was scrolling a
                      porthole inside a page that was already scrolling. The cap
                      is viewport-relative now and it grows with the screen --
                      55vh (Fibonacci) on a tablet, the golden major at 61.8vh
                      from lg up. On a 900px laptop that is ~495px, ten or
                      twelve athletes rather than four; on the gym tablet it
                      still stops short of eating the panel. */}
                  <div className="space-y-2 max-h-[55vh] lg:max-h-[61.8vh] overflow-y-auto">
                    {athletes.map(athlete => (
                      /* The row and its takedown are SIBLINGS, not nested. The
                         row is itself a button -- the whole card selects the
                         athlete -- and a button inside a button is invalid HTML
                         that browsers resolve by dropping one of them, so the
                         only way to put a second control on this card is beside
                         it. The wrapper carries the key for that reason and
                         does nothing else. */
                      <div key={athlete.id}>
                      <button
                        type="button"
                        data-roster-athlete-id={athlete.id}
                        onClick={() => {
                          setSelectedAthleteId(athlete.id);
                          setAthleteChosenByCoach(true);
                          // A deliberate pick, so this is where the wellness
                          // read starts -- never from the seeded selection.
                          void loadWellnessCheckIn(athlete.id);
                          // The session note comes from the same click and
                          // nowhere else. (Not "the note the athlete wrote":
                          // this file says twice that the row cannot
                          // establish who wrote it, and a comment that
                          // asserts otherwise is what licenses somebody to
                          // "fix" the honest copy later.) Two reads
                          // rather than one: they are two routes, they fail
                          // separately, and neither may report the other's
                          // outcome.
                          void loadSessionNote(athlete.id);
                        }}
                        /* The highlight and the wellness read follow the same
                           signal: `athleteChosenByCoach`, a coach's actual
                           pick. The roster still seeds `selectedAthleteId`
                           with the first athlete for the behaviour that needs
                           it, but a seeded value is "a selection nobody made"
                           -- so it must not wear the look of one. A row that
                           presents itself as chosen beside a panel saying
                           "select an athlete" tells the coach two different
                           things about the same roster, and the one thing a
                           default must never claim is that somebody decided
                           to open a child's self-report. */
                        className={`w-full p-[var(--s3)] border rounded-[var(--r-md)] cursor-pointer transition text-left ${
                          athleteChosenByCoach && selectedAthleteId === athlete.id
                            ? 'bg-[rgb(var(--brass-400-rgb)_/_.10)] border-[color:var(--brass-500)]'
                            : 'bg-[rgba(0,0,0,.28)] border-[color:rgb(var(--brass-400-rgb)_/_.22)] hover:border-[color:var(--brass-500)]'
                        }`}
                      >
                        {/* A face, then the name. A coach who works with twenty
                            people recognises them by face long before they read
                            a name; the column of strings this replaces made the
                            person holding the tablet do a lookup the room had
                            already done for them.

                            Everyone has a portrait here whether or not they have
                            a photograph -- the brass plate with their initials is
                            the same object in the same frame, so no row looks
                            unfinished and no row advertises that a photograph
                            exists but is being withheld. */}
                        <div className="flex items-center justify-between gap-[var(--s3)]">
                          <div className="flex items-center gap-[var(--s3)] min-w-0">
                            <ProfilePortrait
                              accountId={athlete.accountId ?? null}
                              initials={athlete.initials ?? '—'}
                              name={athlete.name}
                              photoAvailable={Boolean(athlete.photoAvailable)}
                              size="sm"
                              decorative
                            />
                            <span className="min-w-0">
                              <span className="block truncate font-semibold">{athlete.name}</span>
                              {athlete.ringName && (
                                <span className="block truncate font-[family-name:var(--font-hand)] text-[length:var(--t-sm)] text-[color:var(--brass-300)]">
                                  &ldquo;{athlete.ringName}&rdquo;
                                </span>
                              )}
                            </span>
                          </div>
                          {/* The safety column, kept as its own block on the far
                              side of the row. Identity on the left, state on the
                              right, and nothing personal painted onto either. */}
                          <span className="flex flex-none flex-wrap items-center justify-end gap-2">
                            <span
                              aria-hidden="true"
                              className={`w-2 h-2 rounded-full ${readinessDotClass(athlete.readiness)}`}
                            ></span>
                            <span className="t-label">{readinessWords(athlete.readiness)}</span>
                            {/* TODAY'S MARK, and the three readings it can
                                carry are worded so they cannot be confused.
                                A mark that exists shows as itself. 'No mark
                                yet' is what an unregistered athlete looks
                                like before class and is not a claim about
                                whether they came. 'Unavailable' means the
                                register could not be read at all -- said
                                plainly, in the restricted ink, because a
                                coach glancing down this column would
                                otherwise read a quiet word as a quiet
                                answer. */}
                            <span
                              className={athlete.attendance === 'Unavailable'
                                ? 't-muted text-[var(--restricted-ink)]'
                                : 't-muted'}
                              title={athlete.attendance === 'Unavailable'
                                ? 'Today\u2019s register could not be read \u2014 this is not a statement that they were absent'
                                : athlete.attendance === 'NotCovered'
                                  ? 'The register is only read for athletes you are cleared for, so nobody asked about this one -- not a statement about whether they trained'
                                  : athlete.attendance === 'Unknown'
                                    ? 'No attendance mark recorded for today yet'
                                    : `Marked ${athlete.attendance.toLowerCase()} today`}
                            >
                              {athlete.attendance === 'Unknown'
                                ? 'No mark yet'
                                : athlete.attendance === 'Unavailable'
                                  ? 'Register unavailable'
                                  : athlete.attendance === 'NotCovered'
                                    ? 'Not your athlete'
                                    : athlete.attendance}
                            </span>
                          </span>
                        </div>
                        {athlete.injuryFlag && (
                          <p className="mt-[var(--s2)]"><StatusBadge tone="restricted" label="Injury flag active" /></p>
                        )}
                      </button>

                      {/* PASSBOOK, on the athlete the coach chose (AS-11's ask,
                          #2017 Q7 = A; lane 6C7 7a-2). The athlete's book,
                          opened on them (Passbook reads ?athlete_id=, #2031).
                          Only on a deliberate pick, like the takedown below: a
                          seeded selection nobody made opens nothing. The
                          per-athlete panels stay on this page (Q4). */}
                      {athleteChosenByCoach && selectedAthleteId === athlete.id && (
                        <Link
                          href={PASSBOOK_PAGE}
                          className="btn btn--ghost mt-[var(--s2)]"
                          // The same hand-off every other Passbook door uses
                          // (AthleteRecordLinks): page memory, a plain click,
                          // never the address (the page does not read it).
                          onClick={(event) => {
                            if (isPlainClick(event)) handOffArrivalAthlete(athlete.id, PASSBOOK_PAGE);
                          }}
                        >
                          Open Passbook
                          <span className="sr-only">: {athlete.name}</span>
                        </Link>
                      )}

                      {/* THE TAKEDOWN, shown only on the athlete the coach
                          deliberately selected.

                          Not on every row: twenty children with a "remove"
                          control each, an inch from a readiness dot, on a
                          tablet held in a gym, is a mis-tap waiting to happen
                          on a change that has no undo. Selecting the athlete
                          is the first of the two deliberate acts; arming the
                          confirm is the second.
                          `athleteChosenByCoach` is what makes the first act
                          real: the roster seeds a selection when it loads, and
                          a selection nobody made is not a deliberate act.

                          Not offered at all where there is nothing to remove
                          (`ringName`) or nothing to address it to
                          (`accountId`). The two travel together -- the roster
                          route only produces a ring name from a profile it
                          found by account id -- but the control asserts both
                          rather than inferring one from the other.

                          Standing is NOT `isMine`. This screen is coach-only
                          (allowedRoles ['coach']) and the clear route admits
                          any coach of the athlete's gym as coach_of_subject
                          (resolveRelationship, issue #1480 C2), so every
                          roster row is one this coach may take down. Gating on
                          the coach of record shut the door for every other
                          coach in the gym. */}
                      {athleteChosenByCoach && selectedAthleteId === athlete.id
                        && athlete.ringName && athlete.accountId && (
                        <div className="mt-[var(--s2)] rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          {nicknameClearArmedId === athlete.id ? (
                            <>
                              <p>
                                Removing &ldquo;{athlete.ringName}&rdquo; takes it off every screen
                                now. {athlete.name} cannot set a new ring name for{' '}
                                {NICKNAME_LOCK_HOURS} hours. This cannot be undone.
                              </p>
                              <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                                <button
                                  type="button"
                                  disabled={nicknameClearBusyId === athlete.id}
                                  onClick={() => void clearRingName(athlete.id, athlete.accountId as string)}
                                  className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  {nicknameClearBusyId === athlete.id ? 'Removing…' : 'Remove it'}
                                </button>
                                <button
                                  type="button"
                                  disabled={nicknameClearBusyId === athlete.id}
                                  onClick={() => setNicknameClearArmedId(null)}
                                  className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  Keep it
                                </button>
                              </div>
                            </>
                          ) : (
                            <button
                              type="button"
                              /* The visible label is short because the row it
                                 sits under already says whose it is; the
                                 accessible name is not, because a screen reader
                                 user arriving by button list gets no such row.
                                 Both name the same action. */
                              aria-label={`Remove ring name “${athlete.ringName}” from ${athlete.name}`}
                              onClick={() => {
                                setNicknameClearArmedId(athlete.id);
                                setNicknameClearErrors((prev) => ({ ...prev, [athlete.id]: '' }));
                              }}
                              className="btn btn--ghost"
                            >
                              Remove ring name
                            </button>
                          )}
                          {nicknameClearErrors[athlete.id] && (
                            /* --restricted-ink, not --locked-ink. --locked
                               means the top of the safety ladder -- a person
                               who may not participate. A refused or failed
                               takedown is a request that did not land, and
                               painting it in the participation-block ink
                               teaches a coach to read that mark as
                               "something went wrong". (Red itself is not
                               reserved, OD-2026-09-29-001.) */
                            <p className="mt-[var(--s2)] text-[color:var(--restricted-ink)]">
                              {nicknameClearErrors[athlete.id]}
                            </p>
                          )}
                        </div>
                      )}

                      {/* The receipt. Outlives the control above -- once the
                          ring name is gone the block that offered to remove it
                          is gone too, and a coach who looked away would
                          otherwise see a row that simply never had one. It says
                          the lock the SERVER reported, and says nothing about a
                          duration when the server did not state one. */}
                      {athlete.id in nicknameClearedHours && (
                        <p className="mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          {typeof nicknameClearedHours[athlete.id] === 'number'
                            ? `Ring name removed. ${athlete.name} cannot set a new one for ${nicknameClearedHours[athlete.id]} hours.`
                            : `Ring name removed. ${athlete.name} cannot set a new one until the gym's lock expires.`}
                        </p>
                      )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* WELLNESS CHECK-IN (A-FIN-03): today's self-report for the
                    athlete the coach picked, read back as the athlete gave it.

                    Its own full-width panel rather than a block inside the
                    roster: the roster shares a grid row with Today's Session
                    and is height-capped, so nine answers and a note in there
                    would either stretch the session card or sit inside a
                    scroller.

                    Every measure is listed whether or not it carries a value.
                    The athlete's own read-back hides the skipped ones because
                    the athlete knows what they skipped; a coach does not, and
                    a missing row would read as "not asked" rather than "not
                    reported". Nothing here is ranked, coloured by value,
                    averaged or turned into a band -- the number and its
                    shared words are the whole claim. */}
                <section data-kept=""
                  aria-labelledby="coach-wellness-check-in-heading"
                  className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]"
                >
                  <h3 id="coach-wellness-check-in-heading" className="t-eyebrow">Wellness Check-In</h3>

                  {/* One empty state for the panel, not one per subsection:
                      both the check-in and the note appear on the same
                      deliberate click, so there is one thing to tell a coach
                      who has not made it. */}
                  {!wellnessShown && !sessionNoteShown && (
                    <p className="t-muted">{SESSION_NOTE_NO_SELECTION}</p>
                  )}

                  {wellnessShown?.status === 'loading' && (
                    <p className="t-muted">Loading today&apos;s wellness check-in for {wellnessAthleteName}...</p>
                  )}

                  {/* A refusal is not a failure and not an empty day. It says
                      only that this coach cannot see this athlete's check-ins,
                      and who can -- nothing about whether one exists. */}
                  {wellnessShown?.status === 'no_access' && (
                    <p className="t-body">{WELLNESS_NO_ACCESS}</p>
                  )}

                  {/* --restricted, not --locked: a read that did not land is a
                      request problem, and --locked means a person who may not
                      participate. */}
                  {wellnessShown?.status === 'unavailable' && (
                    <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]">
                      <p className="text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
                        {WELLNESS_READ_FAILED}
                      </p>
                      <button
                        type="button"
                        onClick={() => void loadWellnessCheckIn(wellnessShown.athleteId)}
                        className="btn btn--ghost"
                        aria-label="Try loading the wellness check-in again"
                      >
                        Try again
                      </button>
                    </div>
                  )}

                  {/* OD-2026-10-06-024 ruling 1: told, not blocked. Shown whether or
                      not there is a check-in today, because being held is not
                      the same thing as having checked in. */}
                  {wellnessShown?.status === 'loaded' && wellnessShown.holdWarning !== null && wellnessShown.holdWarning !== 'unreadable' && (
                    <div role="status" className="rounded-[var(--r-md)] border-2 border-[color:var(--brass-700)] p-[var(--s3)] space-y-[var(--s2)]">
                      <p className="t-eyebrow">Active Training Hold</p>
                      <p className="t-body font-semibold">
                        Training Hold on {COACH_HOLD_SCOPE_LABEL[wellnessShown.holdWarning.scope]} for this athlete ({wellnessShown.holdWarning.reasonCategory}).
                      </p>
                      <p className="t-body">{wellnessShown.holdWarning.athleteExplanation}</p>
                      <p className="t-body">
                        To lift it: {wellnessShown.holdWarning.liftConditionText || 'not written down — ask whoever placed the hold.'}
                      </p>
                    </div>
                  )}
                  {wellnessShown?.status === 'loaded' && wellnessShown.holdWarning === 'unreadable' && (
                    <div role="status" className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] p-[var(--s3)]">
                      <p className="t-eyebrow">Training hold: could not be read</p>
                      <p className="t-body font-semibold">
                        Whether this athlete is under a training hold is UNKNOWN. Do not read this as &quot;no hold&quot;.
                      </p>
                    </div>
                  )}

                  {/* Last 28 days from the class register and days since the
                      last session, coaches only (OD-2026-10-17-026 (c)). It
                      reads its own route; keyed by athlete. */}
                  {wellnessShown?.status === 'loaded' && (
                    <AthleteAttendancePanel key={wellnessShown.athleteId} athleteId={wellnessShown.athleteId} />
                  )}

                  {wellnessShown?.status === 'loaded' && wellnessShown.today === null && (
                    <p className="t-muted">{WELLNESS_NO_CHECK_IN_TODAY}</p>
                  )}

                  {wellnessShown?.status === 'loaded' && wellnessShown.bodyMass === 'unavailable' && (
                    <p className="t-muted" data-testid="coach-body-mass-unavailable">{BODY_MASS_READ_FAILED}</p>
                  )}

                  {wellnessShown?.status === 'loaded' && wellnessShown.bodyMass !== null && wellnessShown.bodyMass !== 'unavailable' && (
                    <div className="space-y-[var(--s2)]" data-testid="coach-body-mass">
                      {wellnessShown.bodyMass.latest !== null && (
                        <p className="t-body">
                          Body mass: {wellnessShown.bodyMass.latest.pounds} lb, logged {formatGymDateNumeric(wellnessShown.bodyMass.latest.observedAt)}.
                        </p>
                      )}
                      {wellnessShown.bodyMass.flagText !== null && (
                        <p className="t-body font-semibold text-[color:var(--status-warning)]" role="status">
                          {wellnessShown.bodyMass.flagText}
                        </p>
                      )}
                      {wellnessShown.bodyMass.gainFlagText !== null && (
                        <p className="t-body font-semibold text-[color:var(--status-warning)]" role="status" data-testid="coach-body-mass-gain">
                          {wellnessShown.bodyMass.gainFlagText}
                        </p>
                      )}
                      <BodyMassEntryList
                        entries={wellnessShown.bodyMass.correctable}
                        onCorrect={async (entry, value, unit) => {
                          const athleteId = wellnessShown.athleteId;
                          const result = await postBodyMassCorrection(
                            '/api/pilot/coach/athlete-body-mass',
                            { athlete_id: athleteId, observation_id: entry.observation_id },
                            value,
                            unit,
                          );
                          // The corrected summary replaces the shown one, flag included.
                          const next = result.payload
                            ? parseCoachBodyMass(result.payload.body_mass, result.payload.can_correct)
                            : null;
                          if (next && next !== 'none') {
                            setWellnessRead((current) => (current?.status === 'loaded' && current.athleteId === athleteId
                              ? { ...current, bodyMass: next }
                              : current));
                          }
                          return result;
                        }}
                      />
                    </div>
                  )}

                  {/* Standing height and growth rate, coach-only, beside body
                      mass (OD-2026-10-17-026 (b)). It reads its own route;
                      keyed by athlete so a new athlete starts a fresh panel. */}
                  {wellnessShown?.status === 'loaded' && (
                    <AthleteGrowthPanel key={`growth-${wellnessShown.athleteId}`} athleteId={wellnessShown.athleteId} />
                  )}

                  {wellnessShown?.status === 'loaded' && wellnessShown.today !== null && (
                    <div className="space-y-[var(--s3)]">
                      <p className="t-body">
                        Today&apos;s report for {wellnessAthleteName}, checked in on {formatCalendarDay(wellnessShown.today.checkedInOn)}.
                      </p>
                      <dl className="grid gap-[var(--s3)] sm:grid-cols-2 lg:grid-cols-3">
                        <div className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                          <dt className="t-label">Sleep</dt>
                          <dd
                            className={wellnessShown.today.sleepHours === null
                              ? 't-data text-[color:var(--bone-400)]'
                              : 't-data'}
                          >
                            {sleepHoursText(wellnessShown.today.sleepHours)}
                          </dd>
                        </div>
                        <div className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                          <dt className="t-label">Set aside for sleep</dt>
                          <dd
                            className={wellnessShown.today.sleepOpportunityHours === null
                              ? 't-data text-[color:var(--bone-400)]'
                              : 't-data'}
                          >
                            {sleepHoursText(wellnessShown.today.sleepOpportunityHours)}
                          </dd>
                        </div>
                        {WELLNESS_SCALES.map((scale) => {
                          const value = wellnessShown.today?.measures[scale.key] ?? null;
                          return (
                            <div
                              key={scale.key}
                              className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]"
                            >
                              <dt className="t-label">{wellnessMeasureLabel(scale.key)}</dt>
                              <dd className={value === null ? 't-data text-[color:var(--bone-400)]' : 't-data'}>
                                {wellnessMeasureText(scale.key, value)}
                              </dd>
                            </div>
                          );
                        })}
                      </dl>
                      <div>
                        <p className="t-label mb-[var(--s2)] block">Athlete&apos;s note</p>
                        {/* Only the stored empty string (the column's default
                            when the athlete wrote nothing) gets the label. A
                            note of spaces or line breaks is what was stored,
                            so it is shown, not relabelled as "no note". */}
                        {wellnessShown.today.note === '' ? (
                          <p className="t-muted">No note written.</p>
                        ) : (
                          /* pre-wrap so the note keeps the athlete's own line
                             breaks: "exactly as stored" includes where they
                             pressed return. */
                          <p className="t-body whitespace-pre-wrap">{wellnessShown.today.note}</p>
                        )}
                      </div>
                      <p className="t-muted">Self-reported by the athlete.</p>
                    </div>
                  )}

                  {/* SESSION NOTE (A-FIN-08): the text on today's session row,
                      which until this subsection existed no coach screen had
                      ever shown. An athlete answered "Anything your coach
                      should know before you start?" and the answer went into
                      the database and stopped.

                      Inside this panel rather than beside it: it arrives on
                      the same click as the check-in, it is the same coach
                      looking at the same athlete for the same reason, and a
                      second panel would be a second place to remember to look.

                      NOT .mat-leather. This is a block within a panel, not a
                      panel of its own, and the golden-era sheet paints the
                      leather class as a surface.

                      IT CLAIMS NO AUTHOR. Everything about the wording of this
                      block is constrained by one fact: pilot.sessions.notes
                      records no writer and no last editor, and coaches and
                      organization admins can write it too. See
                      SESSION_NOTE_HEADING. */}
                  {sessionNoteShown && (
                    <section
                      aria-labelledby="coach-session-note-heading"
                      className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]"
                    >
                      <h4 id="coach-session-note-heading" className="t-label">{SESSION_NOTE_HEADING}</h4>

                      {sessionNoteShown.status === 'loading' && (
                        <p className="t-muted">{SESSION_NOTE_LOADING}</p>
                      )}

                      {/* --restricted, not --locked, for the same reason the
                          wellness failure above uses it: a read that did not
                          land is a request problem, and --locked means a
                          person who may not participate. */}
                      {sessionNoteShown.status === 'unavailable' && (
                        <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] p-[var(--s3)] space-y-[var(--s2)]">
                          <p className="text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
                            {SESSION_NOTE_READ_FAILED}
                          </p>
                          <button
                            type="button"
                            onClick={() => void loadSessionNote(sessionNoteShown.athleteId)}
                            className="btn btn--ghost"
                            aria-label="Try loading the session note again"
                          >
                            Try again
                          </button>
                        </div>
                      )}

                      {sessionNoteShown.status === 'loaded' && sessionNoteShown.today === null && (
                        <p className="t-muted">
                          {sessionNoteShown.sessionRunning ? SESSION_NOTE_RUN_NO_NOTE : SESSION_NOTE_NO_SESSION_TODAY}
                        </p>
                      )}

                      {sessionNoteShown.status === 'loaded' && sessionNoteShown.today !== null && (
                        sessionNoteShown.today.notes.length === 0 ? (
                          <p className="t-muted">{SESSION_NOTE_NONE_WRITTEN}</p>
                        ) : (
                          <>
                            {/* Every note shared this gym day, newest session
                                first (SESSNOTE-1 PR c): a later session no
                                longer hides an earlier one. pre-wrap because
                                "exactly as stored" includes where the writer
                                pressed return: a note that lists three things on
                                three lines stops being a list the moment it is
                                reflowed into a paragraph. */}
                            {sessionNoteShown.today.notes.map((shared, index) => (
                              <div key={`${shared.sessionStartedAt}:${index}`} className="space-y-[var(--s1)]">
                                {sessionNoteShown.today && sessionNoteShown.today.notes.length > 1 && formatGymTimeOfDay(shared.sessionStartedAt) ? (
                                  <p className="t-muted">Session started {formatGymTimeOfDay(shared.sessionStartedAt)}</p>
                                ) : null}
                                <p className="t-body whitespace-pre-wrap">{shared.note}</p>
                                {/* Only under text there is, and under each
                                    note: "this session" is that note's own. */}
                                <p className="t-muted">{SESSION_NOTE_ATTRIBUTION}</p>
                              </div>
                            ))}
                          </>
                        )
                      )}

                      {/* A RE-READ LIVES IN THE SUCCESSFUL STATES, not only the
                          failed one. This panel reads once, on the coach's
                          deliberate click, and nothing revalidated it
                          afterwards -- so an athlete who shared a note, thought
                          again and withdrew it (the owner decision of
                          2026-09-25 exists to let them) left the withdrawn
                          words sitting on an already-open coach screen for as
                          long as it stayed open. The database had retracted it;
                          this screen had not, and the only route back to the
                          server was to click away and click back.

                          Manual, and not the only route: the panel also re-reads
                          in the background on return to the page and when the
                          needs-you list sees this athlete's note change
                          (SESSNOTE-1, 28C-F3); no interval is invented here. It
                          goes through the same loader, so the abort and the
                          supersession checks still hold, and a refresh that
                          FAILS lands in the unavailable branch above -- which
                          says the read did not land. That distinction is the
                          point: a network failure must never be dressed up as
                          a withdrawal. */}
                      {sessionNoteShown.status === 'loaded' && (
                        <button
                          type="button"
                          onClick={() => void loadSessionNote(sessionNoteShown.athleteId)}
                          className="btn btn--ghost"
                        >
                          Refresh session note
                        </button>
                      )}
                    </section>
                  )}
                </section>

                {/* Map items 20 and 10: the selected athlete's sleep trend and
                    bout history. Only on a deliberate pick, like the wellness
                    panel above; each route decides access server-side. */}
                {athleteChosenByCoach && selectedAthleteId && (
                  <CoachAthleteHistory
                    key={selectedAthleteId}
                    athleteId={selectedAthleteId}
                    athleteName={athletes.find((athlete) => athlete.id === selectedAthleteId)?.name ?? 'this athlete'}
                  />
                )}

                {/* Module 013 slice (lane P9): the coach's plain-text capacity
                    notes for the selected athlete; the route decides access. */}
                {athleteChosenByCoach && selectedAthleteId && (
                  <CapacityNotesPanel key={`capacity-${selectedAthleteId}`} athleteId={selectedAthleteId} athleteName={athletes.find((athlete) => athlete.id === selectedAthleteId)?.name ?? 'this athlete'} />
                )}

                {/* Issue #1527 (OD-2026-10-12-011): the goals the athlete set,
                    their reported progress and "I did it", read-only, with
                    the athlete's "why it matters" line, which is staff's to
                    read and never the family's. Keyed by athlete; the routes
                    decide access. */}
                {athleteChosenByCoach && selectedAthleteId && (
                  <div className="md:col-span-2">
                    <AthleteGoalsReadOnly
                      key={`goals-${selectedAthleteId}`}
                      athleteId={selectedAthleteId}
                      audience="coach"
                      athleteName={athletes.find((athlete) => athlete.id === selectedAthleteId)?.name ?? 'this athlete'}
                    />
                    {/* CAP-C-012 (lane GOAL-1c): which of these goals overlap, and
                        the coach's links between them. Reads nothing until opened. */}
                    <GoalOverlapPanel
                      key={`goal-overlap-${selectedAthleteId}`}
                      athleteId={selectedAthleteId}
                      athleteName={athletes.find((athlete) => athlete.id === selectedAthleteId)?.name ?? 'this athlete'}
                    />
                  </div>
                )}
    </>
  );
  const openTasks = (
    <>
                {/* Open Tasks */}
                <div className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]">
                  <h3 className="t-eyebrow">Open Tasks</h3>
                  {/* Cap removed outright rather than raised. This panel is
                      md:col-span-2 and it is the last thing in the grid, so
                      there is nothing underneath it for a long list to push
                      off-screen: growing costs the page height it was always
                      going to cost, and the page scroll already handles that.
                      What the 192px window bought instead was a scroll trap --
                      a nested scroller with no visible edge, inside a scrolling
                      page, hiding the fourth task onward from a coach who has
                      no reason to suspect there is a fourth task. Whether the
                      work list is finished is exactly the question this panel
                      exists to answer, and it cannot answer it through a
                      porthole. */}
                  <div className="space-y-2">
                    {coachTasks.filter(t => t.status !== 'Completed').map(task => (
                      <div key={task.id} className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                        <div className="flex justify-between items-start mb-[var(--s3)] gap-[var(--s3)]">
                          <h4 className="font-semibold">{task.title}</h4>
                          <StatusBadge tone={priorityTone(task.priority)} label={task.priority} />
                        </div>
                        <p className="t-muted">{task.when}</p>
                        <button type="button" onClick={() => openShadowIntelItem(task.id)} className="btn btn--ghost mt-[var(--s2)]">
                          Open in SHADOW Intel
                        </button>
                      </div>
                    ))}
                    {coachTasks.length === 0 && (shadowQueueUnavailable ? (
                      <p className="t-muted">The review queue could not be read, so open tasks may be missing here.</p>
                    ) : (
                      <p className="t-muted">No open tasks. Items appear here from the SHADOW review queue.</p>
                    ))}
                  </div>
                </div>
    </>
  );
  const otherTabs = (
    <>
          {/* THE "ATHLETE FLOOR PLANS" TAB IS GONE, and honestly rather than
              quietly. Every plan it listed was auto-generated at athlete
              check-in from the readiness slider -- an unvalidated 1-10
              self-report that readinessProvenance.ts says may not be treated
              as an established measurement -- and was headed with a
              client-supplied athleteName (the literal 'Current Athlete'),
              which this panel rendered as if it were an athlete's verified
              identity over individualized work. Nothing coach-authored ever
              wrote to pilot.athlete_floor_plans, so there was no genuine
              plan here to keep: the panel presented machine output over an
              unverifiable name as operational coaching input. When coaches
              get a surface for real individualized plans, it starts from
              coach authorship and server-resolved identity, not this feed. */}

          {/* THE "FLOOR" TAB IS GONE (lane 6C7, 7a-1; app scrub CF-06; Overwatch
              Q5 = A on #2043, stage 2 section 3.4 row 14: "Removed. Not a gym
              template; its help promises actions the tab cannot do"). It drew
              a five-block workout written in this file as if it were the
              gym's plan for the night, under help text saying "Start session
              when class begins" and "Record quick observations", neither of
              which the tab could do. The Group / One-on-One template toggle
              went with it (row 13): it switched only that template. Nothing
              was stored, so nothing is lost. Session Plans is still opened
              from the floor board's Run the room. */}

          {/* DEVELOPMENT */}
          {activeTab === 'development' && (
            <div className="space-y-6 animate-fadeIn">
              <HelpPanel
                title="Your Coaching Growth"
                description="Your personal coaching growth path. Track certifications, skills, and professional development."
                usage={[
                  'Review your current coaching level',
                  'Track certification requirements',
                  'Set coach development goals',
                  'Record training hours and completed courses',
                  'Monitor mentorship progress'
                ]}
                mistakes={[
                  'Neglecting your own development',
                  'Not tracking training hours',
                  'Waiting until renewal deadlines'
                ]}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* This coach's real credential record.

                    The panel used to carry a "Planned — Not Yet Implemented"
                    stamp and the sentence "There is no backend feed for coach
                    certifications yet, so this platform holds no record of
                    your credentials or their expiry dates and cannot tell you
                    whether a license is current." Every clause was false:
                    pilot.person_clearances, /api/pilot/coach/credentials
                    (self-upload and self-read), /api/pilot/admin/credentials
                    (verification) and /coach/credentials have been carrying
                    exactly that since the clearance register shipped.

                    The damage of the stale version was not cosmetic. A coach
                    reading it would not go and upload a SafeSport certificate
                    or a background check -- they would conclude the platform
                    had no place for one, on a safeguarding record about work
                    with minors.

                    STATUS ONLY. No document bytes and no document reference
                    reach this hub: the list response deliberately withholds
                    document_ref, and /api/pilot/credentials/document is the
                    single path to the file. The band is the server's own
                    derivation, displayed, never recomputed here. */}
                <div data-kept="" className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]">
                  <h3 className="t-eyebrow">Current Certifications</h3>

                  {credentialsState === 'loading' && (
                    <p className="t-muted">Loading your credential record...</p>
                  )}

                  {credentialsState === 'unavailable' && (
                    <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                      <p className="text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
                        Your credential record could not be read. This does not mean nothing is on file --
                        nobody could look. Open the credentials page to check.
                      </p>
                    </div>
                  )}

                  {credentialsState === 'loaded' && credentials.length === 0 && (
                    <p className="t-body text-[color:var(--bone-400)]">
                      Your organization has no active credential types configured, so there is nothing to
                      hold against your name yet.
                    </p>
                  )}

                  {credentialsState === 'loaded' && credentials.length > 0 && (
                    <ul className="space-y-[var(--s3)]">
                      {credentials.map((item) => {
                        const badge = credentialBandBadge(item.band);
                        return (
                          <li
                            key={item.clearance_type_id}
                            className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
                              <p className="t-body font-semibold">{item.name}</p>
                              <StatusBadge tone={badge.tone} label={badge.label} />
                            </div>
                            {item.issuing_authority ? (
                              <p className="t-muted">{item.issuing_authority}</p>
                            ) : null}
                            {/* An expiry date is shown only for the bands that
                                have one to mean. Printing expires_on next to
                                "Awaiting review" would put a date on a document
                                nobody has confirmed yet. */}
                            {item.expires_on && (item.band === 'current' || item.band === 'expiring_soon' || item.band === 'expired') ? (
                              <p className="t-muted">
                                {item.band === 'expired' ? 'Expired' : 'Expires'} {formatCalendarDay(item.expires_on.slice(0, 10))}
                              </p>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  <Link href="/coach/credentials" className="btn">
                    Manage your credentials
                  </Link>
                </div>

                {/* WHAT THIS PANEL USED TO SAY. "There is no backend store for
                    completion yet, so progress through these topics cannot be
                    recorded here." That was true when it was written and is no
                    longer: /api/pilot/coach/development stores what a coach
                    did, and this shows it back.

                    SELF-ENTERED, AND SAID SO. What a coach records about their
                    own learning is not verified by anyone, and it sits on the
                    same tab as the credential list, which IS verified by an
                    administrator. Two records of very different standing, one
                    screen: the difference is stated rather than left to be
                    inferred.

                    NO COMPLETION MARKS ON THE TOPIC LIST. The five topics are
                    a reference list and stay one. Ticking them off would need
                    this platform to decide what "completed Adaptive Coaching"
                    means, which is coaching curriculum it does not possess --
                    so a topic a coach worked through is recorded as work they
                    did, in their own words, and shows up in the list below
                    like any other. */}
                <div className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]">
                  <h3 className="t-eyebrow">Your Growth Work</h3>

                  {developmentState === 'loading' && (
                    <p className="t-muted">Loading your development record...</p>
                  )}

                  {developmentState === 'unavailable' && (
                    <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                      <p className="text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
                        Your development record could not be read. This does not mean nothing is
                        recorded — nobody could look. Open your development page to check.
                      </p>
                    </div>
                  )}

                  {developmentState === 'loaded' && coachActivities.length === 0 && (
                    <p className="t-body text-[color:var(--bone-400)]">
                      You have not recorded any development work yet.
                    </p>
                  )}

                  {developmentState === 'loaded' && coachActivities.length > 0 && (
                    <>
                      <p className="t-body text-[color:var(--bone-400)]">
                        What you recorded doing, most recent first. Self-entered: this is your own note
                        that you did it, and it confirms nothing — the verified record is the
                        certifications panel beside this one.
                      </p>
                      {/* SAYING THE LIST IS PARTIAL, because the heading above
                          presents it as the record. A coach with forty entries
                          saw five and had nothing on screen telling them so --
                          the same wrong inference the failed-read copy three
                          lines up works to prevent. */}
                      {coachActivities.length > 5 && (
                        <p className="t-muted m-0">
                          Showing the 5 most recent of {coachActivities.length}. The full record is
                          on your development page.
                        </p>
                      )}
                      <ul className="space-y-[var(--s3)]">
                        {coachActivities.slice(0, 5).map((item) => (
                          <li
                            key={item.activity_id}
                            className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]"
                          >
                            <p className="t-body font-semibold">{item.title}</p>
                            {/* Every optional part appears only when it was
                                recorded, so a row with no provider renders one
                                clean line rather than a dangling separator. */}
                            <p className="t-muted">
                              {[
                                formatGymDay(item.occurred_on) ?? item.occurred_on,
                                item.provider || null,
                              ].filter(Boolean).join(' · ')}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}

                  {/* Read from the shared list rather than recited. The same
                      five topics were hand-typed here as prose, so the
                      development page could gain or lose one and this hub
                      would go on naming the old set -- two copies of a list
                      that is explicitly "not a syllabus" is how one of them
                      quietly becomes the authoritative one. */}
                  <p className="t-muted">
                    Topics some coaches work through: {COACH_DEVELOPMENT_TOPIC_PROMPTS.join(', ')}.
                    A reference list, not a syllabus and not a checklist.
                  </p>

                  <Link href="/coach/development" className="btn">
                    Your Coaching Growth
                  </Link>
                </div>
              </div>
            </div>
          )}

          {/* GOALS */}
          {activeTab === 'goals' && (
            <div className="space-y-6 animate-fadeIn">
              {/* THE HELP PANEL CHANGED WITH THE FEATURE. It used to promise
                  "SMART framework", "specific, measurable goals" and "track
                  progress monthly" -- guidance for a surface that measured
                  things. Nothing here measures anything, so guidance telling a
                  coach to make their goals measurable would be describing a
                  product that does not exist. */}
              <HelpPanel
                title="Coach Goals"
                description="What you are trying to get better at, in your own words. The platform stores it and reads it back; it does not score it or move it along."
                usage={[
                  'Write down what you are working on',
                  'Say what it is for, in your own words',
                  'Move a goal along yourself when you decide it has moved',
                  'Record the courses, clinics and topics you worked through'
                ]}
                mistakes={[
                  'Neglecting your own development',
                  'Waiting until renewal deadlines',
                  'Treating a recorded course as a certification -- it is not, and only an administrator verifies those'
                ]}
              />

              {developmentState === 'loading' && (
                <p className="t-muted">Loading your development record...</p>
              )}

              {developmentState === 'unavailable' && (
                <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                  <p className="text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
                    Your goals could not be read. This is not a statement that you have none — nobody
                    could look. Reload before writing anything down twice.
                  </p>
                </div>
              )}

              {developmentState === 'loaded' && coachGoals.length === 0 && (
                <p className="t-body text-[color:var(--bone-400)]">
                  You have not written down a development goal yet.
                </p>
              )}

              {/* NO PROGRESS BAR AND NO PERCENTAGE, and their absence is the
                  reason this block was rewritten rather than pointed at a new
                  feed. What stood here rendered `{goal.progress}%` and a bar
                  sized by it, over three hardcoded goals that showed every
                  coach the same figures. There is no progress column in
                  pilot.coach_development_goals for it to read, so the shape
                  cannot come back by accident. */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {developmentState === 'loaded' && coachGoals.map(goal => {
                  /* Unguarded, this took the whole surface down rather than one
                     row: an unrecognised status yields undefined and the next
                     property read throws during render. An unknown state is
                     shown as the word it arrived as, which is the honest
                     rendering of a value this build does not understand.

                     THE FALLBACK USED TO BE THE WRONG SHAPE -- it supplied a
                     `className`, and this render reads `badge.tone`. Nothing
                     caught it: `Record<K, V>` indexing is typed non-nullable,
                     so `?? fallback` narrows to the left operand and the
                     fallback's shape is checked against nothing. Indexing
                     through a Partial is what makes the `??` real to the type
                     checker, and therefore what makes the fallback's shape
                     checked at all. */
    const badge = (GOAL_STATUS_BADGE as Partial<Record<string, { readonly tone: BadgeTone; readonly label: string }>>)[goal.status]
      ?? { tone: 'neutral' as BadgeTone, label: coachDevelopmentGoalStatusLabel(goal.status) };
                  return (
                    <div key={goal.goal_id} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)] space-y-[var(--s3)]">
                      <div className="flex justify-between items-start gap-[var(--s3)]">
                        <h4 className="font-semibold">{goal.title}</h4>
                        <StatusBadge tone={badge.tone} label={badge.label} />
                      </div>
                      <p className="t-body text-[color:var(--bone-300)]">{goal.development_focus}</p>
                      {/* Only when there is one. A goal with no deadline shows
                          no date line, rather than an empty "Due:" label. */}
                      {goal.target_on ? (
                        <p className="t-muted">Target date {formatGymDay(goal.target_on) ?? goal.target_on}</p>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <Link href="/coach/development" className="btn">
                Write or change a goal
              </Link>
            </div>
          )}

          {/* TASKS */}
          {activeTab === 'tasks' && (
            <div className="space-y-6 animate-fadeIn">
              <HelpPanel
                title="Coach Tasks"
                description={shadowQueueUnavailable
                  ? 'Live work items derived from the SHADOW review queue — the queue could not be read, so this board is incomplete and an empty board does NOT mean the queue is clear.'
                  : 'Live work items derived from the SHADOW review queue — nothing here is invented, and an empty board means the queue is clear.'}
                usage={[
                  'Work HIGH priority items first',
                  'Items clear automatically when the underlying review is resolved',
                  'Use the SHADOW tab to act on review-queue items'
                ]}
                mistakes={[
                  'Letting review-queue items sit unresolved',
                  'Ignoring related athlete information'
                ]}
              />

              {shadowQueueUnavailable && (
                <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                  <div className="flex items-center justify-between mb-[var(--s2)] gap-[var(--s3)]">
                    <p className="text-[color:var(--restricted-ink)] text-[length:var(--t-sm)] font-semibold">Unable to load the SHADOW review queue</p>
                    <button
                      onClick={() => void loadShadowData()}
                      className="btn btn--ghost flex-shrink-0"
                      aria-label="Retry loading the SHADOW review queue"
                    >
                      Retry
                    </button>
                  </div>
                  <p className="text-[color:var(--restricted-ink)] text-[length:var(--t-md)]">This board is incomplete. Open review items may exist that are not listed below.</p>
                </div>
              )}

              <div className="space-y-3">
                {coachTasks.length === 0 && !shadowQueueUnavailable && (
                  <p className="t-muted text-[length:var(--t-sm)]">No open tasks. Items appear here from the SHADOW review queue.</p>
                )}
                {coachTasks.map(task => (
                  <div key={task.id} className={`mat-leather rounded-[var(--r-lg)] p-[var(--s4)] ${
                    task.status === 'Completed' ? 'border-2 border-[var(--cleared)]' : 'border border-[color:rgb(var(--brass-400-rgb)_/_.22)]'
                  }`}>
                    <div className="flex justify-between items-start mb-[var(--s3)] gap-[var(--s3)]">
                      <div>
                        <h4 className="font-semibold">{task.title}</h4>
                        <p className="t-muted mt-[var(--s2)]">{task.when}</p>
                        <button type="button" onClick={() => openShadowIntelItem(task.id)} className="btn btn--ghost mt-[var(--s2)]">
                          Open in SHADOW Intel
                        </button>
                      </div>
                      <div className="flex gap-[var(--s3)]">
                        <StatusBadge tone={priorityTone(task.priority)} label={task.priority} />
                        <StatusBadge tone={taskStatusTone(task.status)} label={task.status} />
                      </div>
                    </div>
                    {task.relatedAthlete && (
                      <p className="t-muted">Related: {athletes.find(a => a.id === task.relatedAthlete)?.name}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SHADOW AI */}
          {activeTab === 'shadow' && (
            <div className="space-y-6 animate-fadeIn">
              <RoleSpecificShadow
                role="coach"
                description="Ask SHADOW about session management, athlete readiness, goals, tasks, or coaching strategy. Every answer below and in the assistant panel comes from a live request scoped to your roster -- nothing here is a canned example."
                chatContext="Coach Workspace"
              />

              <div data-kept="" className="mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]">
                <h3 className="t-eyebrow">SHADOW Coach Assistant</h3>
                <p className="t-body text-[color:var(--bone-400)]">Ask questions about session management, athlete readiness, goals, tasks, or coaching strategy.</p>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                  <h3 className="t-eyebrow">SHADOW review queue</h3>
                  {shadowQueueUnavailable ? (
                    <>
                      <p className="t-muted mt-[var(--s3)]">The review queue could not be read.</p>
                      {/* A case whose answer was lost stays on screen, to say what to do. */}
                      {shadowQueue.filter((item) => intakeHeld[item.intake_case_id]).map((item) => (
                        <div key={item.intake_case_id} className="mt-[var(--s3)] rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          <p className="font-semibold text-[color:var(--bone-200)]">{item.summary}</p>
                          <p className="mt-[var(--s2)] text-[color:var(--restricted-ink)]" role="status">
                            {intakeHeld[item.intake_case_id].failed ? INTAKE_HOLD_FAILED_WORDS : 'Checking…'}
                          </p>
                        </div>
                      ))}
                    </>
                  ) : shadowQueue.length === 0 ? (
                    <p className="t-muted mt-[var(--s3)]">No SHADOW queue items returned.</p>
                  ) : (
                    <div className="mt-[var(--s3)] space-y-[var(--s3)]">
                      {/* This panel used to render slice(0, 6) against a request
                          for 20, so fourteen pending cases could sit behind the
                          last card with nothing on screen suggesting they
                          existed. On a queue of decisions waiting on a person,
                          an undisclosed cap is not a display choice -- the work
                          simply disappears. It renders what it fetched, and says
                          what it did not fetch. */}
                      {shadowQueueTotal !== null && shadowQueueTotal > shadowQueue.length && (
                        <p className="t-muted">
                          Showing {shadowQueue.length} of {shadowQueueTotal}.{' '}
                          {shadowQueueTotal - shadowQueue.length} more{' '}
                          {shadowQueueTotal - shadowQueue.length === 1 ? 'case is' : 'cases are'}{' '}
                          in the queue and not listed here.
                        </p>
                      )}
                      {shadowQueue.map((item) => (
                        <div key={item.intake_case_id} id={`shadow-intel-${item.intake_case_id}`} className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          <p className="font-semibold text-[color:var(--bone-200)]">{item.summary}</p>
                          <p>Status: {shadowObservationStateLabel(item.status)}</p>
                          <p>Documents: {item.document_count}</p>
                          {intakeHeld[item.intake_case_id] ? (
                            <p className="mt-[var(--s2)] t-muted" role="status">
                              {intakeHeld[item.intake_case_id].failed ? INTAKE_HOLD_FAILED_WORDS : 'Checking…'}
                            </p>
                          ) : item.status === 'pending_review' && (
                            <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                              <button
                                type="button"
                                aria-disabled={intakeActionBusyId === item.intake_case_id}
                                onClick={() => void actOnIntakeCase(item.intake_case_id, 'approve', item.status)}
                                className="btn btn--ghost aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                aria-disabled={intakeActionBusyId === item.intake_case_id}
                                onClick={() => void actOnIntakeCase(item.intake_case_id, 'reject', item.status)}
                                className="btn btn--ghost aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                          {intakeActionErrors[item.intake_case_id] && (
                            <p className="mt-[var(--s2)] text-[color:var(--restricted-ink)]">{intakeActionErrors[item.intake_case_id]}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                  <h3 className="t-eyebrow">What SHADOW has noticed</h3>
                  {shadowObservationsUnavailable ? (
                    <p className="t-muted mt-[var(--s3)]">Observations could not be read.</p>
                  ) : shadowObservations.length === 0 ? (
                    <p className="t-muted mt-[var(--s3)]">No SHADOW observation items returned.</p>
                  ) : (
                    <div className="mt-[var(--s3)] space-y-[var(--s3)]">
                      {/* This one keeps its cap. It is a read-only feed rather
                          than a list of decisions waiting on someone, so showing
                          the most recent handful is a real editorial choice --
                          but it still has to admit it is doing so. */}
                      {shadowObservations.length > 6 && (
                        <p className="t-muted">
                          Showing the 6 most recent of {shadowObservations.length} loaded.
                        </p>
                      )}
                      {shadowObservations.slice(0, 6).map((item) => (
                        <div key={item.id} className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                          <p className="font-semibold text-[color:var(--bone-200)]">{shadowObservationLabel(item.label)}</p>
                          <p>From: {SHADOW_OBSERVATION_SOURCE_LABEL[item.source] ?? item.source}</p>
                          <p>Review: {shadowObservationStateLabel(item.review_state)}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {shadowReadError ? (
                <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                  <div className="flex items-center justify-between gap-[var(--s3)]">
                    <p className="text-[color:var(--restricted-ink)] text-[length:var(--t-md)] font-semibold">{shadowReadError}</p>
                    <button
                      onClick={() => void loadShadowData()}
                      className="btn btn--ghost flex-shrink-0"
                      aria-label="Retry loading SHADOW queue"
                    >
                      Retry
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {/* ASSESSMENTS */}
          {activeTab === 'assessments' && (
            <div className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)] animate-fadeIn">
              {/* This tab used to be a "Planned - Not Yet Implemented /
                  Coming soon" placeholder for coaching-effectiveness surveys
                  that nobody has built, on a screen where the real
                  assessments page (/coach/assessments, athlete tests such as
                  the jump test) already exists (LC-02). It points there. */}
              <h3 className="t-eyebrow">Assessments</h3>
              <p className="t-body text-[color:var(--bone-400)]">
                Record and read your athletes&apos; test results, such as the jump test.
              </p>
              <div className="flex flex-wrap gap-[var(--s3)]">
                <Link href="/coach/assessments" className="btn">
                  Open Assessments
                </Link>
              </div>
            </div>
          )}

          {/* FILM STUDY */}
          {activeTab === 'film-study' && (
            <div data-kept="" className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)] animate-fadeIn">
              {/* Human film study is BUILT. Per-skill machine scoring is not,
                  and is parked by owner decision.

                  This tab used to stamp the whole capability "Planned — Not
                  Yet Implemented" and promise "Coming soon: Video upload,
                  timestamp annotations, technical analysis tools", with the
                  upload itself labelled FRONT-END PLACEHOLDER. That was wrong
                  in the direction that costs a coach real work: uploads,
                  malware scanning, guardian-consent-gated playback, film-study
                  proposals and coach review all run today through
                  /api/pilot/video/* and /coach/video-analysis. A coach
                  reading the old copy would have gone on keeping clips
                  somewhere else.

                  The AI half stays honest and stays separate. Per-skill video
                  scoring of minors' technique is PARKED by owner decision
                  (BACKLOG-video-skill-scoring, docs/current/ACTIVE_WORK.md) --
                  not "coming soon", which is a schedule nobody promised. */}
              <h3 className="t-eyebrow">Film Study</h3>
              <p className="t-body text-[color:var(--bone-400)]">
                Coach-led film study is built and running: upload a clip, have it scanned, review it
                against an athlete, and record what you saw. Playback stays behind the guardian consent
                recorded for that athlete.
              </p>
              <div className="flex flex-wrap gap-[var(--s3)]">
                <Link href="/coach/video-analysis" className="btn">
                  Open Video Analysis
                </Link>
              </div>
              <div className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                <p className="t-label">Automatic technique scoring - parked, not scheduled</p>
                <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]">
                  Per-skill machine scoring -- punch detection, footwork grading, technique scores -- is
                  deliberately not built. Publishing machine judgements about a child&apos;s athletic ability
                  without proven accuracy is the risk being refused, not a queue position. Human film study
                  above is the analysis pathway.
                </p>
              </div>
            </div>
          )}

          {/* ATHLETE REVIEWS */}
          {activeTab === 'athlete-reviews' && (
            <div className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)] animate-fadeIn">
              <h3 className="t-eyebrow">Athlete Performance Reviews</h3>
              <p className="t-body text-[color:var(--bone-400)]">Comprehensive athlete progress tracking and performance feedback.</p>
              <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)] space-y-[var(--s3)]">
                <p className="t-label">Write a review</p>
                <label className="field">
                  <span className="t-label">Athlete</span>
                  <select
                    value={reviewAthleteId}
                    onChange={(event) => selectReviewAthlete(event.target.value)}
                    disabled={athletesLoading}
                    className="select"
                  >
                    <option value="">Choose an athlete</option>
                    {athletes.map((athlete) => (
                      <option key={athlete.id} value={athlete.id}>
                        {athlete.name}
                      </option>
                    ))}
                  </select>
                </label>
                {athletesLoading && (
                  <p className="t-data text-[color:var(--bone-400)]">Loading your athlete roster...</p>
                )}
                {!athletesLoading && athletesError && (
                  <p className="t-data text-[color:var(--restricted-ink)]">
                    The athlete roster could not be loaded, so sessions cannot be picked. Athletes and
                    sessions may exist that are not shown here.
                  </p>
                )}
                {!athletesLoading && !athletesError && athletes.length === 0 && (
                  <p className="t-data text-[color:var(--bone-400)]">
                    No athletes are on the roster yet. A session to review appears here once an athlete
                    has one recorded.
                  </p>
                )}

                {reviewSessionsState === 'loading' && (
                  <p className="t-data text-[color:var(--bone-400)]">Loading sessions...</p>
                )}
                {reviewSessionsState === 'unavailable' && (
                  <p className="t-data text-[color:var(--restricted-ink)]">
                    {reviewSessionsError} Sessions may exist that are not listed here -- do not read
                    this as &quot;no sessions&quot;.
                  </p>
                )}
                {reviewSessionsState === 'loaded' && reviewSessions.length === 0 && (
                  <p className="t-data text-[color:var(--bone-400)]">
                    No sessions are recorded for this athlete yet. One appears here as soon as a
                    session is persisted.
                  </p>
                )}
                {reviewSessionsState === 'loaded' && reviewSessions.length > 0 && (
                  <label className="field">
                    <span className="t-label">Session</span>
                    <select
                      value={reviewSessionId}
                      onChange={(event) => selectReviewSession(event.target.value)}
                      className="select"
                    >
                      <option value="">Select a session</option>
                      {reviewSessions.map((session) => (
                        <option key={session.sessionId} value={session.sessionId}>
                          {reviewSessionLabel(session)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {/* Lane P5: staff notes on the picked session. Staff only
                    (OD-2026-10-10-003 ruling 3); the route decides access. */}
                {reviewSessionId && reviewAthleteId ? (
                  <SessionStaffNotesPanel
                    key={`staff-notes-${reviewAthleteId}-${reviewSessionId}`}
                    sessionId={reviewSessionId}
                    athleteId={reviewAthleteId}
                  />
                ) : null}

                {/* What has already been said about this session, shown BEFORE
                    the coach writes more -- the endpoint keeps every review,
                    so a duplicate is prevented by reading, not by the server. */}
                {sessionReviewsState === 'loading' && (
                  <p className="t-data text-[color:var(--bone-400)]">Checking for existing reviews...</p>
                )}
                {sessionReviewsState === 'unavailable' && (
                  <p className="t-data text-[color:var(--restricted-ink)]">
                    Existing reviews could not be loaded. Reviews may exist on this session that are
                    not shown here.
                  </p>
                )}
                {sessionReviewsState === 'loaded' && sessionReviews.length === 0 && (
                  <p className="t-data text-[color:var(--bone-400)]">
                    No reviews on this session yet.
                  </p>
                )}
                {sessionReviewsState === 'loaded' && sessionReviews.length > 0 && (
                  <div className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s3)]">
                    <p className="t-label">Reviews already on this session</p>
                    {sessionReviews.map((review) => (
                      <div key={review.reviewId} className="border-t border-[color:rgb(var(--brass-400-rgb)_/_.12)] pt-[var(--s2)] first:border-t-0 first:pt-0">
                        <p className="t-data text-[color:var(--bone-300)]">
                          <span className="font-bold">{REVIEW_DECISION_LABEL[review.decision] ?? review.decision}</span>
                          {' -- '}
                          {review.coachId === coachAccountId
                            ? 'your review'
                            : 'another coach'}
                          {formatGymDateTimeShort(review.createdAt) ? ` -- ${formatGymDateTimeShort(review.createdAt)}` : ''}
                        </p>
                        {review.notes.trim() !== '' && (
                          <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">{review.notes}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <label className="field">
                  <span className="t-label">Decision</span>
                  <select
                    value={reviewDecision}
                    onChange={(event) => setReviewDecision(event.target.value)}
                    className="select"
                  >
                    {Object.entries(REVIEW_DECISION_LABEL).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="t-label">Review notes</span>
                  <textarea
                    value={reviewNotes}
                    onChange={(event) => setReviewNotes(event.target.value)}
                    placeholder="Review notes"
                    rows={4}
                    className="textarea"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void submitCoachReview()}
                  disabled={reviewSubmitting}
                  className="btn disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {reviewSubmitting ? 'Saving…' : 'Save Coach Review'}
                </button>
                {reviewSyncMessage ? <p className="t-data text-[color:var(--brass-300)]">{reviewSyncMessage}</p> : null}
              </div>
              {/* Progression intelligence is a real surface, not a planned
                  one. It was labelled "Planned" with a "Development
                  Recommendation: PLACEHOLDER" line while
                  /api/pilot/progression/{gaps,suggestions,assignments,
                  completions} and /coach/progression-intelligence were already
                  carrying recorded gaps, drill assignments and completions.

                  The "Coach Review Required" half of the old line was the one
                  true clause and is kept, in words: a suggestion is
                  deterministic and reaches nobody until a coach confirms or
                  dismisses it. That is the authority boundary, and it is not a
                  build state. */}
              <div className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                <p className="t-label">Progression Intelligence</p>
                <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]">
                  Recorded progression gaps, the drills assigned against them, and what was completed.
                  Suggestions are deterministic and reach no athlete until a coach confirms or dismisses
                  them -- the platform never decides this for you.
                </p>
                <Link href="/coach/progression-intelligence" className="btn btn--ghost mt-[var(--s3)]">
                  Open Progression Intelligence
                </Link>
              </div>
            </div>
          )}
    </>
  );

  if (newLook) {
    // What the closed drawer holds that a coach would open it for, on its front.
    const alerts = readinessTrackingAvailable ? redReadinessCount + yellowReadinessCount : 0;
    const moreWaiting = shadowQueueTotal !== null && shadowQueueTotal > shadowQueue.length;
    const workOpen = [
      readinessFeedState === 'error' ? 'Not read: readiness' : alerts > 0 && `Readiness alerts: ${alerts}`,
      shadowQueueUnavailable ? 'The review queue could not be read' : reviewsNeeded > 0 && `Open reviews: ${reviewsNeeded}${moreWaiting ? '+' : ''}`,
    ].filter(Boolean).join('. ') || 'The counts, and the work still open';
    return (
      <CoachHomeRoom
        tab={activeTab}
        top={boardShown ? <CoachHomeBoard floor={floorProps} counts={needsYouCounts} /> : masthead}
        needsYou={{ name: 'Needs you', holds: needsWords(needsYouCounts).words, body: <>{needsYouStrip}{safetyLists}<SafetyPages /></> }}
        notices={notices}
        tabRow={tabRow}
        folds={boardShown ? [
          { name: 'Athletes', holds: 'The roster, and whoever you pick from it', body: <div className="space-y-6">{rosterAndPicked}</div>, open: athleteChosenByCoach },
          { name: "Today's session", holds: "What is running, today's classes and the gym TVs", body: <div className="grid grid-cols-1 md:grid-cols-2 gap-6">{todaysSession}</div> },
          { name: 'Readiness, reviews and tasks', holds: workOpen, body: <>{readinessTiles}{openTasks}</> },
          { name: 'Every page, by job', holds: 'Class, athletes, plan, safety and more', body: jobs },
        ] : []}
        foot={<>{boardShown && dashboardHelp}{standing}<WorkAxis /></>}
      >
        {summary}
        {otherTabs}
      </CoachHomeRoom>
    );
  }

  return (
    <div className="text-[color:var(--bone-200)]">
      <div className="max-w-7xl mx-auto p-[var(--s4)] space-y-[var(--s6)]">
        {masthead}
        {tabRow}
        {needsYouStrip}
        {boardShown && <CoachFloorFocus {...floorProps} />}
        {safetyLists}
        {jobs}
        {notices}
        {standing}
        {summary}

        {/* TAB CONTENT */}
        <div className="space-y-6">
          {/* DASHBOARD */}
          {boardShown && (
            <div className="space-y-6 animate-fadeIn">
              {readinessTiles}
              {dashboardHelp}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {todaysSession}
                {rosterAndPicked}
                {openTasks}
              </div>
            </div>
          )}
          {otherTabs}
        </div>

        {/* The four words, at the foot of the page. See WorkAxis for why this
            is not the motto line that was taken out of this header. */}
        <WorkAxis />
      </div>
    </div>
  );
}
