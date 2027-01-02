'use client';

import { useEffect, useState } from 'react';
import StepNotes from '@/components/IssuedWorkoutStepNotes';
import { scaleLevelName } from '@/src/lib/drillPresentation';
import RabbitHole from '@/components/RabbitHole';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import BackHome from '@/components/BackHome';
import FamilyChildPicker, { familyChildLabel, openingChild } from '@/components/FamilyChildPicker';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateNumeric } from '@/src/lib/gymTime';
import {
  readDatedIssuedWorkouts,
  sectionAssignedWork,
  type DatedIssuedWorkout,
  type IssuedWorkoutStepView,
} from '@/src/lib/issuedWorkouts';

import s from './RopeLadder.module.css';

// A rabbit hole renders as a paper note carrying the gym's own vocabulary
// lesson for a term on the card. Parent surfaces sit on the warm canvas
// ground, so the note takes the paper material plus a brass rule, same as the
// athlete's own gap cards.
const GAP_RABBIT_HOLE_CLASS =
  'mat-paper mt-[var(--s3)] rounded-[var(--r-sm)] border-l-4 border-[color:var(--brass-500)] p-[var(--s3)]';

// This page reads the SAME progression records the athlete and coach surfaces
// read -- pilot progression gaps, drill assignments, and completions. All
// three GET routes already allow the parent role and enforce the guardian
// link server-side (assertActorCanAccessAthlete -> isGuardianLinkedToAthlete),
// and their projections are already athlete-safe (no detection payloads, no
// staff identifiers). A guardian reads what their child reads, never more,
// and less where the record holds staff notes: a logged entry reaches a
// guardian without its free-text notes (toFamilyCompletion). This surface is deliberately read-only: logging a completion is the
// athlete's or a coach's act, not a guardian's, and the completions route
// enforces that on POST.
interface LinkedChild {
  athlete_id: string;
  full_name?: string;
}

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
  drill_name: string;
  drill_description: string;
  drill_display_name?: string;
  drill_display_description?: string;
  drill_difficulty: string;
  // The level of a single drill the coach issued at one (a workout's step carries its own).
  demand_level?: string | null;
  rep_count?: number;
  duration_minutes?: number;
  frequency_per_week?: number;
  due_date?: string;
  completion_percentage: number;
  status: string;
  created_at: string;
  // Who assigned it, as a name (OD-2026-10-06-025 ruling 2). A guardian is
  // sent a name and never an account id; optional so a row from a server
  // that predates the field renders without the line, not blank.
  assigned_by_name?: string;
}

interface AssignmentCompletion {
  completion_id: string;
  assignment_id: string;
  reps_completed?: number | null;
  verification_status: string;
  completed_at: string;
  verified_at?: string | null;
}

/** What a part wears: the old look's classes and size, or its own in the new one (RopeLadder.module.css). */
const wears = (newLook: boolean) => (old: string, drawn?: string, fontSize?: string) =>
  newLook ? { className: drawn } : { className: old, ...(fontSize ? { style: { fontSize } } : {}) };

const GapBadge = ({ severity }: { severity: string }) => {
  const rungs: Record<string, { className: string; glyph: string }> = {
    critical: { className: 'badge badge--restricted', glyph: '▲' },
    high: { className: 'badge badge--restricted', glyph: '▲' },
    medium: { className: 'badge badge--restricted', glyph: '▲' },
    low: { className: 'badge badge--cleared', glyph: '✓' },
  };
  const rung = rungs[severity] || rungs.medium;
  return <span className={rung.className}><i>{rung.glyph}</i>{severity}</span>;
};

const StatusBadge = ({ status, type }: { status: string; type: 'gap' | 'assignment' | 'completion' }) => {
  const statusRungs: Record<string, Record<string, { className: string; glyph: string } | null>> = {
    gap: {
      identified: { className: 'badge badge--monitor', glyph: '◉' },
      assigned: { className: 'badge badge--monitor', glyph: '◉' },
      in_progress: { className: 'badge badge--monitor', glyph: '◉' },
      completed: { className: 'badge badge--cleared', glyph: '✓' },
      // TRAIN-3 PR c (30C-F3): a deferred gap says so, in the plain words the coach page and the
      // athlete page use; no reason and nothing staff-only.
      deferred: { className: 'badge badge--filed', glyph: '◌' },
    },
    assignment: {
      assigned: { className: 'badge badge--monitor', glyph: '◉' },
      in_progress: { className: 'badge badge--monitor', glyph: '◉' },
      completed: { className: 'badge badge--cleared', glyph: '✓' },
      incomplete: { className: 'badge badge--restricted', glyph: '▲' },
      cancelled: null,
    },
    completion: {
      pending: { className: 'badge badge--restricted', glyph: '▲' },
      verified: { className: 'badge badge--cleared', glyph: '✓' },
      disputed: { className: 'badge badge--restricted', glyph: '▲' },
    },
  };
  const rung = statusRungs[type]?.[status];
  if (!rung) return null;
  const label = type === 'gap' && status === 'deferred' ? 'Put off for now' : status.replaceAll('_', ' ');
  return <span className={rung.className}><i>{rung.glyph}</i>{label}</span>;
};

