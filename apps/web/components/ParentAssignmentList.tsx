'use client';

import Link from 'next/link';
import React, { useEffect, useId, useRef, useState } from 'react';
import StepNotes from './IssuedWorkoutStepNotes';
import { scaleLevelName } from '@/src/lib/drillPresentation';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateNumeric } from '@/src/lib/gymTime';
import {
  readDatedIssuedWorkouts,
  sectionAssignedWork,
  type AssignedWorkSection,
  type DatedIssuedWorkout,
  type IssuedWorkoutStepView,
} from '@/src/lib/issuedWorkouts';

/* THE GUARDIAN'S ASSIGNMENTS TAB (WO-PH-03). What the coach has set the child
   to work on, from the same read and in the same shape as
   /parent/progression-visibility: GET /api/pilot/progression/assignments,
   which checks the guardian link to this child and answers with the family
   projection -- the coach's display name, never an account id.

   READ-ONLY, and that is the decision rather than an omission (Q1 = B). A
   completion is logged by the athlete and verified by a coach; the
   completions route refuses a guardian's write (its read sends a guardian
   each entry without its notes). A family supports the practice and
   reads the record.

   TWO EXCEPTIONS, RECOVERY HOMEWORK (lane REC-1, CAP-L-008; Overwatch GO on
   PR #2485) AND LIFE-SKILL HOMEWORK (lane LIFE-1, CAP-L-009; Overwatch GO on
   PR #2487). Work the coach set against a Recovery or a Life skill need says
   so, and while it is open the family can mark it done: one tick, no reps or
   notes, which the coach sees and checks like an athlete's log. The server
   holds the same rule (guardianMayMarkDone); this screen draws the button
   only where it would be accepted. */

type AssignmentStatus = 'assigned' | 'in_progress' | 'completed' | 'incomplete' | 'cancelled';

interface FamilyAssignment {
  assignment_id: string;
  drill_name: string;
  drill_description: string;
  drill_display_name?: string;
  drill_display_description?: string;
  // The level of a single drill the coach issued at one (a workout's step carries its own).
  demand_level?: string | null;
  rep_count?: number | null;
  duration_minutes?: number | null;
  frequency_per_week?: number | null;
  due_date?: string | null;
  status: AssignmentStatus;
  assigned_by_name?: string;
  is_recovery?: boolean;
  is_life_skill?: boolean;
}

/* Which home work the family may tick, and the words it carries. Strictly
   true, as the server's guardianMayMarkDone: a row that does not say so is
   neither. One gap has one type, so a row is never both. */
function homeworkKind(assignment: FamilyAssignment): { label: string; testId: string } | null {
  if (assignment.is_recovery === true) return { label: 'Recovery homework', testId: 'recovery-homework' };
  if (assignment.is_life_skill === true) return { label: 'Life-skill homework', testId: 'life-skill-homework' };
  return null;
}

/* The family's ticks on recovery and life-skill homework, one entry per piece of work, for
   the child they were made for. Kept here rather than in the card, so an
   answer survives the re-read that may move the card from "Working on now" to
   "Done or closed", and one card's answer never overwrites another's.

   One tick is ONE time the work was done: the server logs one completion, and
   work the coach set for several times a week stays open until it has them
   all. So the sentence says "once", and the button stays while the work is
   open.

   A refusal carries the server's own sentence (a PilotError is written for the
   caller to read, src/server/pilot/errors.ts) and will say the same thing if
   pressed again, so it is shown as it is and never as "try again"; only a
   tick that got no answer, or a server fault, says to try again. */
type TickState =
  | { state: 'saving' }
  | { state: 'done' }
  | { state: 'refused'; message: string }
  | { state: 'failed' };
type Ticks = { athleteId: string; byAssignment: Record<string, TickState> };
type MarkDone = { ticks: Record<string, TickState>; onMarkDone: (assignmentId: string) => void };

const TICK_REFUSED_FLOOR = 'Not saved. Ask the coach about this one.';

