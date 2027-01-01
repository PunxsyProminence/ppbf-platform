'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { apiBase } from '@/lib/apiBase';
import { refusalWords } from '@/src/lib/serverRefusalWords';
import { formatGymDateTimeShort, formatGymDayShort } from '@/src/lib/gymTime';
import BackHome from '@/components/BackHome';
import CoachAttemptRecovery from '@/components/CoachAttemptRecovery';
import CoachBeyondBest from '@/components/CoachBeyondBest';
import CoachMissToMake from '@/components/CoachMissToMake';
import { useRoomLook } from '@/components/look/roomLook';
import { playGymSound } from '@/components/useGymSound';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { beginOlderRead, endOlderRead, findAddedRow, useFocusAfterOlder, type OlderGuard } from '@/src/lib/showOlderFocus';

import s from './TallyPad.module.css';

// The attempt log (owner decision 2026-08-16): quick entry for every
// attempt -- made OR failed -- because the failed ones are the point. "One
// hard-fought loss is worth a thousand easy victories": the edge where an
// athlete fails is their current capacity, and this is where it gets
// written down.
//
// No leaderboards, no cross-athlete comparison, ever. One athlete at a
// time, their own edge, their own history.
//
// BASE-06: a coach CONFIRMS, CORRECTS or DISPUTES an attempt. The athlete's
// source numbers stay on the row exactly as recorded; a review is shown
// beside them, never over them. The corrected verdict is the server's, and a
// dispute shows the disagreement rather than flipping the result.
//
// FAIL-1 (CAP-G-002): staff may record an attempt as PARTLY DONE -- neither a
// clean make nor a clean miss -- saying what held and what did not. The card
// then says "partly done" in place of made/missed/measured; the numbers stay.
// The server stores the mark beside the attempt and never changes its made.

interface AttemptRow {
  attempt_id: string;
  athlete_name: string;
  context_type: string;
  // ATTEMPTS-1: the record the attempt was for (a drill assignment's id), or null.
  context_id?: string | null;
  metric_kind: string;
  direction: string;
  target_value: string | null;
  achieved_value: string;
  made: boolean | null;
  note: string;
  attempted_at: string;
  recorded_by_role: string | null;
  review_state: 'confirmed' | 'corrected' | 'disputed' | null;
  corrected_target_value: string | null;
  corrected_achieved_value: string | null;
  corrected_made: boolean | null;
  review_reason: string | null;
  // FAIL-1: both null unless the attempt was recorded as partly done.
  partial_held?: string | null;
  partial_did_not_hold?: string | null;
}

interface ReviewRow {
  review_id: string;
  review_state: 'confirmed' | 'corrected' | 'disputed';
  corrected_target_value: string | null;
  corrected_achieved_value: string | null;
  corrected_made: boolean | null;
  reason: string;
  reviewed_at: string;
}

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

// ATTEMPTS-1 (26E-F3): one of the athlete's drill assignments, as the
// progression assignments read gives it to staff.
interface SessionOption {
  session_id: string;
  date: string;
  session_type?: string | null;
}

interface AssignmentOption {
  assignment_id: string;
  drill_name: string;
  drill_display_name?: string;
  status: string;
  due_date: string | null;
}

// "Open" is what the picker lists; the server takes any of the athlete's own
// assignments (OVERWATCH on #2645, Q3 A), so a finished one still names below.
const OPEN_ASSIGNMENT_STATUSES: ReadonlySet<string> = new Set(['assigned', 'in_progress']);

const assignmentName = (a: AssignmentOption) => a.drill_display_name || a.drill_name;

const METRICS: Array<{ kind: string; label: string; unit: string }> = [
  { kind: 'reps', label: 'Reps', unit: 'reps' },
  { kind: 'time_seconds', label: 'Time', unit: 's' },
  { kind: 'distance_m', label: 'Distance', unit: 'm' },
  { kind: 'load_kg', label: 'Load', unit: 'kg' },
  { kind: 'rounds', label: 'Rounds', unit: 'rounds' },
  { kind: 'hold_seconds', label: 'Hold', unit: 's' },
];

// Where the attempt happened -- sparring contexts are distinct on purpose:
// holding in sparring drills and breaking in open sparring is a transfer
// fact worth recording.
const CONTEXTS: Array<{ value: string; label: string }> = [
  { value: 'open_floor', label: 'Open floor' },
  { value: 'session', label: 'Session' },
  { value: 'drill_assignment', label: 'Drill assignment' },
  { value: 'assessment', label: 'Assessment' },
  { value: 'film_study', label: 'Film study' },
  { value: 'technical_sparring', label: 'Technical sparring' },
  { value: 'sparring_games', label: 'Sparring games' },
  { value: 'sparring_drills', label: 'Sparring drills' },
  { value: 'open_sparring', label: 'Open sparring' },
];

const unitFor = (kind: string) => METRICS.find((m) => m.kind === kind)?.unit ?? '';

// A unit that is a word stands apart from its number ("8 reps"); a symbol sits
// against it ("92s", "20kg"). The kind line below leaves out a kind the unit
// already says, so "reps" is not printed twice.
const spokenUnit = (unit: string) => (unit.length > 2 ? ` ${unit}` : unit);

// The server's limit on each of "what held" / "what did not hold".
const MAX_PARTIAL_TEXT_LENGTH = 500;

