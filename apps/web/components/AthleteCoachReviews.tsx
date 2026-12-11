'use client';

import { useEffect, useState } from 'react';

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

function SessionReviews({ sessionId, label }: { sessionId: string; label?: string }) {
  const [held, setHeld] = useState<{ id: string; read: Read } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const settle = (read: Read) => {
      if (!controller.signal.aborted) setHeld({ id: sessionId, read });
    };
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach-reviews/list?session_id=${encodeURIComponent(sessionId)}`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) return settle({ state: 'failed' });
        const reviews = parseReviews(await response.json(), sessionId);
        settle(reviews === null ? { state: 'failed' } : { state: 'loaded', reviews });
      } catch {
        settle({ state: 'failed' });
      }
    })();
    return () => controller.abort();
  }, [sessionId]);

  const read: Read = held !== null && held.id === sessionId ? held.read : { state: 'loading' };
  if (read.state === 'loading') return null;
  if (read.state === 'failed') {
    return <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Coach reviews{label ? ` for ${label}` : ''} could not be loaded.</p>;
  }
  if (read.reviews.length === 0) return null;
  return (
    <>
      {read.reviews.map((review) => (
        <li key={review.reviewId} className="space-y-[var(--s1)]">
          <p className="t-body">
            {review.coachName} · {formatGymDay(review.createdAt) ?? review.createdAt}
            {label ? ` · session of ${label}` : ''}
          </p>
          <p className="t-body text-[color:var(--bone-100)]">{reviewDecisionWords(review.decision) ?? (review.decision || 'No decision recorded')}</p>
          {review.notes ? <p className="t-body text-[color:var(--bone-300)]">{review.notes}</p> : null}
        </li>
      ))}
    </>
  );
}

export function AthleteCoachReviews({ sessions }: { sessions: ReadonlyArray<{ sessionId: string; label?: string }> }) {
  if (sessions.length === 0) return null;
  return (
    <section className="space-y-[var(--s2)]" aria-label="Coach reviews of your sessions">
      <p className="t-label">Coach Reviews</p>
      <ul className="space-y-[var(--s3)]">
        {sessions.map((session) => (
          <SessionReviews key={session.sessionId} sessionId={session.sessionId} label={session.label} />
        ))}
      </ul>
    </section>
  );
}