const STATUSES: readonly AssignmentStatus[] = ['assigned', 'in_progress', 'completed', 'incomplete', 'cancelled'];
const ACTIVE: readonly AssignmentStatus[] = ['assigned', 'in_progress'];

/* Status in words, with a glyph so it is never the colour alone. Not done is
   not a safety state: nothing here wears --locked, which means a medical stop
   (OD-2026-09-29-001). */
const STATUS_MARK: Record<Exclude<AssignmentStatus, 'cancelled'>, { label: string; className: string; glyph: string }> = {
  assigned: { label: 'Assigned', className: 'badge badge--monitor', glyph: '◉' },
  in_progress: { label: 'In progress', className: 'badge badge--monitor', glyph: '◉' },
  completed: { label: 'Completed', className: 'badge badge--cleared', glyph: '✓' },
  incomplete: { label: 'Closed, not completed', className: 'badge badge--filed', glyph: '–' },
};

type Loaded =
  | { athleteId: string; state: 'loaded'; items: FamilyAssignment[]; workouts: DatedIssuedWorkout[] }
  | { athleteId: string; state: 'failed' };

function isFamilyAssignment(value: unknown): value is FamilyAssignment {
  const row = value as Partial<FamilyAssignment> | null;
  return row !== null && typeof row === 'object'
    && typeof row.assignment_id === 'string'
    && typeof row.drill_name === 'string'
    // A status outside the five is not guessed at: the answer is unreadable.
    && STATUSES.includes(row.status as AssignmentStatus);
}

function AssignmentCard({ assignment, step, markDone }: {
  assignment: FamilyAssignment;
  step: IssuedWorkoutStepView | null;
  markDone: MarkDone;
}) {
  const mark = STATUS_MARK[assignment.status as Exclude<AssignmentStatus, 'cancelled'>];
  const Heading = step ? 'h6' : 'h4';
  const homework = homeworkKind(assignment);
  const tick = markDone.ticks[assignment.assignment_id] ?? null;
  const name = assignment.drill_display_name || assignment.drill_name;
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-[var(--s3)]">
        <div>
          {homework ? <p className="t-eyebrow" data-testid={homework.testId}>{homework.label}</p> : null}
          {step ? <p className="t-label">Step {step.ordinal}</p> : null}
          <Heading className="t-body font-semibold">
            {assignment.drill_display_name || assignment.drill_name}
          </Heading>
          <p className="t-body mt-[var(--s2)]">
            {assignment.drill_display_description || assignment.drill_description}
          </p>
        </div>
        {mark ? <span className={mark.className}><i aria-hidden="true">{mark.glyph}</i>{mark.label}</span> : null}
      </div>
      {step ? <StepNotes step={step} /> : null}
      {!step && assignment.demand_level ? <p className="t-body mt-[var(--s3)]">Scale: {scaleLevelName(assignment.demand_level)}</p> : null}
      <dl className="mt-[var(--s3)] flex flex-wrap gap-x-[var(--s5)] gap-y-[var(--s2)]">
        {assignment.rep_count != null ? (
          <div>
            <dt className="t-label">Reps</dt>
            <dd className="t-data">{assignment.rep_count}</dd>
          </div>
        ) : null}
        {assignment.duration_minutes != null ? (
          <div>
            <dt className="t-label">Duration</dt>
            <dd className="t-data">{assignment.duration_minutes} min</dd>
          </div>
        ) : null}
        {assignment.frequency_per_week ? (
          <div>
            <dt className="t-label">Per week</dt>
            <dd className="t-data">{assignment.frequency_per_week}x</dd>
          </div>
        ) : null}
        {assignment.due_date ? (
          <div>
            <dt className="t-label">Due</dt>
            <dd className="t-data">{formatCalendarDay(assignment.due_date)}</dd>
          </div>
        ) : null}
        {assignment.assigned_by_name ? (
          <div>
            <dt className="t-label">Assigned by</dt>
            <dd className="t-data">{assignment.assigned_by_name}</dd>
          </div>
        ) : null}
      </dl>
      {homework && ACTIVE.includes(assignment.status) ? (
        <button
          type="button"
          className="btn mt-[var(--s4)]"
          disabled={tick?.state === 'saving'}
          aria-label={`Mark done: ${name}`}
          onClick={() => markDone.onMarkDone(assignment.assignment_id)}
        >
          {tick?.state === 'saving' ? 'Marking…' : 'Mark done'}
        </button>
      ) : null}
      {/* Always present on work the family may tick, so a screen reader is
          listening before the answer is written into it. */}
      {homework ? (
        <p role="status" aria-live="polite" className="t-body mt-[var(--s2)]">
          {tick?.state === 'done' ? 'Marked done once. Your coach will see it.' : null}
          {tick?.state === 'refused' ? tick.message : null}
          {tick?.state === 'failed' ? 'Could not mark this done. Try again.' : null}
        </p>
      ) : null}
    </>
  );
}

