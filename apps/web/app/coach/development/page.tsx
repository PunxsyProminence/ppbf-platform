'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';

import RoleStandaloneView from '@/components/RoleStandaloneView';
import { useRoomLook } from '@/components/look/roomLook';
import { useTabInSight } from '@/components/look/useTabInSight';
import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';
import {
  COACH_DEVELOPMENT_GOAL_STATUSES,
  COACH_DEVELOPMENT_GOAL_STATUS_LABEL,
  COACH_DEVELOPMENT_TOPIC_PROMPTS,
  coachDevelopmentGoalStatusLabel,
  type CoachDevelopmentActivityRow,
  type CoachDevelopmentGoalRow,
  type CoachDevelopmentGoalStatus,
} from '@/src/shared/coachDevelopment';

import s from './Notebook.module.css';

/*
 * A coach's own development: what they are trying to get better at, and the
 * work they did about it.
 *
 * WHAT THIS PAGE IS NOT, and the omissions are the point.
 *
 * There is no progress bar, no percentage, no completion ratio, no score, no
 * level and no "development hours this year" total. The Coach Goals tab this
 * page replaces shipped with three hardcoded goals carrying progress bars
 * that read the same figures -- "68%", "45%" -- for every coach who logged
 * in, regardless of who they were. They were deleted as fake personal data,
 * and nothing here brings them back: how far along somebody is in their own
 * development is not a number this platform can compute, and a bar that moved
 * when a row was inserted would be measuring typing.
 *
 * NOTHING HERE IS A CREDENTIAL. Certifications, background checks, SafeSport
 * and CPR live in the credential record, are uploaded on /coach/credentials
 * and are verified by an administrator. What a coach writes here is
 * SELF-ENTERED AND UNVERIFIED. Logging "SafeSport refresher" is a note to
 * yourself; it clears you for nothing, and this page says so on screen rather
 * than leaving a coach to infer it. The two panels are deliberately
 * cross-linked so nobody has to guess which one is the real record.
 *
 * IT IS YOUR RECORD AND NOBODY ELSE'S. The route takes no account id, so
 * there is no version of this page that shows a colleague's goals. Whether a
 * head coach should be able to see their staff's development is a real
 * question that nobody has answered, and it is not answered here by accident.
 */

/* What this page shows of each row, as a projection of the shared shape
   rather than a re-typing of it: a column renamed in the table now breaks the
   build here instead of rendering as undefined. Both types deliberately
   exclude organization_id and coach_account_id -- the route answers only
   about the caller, so the page has no use for either. */
type DevelopmentGoal = Pick<
  CoachDevelopmentGoalRow,
  'goal_id' | 'title' | 'development_focus' | 'target_on' | 'status' | 'created_at' | 'updated_at'
>;

type DevelopmentActivity = Pick<
  CoachDevelopmentActivityRow,
  'activity_id' | 'goal_id' | 'title' | 'provider' | 'occurred_on' | 'duration_minutes' | 'notes' | 'created_at'
>;

const STATUSES = COACH_DEVELOPMENT_GOAL_STATUSES;
type GoalStatus = CoachDevelopmentGoalStatus;

/* The design system's four-rung ladder. A development goal's status is a
   personal planning state, not a safety state, so none of these wears a
   saturated safety rung: 'cancelled' is filed, not restricted -- a coach who
   stopped pursuing a goal is not a person who may not participate, and
   painting it like one is exactly the confusion --locked exists to prevent.
   (Red itself is not reserved, OD-2026-09-29-001.)

   Only the CLASS is decided here. The words come from the shared vocabulary,
   so this page and the coach hub call each state the same thing. */
const STATUS_CLASS: Record<GoalStatus, string> = {
  draft: 'badge--filed',
  active: 'badge--cleared',
  completed: 'badge--monitor',
  cancelled: 'badge--filed',
};

