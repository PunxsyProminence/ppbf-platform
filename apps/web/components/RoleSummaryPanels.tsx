'use client';

import React from 'react';
import Link from 'next/link';
import { RabbitHole, type RabbitHoleAnchor } from './RabbitHole';
import ShadowChatButton from './ShadowChatButton';

/**
 * A count only a successful read may carry. 'loading' and 'unavailable' are
 * not zero: 0 is a measurement, and neither state has measured anything.
 */
export type AthleteCountRead =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'read'; count: number };

/**
 * Whether today's wellness check-in is on record, as the wellness read says.
 *
 * Four states and no score, on purpose. 'not_recorded' is something only a
 * read that answered may say; 'loading' and 'unavailable' are not absence --
 * "you have not done your wellness check" said about a request still in
 * flight, or one that failed, tells a child to redo something they may
 * already have done. No answer from the check-in travels in this type, so the
 * tile cannot read back, average or band one.
 */
export type AthleteWellnessTodayRead =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'recorded' }
  | { status: 'not_recorded' };

/** What the Today's Wellness tile says for each state. See AthleteWellnessTodayRead. */
const WELLNESS_TODAY_TEXT: Record<AthleteWellnessTodayRead['status'], string> = {
  recorded: 'Recorded today',
  not_recorded: 'Not recorded today',
  loading: 'Checking...',
  unavailable: 'Unavailable',
};

interface AthleteSummaryPanelProps {
  // Today's wellness check-in, as a state. It replaced `readiness` and
  // `readinessValue` (A-FIN-01), which carried the check-in slider's band and
  // number -- and the number started at 8, so the tile showed an answer the
  // athlete had not given (see the tile comment below).
  wellnessToday: AthleteWellnessTodayRead;
  // The coach-assigned work still open, as the Floor lists it. A state, not a
  // bare number, because a bare number made "still loading" and "the read
  // failed" render as 0 -- which tells a child their coach set them nothing.
  openCoachWork: AthleteCountRead;
  // Same contract as openCoachWork: a failed goals read rendered "Active
  // Goals 0" while the goals tab said the read failed.
  goalsActive: AthleteCountRead;
  upcomingSession?: string;
  // No unreadMessages here, deliberately. The athlete has no inbound message
  // feed: the Messages tab is write-only Ask-SHADOW (replies are read in
  // SHADOW Chat), and nothing counts unread anything for this surface. The
  // tile that stood here rendered a hardcoded 0 -- "Messages 0" tells a child
  // nobody has written to them, as a measurement, when no feed exists to
  // measure. Same rule as sessionStatus on the coach panel below: a tile is a
  // claim that something was measured. The tile returns when a real unread
  // count backs it (the parent panel's number|null contract is the model).
}

interface CoachSummaryPanelProps {
  /**
   * The live session, or null when nothing tracks one yet.
   *
   * Null rather than a placeholder string on purpose. This used to arrive as
   * 'Unavailable - not yet tracked' and render as a KPI tile, which put a tile
   * whose entire content is "this does not work" at the head of a row of
   * measurements. A tile is a claim that something was measured; saying so is
   * a disclosure, and the two do not belong in the same object. The disclosure
   * survives below the row, in a voice that fits it.
   */
  sessionStatus: string | null;
  /**
   * How many athletes are on this coach's roster.
   *
   * The ROSTER, deliberately, not an attendance-derived count. This used to
   * be the number of athletes whose attendance was anything other than
   * 'Unknown' -- and loadAthletes hardcodes 'Unknown' for every athlete
   * because no attendance feed exists, so it was ALWAYS zero. Every coach,
   * always, was told "Nobody is assigned to you yet" directly above their
   * real roster. A claim derived from a column the platform never feeds is
   * not a measurement; it is a sentence that happens to be false.
   *
   * null when the roster read FAILED. The emptied list is not an empty floor,
   * and "Nobody is assigned to you yet" said over a failed read is the same
   * false sentence by another route.
   */
  activeAthletes: number | null;
  /*
   * null on each count means "no feed answered this" and renders as a
   * disclosure rather than a number -- the contract ParentSummaryPanel below
   * already documents and the one place it had not been applied.
   *
   * The distinction matters most AT ZERO. "Injuries 0" is the good news a
   * coach came to check; the same 0 standing in for a feed that does not
   * exist (injuryFlag is null for every athlete) or a queue that failed to
   * load tells them nothing is wrong when nobody knows.
   */
  injuryFlags: number | null;
  reviewsNeeded: number | null;
  assignmentsDue: number | null;
}

