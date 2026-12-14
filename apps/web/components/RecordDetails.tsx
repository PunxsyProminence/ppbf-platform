'use client';

import { useEffect, useState, type ReactNode } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateTime, formatGymDay } from '@/src/lib/gymTime';
import { ENJOYMENT_LEVELS } from '@/src/shared/enjoyment';
import { reviewDecisionWords } from '@/src/shared/reviewDecisionWords';
import { SESSION_TYPES } from '@/src/shared/sessionTypes';

/*
 * ONE RECORD, OPENED BY ITS ID (lane REC, REC-1; plan #2394, Overwatch GO Q1 A).
 *
 * A session (POST /api/pilot/sessions/get), a goal (goals/get) and a coach
 * review (coach-reviews/get), each read by the id a list already gave the
 * screen. The server decides who may read what: sessions/get gives the athlete
 * named fields and staff the row (familyRecordView.ts toFamilySession);
 * goals/get gives the coach the row and the gym admin named fields
 * (goalProjection.ts, F-100); coach-reviews/get admits staff only. Nothing
 * here widens that: each detail draws a NAMED list of fields, and a field the
 * server did not send is not drawn, so "Why it matters" appears only where
 * the coach was sent it (OD-2026-10-12-011).
 *
 * Never drawn, though staff are sent them: account ids (coach_id) and the
 * organization. A session's session_type and enjoyment are drawn on the
 * athlete's own screen only, and only when the server sent the key, which it
 * does for an adult reading their own session by the stored date of birth
 * (familyRecordView.ts toAdultOwnSession; lane ADULTVIEW-1, D18, an AI
 * decision under Jason's 2026-12-11 words). The staff view draws neither.
 *
 * A read that failed says so; a record not found says so; neither is ever an
 * empty record. An answer about another id, or another athlete, than the one
 * asked for is not shown; the one answer without an athlete_id it accepts is
 * the gym admin's named goal fields, which never carry the athlete's words.
 * A read is keyed on what it asks for and whose record it is: an answer that
 * lands after the detail closed, or after it was asked about another record,
 * is dropped.
 */

export type RecordReader = 'staff' | 'athlete';

type Read<T> =
  | { state: 'loading' }
  | { state: 'loaded'; value: T }
  | { state: 'missing' }
  | { state: 'refused' }
  | { state: 'unavailable' };

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const humanize = (value: string) => value.replace(/_/g, ' ');
const day = (value: unknown) => (typeof value === 'string' && value ? formatGymDay(value) ?? value : '');

/**
 * One read. `pick` returns the record, 'missing' for the server's
 * {found:false}, or null for an answer this screen will not show (malformed,
 * or about another id or athlete), which reads as a failed load. `athleteId`
 * is part of the key, so the same id asked about another athlete is read
 * again, and nothing from the earlier read is shown meanwhile.
 */