// FAIL-1: the staff the attempts route lets mark an attempt partly done
// (coach, organization_admin, admin; OVERWATCH on #2495, Q1 B), in the
// client's role names: the session maps both organization_admin and admin to
// 'admin' (components/roleSession.ts, mapPilotRoleToClubRole). The route is
// the boundary; this only decides whether the choice is offered.
const PARTIAL_MARK_ROLES: ReadonlySet<string> = new Set(['coach', 'admin']);

function verdictLabel(made: boolean | null): string {
  if (made === null) return 'measurement';
  return made ? 'made' : 'missed';
}

function recorderLabel(role: string | null): string {
  if (role === 'athlete') return 'Recorded by athlete';
  if (role === 'coach') return 'Recorded by coach';
  if (role === 'organization_admin' || role === 'admin') return 'Recorded by staff';
  return 'Recorded';
}

// One attempt: its athlete-source facts, the coach's current review beside
// them (never over them), the confirm/correct/dispute controls, and the
// review history so disagreement stays visible.
function AttemptCard({ pad, attempt, contextLabel, canReview, onReviewed }: { pad: boolean; attempt: AttemptRow; contextLabel: string; canReview: boolean; onReviewed: () => Promise<void> }) {
  const [mode, setMode] = useState<'idle' | 'correct' | 'dispute'>('idle');
  const [reason, setReason] = useState('');
  const [correctedAchieved, setCorrectedAchieved] = useState('');
  const [correctedTarget, setCorrectedTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ReviewRow[] | null>(null);

  const submit = useCallback(async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/training-attempts/review`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attempt_id: attempt.attempt_id, ...body }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(refusalWords({ error: err.error, status: response.status }, {}, 'The review was not saved. Try again.'));
      }
      setMode('idle');
      setReason('');
      setCorrectedAchieved('');
      setCorrectedTarget('');
      setHistory(null);
      await onReviewed();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save the review.');
    } finally {
      setBusy(false);
    }
  }, [attempt.attempt_id, onReviewed]);

  const confirm = () => void submit({ review_state: 'confirmed' });

  const saveCorrection = () => {
    const achieved = Number(correctedAchieved);
    if (correctedAchieved.trim() === '' || !Number.isFinite(achieved) || achieved < 0) {
      setError('Corrected achieved must be a non-negative number.');
      return;
    }
    if (reason.trim().length < 10) {
      setError('A correction needs a reason of at least 10 characters.');
      return;
    }
    // A blank target is an intentional target-less measurement. A non-blank
    // target must parse to a finite number above 0 (the server's own target
    // rule) BEFORE it is sent -- relying on JSON to turn NaN into null would
    // silently drop a mistyped target and make the correction a measurement.
    let correctedTargetValue: number | null = null;
    if (correctedTarget.trim() !== '') {
      correctedTargetValue = Number(correctedTarget);
      if (!Number.isFinite(correctedTargetValue) || correctedTargetValue <= 0) {
        setError('Corrected target must be a number above 0, or leave it blank for a measurement.');
        return;
      }
    }
    void submit({
      review_state: 'corrected',
      corrected_achieved_value: achieved,
      corrected_target_value: correctedTargetValue,
      reason: reason.trim(),
    });
  };

  const saveDispute = () => {
    if (reason.trim().length < 10) {
      setError('A dispute needs a reason of at least 10 characters.');
      return;
    }
    void submit({ review_state: 'disputed', reason: reason.trim() });
  };

  const loadHistory = useCallback(async () => {
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/training-attempts/review?attempt_id=${encodeURIComponent(attempt.attempt_id)}`,
        { credentials: 'include' },
      );
      if (!response.ok) throw new Error('Unable to load review history.');
      const payload = (await response.json()) as { items?: ReviewRow[] };
      setHistory(payload.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load review history.');
    }
  }, [attempt.attempt_id]);

  const unit = unitFor(attempt.metric_kind);

  return (
    <li className={pad ? s.line : 'mat-leather rounded-[var(--r-md)] p-[var(--s3)]'} data-row-key={attempt.attempt_id} tabIndex={-1}>
      {/* ATHLETE SOURCE — the athlete's own numbers, never overwritten. */}
      <div className={pad ? s.facts : 'flex flex-wrap items-center gap-[var(--s3)]'}>
        {attempt.partial_held ? (
          <span className="badge badge--monitor"><i aria-hidden="true">◐</i>partly done</span>
        ) : attempt.made === null ? (
          <span className="badge badge--monitor"><i aria-hidden="true">◉</i>measured</span>
        ) : attempt.made ? (
          <span className="badge badge--cleared"><i aria-hidden="true">✓</i>made</span>
        ) : (
          <span className="badge badge--restricted"><i aria-hidden="true">▲</i>missed</span>
        )}
        <span className="t-body font-semibold text-[color:var(--bone-100)]">
          {attempt.achieved_value}{spokenUnit(unit)}
          {attempt.target_value ? ` / target ${attempt.target_value}${spokenUnit(unit)}` : ''}
        </span>
        <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
          {attempt.metric_kind === unit ? '' : `${attempt.metric_kind.replaceAll('_', ' ')} · `}{contextLabel} · {formatGymDateTimeShort(attempt.attempted_at) ?? attempt.attempted_at}
        </span>
        <span className="t-muted" style={{ fontSize: 'var(--t-xs)' }}>{recorderLabel(attempt.recorded_by_role)}</span>
      </div>
      {attempt.partial_held ? (
        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>
          Held: {attempt.partial_held} · Did not hold: {attempt.partial_did_not_hold}
        </p>
      ) : null}
      {attempt.note ? (
        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>{attempt.note}</p>
      ) : null}

      {/* COACH REVIEW — current disposition, beside the source, not over it. */}
      {attempt.review_state === 'confirmed' && (
        <p className="t-muted mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }} role="status">Coach confirmed this attempt.</p>
      )}
      {attempt.review_state === 'corrected' && (
        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }} role="status">
          Coach correction: {attempt.corrected_achieved_value}{spokenUnit(unit)}
          {attempt.corrected_target_value ? ` / target ${attempt.corrected_target_value}${spokenUnit(unit)}` : ''} — {verdictLabel(attempt.corrected_made)}
          {attempt.review_reason ? ` — ${attempt.review_reason}` : ''}
        </p>
      )}
      {attempt.review_state === 'disputed' && (
        <p className="alert-title mt-[var(--s2)]" role="status">
          Coach disputed this attempt{attempt.review_reason ? ` — ${attempt.review_reason}` : ''}
        </p>
      )}

      {error && <p className="alert-title mt-[var(--s2)]" role="alert">{error}</p>}

      {/* CONTROLS. The whole review surface -- confirm/correct/dispute AND the
          history read -- is coach-only at the server (the review route requires
          the coach role for both its POST and its GET), so none of it is
          offered to a role that cannot use it. An admin keeps read-only access
          to the attempt and its current disposition, which render above
          regardless of role. Client hiding is not the security boundary -- the
          coach-only review route is. */}
      {mode === 'idle' && canReview && (
        <div className={pad ? s.verdicts : 'mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]'}>
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={confirm}>Confirm</button>
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { setError(null); setMode('correct'); }}>Correct</button>
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { setError(null); setMode('dispute'); }}>Dispute</button>
          <button type="button" className="btn btn--ghost" onClick={() => void loadHistory()}>History</button>
        </div>
      )}

      {mode === 'correct' && (
        <div className="mt-[var(--s3)] space-y-[var(--s2)]">
          <div className="field">
            <label className="t-label" htmlFor={`corrected-achieved-${attempt.attempt_id}`}>Corrected achieved</label>
            <input id={`corrected-achieved-${attempt.attempt_id}`} className="input" inputMode="decimal"
              value={correctedAchieved} onChange={(e) => setCorrectedAchieved(e.target.value)} />
          </div>
          <div className="field">
            <label className="t-label" htmlFor={`corrected-target-${attempt.attempt_id}`}>Corrected target (optional)</label>
            <input id={`corrected-target-${attempt.attempt_id}`} className="input" inputMode="decimal"
              value={correctedTarget} onChange={(e) => setCorrectedTarget(e.target.value)} />
          </div>
          <div className="field">
            <label className="t-label" htmlFor={`correct-reason-${attempt.attempt_id}`}>Reason</label>
            <input id={`correct-reason-${attempt.attempt_id}`} className="input"
              value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="flex gap-[var(--s2)]">
            <button type="button" className="btn" disabled={busy} onClick={saveCorrection}>Save correction</button>
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { setMode('idle'); setError(null); }}>Cancel</button>
          </div>
        </div>
      )}

      {mode === 'dispute' && (
        <div className="mt-[var(--s3)] space-y-[var(--s2)]">
          <div className="field">
            <label className="t-label" htmlFor={`dispute-reason-${attempt.attempt_id}`}>Reason</label>
            <input id={`dispute-reason-${attempt.attempt_id}`} className="input"
              value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="flex gap-[var(--s2)]">
            <button type="button" className="btn" disabled={busy} onClick={saveDispute}>Save dispute</button>
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { setMode('idle'); setError(null); }}>Cancel</button>
          </div>
        </div>
      )}

      {history && (
        <div className="mt-[var(--s3)]">
          <p className="t-label">Review history</p>
          {history.length === 0 ? (
            <p className="t-muted" style={{ fontSize: 'var(--t-xs)' }}>No reviews yet.</p>
          ) : (
            <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
              {history.map((review) => (
                <li key={review.review_id} className="t-muted" style={{ fontSize: 'var(--t-xs)' }}>
                  {formatGymDateTimeShort(review.reviewed_at) ?? review.reviewed_at} · {review.review_state}
                  {review.review_state === 'corrected'
                    ? `: ${review.corrected_achieved_value}${spokenUnit(unit)}${review.corrected_target_value ? ` / ${review.corrected_target_value}${spokenUnit(unit)}` : ''} — ${verdictLabel(review.corrected_made)}`
                    : ''}
                  {review.reason ? ` — ${review.reason}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

/** The pages beside the pad in the new look: the attempts, and what is read out of them. A clean one until an athlete is picked. */
function Pages({ on, clean, children }: { on: boolean; clean: boolean; children: ReactNode }) {
  return on ? <div className={clean ? `${s.pages} ${s.clean}` : s.pages}>{children}</div> : <>{children}</>;
}

export default function AttemptLogPage() {
  const pad = useRoomLook('attemptLog') === 'new';
  const failureRef = useRef<HTMLDivElement>(null);
  /** Brings what went wrong into sight, clear of the bars: in the new look it stands beside what was pressed or picked, and
      that can be at the edge of the screen. Counted, and done in an effect, so the notice is on the page before it is looked for. */
  const [failuresSaid, setFailuresSaid] = useState(0);
  const showFailure = useCallback(() => setFailuresSaid((said) => said + 1), []);
  useEffect(() => {
    if (pad && failuresSaid > 0) failureRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [pad, failuresSaid]);
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  const [athleteId, setAthleteId] = useState('');
  const [attempts, setAttempts] = useState<AttemptRow[]>([]);
  // CAPS-1: the rows held (a ref beside the state, so a read can see them
  // without being rebuilt by them), and whether older attempts remain.
  const attemptsRef = useRef<AttemptRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Whether that message is about the list, not about a press of save: only for where the new look says it.
  const [listFailed, setListFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ metric_kind: 'reps', context_type: 'open_floor', target_value: '', achieved_value: '', note: '' });
  // FAIL-1: "partly done" and its two parts. Cleared with the form after a save.
  const [partly, setPartly] = useState(false);
  const [held, setHeld] = useState('');
  const [didNotHold, setDidNotHold] = useState('');
  // ATTEMPTS-1 (26E-F3): which assignment a "Drill assignment" attempt was for.
  // Required on this form (OVERWATCH on #2645, Q2 A); cleared on an athlete switch.
  const [assignmentId, setAssignmentId] = useState('');
  // ATTEMPTLINK-1 (18E-F4): which session a "Session" attempt was for.
  const [sessionId, setSessionId] = useState('');
  // ATTEMPTLINK-1 (R2 B-F9): the id the last press of save was sent with, kept
  // with the values it was sent for. A retry of the same values sends it
  // again; once a save is confirmed it is dropped, so the next attempt, even
  // with the same numbers, is a new record.
  const pendingAttempt = useRef<{ id: string; signature: string } | null>(null);
  // What is on the form now, for clearing only what was sent (R2 B-F8).
  const latestForm = useRef<{ form: typeof form; partly: boolean; held: string; didNotHold: string } | null>(null);

  // The authoritative normalized role for the signed-in actor, from the same
  // session store the admin pages read. BASE-06 authorizes the review mutation
  // for a coach only, so only a coach is offered the mutation controls; an
  // admin keeps read-only access to attempts and review state.
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  const canReview = session?.role === 'coach';
  const canMarkPartial = PARTIAL_MARK_ROLES.has(session?.role ?? '');

  // R2 B-F6: a roster that could not be read is said, with a retry, never an
  // empty picker. Read again on return, like the list below.
  const [rosterError, setRosterError] = useState(false);
  const readRoster = useCallback(async (signal: AbortSignal) => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
        credentials: 'include',
        signal,
      });
      if (!response.ok) throw new Error('roster');
      const payload = (await response.json()) as { items?: AthleteOption[] };
      if (signal.aborted) return;
      setAthletes(payload.items ?? []);
      setRosterError(false);
    } catch {
      if (signal.aborted) return;
      setRosterError(true);
    }
  }, []);
  const reloadRoster = useRereadOnReturn(readRoster);

  // The athlete whose attempts are on screen. Rows belong to the athlete they
  // were loaded for: picking another athlete clears them, and an answer for
  // anyone else (a reload after a review the coach has since switched away
  // from) is dropped, so one athlete's attempts -- and their review controls --
  // never render under another athlete's name. That includes an athlete the
  // server refuses: the picker lists the whole gym, attempts are per athlete.
  const currentAthlete = useRef('');
  // The "Show older" read that is out, and the athlete it is for. A ref, so two quick presses send one read.
  const olderGuard = useRef<OlderGuard['current']>(null) as OlderGuard;
  const listRef = useRef<HTMLUListElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterOlder = useFocusAfterOlder();

  // ATTEMPTS-1: the athlete's assignments, read only when the form is on "Drill
  // assignment" or a listed attempt names one. Kept with the athlete it was read
  // for, so another athlete's list is never shown or used. A failed read is
  // said, with a retry, never shown as "no assignments".
  const [assignmentRead, setAssignmentRead] = useState<{ athleteId: string; items: AssignmentOption[] | null; failed: boolean } | null>(null);
  const needAssignments = form.context_type === 'drill_assignment'
    || attempts.some((a) => a.context_type === 'drill_assignment' && !!a.context_id);
  const readAssignments = useCallback(async (signal: AbortSignal) => {
    if (!athleteId || !needAssignments) return;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/progression/assignments?athlete_id=${encodeURIComponent(athleteId)}`,
        { credentials: 'include', signal },
      );
      if (!response.ok) throw new Error('assignments');
      const payload = (await response.json()) as { items?: AssignmentOption[] };
      if (signal.aborted) return;
      setAssignmentRead({ athleteId, items: payload.items ?? [], failed: false });
    } catch {
      if (signal.aborted) return;
      // A failed re-read keeps the list already read for this athlete, and says
      // the read failed, so an out-of-date list is never shown as current.
      setAssignmentRead((prev) => ({
        athleteId,
        items: prev && prev.athleteId === athleteId ? prev.items : null,
        failed: true,
      }));
    }
  }, [athleteId, needAssignments]);
  const reloadAssignments = useRereadOnReturn(readAssignments);

  // ATTEMPTLINK-1 (18E-F4): the athlete's sessions, read only while the form is
  // on "Session". Kept with the athlete it was read for; a failed read is said,
  // with a retry, never shown as "no sessions".
  const [noSessionsFor, setNoSessionsFor] = useState('');
  const [sessionRead, setSessionRead] = useState<{ athleteId: string; items: SessionOption[] | null; failed: boolean } | null>(null);
  const needSessions = form.context_type === 'session';
  const readSessions = useCallback(async (signal: AbortSignal) => {
    if (!athleteId || !needSessions) return;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/sessions/list?athlete_id=${encodeURIComponent(athleteId)}`,
        { credentials: 'include', signal },
      );
      if (!response.ok) throw new Error('sessions');
      const payload = (await response.json()) as { items?: SessionOption[] };
      if (signal.aborted) return;
      const items = payload.items ?? [];
      setSessionRead({ athleteId, items, failed: false });
      // No session the coach can read: say so and leave the choice at open
      // floor, so an empty list never blocks the save.
      if (items.length === 0) {
        setNoSessionsFor(athleteId);
        setForm((f) => (f.context_type === 'session' ? { ...f, context_type: 'open_floor' } : f));
      } else {
        // CLASSLINE-1 (33A-F2): a list with a session makes the line untrue.
        setNoSessionsFor('');
      }
    } catch {
      if (signal.aborted) return;
      setSessionRead((prev) => ({
        athleteId,
        items: prev && prev.athleteId === athleteId ? prev.items : null,
        failed: true,
      }));
    }
  }, [athleteId, needSessions]);
  const reloadSessions = useRereadOnReturn(readSessions);
  const sessions = sessionRead && sessionRead.athleteId === athleteId ? sessionRead : null;
  const sessionOptions = sessions?.items ?? [];

  const assignments = assignmentRead && assignmentRead.athleteId === athleteId ? assignmentRead : null;
  const openAssignments = (assignments?.items ?? []).filter((a) => OPEN_ASSIGNMENT_STATUSES.has(a.status));

  const contextLabelFor = (attempt: AttemptRow) => {
    const base = attempt.context_type.replaceAll('_', ' ');
    if (attempt.context_type !== 'drill_assignment' || !attempt.context_id) return base;
    if (!assignments?.items) return assignments?.failed ? `${base} (name could not be read)` : base;
    const found = assignments.items.find((a) => a.assignment_id === attempt.context_id);
    return found ? `${base}: ${assignmentName(found)}` : `${base} (assignment not found)`;
  };

  const selectAthlete = (id: string) => {
    // WRONGREC-1 (14E-F1): the values typed for the athlete before (target,
    // achieved, note, the partly-done parts) are not carried to this one. The
    // metric and where it happened are the drill, not the athlete, and stay,
    // as they do after a save; so does anything typed before the first pick.
    if (currentAthlete.current && currentAthlete.current !== id) {
      setForm((f) => ({ ...f, target_value: '', achieved_value: '', note: '' }));
      setPartly(false);
      setHeld('');
      setDidNotHold('');
    }
    setAssignmentId('');
    setSessionId('');
    currentAthlete.current = id;
    setAttempts([]);
    attemptsRef.current = [];
    setHasMore(false);
    setOlderError(null);
    // The button says "Loading…" only for the athlete whose older read is out.
    setOlderLoading(olderGuard.current?.scope === id);
    setErrorMessage(null);
    setListLoading(id !== '');
    setAthleteId(id);
  };

  const pageUrl = (id: string, before?: AttemptRow, limit?: number) =>
    `${apiBase()}/api/pilot/training-attempts?athlete_id=${encodeURIComponent(id)}`
    + (limit ? `&limit=${limit}` : '')
    + (before ? `&before_at=${encodeURIComponent(before.attempted_at)}&before_id=${encodeURIComponent(before.attempt_id)}` : '');

  const fetchPage = useCallback(async (id: string, signal?: AbortSignal, before?: AttemptRow, limit?: number) => {
    const response = await fetch(pageUrl(id, before, limit), { credentials: 'include', signal });
    if (!response.ok) throw new Error('Unable to load attempts.');
    const payload = (await response.json()) as { items?: AttemptRow[]; has_more?: boolean };
    return { items: payload.items ?? [], more: payload.has_more === true };
  }, []);

  // Reads the newest attempts again down to the oldest row already held, so a
  // return (or a review) never drops the older rows the coach scrolled to and
  // shows a change to any of them (CAPS-1, 20D-F4). It takes as many pages as
  // that needs (27C-F7). The oldest held row is looked up after each page, so
  // rows "Show older" adds while this is out are read again too.
  const reloadAttempts = useCallback(async (id: string, signal?: AbortSignal) => {
    let rows: AttemptRow[] = [];
    let more = false;
    for (;;) {
      const held = attemptsRef.current;
      const page = await fetchPage(id, signal, rows[rows.length - 1], held.length ? 200 : undefined);
      // Another athlete is on screen: no more pages are read for this one.
      if (currentAthlete.current !== id || signal?.aborted) return;
      rows = [...rows, ...page.items];
      more = page.more;
      const target = attemptsRef.current[attemptsRef.current.length - 1];
      const last = rows[rows.length - 1];
      const covered = !target || page.items.length === 0
        || last.attempted_at < target.attempted_at
        || (last.attempted_at === target.attempted_at && last.attempt_id <= target.attempt_id);
      if (!more || covered) break;
    }
    attemptsRef.current = rows;
    setAttempts(rows);
    setHasMore(more);
  }, [fetchPage]);

  const showOlder = async () => {
    const id = athleteId;
    const oldest = attemptsRef.current[attemptsRef.current.length - 1];
    if (!id || !oldest) return;
    const read = beginOlderRead(olderGuard, id);
    if (!read) return;
    setOlderLoading(true);
    setOlderError(null);
    try {
      const page = await fetchPage(id, undefined, oldest);
      if (currentAthlete.current !== id) return;
      // A re-read (or another athlete's list) that landed while this was in
      // flight has replaced the rows: drop the stale page, never append twice.
      const held = attemptsRef.current;
      if (held[held.length - 1]?.attempt_id !== oldest.attempt_id) return;
      const next = [...held, ...page.items];
      attemptsRef.current = next;
      setAttempts(next);
      setHasMore(page.more);
      // The last page takes the button away: focus goes to the first row added, else the heading.
      if (!page.more) {
        const firstAdded = page.items[0]?.attempt_id ?? null;
        focusAfterOlder(() => findAddedRow(listRef.current, firstAdded) ?? headingRef.current);
      }
    } catch {
      // Only the athlete the read was for hears of its failure.
      if (currentAthlete.current === id) setOlderError('Could not load older attempts.');
    } finally {
      endOlderRead(olderGuard, read);
      if (currentAthlete.current === id) setOlderLoading(false);
    }
  };

  // The loading flag is raised in selectAthlete, not here
  // (react-hooks/set-state-in-effect); the read only loads and lowers it. It
  // runs when the athlete changes and when the screen is returned to. A failed
  // re-read keeps the rows on screen.
  const readList = useCallback(async (signal: AbortSignal) => {
    if (!athleteId) return;
    const first = attemptsRef.current.length === 0;
    try {
      await reloadAttempts(athleteId, signal);
      if (signal.aborted) return;
      if (first) setErrorMessage(null);
      setListLoading(false);
    } catch (error) {
      if (signal.aborted) return;
      if (first) {
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load attempts.');
        setListFailed(true);
        showFailure();
      }
      setListLoading(false);
    }
  }, [athleteId, reloadAttempts, showFailure]);
  useRereadOnReturn(readList);

  useEffect(() => {
    latestForm.current = { form, partly, held, didNotHold };
  });

  const handleRecord = async () => {
    // What a press of save says stands under the button. A list that could not be read keeps its own place until then.
    const refuse = (words: string) => {
      setListFailed(false);
      setErrorMessage(words);
      showFailure();
    };
    if (!athleteId) {
      refuse('Pick an athlete first.');
      return;
    }
    const achieved = Number(form.achieved_value);
    if (form.achieved_value.trim() === '' || !Number.isFinite(achieved) || achieved < 0) {
      refuse('Achieved must be a non-negative number.');
      return;
    }
    // A blank target is an intentional target-less measurement. A non-blank
    // target must parse to a number above 0 (the server's own rule) BEFORE it
    // is sent: JSON turns NaN into null, which would record a mistyped target
    // as a measurement with no verdict. Same rule as the correction form.
    let target: number | null = null;
    if (form.target_value.trim() !== '') {
      target = Number(form.target_value);
      if (!Number.isFinite(target) || target <= 0) {
        refuse('Target must be a number above 0, or leave it blank for a measurement.');
        return;
      }
    }
    let partial: { held: string; did_not_hold: string } | null = null;
    if (partly && canMarkPartial) {
      const heldText = held.trim();
      const didNotHoldText = didNotHold.trim();
      if (!heldText || !didNotHoldText) {
        refuse('A partly-done attempt needs what held and what did not hold.');
        return;
      }
      if (heldText.length > MAX_PARTIAL_TEXT_LENGTH || didNotHoldText.length > MAX_PARTIAL_TEXT_LENGTH) {
        refuse(`What held and what did not hold are each at most ${MAX_PARTIAL_TEXT_LENGTH} characters.`);
        return;
      }
      partial = { held: heldText, did_not_hold: didNotHoldText };
    }
    let contextId: string | null = null;
    if (form.context_type === 'drill_assignment') {
      if (!assignmentId || !openAssignments.some((a) => a.assignment_id === assignmentId)) {
        refuse('Pick which drill assignment this attempt was for.');
        return;
      }
      contextId = assignmentId;
    }
    if (form.context_type === 'session') {
      if (!sessions?.items) {
        refuse('The sessions could not be read. Try again, or choose open floor.');
        return;
      }
      if (!sessionId || !sessionOptions.some((x) => x.session_id === sessionId)) {
        refuse('Pick which session this attempt was for.');
        return;
      }
      contextId = sessionId;
    }
    const attemptBody = {
      athlete_id: athleteId,
      metric_kind: form.metric_kind,
      context_type: form.context_type,
      ...(contextId ? { context_id: contextId } : {}),
      target_value: target,
      achieved_value: achieved,
      note: form.note,
      ...(partial ? { partial } : {}),
    };
    // One id per press of save; the same values sent again keep it.
    const signature = JSON.stringify(attemptBody);
    if (!pendingAttempt.current || pendingAttempt.current.signature !== signature) {
      pendingAttempt.current = { id: crypto.randomUUID(), signature };
    }
    const sent = { form, partly, held, didNotHold };
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/training-attempts`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...attemptBody, attempt_id: pendingAttempt.current.id }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(refusalWords({ error: err.error, status: response.status }, {}, 'The attempt was not recorded. Try again.'));
      }
      // Cleared only while the coach is still on that athlete: once they have
      // moved on, the form on screen is the next athlete's (WRONGREC-1).
      pendingAttempt.current = null;
      // Only what was sent is cleared (R2 B-F8): text typed while the save ran
      // stays.
      if (currentAthlete.current === athleteId) {
        playGymSound('stamp');
        const now = latestForm.current;
        const keep = (field: 'target_value' | 'achieved_value' | 'note') =>
          (now && now.form[field] !== sent.form[field] ? now.form[field] : '');
        setForm((f) => ({ ...f, target_value: keep('target_value'), achieved_value: keep('achieved_value'), note: keep('note') }));
        if (now && now.partly === sent.partly && now.held === sent.held && now.didNotHold === sent.didNotHold) {
          setPartly(false);
          setHeld('');
          setDidNotHold('');
        }
      }
      try {
        await reloadAttempts(athleteId);
        setErrorMessage(null);
      } catch (error) {
        // The attempt is saved; only the list was not read again. Under the button it would read as a save that failed.
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load attempts.');
        setListFailed(true);
        showFailure();
      }
    } catch (error) {
      refuse(error instanceof Error ? error.message : 'Unable to record the attempt.');
    } finally {
      setBusy(false);
    }
  };

  const failure = errorMessage && (
    <div ref={failureRef} className="alert alert--warning" role="alert">
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-title">Failed</p>
        <p className="alert-msg">{errorMessage}</p>
      </div>
    </div>
  );

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className={pad ? s.room : 'mx-auto w-full max-w-4xl'}>
          <header className={pad ? s.top : 'mb-[var(--s5)]'}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 ref={headingRef} tabIndex={-1} className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Attempt Log</h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              Every attempt, made or missed — the misses are the point. The edge where an athlete
              fails is their current capacity, and this is where it gets written down. One athlete
              at a time; no comparisons, ever. Confirm, correct or dispute an attempt without ever
              overwriting what the athlete recorded.
            </p>
          </header>

          {/* In the new look only a list that could not be read is said up here, beside the athlete just picked. */}
          {(!pad || listFailed) && failure}

          <section data-paper={pad ? '' : undefined} className={pad ? s.pad : 'mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]'}>
            <div className={pad ? s.form : 'grid gap-[var(--s3)] md:grid-cols-2'}>
              <div className="field md:col-span-2">
                <label className="t-label" htmlFor="attempt-athlete">Athlete</label>
                {/* Held while a record is in flight, so its answer always lands
                    under the athlete it was recorded for. */}
                <select id="attempt-athlete" className="select" value={athleteId} disabled={busy}
                  onChange={(e) => selectAthlete(e.target.value)}>
                  <option value="">Choose an athlete</option>
                  {athletes.map((athlete) => (
                    <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                  ))}
                </select>
                {rosterError && (
                  <div className="mt-[var(--s2)]">
                    <p className="alert-msg" role="alert">Could not read the athlete list.</p>
                    <button type="button" className="btn btn--ghost min-h-[var(--tap)]" onClick={() => reloadRoster()}>
                      Try again
                    </button>
                  </div>
                )}
              </div>
              <div className={pad ? `field ${s.half}` : 'field'}>
                <label className="t-label" htmlFor="attempt-metric">Metric</label>
                <select id="attempt-metric" className="select" value={form.metric_kind}
                  onChange={(e) => setForm((f) => ({ ...f, metric_kind: e.target.value }))}>
                  {METRICS.map((metric) => (
                    <option key={metric.kind} value={metric.kind}>{metric.label}</option>
                  ))}
                </select>
              </div>
              <div className={pad ? `field ${s.half}` : 'field'}>
                <label className="t-label" htmlFor="attempt-context">Context (where it happened)</label>
                <select id="attempt-context" className="select" value={form.context_type}
                  onChange={(e) => {
                    const value = e.target.value;
                    setForm((f) => ({ ...f, context_type: value }));
                    // Leaving "Session" drops the list read, so choosing it again
                    // reads afresh and an old empty list never flips the form back.
                    if (value !== 'session') setSessionRead(null);
                    // CLASSLINE-1 (33A-F2): the coach chose the context, so the line about an
                    // empty list no longer explains it.
                    setNoSessionsFor('');
                  }}>
                  {CONTEXTS.map((context) => (
                    <option key={context.value} value={context.value}>{context.label}</option>
                  ))}
                </select>
              </div>
              {form.context_type === 'drill_assignment' && athleteId && (
                <div className="field md:col-span-2">
                  {assignments?.failed && (
                    <div className="mb-[var(--s2)]">
                      <p className="alert-msg" role="alert">
                        {assignments.items
                          ? 'Could not read this athlete\'s drill assignments again; the list below may be out of date.'
                          : 'Could not read this athlete\'s drill assignments.'}
                      </p>
                      <button type="button" className="btn btn--ghost min-h-[var(--tap)]" onClick={() => reloadAssignments()}>
                        Try again
                      </button>
                    </div>
                  )}
                  {!assignments?.items ? (
                    assignments?.failed ? null : <span className="working">Reading drill assignments…</span>
                  ) : openAssignments.length === 0 ? (
                    <p className="t-body" role="status">
                      This athlete has no open drill assignments. Pick another context.
                    </p>
                  ) : (
                    <>
                      <label className="t-label" htmlFor="attempt-assignment">Which assignment</label>
                      <select id="attempt-assignment" className="select" value={assignmentId} disabled={busy}
                        onChange={(e) => setAssignmentId(e.target.value)}>
                        <option value="">Choose an assignment</option>
                        {openAssignments.map((a) => (
                          <option key={a.assignment_id} value={a.assignment_id}>
                            {assignmentName(a)}{a.due_date ? ` · due ${a.due_date.slice(0, 10)}` : ''}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                </div>
              )}
              {form.context_type === 'session' && athleteId && (
                <div className="field md:col-span-2">
                  {sessions?.failed && (
                    <div className="mb-[var(--s2)]">
                      <p className="alert-msg" role="alert">
                        {sessions.items
                          ? 'Could not read this athlete\'s sessions again; the list below may be out of date.'
                          : 'Could not read this athlete\'s sessions.'}
                      </p>
                      <button type="button" className="btn btn--ghost min-h-[var(--tap)]" onClick={() => reloadSessions()}>
                        Try again
                      </button>
                    </div>
                  )}
                  {!sessions?.items ? (
                    sessions?.failed ? null : <span className="working">Reading sessions…</span>
                  ) : (
                    <>
                      <label className="t-label" htmlFor="attempt-session">Which session</label>
                      <select id="attempt-session" className="select" value={sessionId} disabled={busy}
                        onChange={(e) => setSessionId(e.target.value)}>
                        <option value="">Choose a session</option>
                        {sessionOptions.map((x) => (
                          <option key={x.session_id} value={x.session_id}>
                            {formatGymDayShort(x.date) ?? x.date}{x.session_type ? ` · ${String(x.session_type).replaceAll('_', ' ')}` : ''}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                </div>
              )}
              {form.context_type === 'open_floor' && athleteId && noSessionsFor === athleteId && (
                <p className="t-body md:col-span-2" role="status">
                  This athlete has no sessions you can read, so this is saved as open floor.
                </p>
              )}
              <div className={pad ? `field ${s.number}` : 'field'}>
                <label className="t-label" htmlFor="attempt-target">Target (optional — no target means a measurement)</label>
                <input id="attempt-target" className="input" inputMode="decimal" value={form.target_value}
                  onChange={(e) => setForm((f) => ({ ...f, target_value: e.target.value }))} />
              </div>
              <div className={pad ? `field ${s.number}` : 'field'}>
                <label className="t-label" htmlFor="attempt-achieved">Achieved</label>
                <input id="attempt-achieved" className="input" inputMode="decimal" value={form.achieved_value}
                  onChange={(e) => setForm((f) => ({ ...f, achieved_value: e.target.value }))} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="attempt-note">Note (what broke, what held)</label>
                <input id="attempt-note" className="input" value={form.note}
                  onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
              </div>
            </div>
            {/* FAIL-1: offered to the staff roles that may mark; the route
                refuses anyone else. Off by default, so an attempt is recorded
                exactly as before unless this is chosen. */}
            {canMarkPartial && (
              <div className={pad ? s.partly : 'mt-[var(--s4)] space-y-[var(--s3)]'}>
                <button type="button" className={partly ? 'btn' : 'btn btn--ghost'} aria-pressed={partly}
                  disabled={busy} onClick={() => setPartly((value) => !value)}>
                  Partly done
                </button>
                {partly && (
                  <div className="grid gap-[var(--s3)] md:grid-cols-2">
                    <div className="field">
                      <label className="t-label" htmlFor="attempt-held">What held</label>
                      <input id="attempt-held" className="input" value={held} maxLength={MAX_PARTIAL_TEXT_LENGTH}
                        onChange={(e) => setHeld(e.target.value)} />
                    </div>
                    <div className="field">
                      <label className="t-label" htmlFor="attempt-did-not-hold">What did not hold</label>
                      <input id="attempt-did-not-hold" className="input" value={didNotHold} maxLength={MAX_PARTIAL_TEXT_LENGTH}
                        onChange={(e) => setDidNotHold(e.target.value)} />
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className={pad ? s.record : 'mt-[var(--s4)]'}>
              <button type="button" className="btn" disabled={busy} onClick={() => void handleRecord()}>
                {busy ? 'Recording…' : 'Record attempt'}
              </button>
              {/* What went wrong with a press of save stands right under the button. */}
              {pad && !listFailed && failure}
            </div>
          </section>

          <Pages on={pad} clean={!athleteId}>
            {athleteId && (
              listLoading ? (
                <div data-paper={pad ? '' : undefined} className={pad ? s.blank : 'flex justify-center py-[var(--s6)]'}>
                  <span className="working">Loading attempts...</span>
                </div>
              ) : attempts.length === 0 && !errorMessage ? (
                <div data-paper={pad ? '' : undefined} className={pad ? s.blank : 'mat-leather rounded-[var(--r-lg)]'}>
                  <div className="empty">
                    <div className="empty-title">No attempts on record</div>
                    <p className="empty-msg mx-auto">Every attempt lands here — the misses matter most.</p>
                  </div>
                </div>
              ) : (
                <ul ref={listRef} data-paper={pad ? '' : undefined} className={pad ? s.tally : 'space-y-[var(--s2)]'}>
                  {attempts.map((attempt) => (
                    <AttemptCard
                      key={attempt.attempt_id}
                      pad={pad}
                      attempt={attempt}
                      contextLabel={contextLabelFor(attempt)}
                      canReview={canReview}
                      onReviewed={() => reloadAttempts(athleteId)}
                    />
                  ))}
                </ul>
              )
            )}
            {athleteId && !listLoading && !errorMessage && hasMore && (
              <div className={pad ? s.older : 'mt-[var(--s3)]'}>
                {olderError && <p className="alert-msg" role="alert">{olderError}</p>}
                <button type="button" className="btn btn--ghost min-h-[var(--tap)]" aria-disabled={olderLoading} onClick={() => void showOlder()}>
                  {olderLoading ? 'Loading…' : olderError ? 'Try again' : 'Show older'}
                </button>
              </div>
            )}
            {athleteId && !listLoading && !errorMessage && attempts.length > 0 && <CoachAttemptRecovery attempts={attempts} />}
            {athleteId && !listLoading && !errorMessage && attempts.length > 0 && <CoachMissToMake key={athleteId} athleteId={athleteId} attempts={attempts} />}
            {athleteId && !listLoading && !errorMessage && attempts.length > 0 && <CoachBeyondBest athleteId={athleteId} attempts={attempts} />}
          </Pages>

          <div className={pad ? s.back : 'mt-[var(--s5)]'}>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