interface ParentSummaryPanelProps {
  childProgress: string;
  /* The selected child's label, named on the three tiles that count that
     child alone (Progress, Upcoming, Class attendance), so a parent of two
     can tell whose figure it is (FAM-12). Built by the same rule as the
     all-children tiles' labels. null (no child selected) names nobody. */
  childLabel?: string | null;
  // null on every count means "no backend feed answered this" and renders as
  // Unavailable. A number -- including 0 -- is a real observation. The
  // distinction matters most at zero: "0 tasks due" tells a parent nothing is
  // expected of them, which must never be the rendering of a feed that does
  // not exist or did not load.
  /* Parent Floor tasks and New messages count every linked child, so each
     carries one named count per child (AS-9 Q4 = A), never one total across
     children. null until the messages read AND the children read have both
     answered. An empty list is a family with no linked child: it reads 0. */
  tasksDue: ReadonlyArray<ChildCount> | null;
  upcomingEvents: number | null;
  /* The selected child's recorded attendance marks, counted, never divided:
     the marks record what happened, and nothing records what was expected,
     so no rate a family could read is defined (see the scheduler note in
     ParentHub.tsx). `latest` is the whole line ("Last class <when it was
     held>"), built by the hub: it knows whether the date is the class's own
     or only the time a mark was written. */
  attendance: { present: number; excused: number; absent: number; latest: string | null } | null;
  unreadMessages: ReadonlyArray<ChildCount> | null;
}

/** One child's count on a parent tile: the child's label (first name; full
 *  name when two share a first name; "Your child" with no name on file) and
 *  the figure. */
export interface ChildCount {
  label: string;
  count: number;
}

/* "Ada 2 · Ben 0". A family with no linked child and nothing counted reads
   "0": the read answered, and it held nothing. */
function childCountsLine(counts: ReadonlyArray<ChildCount>): string {
  if (counts.length === 0) return '0';
  return counts.map((entry) => `${entry.label} ${entry.count}`).join(' · ');
}

interface AdminSummaryPanelProps {
  programAlerts: number;
  boardAlerts: number;
  openAssignments: number;
  complianceItems: number;
  pendingReviews: number;
}

interface HelpPanelProps {
  title: string;
  description: string;
  usage: string[];
  mistakes: string[];
  // Optional: a caller with its own inline SHADOW chat input (e.g. one that
  // pre-fills a suggested question) can pass a real handler here. Callers
  // without one get a real link into live SHADOW chat instead of a dead
  // button -- this used to always be a plain button wired to a no-op.
  onAskShadow?: () => void;
  // Optional: the vocabulary term this panel is about. Passing one renders any
  // authored deep-dive lessons written against it. Optional because ~50 call
  // sites predate it, and an anchor nobody has written about renders nothing.
  anchor?: RabbitHoleAnchor;
}

interface RoleSpecificShadowProps {
  role: 'athlete' | 'coach' | 'parent' | 'admin';
  description: string;
  chatContext: string;
}

/* The KPI vocabulary of these panels, drawn from the sheet rather than
   rebuilt per cell. A neutral figure sits on raised leather; a safety state
   keeps its saturated band (Law 2) and always carries a glyph beside its
   uppercase label (Law 3). Auditable numbers speak in the data voice at a
   ladder size — .t-data pins 13px, so the size is composed by hand. */
const KPI_TILE = 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]';
const KPI_VALUE = 'mt-[var(--s3)] font-mono text-[length:var(--t-lg)] font-bold text-[color:var(--bone-100)]';
/* The sheet now ships that composition as the .stat family; neutral
   measurement cells compose it with their material. Banded safety cells
   (Law 2) keep the hand-composed pair above. */
const STAT_TILE = 'stat';