const STATUS_BADGE: Record<GoalStatus, { className: string; label: string }> = {
  draft: { className: STATUS_CLASS.draft, label: COACH_DEVELOPMENT_GOAL_STATUS_LABEL.draft },
  active: { className: STATUS_CLASS.active, label: COACH_DEVELOPMENT_GOAL_STATUS_LABEL.active },
  completed: { className: STATUS_CLASS.completed, label: COACH_DEVELOPMENT_GOAL_STATUS_LABEL.completed },
  cancelled: { className: STATUS_CLASS.cancelled, label: COACH_DEVELOPMENT_GOAL_STATUS_LABEL.cancelled },
};

const TOPIC_PROMPTS = COACH_DEVELOPMENT_TOPIC_PROMPTS;

const EMPTY_GOAL_FORM = { title: '', development_focus: '', target_on: '', status: 'draft' as GoalStatus };
const EMPTY_ACTIVITY_FORM = {
  title: '', provider: '', occurred_on: '', duration_minutes: '', notes: '', goal_id: '',
};

type LoadState = 'loading' | 'loaded' | 'unavailable';

/** "3h 00m" / "45m" from whole minutes. Displayed as typed, never summed. */
function formatDuration(minutes: number | null): string | null {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return null;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  return `${hours}h ${String(rest).padStart(2, '0')}m`;
}

