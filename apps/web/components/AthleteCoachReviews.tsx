'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';
import { reviewDecisionWords } from '@/src/shared/reviewDecisionWords';

import { useRereadOnReturn } from './useRereadOnReturn';

/*
 * The coach's reviews of the signed-in athlete's own sessions, read only
 * (lane COACHREVIEWS-1, OD-2026-10-06-025 ruling 3). One read of the existing
 * GET /api/pilot/coach-reviews/list per session id the caller gives; the route
 * decides who may read and sends an athlete coach_name, never a coach id.
 * coach-reviews/get is staff only and is never asked. A failed read says so
 * and is never shown as "no reviews"; a session with no review draws nothing.
 */

type Review = { reviewId: string; coachName: string; decision: string; notes: string; createdAt: string };
type Read = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; reviews: Review[]; refreshFailed?: boolean };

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

const PAGE = 5;

/*
 * COACHREVIEWS-2: the caller gives every completed session, newest first. The
 * 5 newest are read first; "Show older reviews" reads the next 5 each press
 * (one list read per session, the route unchanged). Reads run again on return
 * to the tab (useRereadOnReturn); reads already held stay drawn meanwhile.
 */
export function AthleteCoachReviews({ athleteId, sessions }: { athleteId: string; sessions: ReadonlyArray<{ sessionId: string; label?: string }> }) {
  // Read once per athlete, before anything is written, so this view keeps its New marks.
  const storedPoint = useMemo(() => (typeof window === 'undefined' ? null : readSeenPoint(athleteId)), [athleteId]);
  const [shown, setShown] = useState<{ athleteId: string; count: number }>({ athleteId, count: PAGE });
  const count = shown.athleteId === athleteId ? shown.count : PAGE;
  const visible = sessions.slice(0, count);
  const hasOlder = sessions.length > count;
  const visibleKey = useMemo(() => sessions.slice(0, count).map((session) => session.sessionId).join('\u0000'), [sessions, count]);
  // baseline: a browser with no point yet takes its first fully loaded read as this view's baseline, so a later arrival is New.
  const [held, setHeld] = useState<{ athleteId: string; reads: Record<string, Read>; baseline: number | null }>({ athleteId: '', reads: {}, baseline: null });
  const read = useCallback(async (signal: AbortSignal) => {
    const ids = visibleKey ? visibleKey.split('\u0000') : [];
    await Promise.all(ids.map(async (id) => {
      const result = await readSession(id, signal);
      if (signal.aborted) return;
      setHeld((prev) => {
        const same = prev.athleteId === athleteId;
        const before = same ? prev.reads : {};
        // A failed re-read never erases a review already drawn: it stays, with the failed line beside it.
        const earlier = before[id];
        const next: Read = result.state === 'failed' && earlier?.state === 'loaded' ? { ...earlier, refreshFailed: true } : result;
        const reads = { ...before, [id]: next };
        let baseline = same ? prev.baseline : null;
        if (baseline === null && storedPoint === null && ids.every((one) => {
          const r = reads[one];
          return r?.state === 'loaded' && !r.refreshFailed;
        })) {
          baseline = 0;
          for (const one of ids) {
            const r = reads[one];
            if (r?.state === 'loaded') for (const review of r.reviews) if (createdMs(review) > baseline) baseline = createdMs(review);
          }
        }
        return { athleteId, reads, baseline };
      });
    }));
  }, [athleteId, visibleKey, storedPoint]);
  useRereadOnReturn(read);

  const reads = held.athleteId === athleteId ? held.reads : {};
  const seenPoint = storedPoint ?? (held.athleteId === athleteId ? held.baseline : null);
  // The point moves only when every visible read loaded: a failed session's review must still be New when it loads later.
  const settled = visible.length > 0 && visible.every((session) => { const r = reads[session.sessionId]; return r?.state === 'loaded' && !r.refreshFailed; });
  const drawnMax = (() => {
    let max = 0;
    for (const session of visible) {
      const r = reads[session.sessionId];
      if (r?.state !== 'loaded') continue;
      for (const review of r.reviews) if (createdMs(review) > max) max = createdMs(review);
    }
    return max;
  })();
  useEffect(() => {
    if (!settled) return;
    const stored = readSeenPoint(athleteId);
    if (stored === null || drawnMax > stored) writeSeenPoint(athleteId, drawnMax);
  }, [settled, drawnMax, athleteId]);
  // The last press found nothing: its 5 sessions are all read and none has a review.
  const lastBatch = count > PAGE ? sessions.slice(count - PAGE, count) : [];
  const lastBatchEmpty = lastBatch.length > 0 && lastBatch.every((session) => {
    const r = reads[session.sessionId];
    return r?.state === 'loaded' && r.reviews.length === 0;
  });
  const rows: ReactNode[] = [];
  for (const session of visible) {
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
    if (read.refreshFailed) {
      rows.push(
        <li key={`${session.sessionId}:refresh-failed`}>
          <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Coach reviews{label ? ` for ${label}` : ''} could not be refreshed.</p>
        </li>,
      );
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
  if (rows.length === 0 && !hasOlder && !lastBatchEmpty) return null;
  return (
    <section className="space-y-[var(--s2)]" aria-label="Coach reviews of your sessions">
      <p className="t-label">Coach Reviews</p>
      <ul className="space-y-[var(--s3)]">{rows}</ul>
      {lastBatchEmpty ? <p className="t-body text-[color:var(--bone-300)]">No reviews in the next older sessions.</p> : null}
      {hasOlder ? (
        <button type="button" className="t-label" onClick={() => setShown({ athleteId, count: count + PAGE })}>
          Show older reviews
        </button>
      ) : null}
    </section>
  );
}