// ATHLETE SUMMARY PANEL
export function AthleteSummaryPanel({
  wellnessToday,
  openCoachWork,
  goalsActive,
  upcomingSession
}: Readonly<AthleteSummaryPanelProps>) {
  return (
    <div className="mb-[var(--s6)] grid grid-cols-2 gap-[var(--s4)] md:grid-cols-4">
      {/* TODAY'S WELLNESS (A-FIN-01). This tile was "Your Self-Report" over
          "8/10 · GREEN", and the 8 was the check-in slider's starting
          position: before the athlete touched anything, their own summary
          said they had reported 8/10. The slider is gone. What the tile says
          now is whether the pre-session self-report that IS stored -- today's
          wellness check -- is on record: a state from the wellness read, and
          nothing from inside it. No score, no average, no band, and so no
          colour: a neutral tile, because none of the four states is a safety
          state.

          It had already stopped giving instructions (2026-08-24: GREEN said
          "READY FOR TRAINING", YELLOW "MODIFY TRAINING", RED "COACH REVIEW
          REQUIRED" until #597), and the "not a clearance" line it carried then
          is kept, because the wellness check is not one either. */}
      <div className={KPI_TILE} data-kept="">
        <p className="t-label">How I feel today</p>
        <p className="t-body mt-[var(--s3)]">{WELLNESS_TODAY_TEXT[wellnessToday.status]}</p>
        <p className="t-muted mt-[var(--s2)]">Your own words. Not a clearance.</p>
      </div>

      {/* Open coach work: every assigned or in-progress row a coach set,
          counted from the same read the Floor lists. It was "Tasks Due", and
          nothing here reads a due date -- the Floor deliberately shows every
          open row rather than inventing a "due" window (A-FIN-04), so "due"
          would be a claim no source supports. Only a successful read shows a
          number, a real 0 included; a read in flight or one that failed says
          so in words, the way the parent panel's null contract does. */}
      {openCoachWork.status === 'read' ? (
        <div className={STAT_TILE}>
          <p className="stat-label">Open Coach Work</p>
          <p className="stat-val">{openCoachWork.count}</p>
        </div>
      ) : (
        <div className={KPI_TILE}>
          <p className="t-label">Open Coach Work</p>
          <p className="t-body mt-[var(--s3)]">{openCoachWork.status === 'loading' ? 'Checking...' : 'Unavailable'}</p>
        </div>
      )}

      {/* Goals */}
      {goalsActive.status === 'read' ? (
        <div className={STAT_TILE}>
          <p className="stat-label">Active Goals</p>
          <p className="stat-val">{goalsActive.count}</p>
        </div>
      ) : (
        <div className={KPI_TILE}>
          <p className="t-label">Active Goals</p>
          <p className="t-body mt-[var(--s3)]">{goalsActive.status === 'loading' ? 'Checking...' : 'Unavailable'}</p>
        </div>
      )}

      {/* Upcoming Session */}
      <div className={`${KPI_TILE} md:col-span-1`}>
        <p className="t-label">Next Session</p>
        <p className="t-body mt-[var(--s3)]">{upcomingSession || 'No session'}</p>
      </div>

    </div>
  );
}

/* The app does keep injuries, on Athlete Safety; the coach home counts none of them, and says where
   they are instead of calling the feed missing. Used by this strip and the Dashboard's injury tile. */
export function InjuriesElsewhere({ className }: Readonly<{ className: string }>) {
  return (
    <p className={className}>
      Injuries: on{' '}
      <Link href="/coach/athlete-safety" className="inline-flex min-h-[var(--tap)] items-center underline">
        Athlete Safety
      </Link>
      . This page does not count them.
    </p>
  );
}

