'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';
import { reviewDecisionWords } from '@/src/shared/reviewDecisionWords';

/*
 * The coach's reviews of the signed-in athlete's own sessions, read only
 * (lane COACHREVIEWS-1, OD-2026-10-06-025 ruling 3). One read of the existing
 * GET /api/pilot/coach-reviews/list per session id the caller gives; the route
 * decides who may read and sends an athlete coach_name, never a coach id.
 * coach-reviews/get is staff only and is never asked. A failed read says so
 * and is never shown as "no reviews"; a session with no review draws nothing.
 */

type Review = { reviewId: string; coachName: string; decision: string; notes: string; createdAt: string };
type Read = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; reviews: Review[] };

function parseReviews(payload: unknown, sessionId: string): Review[] | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const items = (payload as { items?: unknown }).items;
  if (!Array.isArray(items)) return null;
  const reviews: Review[] = [];
  for (const item of items) {
    if (typeof item !== 'object' || item === null) return null;
    const row = item as Record<string, unknown>;
    if (row.session_id !== sessionId || typeof row.review_id !== 'string') return null;
    reviews.push({
      reviewId: row.review_id,
      coachName: typeof row.coach_name === 'string' && row.coach_name ? row.coach_name : 'Your coach',
      decision: typeof row.decision === 'string' ? row.decision : '',
      notes: typeof row.notes === 'string' ? row.notes : '',
      createdAt: typeof row.created_at === 'string' ? row.created_at : '',
    });
  }
  return reviews;
}

async function readSession(sessionId: string, signal: AbortSignal): Promise<Read> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/coach-reviews/list?session_id=${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      credentials: 'include',
      signal,
    });
    if (!response.ok) return { state: 'failed' };
    const reviews = parseReviews(await response.json(), sessionId);
    return reviews === null ? { state: 'failed' } : { state: 'loaded', reviews };
  } catch {
    return { state: 'failed' };
  }
}

/*
 * The "New" mark (COACHREVIEWS-1 PR b, option 1, Overwatch GO on #2589): the
 * newest review created_at this browser has already drawn for this athlete,
 * kept in browser storage (a timestamp, no review text). PER DEVICE: a review
 * first seen on one browser shows New again on another, and cleared storage
 * resets it. First time on a browser nothing is marked; the point is set (0
 * when there was nothing to draw, so the first review to arrive is New).
 * Storage that throws means no mark, never an error. A later edit keeps its
 * created_at and is not marked again.
 */
const seenKey = (athleteId: string) => `ppbf:coach-reviews-seen:${athleteId}`;

function readSeenPoint(athleteId: string): number | null {
  try {
    const raw = window.localStorage.getItem(seenKey(athleteId));
    const point = raw === null || raw === '' ? NaN : Number(raw);
    return Number.isFinite(point) ? point : null;
  } catch {
    return null;
  }
}

function writeSeenPoint(athleteId: string, point: number): void {
  try {
    window.localStorage.setItem(seenKey(athleteId), String(point));
  } catch {
    // No storage: no mark.
  }
}

const createdMs = (review: Review) => Date.parse(review.createdAt);

export function AthleteCoachReviews({ athleteId, sessions }: { athleteId: string; sessions: ReadonlyArray<{ sessionId: string; label?: string }> }) {
  // Read once per athlete, before anything is written, so this view keeps its New marks.
  const seenPoint = useMemo(() => (typeof window === 'undefined' ? null : readSeenPoint(athleteId)), [athleteId]);
  const ids = [athleteId, ...sessions.map((session) => session.sessionId)].join('\u0000');
  const [held, setHeld] = useState<{ ids: string; reads: Record<string, Read> }>({ ids: '', reads: {} });
  useEffect(() => {
    const controller = new AbortController();
    for (const id of ids.split('\u0000').slice(1)) {
      void readSession(id, controller.signal).then((read) => {
        if (controller.signal.aborted) return;
        setHeld((prev) => ({ ids, reads: { ...(prev.ids === ids ? prev.reads : {}), [id]: read } }));
      });
    }
    return () => controller.abort();
  }, [ids]);

  const reads = held.ids === ids ? held.reads : {};
  // The point moves only when every read loaded: a failed session's review must still be New when it loads later.
  const sessionIds = ids.split('\u0000').slice(1);
  const settled = sessionIds.length > 0 && sessionIds.every((id) => reads[id]?.state === 'loaded');
  const drawnMax = (() => {
    let max = 0;
    for (const session of sessions) {
      const read = reads[session.sessionId];
      if (read?.state !== 'loaded') continue;
      for (const review of read.reviews) if (createdMs(review) > max) max = createdMs(review);
    }
    return max;
  })();
  useEffect(() => {
    if (!settled) return;
    if (seenPoint === null || drawnMax > seenPoint) writeSeenPoint(athleteId, drawnMax);
  }, [settled, seenPoint, drawnMax, athleteId]);
  const rows: ReactNode[] = [];
  for (const session of sessions) {
    const read = reads[session.sessionId];
    if (!read || read.state === 'loading') continue;
    const label = session.label;
    if (read.state === 'failed') {
      rows.push(
        <li key={session.sessionId}>
          <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Coach reviews{label ? ` for ${label}` : ''} could not be loaded.</p>
        </li>,
      );
      continue;
    }
    for (const review of read.reviews) {
      rows.push(
        <li key={`${session.sessionId}:${review.reviewId}`} className="space-y-[var(--s1)]">
          <p className="t-body">
            {seenPoint !== null && createdMs(review) > seenPoint ? <strong className="t-label">New · </strong> : null}
            {review.coachName} · {formatGymDay(review.createdAt) ?? review.createdAt}
            {label ? ` · session of ${label}` : ''}
          </p>
          <p className="t-body text-[color:var(--bone-100)]">{reviewDecisionWords(review.decision) ?? (review.decision || 'No decision recorded')}</p>
          {review.notes ? <p className="t-body text-[color:var(--bone-300)]">{review.notes}</p> : null}
        </li>,
      );
    }
  }
  if (rows.length === 0) return null;
  return (
    <section className="space-y-[var(--s2)]" aria-label="Coach reviews of your sessions">
      <p className="t-label">Coach Reviews</p>
      <ul className="space-y-[var(--s3)]">{rows}</ul>
    </section>
  );
}