export default function CoachDevelopmentPage() {
  const newLook = useRoomLook('coachGrowth') === 'new';
  /** A part of this page in the look this device wears: the class it always had, or the notebook's own (Notebook.module.css). */
  const hang = (old: string, own: string, paper = false) =>
    newLook ? { className: own, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  /** Round words a coach wrote: their title is in their own hand there, not in the house's lettering. */
  const byHand = newLook ? { 'data-own': true } : {};
  const room = useRef<HTMLDivElement | null>(null);
  useTabInSight(room, newLook);
  // The app's bar stays at the head of the window, one row high or three; what the server said stops under it.
  useEffect(() => {
    const bar = document.querySelector('[data-session-bar]');
    if (!newLook || !bar) return undefined;
    const measure = () => room.current?.style.setProperty('--bar', `${bar.getBoundingClientRect().height}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(bar);
    return () => watch.disconnect();
  }, [newLook]);
  const [goals, setGoals] = useState<DevelopmentGoal[]>([]);
  const [activities, setActivities] = useState<DevelopmentActivity[]>([]);
  const [state, setState] = useState<LoadState>('loading');

  const [goalForm, setGoalForm] = useState(EMPTY_GOAL_FORM);
  const [activityForm, setActivityForm] = useState(EMPTY_ACTIVITY_FORM);
  const [goalBusy, setGoalBusy] = useState(false);
  const [activityBusy, setActivityBusy] = useState(false);
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  /* One goal open for correction at a time, and the draft it holds. Kept
     apart from the create form so an abandoned correction cannot leak into a
     new goal, and cleared on save so the next open reads the stored values
     rather than the last edit. */
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [goalEdit, setGoalEdit] = useState({ title: '', development_focus: '', target_on: '' });

  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('development');
      const payload = (await response.json()) as {
        goals?: DevelopmentGoal[];
        activities?: DevelopmentActivity[];
      };
      setGoals(payload.goals ?? []);
      setActivities(payload.activities ?? []);
      setState('loaded');
    } catch {
      // A failed read is not an empty record. "You have no goals" is a
      // statement about a coach that this read did not establish, and a coach
      // who believed it would write down a goal they already had.
      setGoals([]);
      setActivities([]);
      setState('unavailable');
    }
  }, []);

  useEffect(() => {
    /* `load` is the same function the write paths call to read the record
       back, so it stays a useCallback rather than being inlined here. Its
       setState calls all happen after an awaited fetch, never synchronously
       in the effect body -- the rule cannot see through the callback, so it
       is suppressed the same way CoachWorkspace suppresses it for its own
       loaders. */
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function submitGoal(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A second click must not write a second goal. The guard is the busy flag
    // AND the disabled button, because a form can be submitted by keyboard
    // while a pointer is nowhere near the control.
    if (goalBusy) return;

    setGoalBusy(true);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'goal',
          title: goalForm.title,
          development_focus: goalForm.development_focus,
          target_on: goalForm.target_on || null,
          status: goalForm.status,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        // The server's own words. A goal refused for a blank focus must say
        // that, not "something went wrong".
        setErrorMessage(payload.error ?? 'That goal could not be saved.');
        return;
      }
      setGoalForm(EMPTY_GOAL_FORM);
      setMessage('Goal saved.');
      // Read it back from the server rather than pushing the local copy into
      // the list: what is on screen should be what was stored.
      await load();
    } catch {
      setErrorMessage('That goal could not be saved. Nothing was stored.');
    } finally {
      setGoalBusy(false);
    }
  }

  async function submitActivity(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activityBusy) return;

    setActivityBusy(true);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'activity',
          title: activityForm.title,
          provider: activityForm.provider,
          occurred_on: activityForm.occurred_on,
          // Blank stays blank all the way down: the route reads '' as "not
          // recorded" and stores null, never a zero nobody typed.
          duration_minutes: activityForm.duration_minutes || null,
          notes: activityForm.notes,
          goal_id: activityForm.goal_id || null,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setErrorMessage(payload.error ?? 'That activity could not be saved.');
        return;
      }
      setActivityForm(EMPTY_ACTIVITY_FORM);
      setMessage('Recorded.');
      await load();
    } catch {
      setErrorMessage('That activity could not be saved. Nothing was stored.');
    } finally {
      setActivityBusy(false);
    }
  }

  /* Correcting a goal's own words, which the route has always supported and
     the page never offered.

     WHY THIS IS NOT THE AMENDMENT THIS LANE REFUSES ELSEWHERE. A block review
     is dated testimony -- what a coach concluded at a moment -- so a changed
     mind there is a new row and the old one stays. A GOAL is a live
     intention: it already moves through draft, active, completed and
     cancelled by design, and its target date moving is an ordinary thing that
     happens to a plan. Correcting the words is the same kind of act as those
     transitions, not a rewrite of the past.

     It is also self-scoped -- a coach's own note about themselves, carrying
     nothing about a child -- which is why an in-place correction with
     updated_at is proportionate here and would not be on a record about an
     athlete.

     Without it a coach who typed a title wrong could only leave it or file a
     second goal beside it, and the duplicate is worse than the typo: it makes
     the list a record of mistakes rather than of intentions. */
  function startEditingGoal(item: DevelopmentGoal) {
    setEditingGoalId(item.goal_id);
    setGoalEdit({
      title: item.title,
      development_focus: item.development_focus,
      target_on: item.target_on ?? '',
    });
    setMessage('');
    setErrorMessage('');
  }

  async function saveGoalEdit(goalId: string) {
    if (statusBusyId) return;

    setStatusBusyId(goalId);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal_id: goalId,
          title: goalEdit.title,
          development_focus: goalEdit.development_focus,
          /* Empty string, not omitted: the route reads '' as "clear this
             date", and omitting it would mean "leave it alone". A coach
             removing a deadline has to be able to say so, and those are two
             different intentions that must not collapse into one. */
          target_on: goalEdit.target_on,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        // The server's own words -- a goal refused for an empty title says so.
        setErrorMessage(payload.error ?? 'That correction could not be saved.');
        return;
      }
      setMessage('Goal updated.');
      setEditingGoalId(null);
      await load();
    } catch {
      setErrorMessage('That correction could not be saved. Nothing was stored.');
    } finally {
      setStatusBusyId(null);
    }
  }

  async function setGoalStatus(goalId: string, status: GoalStatus) {
    if (statusBusyId) return;

    setStatusBusyId(goalId);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal_id: goalId, status }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setErrorMessage(payload.error ?? 'That change could not be saved.');
        return;
      }
      await load();
    } catch {
      setErrorMessage('That change could not be saved. Nothing was stored.');
    } finally {
      setStatusBusyId(null);
    }
  }

  const goalTitleById = new Map(goals.map((item) => [item.goal_id, item.title]));

  // What the server said to the last press. In the new look it keeps in sight under the app's bar, because the button that
  // was pressed can be a long way down the page.
  const answer = (
    <>
      {message && <p {...hang('t-body text-[color:var(--cleared-ink)]', `${s.word} ${s.kept}`, true)}>{message}</p>}
      {errorMessage && (
        <div {...hang('rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]', `${s.word} ${s.refused}`, true)}>
          <p className="m-0 text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
            {errorMessage}
          </p>
        </div>
      )}
    </>
  );

  return (
    <RoleStandaloneView
      roleLabel="Coach Workspace"
      routeLabel="/coach/development"
      /* MATCHES THE ROUTE, which gates on STAFF_CREDENTIAL_ROLES. The page
         admitted only coach and admin, so staff, volunteers and organization
         admins could call the API that serves this feature and were redirected
         away from its only UI. This record is self-scoped -- the route takes
         no account id and answers about the caller -- so there is no reason
         for anyone with staff standing to be shut out of their own.

         'organization_admin' IS ADMITTED, and is absent from this list only
         because it has already been spent by the time the list is read.
         mapPilotRoleToClubRole (components/roleSession.ts) collapses
         organization_admin onto 'admin' before any page gate sees a role, so
         'admin' here is the client-side spelling of both -- the same
         collapsing buildingMap.ts relies on for MEMBER_GATE, and the same
         reason /coach/credentials lists these exact four.

         This comment previously claimed the opposite: that an org admin could
         reach the API and not the UI, and that closing the gap meant widening
         ClubRole. There is no gap and ClubRole needs no widening. It is
         corrected rather than deleted because a note asserting a hole that
         does not exist is worse than no note -- it invites somebody to widen
         a shared role type to fix nothing. */
      allowedRoles={['coach', 'admin', 'staff', 'volunteer']}
      /* THE GYM FLOOR, NOT THE FRONT OFFICE, and it was the office by
         oversight rather than by decision. Every other /coach/* door is filed
         under floor, /coach/credentials included -- and credentials is the
         page this one's own door text sends a coach to next ("Not your
         certifications -- those live on your credentials page"). Two pages
         that point at each other and hold the same kind of record were being
         offered from two different rooms. The room decides chrome and where
         the corridor lists a door; it decides no access, and this changes
         none. */
      room="floor"
      showShellHeader={false}
    >
      <div {...hang('space-y-[var(--s5)]', s.room)} ref={room}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.cover, true)}>
          <p className="t-eyebrow">Coaching Growth</p>
          <h1 className={newLook ? 't-command' : 't-command mt-[var(--s3)] text-[length:var(--t-xl)]'}>Your Coaching Growth</h1>
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            What you are trying to get better at, in your own words, and the development work you
            actually did. The platform stores it and reads it back. It does not score it, rank it,
            grade it, or move it along on its own.
          </p>
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-400)]">
            This is your record and nobody else&apos;s — no other coach sees it. It is also not your
            certification record: what you write here is self-entered and confirms nothing.
            Certifications, background checks, SafeSport and CPR live on your credentials page, where
            an administrator verifies them.
          </p>
          <Link href="/coach/credentials" className="btn btn--ghost mt-[var(--s4)]">
            Your credentials
          </Link>
        </header>

        {state === 'unavailable' && (
          <div {...hang('rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]', s.unread, true)}>
            <p className="m-0 text-[length:var(--t-sm)] font-semibold text-[var(--restricted-ink)]">
              Your development record could not be read. This does not mean you have nothing recorded —
              nobody could look. Reload and try again before writing anything down twice.
            </p>
          </div>
        )}

        {newLook ? <div className={s.said} role="status">{answer}</div> : answer}

        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', `${s.page} ${s.toFill}`, true)}>
          <h2 {...hang('t-eyebrow', s.head)}>A new goal</h2>

          <form onSubmit={submitGoal} {...hang('space-y-[var(--s4)]', s.form)}>
            <div className="field">
              <label htmlFor="goalTitle" className="t-label">Title</label>
              <input
                id="goalTitle"
                value={goalForm.title}
                onChange={(event) => setGoalForm({ ...goalForm, title: event.target.value })}
                className="input"
                placeholder="Corner work under pressure"
              />
            </div>

            <div className="field">
              <label htmlFor="goalFocus" className="t-label">What you are trying to get better at</label>
              <textarea
                id="goalFocus"
                value={goalForm.development_focus}
                onChange={(event) => setGoalForm({ ...goalForm, development_focus: event.target.value })}
                rows={3}
                className="textarea"
                placeholder="In your own words. Nothing reinterprets this."
              />
            </div>

            <div {...hang('grid gap-[var(--s4)] sm:grid-cols-2', s.pair)}>
              <div className="field">
                <label htmlFor="goalTarget" className="t-label">Target date (optional)</label>
                <input
                  id="goalTarget"
                  type="date"
                  value={goalForm.target_on}
                  onChange={(event) => setGoalForm({ ...goalForm, target_on: event.target.value })}
                  className="input"
                />
                <p className="t-muted">
                  Leave it empty if there is no deadline. Plenty of real development has none.
                </p>
              </div>
              <div className="field">
                <label htmlFor="goalStatus" className="t-label">State</label>
                <select
                  id="goalStatus"
                  value={goalForm.status}
                  onChange={(event) => setGoalForm({
                    ...goalForm, status: event.target.value as GoalStatus,
                  })}
                  className="select"
                >
                  {STATUSES.map((status) => (
                    <option key={status} value={status}>{STATUS_BADGE[status].label}</option>
                  ))}
                </select>
              </div>
            </div>

            <button type="submit" className="btn" disabled={goalBusy}>
              {goalBusy ? 'Saving…' : 'Save goal'}
            </button>
          </form>
        </section>

        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', `${s.page} ${s.goals}`, true)}>
          <h2 {...hang('t-eyebrow', s.head)}>Your goals</h2>

          {state === 'loading' && <p className="t-muted">Loading your development record...</p>}

          {state === 'loaded' && goals.length === 0 && (
            <p className="t-body text-[color:var(--bone-300)]">
              You have not written down a development goal yet.
            </p>
          )}

          {state === 'loaded' && goals.map((item) => {
            /* Unguarded, this took the whole surface down rather than one row:
       an unrecognised status yields undefined and the next property
       read throws during render. The status union here is a private
       copy of the server's vocabulary, so a fifth state added
       server-side compiles clean and fails only at runtime. An
       unknown state is shown as unknown -- which is also the honest
       rendering of a value this page does not understand. */
    /* Unguarded, this took the whole surface down rather than one row: an
       unrecognised status yields undefined and the next property read throws
       during render. The fallback is 'filed' rather than a safety rung, and
       the LABEL is the status itself -- a state this build does not know is
       shown as the word it was given, never as 'Draft' and never as nothing.

       The lookup is written `as` a partial on purpose: Record<Status, T>
       indexing is typed non-nullable, so `?? fallback` compiles away to the
       left operand and TypeScript checks the fallback's SHAPE against
       nothing at all. */
    const badge = (STATUS_BADGE as Partial<Record<string, { className: string; label: string }>>)[item.status]
      ?? { className: 'badge--filed', label: coachDevelopmentGoalStatusLabel(item.status) };
            return (
              <article
                key={item.goal_id}
                {...hang('rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)] space-y-[var(--s3)]', s.leaf, true)}
              >
                <div {...hang('flex flex-wrap items-center justify-between gap-[var(--s2)]', s.first)} {...byHand}>
                  <h3 {...hang('t-body font-semibold', s.hand)}>{item.title}</h3>
                  <span className={`badge ${badge.className}`}>{badge.label}</span>
                </div>

                <p {...hang('t-body text-[color:var(--bone-300)]', s.own)}>{item.development_focus}</p>

                {/* Shown only when there is one. A goal with no deadline shows
                    no date line at all, rather than an empty field or a
                    stand-in date nobody chose. */}
                {item.target_on ? (
                  <p className="t-muted">Target date {formatGymDay(item.target_on) ?? item.target_on}</p>
                ) : null}

                <div {...hang('flex flex-wrap gap-[var(--s2)]', s.press)}>
                  {STATUSES.filter((status) => status !== item.status).map((status) => (
                    <button
                      key={status}
                      type="button"
                      className="btn btn--ghost"
                      disabled={statusBusyId !== null}
                      onClick={() => void setGoalStatus(item.goal_id, status)}
                    >
                      {STATUS_BADGE[status].label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={statusBusyId !== null}
                    aria-expanded={editingGoalId === item.goal_id}
                    onClick={() => (editingGoalId === item.goal_id
                      ? setEditingGoalId(null)
                      : startEditingGoal(item))}
                  >
                    {editingGoalId === item.goal_id ? 'Cancel correction' : 'Correct wording'}
                  </button>
                </div>

                {editingGoalId === item.goal_id && (
                  <div {...hang('space-y-[var(--s3)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s3)]', s.correct)}>
                    <div className="field">
                      <label htmlFor={`edit-title-${item.goal_id}`} className="t-label">Corrected title</label>
                      <input
                        id={`edit-title-${item.goal_id}`}
                        className="input"
                        value={goalEdit.title}
                        disabled={statusBusyId !== null}
                        onChange={(event) => setGoalEdit({ ...goalEdit, title: event.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`edit-focus-${item.goal_id}`} className="t-label">
                        Corrected focus
                      </label>
                      <textarea
                        id={`edit-focus-${item.goal_id}`}
                        className="textarea"
                        rows={2}
                        value={goalEdit.development_focus}
                        disabled={statusBusyId !== null}
                        onChange={(event) => setGoalEdit({
                          ...goalEdit, development_focus: event.target.value,
                        })}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`edit-target-${item.goal_id}`} className="t-label">
                        Corrected target date
                      </label>
                      <input
                        id={`edit-target-${item.goal_id}`}
                        type="date"
                        className="input"
                        value={goalEdit.target_on}
                        disabled={statusBusyId !== null}
                        onChange={(event) => setGoalEdit({
                          ...goalEdit, target_on: event.target.value,
                        })}
                      />
                      {/* Emptying the field REMOVES the deadline rather than
                          leaving the old one standing. A goal without one is
                          an ordinary goal, and a coach who set a date they no
                          longer mean has to be able to take it back. */}
                      <p className="t-muted">Clear the date to remove the deadline.</p>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={statusBusyId !== null}
                      onClick={() => void saveGoalEdit(item.goal_id)}
                    >
                      Save correction
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </section>

        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', `${s.page} ${s.toFill}`, true)}>
          <h2 {...hang('t-eyebrow', s.head)}>Record what you did</h2>

          <p className="t-body text-[color:var(--bone-400)]">
            A course, a clinic, a workshop, a topic you worked through, an afternoon watching somebody
            else&apos;s class. Self-entered: this records that you did it, and confirms nothing about
            it.
          </p>

          <form onSubmit={submitActivity} {...hang('space-y-[var(--s4)]', s.form)}>
            <div className="field">
              <label htmlFor="activityTitle" className="t-label">What it was</label>
              <input
                id="activityTitle"
                value={activityForm.title}
                onChange={(event) => setActivityForm({ ...activityForm, title: event.target.value })}
                className="input"
                placeholder="Youth coaching clinic"
              />
              <div {...hang('flex flex-wrap gap-[var(--s2)] mt-[var(--s2)]', s.prompts)}>
                {TOPIC_PROMPTS.map((topic) => (
                  <button
                    key={topic}
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => setActivityForm({ ...activityForm, title: topic })}
                  >
                    {topic}
                  </button>
                ))}
              </div>
              <p className="t-muted">
                Those are prompts, not a syllabus — type anything else instead.
              </p>
            </div>

            <div {...hang('grid gap-[var(--s4)] sm:grid-cols-2', s.pair)}>
              <div className="field">
                <label htmlFor="activityDate" className="t-label">When it happened</label>
                <input
                  id="activityDate"
                  type="date"
                  value={activityForm.occurred_on}
                  onChange={(event) => setActivityForm({
                    ...activityForm, occurred_on: event.target.value,
                  })}
                  className="input"
                />
              </div>
              <div className="field">
                <label htmlFor="activityProvider" className="t-label">Who ran it (optional)</label>
                <input
                  id="activityProvider"
                  value={activityForm.provider}
                  onChange={(event) => setActivityForm({
                    ...activityForm, provider: event.target.value,
                  })}
                  className="input"
                  placeholder="USA Boxing"
                />
              </div>
            </div>

            <div {...hang('grid gap-[var(--s4)] sm:grid-cols-2', s.pair)}>
              <div className="field">
                <label htmlFor="activityMinutes" className="t-label">How long, in minutes (optional)</label>
                <input
                  id="activityMinutes"
                  type="number"
                  min={1}
                  step={1}
                  value={activityForm.duration_minutes}
                  onChange={(event) => setActivityForm({
                    ...activityForm, duration_minutes: event.target.value,
                  })}
                  className="input"
                />
                <p className="t-muted">
                  Nothing adds these up. A total built from self-entered rows would read like proof of
                  hours, and it would not be.
                </p>
              </div>
              <div className="field">
                <label htmlFor="activityGoal" className="t-label">Toward a goal (optional)</label>
                <select
                  id="activityGoal"
                  value={activityForm.goal_id}
                  onChange={(event) => setActivityForm({
                    ...activityForm, goal_id: event.target.value,
                  })}
                  className="select"
                  disabled={state !== 'loaded' || goals.length === 0}
                >
                  <option value="">Not toward a particular goal</option>
                  {goals.map((item) => (
                    <option key={item.goal_id} value={item.goal_id}>{item.title}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label htmlFor="activityNotes" className="t-label">Notes (optional)</label>
              <textarea
                id="activityNotes"
                value={activityForm.notes}
                onChange={(event) => setActivityForm({ ...activityForm, notes: event.target.value })}
                rows={2}
                className="textarea"
              />
            </div>

            <button type="submit" className="btn" disabled={activityBusy}>
              {activityBusy ? 'Saving…' : 'Record it'}
            </button>
          </form>
        </section>

        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', `${s.page} ${s.done}`, true)}>
          <h2 {...hang('t-eyebrow', s.head)}>What you have done</h2>

          {state === 'loading' && <p className="t-muted">Loading your development record...</p>}

          {state === 'loaded' && activities.length === 0 && (
            <p className="t-body text-[color:var(--bone-300)]">
              You have not recorded any development work yet.
            </p>
          )}

          {state === 'loaded' && activities.map((item) => {
            const duration = formatDuration(item.duration_minutes);
            const goalTitle = item.goal_id ? goalTitleById.get(item.goal_id) : undefined;
            /* Every optional part is present only when it was recorded. A row
               with no provider and no duration renders one clean line, never
               "Provider: " with nothing after it and never the word null. */
            const detail = [
              formatGymDay(item.occurred_on) ?? item.occurred_on,
              item.provider || null,
              duration,
              goalTitle ? `Toward: ${goalTitle}` : null,
            ].filter(Boolean).join(' · ');
            return (
              <article
                key={item.activity_id}
                {...hang('rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)] space-y-[var(--s2)]', s.entry)}
                {...byHand}
              >
                <h3 {...hang('t-body font-semibold', s.hand)}>{item.title}</h3>
                <p className="t-muted">{detail}</p>
                {item.notes ? (
                  <p {...hang('t-body text-[color:var(--bone-300)]', s.own)}>{item.notes}</p>
                ) : null}
              </article>
            );
          })}
        </section>
      </div>
    </RoleStandaloneView>
  );
}