// COACH SUMMARY PANEL
export function CoachSummaryPanel({
  sessionStatus,
  activeAthletes,
  injuryFlags,
  reviewsNeeded,
  assignmentsDue
}: Readonly<CoachSummaryPanelProps>) {
  const injuriesFlagged = injuryFlags !== null && injuryFlags > 0;

  /* One renderer for all three counts, so a later edit cannot restore the
     bare number on one tile and leave the other two honest. */
  const count = (value: number | null) => (value === null
    ? <span className="text-[color:var(--bone-400)]">Unavailable</span>
    : value);

  /* A zero is worth reading only once there is somebody it could have counted.
     "Injuries 0" across a real roster is the good news a coach came to check;
     the same 0 with nobody assigned is arithmetic on an empty set, and four
     tiles of it read as a working dashboard with nothing in it rather than as
     an empty floor. So the counts appear when the roster does, and the empty
     floor says it is empty in one line.

     WHAT THIS BRANCH IS NOW KEYED ON, AND WHY IT MOVED. `activeAthletes` is
     the ROSTER SIZE. It used to be the number of athletes whose attendance
     read anything but 'Unknown', and since no attendance feed exists that was
     always zero -- so this branch fired for every coach, always, printing
     "Nobody is assigned to you yet" a few hundred pixels above the roster
     itself. An empty floor is a real state and still gets this line; it is
     just no longer the only state. */
  if (activeAthletes === null) {
    return (
      <div className="mb-[var(--s6)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] mat-leather p-[var(--s5)]">
        <p className="t-label">Your floor</p>
        <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
          Your roster could not be read, so this cannot say who is assigned to you.
        </p>
        {sessionStatus ? <p className="t-muted mt-[var(--s3)]">{sessionStatus}</p> : null}
      </div>
    );
  }

  if (activeAthletes === 0) {
    return (
      <div data-kept="" className="mb-[var(--s6)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] mat-leather p-[var(--s5)]">
        <p className="t-label">Your floor</p>
        <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
          Nobody is assigned to you yet. Reviews and assignments start counting here the
          moment an athlete lands on your roster.
        </p>
        <InjuriesElsewhere className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]" />
        {sessionStatus ? <p className="t-muted mt-[var(--s3)]">{sessionStatus}</p> : null}
      </div>
    );
  }

  return (
    <>
    <div className="mb-[var(--s4)] grid grid-cols-2 gap-[var(--s4)] md:grid-cols-4">
      {/* Active Athletes */}
      <div className={STAT_TILE}>
        <p className="stat-label">Athletes</p>
        <p className="stat-val">{activeAthletes}</p>
      </div>

      {/* Injury Flags */}
      <div data-kept="" className={injuriesFlagged
        ? 'rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] bg-[color-mix(in_srgb,var(--restricted)_16%,transparent)] p-[var(--s4)]'
        : KPI_TILE}
      >
        <p className="t-label">Injuries</p>
        {injuryFlags === null ? (
          <InjuriesElsewhere className="t-muted mt-[var(--s3)]" />
        ) : (
          <p className={KPI_VALUE}>
            {injuriesFlagged ? <span aria-hidden="true">▲ </span> : null}
            <span>{injuryFlags}</span>
          </p>
        )}
      </div>

      {/* Reviews */}
      <div className={STAT_TILE}>
        <p className="stat-label">Reviews</p>
        <p className="stat-val">{count(reviewsNeeded)}</p>
      </div>

      {/* Assignments */}
      <div className={STAT_TILE}>
        <p className="stat-label">Due</p>
        <p className="stat-val">{count(assignmentsDue)}</p>
      </div>
    </div>

    {/* The session disclosure, out of the tile row. It is not a measurement,
        so it does not get the object that means one. */}
    {sessionStatus ? (
      <p className="t-muted mb-[var(--s6)]">{sessionStatus}</p>
    ) : null}
    </>
  );
}