type Section = AssignedWorkSection<FamilyAssignment, DatedIssuedWorkout>;

function AssignmentGroup({ heading, sections, markDone }: { heading: string; sections: Section[]; markDone: MarkDone }) {
  const headingId = useId();
  if (sections.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="space-y-[var(--s4)]">
      <h3 id={headingId} className="t-label">{heading}</h3>
      {sections.map((section) => {
        if (section.kind === 'assignment') {
          return (
            <article key={section.key} className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]" data-testid="assignment">
              <AssignmentCard assignment={section.assignment} step={null} markDone={markDone} />
            </article>
          );
        }
        const { workout, stepCount } = section;
        // The steps drawn are the workout's steps still on the record; one the
        // coach withdrew is not drawn, and the count says so rather than
        // passing a shorter workout off as the whole of it.
        const total = workout.steps.length;
        const steps = stepCount === total
          ? (total === 1 ? '1 step' : `${total} steps`)
          : `${stepCount} of ${total} steps`;
        return (
          <article key={section.key} className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]" data-testid="issued-workout">
            <p className="t-eyebrow">Workout</p>
            <h4 className="t-body mt-[var(--s2)] font-semibold">{workout.template_name}</h4>
            <p className="t-body mt-[var(--s2)]">
              {workout.issued_by_name ? `From: ${workout.issued_by_name} · ` : ''}
              {formatGymDateNumeric(workout.issued_at)} · {steps}, in this order
            </p>
            <div className="mt-[var(--s4)] space-y-[var(--s4)]">
              {section.parts.map((part) => (part.kind === 'block' ? (
                <h5 key={part.key} className="t-label">{part.block.replace(/_/g, ' ')}</h5>
              ) : (
                <div key={part.key} className="border-l-4 border-[color:var(--brass-700)] pl-[var(--s4)]" data-testid="issued-workout-step">
                  <AssignmentCard assignment={part.assignment} step={part.step} markDone={markDone} />
                </div>
              )))}
            </div>
          </article>
        );
      })}
    </section>
  );
}