/**
 * One assigned drill as a guardian reads it: read-only. `step` is set when the
 * drill is a step of an issued workout; it then says its step number and what
 * the template says beside the step -- the scale level when the coach set one,
 * the contact level as the coach wrote it, and the note. Nothing is said about
 * a contact level beyond the level itself.
 *
 * The reps and minutes are the coach's, drawn only when set (a workout step
 * carries them, and the athlete's own page shows them). The due date is a
 * calendar day and is drawn from its parts (lib/calendarDay.ts): read as an
 * instant it prints the day before.
 */
function AssignmentRecord({
  assignment,
  completions,
  step,
  newLook,
}: {
  assignment: DrillAssignment;
  completions: AssignmentCompletion[];
  step: IssuedWorkoutStepView | null;
  newLook: boolean;
}) {
  const wear = wears(newLook);
  // Under a workout and its block the drill's heading is two levels further down.
  const DrillHeading = step ? 'h5' : 'h3';
  return (
    <>
      <div {...wear('flex flex-wrap items-start justify-between gap-[var(--s3)]', s.line)}>
        <div>
          {step ? <p {...wear('t-label', s.number)}>Step {step.ordinal}</p> : null}
          <DrillHeading {...wear('t-body font-semibold', s.title)}>
            {assignment.drill_display_name || assignment.drill_name}
          </DrillHeading>
          <p {...wear('t-body mt-[var(--s2)]', undefined, 'var(--t-sm)')}>
            {assignment.drill_display_description || assignment.drill_description}
          </p>
          {/* Inside the line: the card's grid has no row for another part once work is logged (RopeLadder.module.css). */}
          {!step && assignment.demand_level ? <p className="t-body mt-[var(--s3)]">Scale: {scaleLevelName(assignment.demand_level)}</p> : null}
        </div>
        <StatusBadge status={assignment.status} type="assignment" />
      </div>
      {step ? <StepNotes step={step} /> : null}
      <dl {...wear('mt-[var(--s4)] flex flex-wrap gap-x-[var(--s5)] gap-y-[var(--s2)]', s.facts)}>
        <div>
          <dt {...wear('t-label')}>Completion</dt>
          <dd {...wear('t-data')}>{Math.min(Math.max(assignment.completion_percentage, 0), 100)}%</dd>
        </div>
        {assignment.rep_count != null ? (
          <div>
            <dt {...wear('t-label')}>Reps</dt>
            <dd {...wear('t-data')}>{assignment.rep_count}</dd>
          </div>
        ) : null}
        {assignment.duration_minutes != null ? (
          <div>
            <dt {...wear('t-label')}>Duration</dt>
            <dd {...wear('t-data')}>{assignment.duration_minutes} min</dd>
          </div>
        ) : null}
        {assignment.frequency_per_week ? (
          <div>
            <dt {...wear('t-label')}>Per week</dt>
            <dd {...wear('t-data')}>{assignment.frequency_per_week}x</dd>
          </div>
        ) : null}
        {assignment.due_date ? (
          <div>
            <dt {...wear('t-label')}>Due</dt>
            <dd {...wear('t-data')}>{formatCalendarDay(assignment.due_date)}</dd>
          </div>
        ) : null}
        {assignment.assigned_by_name ? (
          <div>
            <dt {...wear('t-label')}>Assigned by</dt>
            <dd {...wear('t-data')}>{assignment.assigned_by_name}</dd>
          </div>
        ) : null}
      </dl>
      {completions.length > 0 ? (
        <div {...wear('mt-[var(--s4)]', s.logged)}>
          <p {...wear('t-label')}>Logged work</p>
          <ul {...wear('mt-[var(--s2)] space-y-[var(--s2)]')}>
            {completions.map((completion) => (
              <li key={completion.completion_id} {...wear('flex flex-wrap items-center gap-[var(--s3)]')}>
                <span {...wear('t-data', undefined, 'var(--t-xs)')}>
                  {formatGymDateNumeric(completion.completed_at)}
                </span>
                {completion.reps_completed != null ? (
                  <span {...wear('t-data', undefined, 'var(--t-xs)')}>
                    {completion.reps_completed} reps
                  </span>
                ) : null}
                <StatusBadge status={completion.verification_status} type="completion" />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

export default function ParentProgressionVisibilityPage() {
  const newLook = useRoomLook('childsPath') === 'new';
  const wear = wears(newLook);
  const [children, setChildren] = useState<LinkedChild[]>([]);
  const [childrenLoading, setChildrenLoading] = useState(true);
  const [activeChildId, setActiveChildId] = useState<string | null>(null);
  const [gaps, setGaps] = useState<ProgressionGap[]>([]);
  const [assignments, setAssignments] = useState<DrillAssignment[]>([]);
  // Which of the assignments are steps of an issued workout, and in what order.
  const [workouts, setWorkouts] = useState<DatedIssuedWorkout[]>([]);
  const [completions, setCompletions] = useState<AssignmentCompletion[]>([]);
  const [progressionLoading, setProgressionLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Which read failed, kept apart from the message: an empty list from a failed
  // read must not render "No linked athletes" or "No progression gaps".
  const [childrenFailed, setChildrenFailed] = useState(false);
  const [progressionFailed, setProgressionFailed] = useState(false);
  // The child the record on screen was read for. Until it is the chosen child,
  // the page says Loading, never "No progression gaps" for a child nobody read.
  const [progressionFor, setProgressionFor] = useState<string | null>(null);

  // One card per child, from the route that runs the guardian visibility
  // gate: /api/pilot/athletes/list returns only the athletes this guardian
  // is linked to.
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error('Unable to load your linked athletes.');
        const payload = (await response.json()) as { items?: LinkedChild[] };
        const items = payload.items ?? [];
        if (controller.signal.aborted) return;
        setChildren(items);
        // The remembered child when it is one of this guardian's own, else
        // the only child; with two or more and none remembered, the picker
        // asks (FAM-11). The server still checks the link on every read.
        setActiveChildId(openingChild(items));
        setErrorMessage(null);
      } catch (error) {
        // Cancelled on unmount: nothing to say and nothing to write. A real
        // failure still names itself in the header's alert.
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setChildren([]);
        setChildrenFailed(true);
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load your linked athletes.');
      } finally {
        if (!controller.signal.aborted) setChildrenLoading(false);
      }
    })();
    return () => controller.abort();
  }, []);

  // REQUEST ORDERING. This load is a chain, not a request: gaps, then
  // assignments, then one completions read per assignment, awaited in
  // sequence. A guardian with two children switches between them with one tap,
  // and without a guard both chains run at once -- so on a slow connection the
  // FIRST child's gaps can land after the second child's, and the header above
  // (which reads the selection, not the data) then prints one child's
  // identified gaps, assigned drills and logged work under their sibling's
  // name. These are a minor's development and medical-adjacent records shown
  // to a guardian; the wrong child's record under the right child's name is a
  // data-integrity failure, not a rendering glitch.
  //
  // AbortController rather than comparing the id after the fact, because a
  // chain is exactly what benefits: aborting stops the remaining sequential
  // requests instead of walking the whole assignment list for an answer
  // already known to be discardable, and one signal covers every hop. It is
  // the shape the rest of this codebase uses for a fetch keyed to something
  // that changes (RabbitHole.tsx, AnnouncementBanner.tsx,
  // app/admin/platform/page.tsx), and the same guard now sits on the two
  // sibling surfaces that read these same records: components/ParentHub.tsx
  // and app/coach/progression-intelligence.
  //
  // The aborted re-check before each setState matters as much as the abort
  // itself: a response already in the pipe when the guardian tapped away must
  // not write anything. progressionLoading is the sharpest case -- the losing
  // chain's finally clearing it would settle the page while the live chain is
  // still working, and this page renders "No progression gaps on record" the
  // moment loading is false. That would tell a guardian their child has
  // nothing on record when nobody has looked yet.
  useEffect(() => {
    // No active child means none are linked, or two or more and none chosen
    // yet: the progression state is still its initial [] and there is nothing
    // to clear.
    if (!activeChildId) return;

    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      try {
        setProgressionLoading(true);
        setProgressionFailed(false);
        setErrorMessage(null);

        const gapsRes = await fetch(
          `${apiBase()}/api/pilot/progression/gaps?athlete_id=${encodeURIComponent(activeChildId)}`,
          { method: 'GET', credentials: 'include', signal },
        );
        if (signal.aborted) return;
        if (!gapsRes.ok) throw new Error(`Failed to fetch gaps: ${gapsRes.status}`);
        const gapsData = (await gapsRes.json()) as { items?: ProgressionGap[] };
        if (signal.aborted) return;
        setGaps(gapsData.items ?? []);

        const assignRes = await fetch(
          `${apiBase()}/api/pilot/progression/assignments?athlete_id=${encodeURIComponent(activeChildId)}`,
          { method: 'GET', credentials: 'include', signal },
        );
        if (signal.aborted) return;
        if (!assignRes.ok) throw new Error(`Failed to fetch assignments: ${assignRes.status}`);
        const assignData = (await assignRes.json()) as { items?: DrillAssignment[]; workouts?: unknown };
        if (signal.aborted) return;
        const assignmentItems = assignData.items ?? [];
        // Read before either is set. Workouts this page cannot read are a
        // failed read of the record, never its steps drawn as loose drills:
        // that would show a guardian a workout out of its order and call it
        // the whole record. An absent key (an older server) is no workouts.
        let issued: DatedIssuedWorkout[];
        try {
          issued = readDatedIssuedWorkouts(assignData.workouts);
        } catch (error) {
          console.error({ event: 'parent-progression-workouts-unreadable', error });
          throw new Error('Failed to load progression data.', { cause: error });
        }
        setAssignments(assignmentItems);
        setWorkouts(issued);

        // A child carries a handful of assignments at most, so this stays one
        // small request per assignment, same as the athlete's own surface.
        const allCompletions: AssignmentCompletion[] = [];
        for (const assignment of assignmentItems) {
          const compRes = await fetch(
            `${apiBase()}/api/pilot/progression/completions?assignment_id=${encodeURIComponent(assignment.assignment_id)}`,
            { method: 'GET', credentials: 'include', signal },
          );
          if (signal.aborted) return;
          if (compRes.ok) {
            const compData = (await compRes.json()) as { items?: AssignmentCompletion[] };
            allCompletions.push(...(compData.items ?? []));
          }
        }
        if (signal.aborted) return;
        setCompletions(allCompletions);
      } catch (error) {
        // An abort is this page cancelling its own work, not a failure a
        // guardian should read about -- and clearing the lists here
        // would blank the child they just switched TO. A genuine refusal or
        // network failure still reaches the alert in the header, unchanged.
        if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setGaps([]);
        setAssignments([]);
        setWorkouts([]);
        setCompletions([]);
        setProgressionFailed(true);
        setErrorMessage(error instanceof Error ? error.message : 'Failed to load progression data.');
      } finally {
        if (!signal.aborted) {
          setProgressionFor(activeChildId);
          setProgressionLoading(false);
        }
      }
    })();

    return () => controller.abort();
  }, [activeChildId]);

  const activeChild = children.find((child) => child.athlete_id === activeChildId);
  const loading = childrenLoading || progressionLoading || (activeChildId !== null && progressionFor !== activeChildId);

  // Drawn on every tag, bar and ladder in the new look, so that nothing on the page is without its child's name.
  const hung = newLook && activeChild ? { 'data-paper': true, 'data-for': familyChildLabel(activeChild, children) } : {};

  const completionsForAssignment = (assignmentId: string) =>
    completions.filter((completion) => completion.assignment_id === assignmentId);

  return (
    <RoleStandaloneView roleLabel="Parent Hub" routeLabel="/parent/progression-visibility" allowedRoles={['parent']} showShellHeader={false}>
      {/* Family-facing surface — warm canvas ground (Law 6), paper panels on it. */}
      <div {...wear('on-canvas min-h-full rounded-[var(--r-lg)] p-[var(--s5)] md:p-[var(--s6)]')}>
        <div {...wear('mx-auto w-full max-w-[1080px] space-y-[var(--s6)]', s.room)}>
          <header {...wear('mat-paper rounded-[var(--r-lg)] p-[var(--s5)]', s.top)}>
            {/* The door's name for this record (FAM-18; AS-9 Q13 = A). */}
            <p className="t-eyebrow">Progress Visibility</p>
            <h1 {...wear('t-command mt-[var(--s3)]', 't-command', 'var(--t-xl)')}>
              {activeChild ? `${activeChild.full_name || 'Your Athlete'}'s Progression` : 'Progress Visibility'}
            </h1>
            <p {...wear('t-body mt-[var(--s3)]', 't-body')}>
              The gaps your child&rsquo;s coaches have identified, the drills assigned to close them, and how the
              work is going &mdash; the same record your child and their coach read. This view is read-only:
              completions are logged by your athlete on the floor and verified by a coach.
            </p>
            {errorMessage ? (
              <div className="alert alert--warning alert--tight mt-[var(--s4)]" role="alert">
                <div className="alert-body">
                  <span className="badge badge--restricted"><i>▲</i>Failed</span>
                  <p className="alert-msg mt-[var(--s3)]">{errorMessage}</p>
                </div>
              </div>
            ) : null}
          </header>

          {/* The family pages' one picker (FAM-11). A pick is remembered for
              the next family page. */}
          <FamilyChildPicker
            linked={children}
            activeId={activeChildId}
            onChoose={setActiveChildId}
            className={newLook ? `mat-paper p-[var(--s4)] ${s.who}` : 'mat-paper rounded-[var(--r-lg)] p-[var(--s4)]'}
          />

          {loading ? (
            <div {...wear('mat-paper flex justify-center rounded-[var(--r-lg)] py-[var(--s7)]', `mat-paper ${s.word}`)}>
              <span className="working">Loading progression data...</span>
            </div>
          ) : childrenFailed ? (
            <div {...wear('mat-paper rounded-[var(--r-lg)]', `mat-paper ${s.word}`)}>
              <div className="empty">
                <div className="empty-title">Could not load your linked athletes</div>
                <p className="empty-msg mx-auto">This is a loading problem, not your account. Reload to try again.</p>
              </div>
            </div>
          ) : children.length === 0 ? (
            <div {...wear('mat-paper rounded-[var(--r-lg)]', `mat-paper ${s.word}`)}>
              <div className="empty">
                <div className="empty-title">No linked athletes</div>
                <p className="empty-msg mx-auto">
                  Your account is not linked to an athlete yet. Ask the front desk to connect your family.
                </p>
              </div>
            </div>
          ) : !activeChildId ? null /* No child chosen yet: the picker asks,
               and nothing here says "No progression gaps" for nobody. */
          : progressionFailed ? (
            <div {...wear('mat-paper rounded-[var(--r-lg)]', `mat-paper ${s.word}`)}>
              <div className="empty">
                <div className="empty-title">Could not load progression</div>
                <p className="empty-msg mx-auto">The record could not be read just now. Reload to try again.</p>
              </div>
            </div>
          ) : gaps.length === 0 && assignments.length === 0 ? (
            <div {...wear('mat-paper rounded-[var(--r-lg)]', `mat-paper ${s.word}`)}>
              <div className="empty">
                <div className="empty-glyph" aria-hidden="true">🥊</div>
                <div className="empty-title">No progression gaps on record</div>
                <p className="empty-msg mx-auto">
                  When a coach identifies a development gap and assigns drills, it will show up here.
                </p>
              </div>
            </div>
          ) : (
            <div {...wear('space-y-[var(--s6)]')}>
              {/* Shown only when there is a gap: a child whose only work is an
                  issued workout has none, and a heading over nothing reads as
                  a list that failed to load. */}
              {gaps.length > 0 ? (
                <section className={newLook ? s.part : undefined}>
                  <h2 {...wear('t-command mb-[var(--s4)]', 't-command', 'var(--t-lg)')}>Identified Gaps</h2>
                  <div {...wear('grid grid-cols-1 gap-[var(--s4)] md:grid-cols-2', s.tags)} data-own={newLook || undefined}>
                    {gaps.map((gap) => (
                      <article key={gap.gap_id} {...wear('mat-paper rounded-[var(--r-lg)] p-[var(--s4)]', s.tag)} {...hung}>
                        <div {...wear('mb-[var(--s3)] flex items-start justify-between gap-[var(--s3)]', s.line)}>
                          <div>
                            <h3 {...wear('t-body font-semibold capitalize', `${s.title} ${s.kind}`)}>{gap.gap_type.replaceAll('_', ' ')}</h3>
                            <p {...wear('t-body mt-[var(--s2)]', undefined, 'var(--t-sm)')}>{gap.gap_description}</p>
                          </div>
                          <GapBadge severity={gap.severity} />
                        </div>
                        <div {...wear('flex items-center gap-[var(--s3)]', s.since)}>
                          <StatusBadge status={gap.status} type="gap" />
                          <span {...wear('t-data', undefined, 'var(--t-xs)')}>
                            Identified {formatGymDateNumeric(gap.created_at)}
                          </span>
                        </div>
                        <RabbitHole anchor={{ anchorType: 'gap_type', anchorKey: gap.gap_type }} className={newLook ? s.deeper : GAP_RABBIT_HOLE_CLASS} />
                        <RabbitHole anchor={{ anchorType: 'severity', anchorKey: gap.severity }} className={newLook ? s.deeper : GAP_RABBIT_HOLE_CLASS} />
                      </article>
                    ))}
                  </div>
                </section>
              ) : null}

              <section className={newLook ? s.part : undefined}>
                <h2 {...wear('t-command mb-[var(--s4)]', 't-command', 'var(--t-lg)')}>Drill Assignments</h2>
                {assignments.length === 0 ? (
                  <div {...wear('mat-paper rounded-[var(--r-lg)]', `mat-paper ${s.word}`)}>
                    <div className="empty" style={newLook ? undefined : { padding: 'var(--s6) var(--s5)' }}>
                      <p className="empty-msg mx-auto">No drills assigned yet</p>
                    </div>
                  </div>
                ) : (
                  <div {...wear('space-y-[var(--s4)]', s.work)} data-own={newLook || undefined}>
                    {/* An issued workout template keeps its shape here as it
                        does for the athlete (lane P7c): one panel at the place
                        of the first of its drills, holding its name, who
                        issued it and when, a block name wherever the block
                        changes, and its steps in the coach's order, each set
                        off by a rule (brass-700: the weight the design sheet
                        gives a rule on a light ground). A drill that is a step
                        of no workout is drawn where it stands, as before. */}
                    {sectionAssignedWork(assignments, workouts).map((section) => {
                      if (section.kind === 'assignment') {
                        return (
                          <article key={section.key} {...wear('mat-paper rounded-[var(--r-lg)] p-[var(--s5)]', s.card)} {...hung}>
                            <AssignmentRecord
                              assignment={section.assignment}
                              completions={completionsForAssignment(section.assignment.assignment_id)}
                              step={null}
                              newLook={newLook}
                            />
                          </article>
                        );
                      }
                      const { workout, stepCount } = section;
                      return (
                        <article key={section.key} {...wear('mat-paper rounded-[var(--r-lg)] p-[var(--s5)]', s.ladder)} {...hung} data-testid="issued-workout">
                          <p {...wear('t-eyebrow')}>Workout</p>
                          <h3 {...wear('t-body mt-[var(--s2)] font-semibold', s.title, 'var(--t-md)')}>
                            {workout.template_name}
                          </h3>
                          <p {...wear('t-body mt-[var(--s2)]', undefined, 'var(--t-sm)')}>
                            {workout.issued_by_name ? `From: ${workout.issued_by_name} · ` : ''}
                            {formatGymDateNumeric(workout.issued_at)} · {stepCount === 1 ? '1 step' : `${stepCount} steps`}, in this order
                          </p>
                          <div {...wear('mt-[var(--s4)] space-y-[var(--s4)]', s.rungs)}>
                            {section.parts.map((part) => (part.kind === 'block' ? (
                              <h4 key={part.key} {...wear('t-label')}>
                                {part.block.replace(/_/g, ' ')}
                              </h4>
                            ) : (
                              <div
                                key={part.key}
                                {...wear('border-l-4 border-[color:var(--brass-700)] pl-[var(--s4)]', s.step)}
                                {...hung}
                                data-testid="issued-workout-step"
                              >
                                <AssignmentRecord
                                  assignment={part.assignment}
                                  completions={completionsForAssignment(part.assignment.assignment_id)}
                                  step={part.step}
                                  newLook={newLook}
                                />
                              </div>
                            )))}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* The one back link (FAM-18). */}
          <div {...wear('flex flex-wrap gap-[var(--s3)]', s.doors)}>
            <BackHome />
          </div>
        </div>
      </div>
    </RoleStandaloneView>
  );
}