// PARENT SUMMARY PANEL
export function ParentSummaryPanel({
  childProgress,
  childLabel = null,
  tasksDue,
  upcomingEvents,
  attendance,
  unreadMessages
}: Readonly<ParentSummaryPanelProps>) {
  // null means no data has been tracked or the read failed -- every such
  // cell must render as a neutral "no data" state, not as a number. Feeding
  // null through as 0 would tell a parent "nothing due / nothing upcoming /
  // no messages" when the truth is "nobody knows".
  const forChild = (label: string) => (childLabel ? `${label} · ${childLabel}` : label);
  return (
    <div className="mb-[var(--s6)] grid grid-cols-2 gap-[var(--s4)] md:grid-cols-5">
      {/* Progress */}
      <div className={KPI_TILE}>
        <p className="t-label">{forChild('Progress')}</p>
        <p className="t-body mt-[var(--s3)]">{childProgress}</p>
      </div>

      {/* Tasks. The tile counts what the Parent Floor tab lists (the things
          the coach has asked the family to do), so it carries that tab's
          name. It was "Home Tasks", which a parent reads as the Assignments
          tab's drills and workouts (parent walk 2026-10-19 item 4).
          PROPOSED label. */}
      {tasksDue === null ? (
        <div className={KPI_TILE}>
          <p className="t-label">Parent Floor tasks</p>
          <p className="t-body mt-[var(--s3)]">Unavailable</p>
        </div>
      ) : (
        <div className={KPI_TILE}>
          <p className="t-label">Parent Floor tasks</p>
          <p className="t-body mt-[var(--s3)]">{childCountsLine(tasksDue)}</p>
        </div>
      )}

      {/* Events */}
      {upcomingEvents === null ? (
        <div className={KPI_TILE}>
          <p className="t-label">{forChild('Upcoming')}</p>
          <p className="t-body mt-[var(--s3)]">Unavailable</p>
        </div>
      ) : (
        <div className={STAT_TILE}>
          <p className="stat-label">{forChild('Upcoming')}</p>
          <p className="stat-val">{upcomingEvents}</p>
        </div>
      )}

      {/* Attendance. "Class attendance", so it is not read as the Progress
          tile's training sessions logged: two counts, two records (parent walk
          2026-10-19 item 3). PROPOSED label. */}
      {attendance === null ? (
        <div className={KPI_TILE}>
          <p className="t-label">{forChild('Class attendance')}</p>
          <p className="t-body mt-[var(--s3)]">Unavailable</p>
        </div>
      ) : (
        <div className={KPI_TILE}>
          <p className="t-label">{forChild('Class attendance')}</p>
          <p className="t-body mt-[var(--s3)]">
            {`Present ${attendance.present} · Excused ${attendance.excused} · Absent ${attendance.absent}`}
          </p>
          {attendance.latest ? (
            <p className="t-muted mt-[var(--s2)]">{attendance.latest}</p>
          ) : null}
        </div>
      )}

      {/* New messages: the ones this guardian has not opened yet (FC-08).
          PROPOSED label, was "Messages". */}
      {unreadMessages === null ? (
        <div className={KPI_TILE}>
          <p className="t-label">New messages</p>
          <p className="t-body mt-[var(--s3)]">Unavailable</p>
        </div>
      ) : (
        <div className={KPI_TILE}>
          <p className="t-label">New messages</p>
          <p className="t-body mt-[var(--s3)]">{childCountsLine(unreadMessages)}</p>
        </div>
      )}
    </div>
  );
}

// ADMIN SUMMARY PANEL
export function AdminSummaryPanel({
  programAlerts,
  boardAlerts,
  openAssignments,
  complianceItems,
  pendingReviews
}: Readonly<AdminSummaryPanelProps>) {
  const programFlagged = programAlerts > 0;
  const boardFlagged = boardAlerts > 0;

  return (
    <div className="mb-[var(--s6)] grid grid-cols-2 gap-[var(--s4)] md:grid-cols-5">
      {/* Program Alerts */}
      <div className={programFlagged
        ? 'rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] bg-[color-mix(in_srgb,var(--restricted)_16%,transparent)] p-[var(--s4)]'
        : KPI_TILE}
      >
        <p className="t-label">Program</p>
        <p className={KPI_VALUE}>
          {programFlagged ? <span aria-hidden="true">▲ </span> : null}
          <span>{programAlerts}</span>
        </p>
      </div>

      {/* Board Alerts */}
      <div className={boardFlagged
        ? 'rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] bg-[color-mix(in_srgb,var(--restricted)_16%,transparent)] p-[var(--s4)]'
        : KPI_TILE}
      >
        <p className="t-label">Board</p>
        <p className={KPI_VALUE}>
          {boardFlagged ? <span aria-hidden="true">▲ </span> : null}
          <span>{boardAlerts}</span>
        </p>
      </div>

      {/* Open Assignments */}
      <div className={STAT_TILE}>
        <p className="stat-label">Open</p>
        <p className="stat-val">{openAssignments}</p>
      </div>

      {/* Compliance */}
      <div className={STAT_TILE}>
        <p className="stat-label">Compliance</p>
        <p className="stat-val">{complianceItems}</p>
      </div>

      {/* Reviews */}
      <div className={STAT_TILE}>
        <p className="stat-label">Reviews</p>
        <p className="stat-val">{pendingReviews}</p>
      </div>
    </div>
  );
}