function useRecordRead<T>(
  url: string,
  init: { method: 'GET' } | { method: 'POST'; body: Loose },
  athleteId: string,
  pick: (payload: unknown) => T | 'missing' | null,
): Read<T> {
  const bodyKey = init.method === 'POST' ? JSON.stringify(init.body) : '';
  const key = JSON.stringify([init.method, url, bodyKey, athleteId]);
  const [held, setHeld] = useState<{ key: string; read: Read<T> } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const settle = (read: Read<T>) => {
      if (!controller.signal.aborted) setHeld({ key, read });
    };
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}${url}`, {
          method: init.method,
          credentials: 'include',
          signal: controller.signal,
          ...(init.method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: bodyKey } : {}),
        });
        if (response.status === 403) return settle({ state: 'refused' });
        if (response.status === 404) return settle({ state: 'missing' });
        if (!response.ok) throw new Error('read');
        const payload: unknown = await response.json();
        const picked = pick(payload);
        if (picked === null) throw new Error('read');
        settle(picked === 'missing' ? { state: 'missing' } : { state: 'loaded', value: picked });
      } catch {
        settle({ state: 'unavailable' });
      }
    })();
    return () => controller.abort();
    // pick and init are rebuilt each render; `key` holds everything they read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return held !== null && held.key === key ? held.read : { state: 'loading' };
}

/**
 * found:false is "not found"; a record with another id or athlete is not
 * shown, and neither is one that does not say whose it is, except where
 * `familyGoal` allows goals/get's named fields for the gym admin (F-100),
 * which carry no athlete_id and never the athlete's own words or reason.
 */
function pickRecord(key: string, idField: string, id: string, athleteId: string, familyGoal = false) {
  return (payload: unknown): Loose | 'missing' | null => {
    if (!isObject(payload)) return null;
    if (payload.found === false) return 'missing';
    const record = payload[key];
    if (!isObject(record) || record[idField] !== id) return null;
    if (record.athlete_id === athleteId) return record;
    const namedGoalFields = familyGoal && !('athlete_id' in record) && !('own_words' in record) && !('why_it_matters' in record);
    return namedGoalFields ? record : null;
  };
}

function ReadState({ read, noun, children }: { read: Read<Loose>; noun: string; children: (record: Loose) => ReactNode }) {
  if (read.state === 'loading') return <p className="t-body">Loading…</p>;
  if (read.state === 'missing') return <p className="t-body text-[color:var(--bone-300)]">This {noun} was not found.</p>;
  if (read.state === 'refused') {
    return <p role="alert" className="t-body text-[color:var(--restricted-ink)]">You do not have access to this {noun}.</p>;
  }
  if (read.state === 'unavailable') {
    return <p role="alert" className="t-body text-[color:var(--restricted-ink)]">This {noun} could not be loaded. Try again.</p>;
  }
  return <>{children(read.value)}</>;
}

function Fields({ rows }: { rows: Array<[string, ReactNode] | null> }) {
  return (
    <dl className="grid gap-[var(--s2)]">
      {rows.filter((row): row is [string, ReactNode] => row !== null).map(([term, value]) => (
        <div key={term}>
          <dt className="t-label">{term}</dt>
          <dd className="t-body mt-[var(--s1)]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function effort(session: Loose, reader: RecordReader): string {
  const rpe = session.rpe;
  // Only the athlete's own rating after the session is effort. Any other
  // method (UNKNOWN) is a row from before the method was kept, whose number is
  // the readiness reading taken at check-in (contracts.ts PilotSession.rpe),
  // where high means ready, not hard: it is not shown as effort.
  if (session.rpe_method !== 'athlete_post_session_self_report' || rpe === null || rpe === undefined) return 'Not recorded';
  return `RPE ${String(rpe)}, ${reader === 'athlete' ? 'your' : 'the athlete’s'} own rating after the session`;
}

/** The picker's words for a review decision; an unknown code as written. */
function decisionWords(value: unknown): string {
  const code = text(value);
  return reviewDecisionWords(code) ?? (humanize(code) || 'No decision recorded');
}

function howItClosed(session: Loose, reader: RecordReader): string {
  const method = session.close_method;
  if (method === 'athlete_check_out') return reader === 'athlete' ? 'You checked out' : 'The athlete checked out';
  if (method === 'staff_check_out') return reader === 'athlete' ? 'Staff checked you out' : 'Staff checked them out';
  if (method === 'auto_inactivity') return 'Closed by the app after no activity';
  if (typeof method === 'string' && method) return humanize(method);
  return session.completed_flag === true ? 'Not recorded' : 'Still open';
}

/**
 * One of the athlete's own check-out answers, as stored. Null is "Not
 * recorded"; a value this screen has no words for is shown as written,
 * never as "Not recorded", because something was recorded.
 */
function ownAnswer(value: unknown, labels: ReadonlyArray<{ value: unknown; label: string }>): string {
  if (value === null || value === undefined) return 'Not recorded';
  return labels.find((entry) => entry.value === value)?.label ?? humanize(String(value));
}

const SESSION_TYPE_WORDS = SESSION_TYPES.map((type) => ({ value: type.key as unknown, label: type.label }));
const ENJOYMENT_WORDS = ENJOYMENT_LEVELS.map((level) => ({ value: level.value as unknown, label: level.label }));

function checkedOut(session: Loose): string {
  const at = session.checked_out_at;
  if (typeof at === 'string' && at) return formatGymDateTime(at) ?? at;
  return session.completed_flag === true ? 'Time not recorded' : 'Not checked out yet';
}

/**
 * "Minutes trained". The adult's own typed minutes win. Otherwise, for a
 * session the app closed (O7 = B1), the ruled length: check-in to last
 * activity, computed here at read, never stored, never negative. Anything
 * else with no minutes is still "Not recorded".
 */
function minutesTrained(session: Loose): string {
  const typed = session.duration_minutes;
  if (typeof typed === 'number') return `${typed} minutes`;
  if (session.close_method === 'auto_inactivity') {
    const start = Date.parse(String(session.created_at ?? ''));
    const end = Date.parse(String(session.last_activity_at ?? ''));
    if (Number.isFinite(start) && Number.isFinite(end)) {
      const minutes = Math.max(0, Math.round((end - start) / 60000));
      return `${minutes} minutes, check-in to last activity (the app closed the session)`;
    }
  }
  return 'Not recorded';
}

export function SessionDetail({ sessionId, athleteId, reader }: { sessionId: string; athleteId: string; reader: RecordReader }) {
  const read = useRecordRead('/api/pilot/sessions/get', { method: 'POST', body: { session_id: sessionId } }, athleteId,
    pickRecord('session', 'session_id', sessionId, athleteId));
  return (
    <div className="space-y-[var(--s3)]">
      <ReadState read={read} noun="session">
        {(session) => {
          return (
            <Fields rows={[
              ['Effort', effort(session, reader)],
              ['Minutes trained', minutesTrained(session)],
              ['Checked out', checkedOut(session)],
              ['How it closed', howItClosed(session, reader)],
              reader === 'athlete' && session.session_type !== undefined ? ['Session type', ownAnswer(session.session_type, SESSION_TYPE_WORDS)] : null,
              reader === 'athlete' && session.enjoyment !== undefined ? ['Enjoyment', ownAnswer(session.enjoyment, ENJOYMENT_WORDS)] : null,
            ]} />
          );
        }}
      </ReadState>
      {/* Staff only: coach-reviews/get refuses an athlete (route.ts:12), so the athlete's screen never asks. */}
      {reader === 'staff' && read.state === 'loaded' ? <SessionCoachReviews key={sessionId} sessionId={sessionId} athleteId={athleteId} /> : null}
    </div>
  );
}

function SessionCoachReviews({ sessionId, athleteId }: { sessionId: string; athleteId: string }) {
  const [openReview, setOpenReview] = useState<string | null>(null);
  const read = useRecordRead(`/api/pilot/coach-reviews/list?session_id=${encodeURIComponent(sessionId)}`, { method: 'GET' }, athleteId,
    (payload) => {
      if (!isObject(payload) || !Array.isArray(payload.items)) return null;
      const items: unknown[] = payload.items;
      // A malformed item is a failed read, never dropped into "no reviews";
      // reviews of another session are not this session's.
      return items.every((item) => isObject(item) && item.session_id === sessionId && typeof item.review_id === 'string')
        ? { items: items as Loose[] }
        : null;
    });
  let body: ReactNode;
  if (read.state === 'loading') body = <p className="t-body">Loading coach reviews…</p>;
  else if (read.state === 'refused' || read.state === 'missing') {
    body = <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Coach reviews could not be shown for this session.</p>;
  } else if (read.state === 'unavailable') {
    body = <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Coach reviews could not be loaded. Try again.</p>;
  } else if (read.value.items.length === 0) {
    body = <p className="t-body text-[color:var(--bone-300)]">No coach reviews of this session.</p>;
  } else {
    body = (
      <ul className="space-y-[var(--s2)]">
        {read.value.items.map((item) => {
          const reviewId = String(item.review_id);
          const open = openReview === reviewId;
          const regionId = `review-detail-${reviewId}`;
          return (
            <li key={reviewId} className="space-y-[var(--s2)]">
              <div className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
                <span className="t-body">{decisionWords(item.decision)} · {day(item.created_at)}</span>
                <button type="button" className="btn btn--ghost btn--tap" aria-expanded={open} aria-controls={regionId}
                  onClick={() => setOpenReview(open ? null : reviewId)}>
                  {open ? 'Close review' : 'Open review'}
                  <span className="sr-only">{` of ${day(item.created_at)}`}</span>
                </button>
              </div>
              {open ? <div id={regionId}><CoachReviewDetail reviewId={reviewId} sessionId={sessionId} athleteId={athleteId} /></div> : null}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <section className="space-y-[var(--s2)]" aria-label="Coach reviews of this session">
      <h3 className="t-label">Coach reviews</h3>
      {body}
    </section>
  );
}

function CoachReviewDetail({ reviewId, sessionId, athleteId }: { reviewId: string; sessionId: string; athleteId: string }) {
  const read = useRecordRead('/api/pilot/coach-reviews/get', { method: 'POST', body: { review_id: reviewId } }, athleteId,
    (payload) => {
      if (!isObject(payload)) return null;
      if (payload.found === false) return 'missing';
      // The route returns the review and, beside it, the athlete it is about
      // (a review row has no athlete_id of its own); it must be this session's.
      const review = payload.review;
      if (payload.athlete_id !== athleteId || !isObject(review) || review.review_id !== reviewId || review.session_id !== sessionId) return null;
      return review;
    });
  return (
    <ReadState read={read} noun="review">
      {(review) => (
        // No "Approved" row: the Coach Workspace writes approved_flag as
        // decision === 'approved' (CoachWorkspace.tsx), so Decision says it,
        // and "Approved: No" would read an undecided review as a refusal.
        <Fields rows={[
          ['Decision', decisionWords(review.decision)],
          ['Notes', text(review.notes) || 'No notes.'],
          ['Written', day(review.created_at)],
          review.updated_at ? ['Last changed', day(review.updated_at)] : null,
        ]} />
      )}
    </ReadState>
  );
}

export function GoalDetail({ goalId, athleteId }: { goalId: string; athleteId: string }) {
  const read = useRecordRead('/api/pilot/goals/get', { method: 'POST', body: { goal_id: goalId } }, athleteId,
    pickRecord('goal', 'goal_id', goalId, athleteId, true));
  return (
    <ReadState read={read} noun="goal">
      {(goal) => {
        const has = (field: string) => field in goal;
        const progress = goal.progress_percent;
        return (
          <Fields rows={[
            goal.goal_kind === 'own_words' ? ['Kind', 'In their own words'] : goal.goal_kind === 'smart' ? ['Kind', 'SMART goal'] : null,
            has('category') ? ['Category', text(goal.category) || 'No category'] : null,
            has('status') ? ['Status', humanize(text(goal.status))] : null,
            // null is "nobody has reported", never 0% (contracts.ts PilotGoal).
            has('progress_percent') ? ['Progress', typeof progress === 'number' ? `${progress}%` : 'Not reported yet'] : null,
            ['Target date', day(goal.target_date) || 'No target date'],
            text(goal.metric) ? ['Measure', text(goal.metric)] : null,
            // Only an own-words goal is marked reached (achievements.ts); a SMART
            // row carries reached_at null, which is not "Not yet" on a finished goal.
            has('reached_at') && (goal.goal_kind !== 'smart' || text(goal.reached_at))
              ? ['Reached', day(goal.reached_at) || 'Not yet'] : null,
            // The coach is sent these; the gym admin is not (F-100). Drawn only when sent.
            text(goal.own_words) ? ['In their own words', text(goal.own_words)] : null,
            text(goal.why_it_matters) ? ['Why it matters', text(goal.why_it_matters)] : null,
            ['Set', day(goal.created_at)],
            goal.updated_at ? ['Last changed', day(goal.updated_at)] : null,
          ]} />
        );
      }}
    </ReadState>
  );
}
