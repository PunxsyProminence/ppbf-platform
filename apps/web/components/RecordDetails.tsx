'use client';

import { useEffect, useState, type ReactNode } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateTime, formatGymDay } from '@/src/lib/gymTime';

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
 * Never drawn, though staff are sent them: account ids (coach_id), the
 * organization, and a session's session_type and enjoyment, which wait until
 * the code that writes them decides who reads them back
 * (familyRecordView.ts SESSION_WITHHELD_FROM_FAMILY_FIELDS).
 *
 * A read that failed says so; a record not found says so; neither is ever an
 * empty record. An answer about another id, or another athlete, than the one
 * asked for is not shown. Each detail is mounted per id by its screen, and an
 * answer that lands after it is closed is dropped.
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
 * or about another id or athlete), which reads as a failed load.
 */
function useRecordRead<T>(
  url: string,
  init: { method: 'GET' } | { method: 'POST'; body: Loose },
  pick: (payload: unknown) => T | 'missing' | null,
): Read<T> {
  const [read, setRead] = useState<Read<T>>({ state: 'loading' });
  const bodyKey = init.method === 'POST' ? JSON.stringify(init.body) : '';
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}${url}`, {
          method: init.method,
          credentials: 'include',
          signal: controller.signal,
          ...(init.method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: bodyKey } : {}),
        });
        if (controller.signal.aborted) return;
        if (response.status === 403) return setRead({ state: 'refused' });
        if (response.status === 404) return setRead({ state: 'missing' });
        if (!response.ok) throw new Error('read');
        const payload: unknown = await response.json();
        if (controller.signal.aborted) return;
        const picked = pick(payload);
        if (picked === null) throw new Error('read');
        setRead(picked === 'missing' ? { state: 'missing' } : { state: 'loaded', value: picked });
      } catch {
        if (!controller.signal.aborted) setRead({ state: 'unavailable' });
      }
    })();
    return () => controller.abort();
    // pick and init are rebuilt each render; the read is keyed on what is asked for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, init.method, bodyKey]);
  return read;
}

/** found:false is "not found"; a record with another id or athlete is not shown. */
function pickRecord(key: string, idField: string, id: string, athleteId: string) {
  return (payload: unknown): Loose | 'missing' | null => {
    if (!isObject(payload)) return null;
    if (payload.found === false) return 'missing';
    const record = payload[key];
    if (!isObject(record) || record[idField] !== id) return null;
    // goals/get's family shape carries no athlete_id; every other answer does.
    if ('athlete_id' in record && record.athlete_id !== athleteId) return null;
    return record;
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
  if (rpe === null || rpe === undefined) return 'Not recorded';
  if (session.rpe_method === 'athlete_post_session_self_report') {
    return `RPE ${String(rpe)}, ${reader === 'athlete' ? 'your' : 'the athlete’s'} own rating after the session`;
  }
  // An UNKNOWN method is a row from before the method was kept, when check-in
  // stored a readiness reading in this column (contracts.ts PilotSession.rpe).
  return `RPE ${String(rpe)}. How it was rated was not recorded.`;
}

function howItClosed(session: Loose, reader: RecordReader): string {
  const method = session.close_method;
  if (method === 'athlete_check_out') return reader === 'athlete' ? 'You checked out' : 'The athlete checked out';
  if (method === 'staff_check_out') return reader === 'athlete' ? 'Staff checked you out' : 'Staff checked them out';
  if (method === 'auto_inactivity') return 'Closed by the app after no activity';
  if (typeof method === 'string' && method) return humanize(method);
  return session.completed_flag === true ? 'Not recorded' : 'Still open';
}

function checkedOut(session: Loose): string {
  const at = session.checked_out_at;
  if (typeof at === 'string' && at) return formatGymDateTime(at) ?? at;
  return session.completed_flag === true ? 'Time not recorded' : 'Not checked out yet';
}

export function SessionDetail({ sessionId, athleteId, reader }: { sessionId: string; athleteId: string; reader: RecordReader }) {
  const read = useRecordRead('/api/pilot/sessions/get', { method: 'POST', body: { session_id: sessionId } },
    pickRecord('session', 'session_id', sessionId, athleteId));
  return (
    <div className="space-y-[var(--s3)]">
      <ReadState read={read} noun="session">
        {(session) => {
          const minutes = session.duration_minutes;
          return (
            <Fields rows={[
              ['Effort', effort(session, reader)],
              ['Minutes trained', typeof minutes === 'number' ? `${minutes} minutes` : 'Not recorded'],
              ['Checked out', checkedOut(session)],
              ['How it closed', howItClosed(session, reader)],
            ]} />
          );
        }}
      </ReadState>
      {/* Staff only: coach-reviews/get refuses an athlete (route.ts:12), so the athlete's screen never asks. */}
      {reader === 'staff' && read.state === 'loaded' ? <SessionCoachReviews sessionId={sessionId} athleteId={athleteId} /> : null}
    </div>
  );
}

function SessionCoachReviews({ sessionId, athleteId }: { sessionId: string; athleteId: string }) {
  const [openReview, setOpenReview] = useState<string | null>(null);
  const read = useRecordRead(`/api/pilot/coach-reviews/list?session_id=${encodeURIComponent(sessionId)}`, { method: 'GET' },
    (payload) => {
      if (!isObject(payload) || !Array.isArray(payload.items)) return null;
      const items = payload.items.filter(isObject);
      // Reviews of another session are not this session's.
      return items.every((item) => item.session_id === sessionId && typeof item.review_id === 'string') ? { items } : null;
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
                <span className="t-body">{humanize(text(item.decision)) || 'No decision recorded'} · {day(item.created_at)}</span>
                <button type="button" className="btn btn--ghost btn--tap" aria-expanded={open} aria-controls={regionId}
                  onClick={() => setOpenReview(open ? null : reviewId)}>
                  {open ? 'Close review' : 'Open review'}
                  <span className="sr-only">{` of ${day(item.created_at)}`}</span>
                </button>
              </div>
              {open ? <div id={regionId}><CoachReviewDetail reviewId={reviewId} athleteId={athleteId} /></div> : null}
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

function CoachReviewDetail({ reviewId, athleteId }: { reviewId: string; athleteId: string }) {
  const read = useRecordRead('/api/pilot/coach-reviews/get', { method: 'POST', body: { review_id: reviewId } },
    (payload) => {
      // The route returns the review and, beside it, the athlete it is about.
      if (isObject(payload) && payload.found !== false && payload.athlete_id !== athleteId) return null;
      return pickRecord('review', 'review_id', reviewId, athleteId)(payload);
    });
  return (
    <ReadState read={read} noun="review">
      {(review) => (
        <Fields rows={[
          ['Decision', humanize(text(review.decision)) || 'No decision recorded'],
          ['Notes', text(review.notes) || 'No notes.'],
          ['Approved', review.approved_flag === true ? 'Yes' : 'No'],
          ['Written', day(review.created_at)],
          review.updated_at ? ['Last changed', day(review.updated_at)] : null,
        ]} />
      )}
    </ReadState>
  );
}

export function GoalDetail({ goalId, athleteId }: { goalId: string; athleteId: string }) {
  const read = useRecordRead('/api/pilot/goals/get', { method: 'POST', body: { goal_id: goalId } },
    pickRecord('goal', 'goal_id', goalId, athleteId));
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
            has('reached_at') ? ['Reached', day(goal.reached_at) || 'Not yet'] : null,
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