// HELP PANEL COMPONENT
export function HelpPanel({
  title,
  description,
  usage,
  mistakes,
  onAskShadow,
  anchor
}: Readonly<HelpPanelProps>) {
  const [expanded, setExpanded] = React.useState(false);

  return (
    <div className="rounded-[var(--r-md)] border-l-4 border-[color:var(--brass-600)] p-[var(--s4)]">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center justify-between text-left"
        aria-expanded={expanded}
      >
        <h3 className="t-label">HELP: {title}</h3>
        <span aria-hidden="true" className="text-[length:var(--t-lg)] text-[color:var(--brass-400)]">{expanded ? '−' : '+'}</span>
      </button>

      {expanded && (
        <div className="t-body mt-[var(--s4)] space-y-[var(--s3)]">
          <div>
            <p className="t-command">What it is:</p>
            <p>{description}</p>
          </div>
          <div>
            <p className="t-command">How to use:</p>
            <ul className="list-inside list-disc space-y-1">
              {usage.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <div>
            <p className="t-command">Common mistakes:</p>
            <ul className="list-inside list-disc space-y-1">
              {mistakes.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          {anchor ? <RabbitHole anchor={anchor} /> : null}
          {onAskShadow ? (
            <button
              onClick={onAskShadow}
              className="btn mt-[var(--s3)] w-full"
            >
              ASK SHADOW
            </button>
          ) : (
            <ShadowChatButton
              context={title}
              label="ASK SHADOW"
              className="btn mt-[var(--s3)] w-full"
            />
          )}
        </div>
      )}
    </div>
  );
}

// ROLE-SPECIFIC SHADOW COMPONENT
export function RoleSpecificShadow({
  role,
  description,
  chatContext
}: Readonly<RoleSpecificShadowProps>) {
  const roleIdentity = {
    athlete: 'SHADOW (ATHLETE MODE)',
    coach: 'SHADOW (COACH MODE)',
    parent: 'SHADOW (PARENT MODE)',
    admin: 'SHADOW (ADMIN MODE)'
  }[role];

  // Role is identity, not safety state. This map used to spend the ladder on
  // it -- athlete green, coach the locked red, parent the restricted orange --
  // which meant a parent's card wore the caution colour and a coach's wore the
  // one reserved for an athlete who may not participate. Law 2 exists to stop
  // exactly that. Four brass and patina tones stay just as distinguishable
  // while claiming nothing about anyone's clearance.
  const borderColor = {
    athlete: 'border-[var(--brass-400)]',
    coach: 'border-[var(--brass-700)]',
    parent: 'border-[var(--patina-500)]',
    admin: 'border-[var(--hide-600)]'
  }[role];

  // This card intentionally shows no canned question/answer example. A prior
  // version displayed a hardcoded sample exchange (including, in the coach
  // case, specific fabricated athlete names and injury/readiness flags) as if
  // it were a live SHADOW response. Every response shown to a user must come
  // from the real chat below/linked here, never a static placeholder that
  // could be mistaken for real guidance about a real athlete.
  return (
    <div className={`border-l-4 ${borderColor} space-y-[var(--s3)] p-[var(--s4)] font-mono text-[length:var(--t-xs)]`}>
      {/* prompt-line, not a stated brass: this card renders on leather for the
          coach and admin and on canvas inside ParentHub, and --brass-400 is a
          leather ink -- on cream it measured ~2.9:1. The sheet restates the
          class per ground the way it does for the type voices. */}
      <p className="prompt-line">&gt; {roleIdentity}</p>
      <p className="t-body whitespace-pre-wrap">{description}</p>
      <ShadowChatButton
        context={chatContext}
        label="Ask SHADOW"
        className="btn btn--ghost"
      />
    </div>
  );
}
