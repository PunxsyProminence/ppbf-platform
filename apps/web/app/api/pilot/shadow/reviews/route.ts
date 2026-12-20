import { NextRequest, NextResponse } from 'next/server';

import {
  hiddenNotFound,
  isUuid,
  jsonError,
  requirePrincipal,
  requireRole,
} from '@/src/server/pilot/http';
import {
  listHumanReviews,
  loadHumanReviewExchange,
  SHADOW_REVIEW_PAGE_SIZE,
  ShadowReviewCursorNotFound,
  type ShadowReviewList,
  type ShadowReviewStatus,
  updateHumanReview,
} from '@/src/server/pilot/shadowConversations';

// OD-2026-10-05-024 ruling 3: the chat human-review queue is gym business.
// platform_owner is not in this list -- it cannot access organization-private
// athlete records by default (access.ts assertActorCanAccessAthlete).
const SHADOW_REVIEW_QUEUE_ROLES = ['organization_admin', 'admin'] as const;

const REVIEW_STATUSES = new Set<ShadowReviewStatus>([
  'open',
  'in_review',
  'resolved',
  'dismissed',
]);

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SHADOW_REVIEW_QUEUE_ROLES]);

    // ?reviewId=<uuid>: the one exchange behind that ticket, and nothing else
    // from the chat (OD-2026-10-07-009 question card 2 item 4, "That one
    // exchange"). The read is recorded against the caller in
    // pilot.audit_events before the words are returned. The ticket is the
    // only handle: there is no message or conversation parameter, and a
    // ticket outside the caller's organization is a 404 that says nothing.
    const reviewId = request.nextUrl.searchParams.get('reviewId');
    if (reviewId !== null) {
      if (!isUuid(reviewId)) return hiddenNotFound();
      const exchange = await loadHumanReviewExchange({
        organizationId: principal.organizationId,
        reviewId,
        reader: { accountId: principal.accountId, role: principal.role },
      });
      if (!exchange) return hiddenNotFound();
      return NextResponse.json({ success: true, exchange });
    }

    const rawStatus = request.nextUrl.searchParams.get('status') ?? 'open';
    if (!REVIEW_STATUSES.has(rawStatus as ShadowReviewStatus)) {
      return NextResponse.json({ error: 'Unsupported review status' }, { status: 400 });
    }
    // ?list=overflow: rows that came in after the hourly review allowance was used up
    // (OD-2026-12-20-002). The default is the normal list, which is what the gym office's
    // count reads (GymOfficeQueues.tsx, ?status=open), so overflow rows are not in it.
    const rawList = request.nextUrl.searchParams.get('list') ?? 'review';
    if (rawList !== 'review' && rawList !== 'overflow') {
      return NextResponse.json({ error: 'Unsupported review list' }, { status: 400 });
    }
    // ?after=<review_id>: the page after that row. The id is only a position in this
    // organization's queue: an id that is not one of its rows is refused, not guessed at.
    const after = request.nextUrl.searchParams.get('after');
    if (after !== null && !isUuid(after)) {
      return NextResponse.json({ error: 'Unsupported review cursor' }, { status: 400 });
    }
    let reviews: Awaited<ReturnType<typeof listHumanReviews>>;
    try {
      reviews = await listHumanReviews(
        principal.organizationId,
        rawStatus as ShadowReviewStatus,
        { list: rawList as ShadowReviewList, ...(after !== null ? { after } : {}) },
      );
    } catch (error) {
      if (error instanceof ShadowReviewCursorNotFound) {
        return NextResponse.json({ error: 'Unsupported review cursor' }, { status: 400 });
      }
      throw error;
    }
    // A full page may have more behind it; the last row's id is where the next page starts.
    const last = reviews.length === SHADOW_REVIEW_PAGE_SIZE ? reviews[reviews.length - 1] : undefined;
    const nextCursor = last ? (last as { review_id: string }).review_id : null;
    return NextResponse.json({ success: true, reviews, nextCursor });
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SHADOW_REVIEW_QUEUE_ROLES]);
    const body = await request.json() as { reviewId?: unknown; status?: unknown };
    if (!isUuid(body.reviewId)) return hiddenNotFound();
    if (
      body.status !== 'in_review'
      && body.status !== 'resolved'
      && body.status !== 'dismissed'
    ) {
      return NextResponse.json({ error: 'Unsupported review status' }, { status: 400 });
    }
    const updated = await updateHumanReview({
      organizationId: principal.organizationId,
      reviewId: body.reviewId,
      reviewerId: principal.accountId,
      status: body.status,
    });
    if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (error) {
    return jsonError(error);
  }
}