export default function ParentAssignmentList({ athleteId }: { readonly athleteId: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [ticks, setTicks] = useState<Ticks>({ athleteId, byAssignment: {} });
  // Bumped after a tick is answered, so the list is read again and shows the
  // status the server now holds, never one this screen guessed.
  const [readCount, setReadCount] = useState(0);
  // The child on screen now, for an answer that arrives after a switch.
  const onScreen = useRef(athleteId);
  useEffect(() => {
    onScreen.current = athleteId;
  }, [athleteId]);

  /* One read per child, keyed by athlete. Switching child aborts the read for
     the child left behind, and the aborted checks below stop an answer that
     was already in the pipe from writing; the keyed match at render means the
     previous child's list is never drawn under the new child's name while the
     new read is open. */
  useEffect(() => {
    if (!athleteId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/progression/assignments?athlete_id=${encodeURIComponent(athleteId)}`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const payload = response.ok
          ? (await response.json().catch(() => null)) as { items?: unknown; workouts?: unknown } | null
          : null;
        if (controller.signal.aborted) return;
        if (!payload || !Array.isArray(payload.items) || !payload.items.every(isFamilyAssignment)) {
          setLoaded({ athleteId, state: 'failed' });
          return;
        }
        // A workouts field that is present but unreadable is not "no
        // workouts": its steps would be drawn as loose drills. It throws, and
        // the list says it could not be read.
        const workouts = readDatedIssuedWorkouts(payload.workouts);
        setLoaded({ athleteId, state: 'loaded', items: payload.items, workouts });
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setLoaded({ athleteId, state: 'failed' });
      }
    })();
    return () => controller.abort();
  }, [athleteId, readCount]);

  const shown = loaded?.athleteId === athleteId ? loaded : null;

  /* Writes one card's state for one child. Ticks for a child no longer on
     screen are dropped, and a new child starts with none. */
  const setTick = (forAthlete: string, assignmentId: string, next: TickState) => {
    setTicks((previous) => {
      if (previous.athleteId !== forAthlete) {
        return forAthlete === onScreen.current ? { athleteId: forAthlete, byAssignment: { [assignmentId]: next } } : previous;
      }
      return { athleteId: forAthlete, byAssignment: { ...previous.byAssignment, [assignmentId]: next } };
    });
  };

  const onMarkDone = (assignmentId: string) => {
    const forAthlete = athleteId;
    if (ticks.athleteId === forAthlete && ticks.byAssignment[assignmentId]?.state === 'saving') return;
    setTick(forAthlete, assignmentId, { state: 'saving' });
    void (async () => {
      let next: TickState;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/progression/completions`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assignment_id: assignmentId, athlete_id: forAthlete }),
        });
        if (response.ok) {
          next = { state: 'done' };
        } else if (response.status >= 400 && response.status < 500) {
          const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
          const message = typeof answer?.error === 'string' && answer.error.trim() ? answer.error : TICK_REFUSED_FLOOR;
          next = { state: 'refused', message };
        } else {
          next = { state: 'failed' };
        }
      } catch {
        next = { state: 'failed' };
      }
      setTick(forAthlete, assignmentId, next);
      // Read again after any answer: a refusal can mean the work changed
      // (withdrawn by the coach, say), and the button must not outlive it.
      if (next.state !== 'failed' && onScreen.current === forAthlete) setReadCount((count) => count + 1);
    })();
  };
  const markDone: MarkDone = { ticks: ticks.athleteId === athleteId ? ticks.byAssignment : {}, onMarkDone };

  return (
    <div className="space-y-[var(--s5)]">
      {shown === null ? (
        <p className="working">Reading the assignments...</p>
      ) : shown.state === 'failed' ? (
        <p className="t-muted">Unavailable - the assignments could not be read. This is not an empty list.</p>
      ) : (() => {
        // Withdrawn by the coach: not work to support. It stays on the full
        // record. A workout is sectioned ONCE over everything else, so it is
        // drawn whole, in one place: under "Working on now" while any of its
        // steps is still open, under "Done or closed" when none is.
        const sections = sectionAssignedWork(
          shown.items.filter((item) => item.status !== 'cancelled'),
          shown.workouts,
        );
        if (sections.length === 0) {
          return <p className="t-body">No assignments from the coach right now.</p>;
        }
        const isOpen = (section: Section) => (section.kind === 'assignment'
          ? ACTIVE.includes(section.assignment.status)
          : section.parts.some((part) => part.kind === 'step' && ACTIVE.includes(part.assignment.status)));
        return (
          <>
            <AssignmentGroup heading="Working on now" sections={sections.filter(isOpen)} markDone={markDone} />
            <AssignmentGroup heading="Done or closed" sections={sections.filter((section) => !isOpen(section))} markDone={markDone} />
          </>
        );
      })()}
      {/* The full record page opens on the child chosen last on a family page
          (src/lib/chosenChild.ts) and has its own chooser, so the link does
          not promise this child. */}
      {/* Named for the door to the page, "Progress Visibility" (FAM-18;
          AS-9 Q13 = A). */}
      <Link href="/parent/progression-visibility" className="btn btn--ghost">
        Open Progress Visibility
      </Link>
    </div>
  );
}
