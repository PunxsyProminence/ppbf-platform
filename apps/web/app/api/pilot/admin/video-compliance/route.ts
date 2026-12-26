import { NextResponse, type NextRequest } from 'next/server';

import { getAthleteById } from '@/src/server/pilot/entities';
import { sanitizedSqlState } from '@/src/server/pilot/db';
import { ConflictError, ValidationError } from '@/src/server/pilot/errors';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { getPilotVideoSasUrl } from '@/src/server/pilot/blob';
import { assertGuardianMediaConsent, assertGuardianMediaConsentWithClient, assertNewPublicationConsentPath, GuardianConsentMissingError } from '@/src/server/pilot/guardianConsent';
import { hiddenNotFound, jsonError, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import {
  assertVideoStillPublishable,
  decidePublicationCompliance,
  getLatestPublicationCheck,
  getOrganizationPublications,
  getPublicationForPublish,
  reopenRetractedPublication,
  retractPublication,
} from '@/src/server/pilot/publication';
import { getSubjectIdentity } from '@/src/server/pilot/profileDb';
import { listLiveTagSubjects } from '@/src/server/pilot/videoClipTags';
import { assertConsentCoversVideo, coverageRefusalKind, mintUnderPlaybackConsent } from '@/src/server/pilot/videoPlaybackConsent';
import { getVideoSessionById } from '@/src/server/pilot/videoSessions';

// A lost audit row is a gap an operator can close by re-dispatching, not a
// reason to tell the admin their (already-committed, atomically-correct)
// compliance decision failed -- same doctrine as training-holds' auditHoldEvent.
async function auditComplianceEvent(event: Parameters<typeof writePilotAuditEvent>[0]): Promise<void> {
  try {
    await writePilotAuditEvent(event);
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    const code = sanitizedSqlState(rawCode);
    console.error({
      event: 'video-compliance-audit-write-failed',
      action: event.details && typeof event.details === 'object' ? (event.details as { action?: unknown }).action : undefined,
      ...(code ? { code } : {}),
    });
  }
}

export const runtime = 'nodejs';

/*
 * WHY A QUEUED ITEM HAS NO PLAYBACK LINK. Owner ruling 2026-10-05 (option B,
 * "Apply consent check"): the queue mints its link through the same playback
 * gate as GET /api/pilot/video/[videoId] -- mintUnderPlaybackConsent, which
 * checks and mints in one transaction holding the athlete's guardian links
 * FOR SHARE. A withdrawn or photo-only guardian means no link; the page names
 * which ("Consent withdrawn" / "Photos only", the ruling's own words).
 *
 * Anything else the gate throws -- an unreadable consent record, or a fault
 * reading it -- also means no link: a consent read never fails toward
 * playback. It is caught per item rather than failing the whole GET, so the
 * admin can still reject the item or send it back; neither decision shows
 * anything. Those two cases carry no label of their own (overwatch,
 * 2026-10-05): the page shows its plain "Video not playable" state.
 */
type PlaybackBlocked = 'consent_withdrawn' | 'photo_only' | 'consent_unverified';

async function mintQueuePlayback(
  organizationId: string,
  athleteId: string,
  blobPath: string,
): Promise<{ stream_url: string | null; playback_blocked: PlaybackBlocked | null }> {
  try {
    const streamUrl = await mintUnderPlaybackConsent(organizationId, [athleteId], () => getPilotVideoSasUrl(blobPath, 60));
    return { stream_url: streamUrl, playback_blocked: null };
  } catch (error) {
    // A guardian's refusal or an adult's own (OD-2026-10-08-015): the same
    // three states either way.
    const kind = coverageRefusalKind(error);
    if (kind === 'withdrawn') {
      return { stream_url: null, playback_blocked: 'consent_withdrawn' };
    }
    if (kind === 'excludes_video') {
      return { stream_url: null, playback_blocked: 'photo_only' };
    }
    if (kind !== 'unreadable') {
      // A fault in the consent read or in signing the link itself; this
      // cannot tell them apart, so the event names neither. The SQLSTATE
      // only: a driver message can carry host and query detail.
      const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
      const code = sanitizedSqlState(rawCode);
      console.error({ event: 'video-compliance-playback-mint-failed', ...(code ? { code } : {}) });
    }
    return { stream_url: null, playback_blocked: 'consent_unverified' };
  }
}


/**
 * T-006: THE ADMIN CONSOLE FOR AN ALREADY-BUILT COMPLIANCE WORKFLOW.
 *
 * pilot.video_publications already has the full draft -> pending_review ->
 * approved/rejected -> published machine (publication.ts). This route is the
 * queue view and the decision path, with an org-admin-only gate and the
 * audit trail this ticket requires. (An earlier sibling,
 * POST /api/pilot/publications/check, performed the same transition as a
 * bare JSON API with no page driving it, no consent gate, and no audit --
 * it was deleted once this console superseded it, so decisions cannot
 * arrive through a path that skips the gates below.)
 *
 * The ticket describes "reject -> draft" and a general "athlete list" per
 * video; neither matches the real system, and both are corrected here
 * deliberately rather than silently reinterpreted:
 *   - A failed check moves a publication to the real terminal `rejected`
 *     status, not back to `draft`. The coach-facing publication flow's own
 *     existing copy already tells an uploader whose check failed to create a
 *     NEW publication once the issue is fixed, not resubmit this one -- a
 *     literal "back to draft" transition doesn't exist anywhere in
 *     publication.ts and would contradict that shipped UX.
 *   - `pilot.video_publications.athlete_id` is a single scalar column, not a
 *     list -- one publication covers one named athlete. There is no join
 *     table for "which athletes appear in this video," and building one is
 *     out of this ticket's allowed files (no migration listed) and out of
 *     its own stated scope ("detailed athlete-level consent verification"
 *     is explicitly excluded).
 *
 * T-008: approving is additionally gated on guardian media consent
 * (assertGuardianMediaConsent), and since 2026-10-05 on that consent covering
 * video (assertConsentCoversVideo) -- see guardianConsent.ts for what "consent"
 * means and what is deliberately not yet enforced (scope matching, retroactive
 * un-publishing on revocation).
 */
// A page of the two waiting lists (VIDREVIEW-1 PR b2).
const WAITING_PAGE = 50;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['admin', 'organization_admin']);

    // The two waiting lists (pending_review and draft) are read OLDEST first, WAITING_PAGE at a time, with one extra row
    // read to learn whether more exist (VIDREVIEW-1 PR b2). The first GET returns both lists' first pages; "Show more" on
    // one list names it (list=waiting | drafts) with its own cursor (after_at and after_id, both or neither) and gets only
    // that list's next page. The cursor is built from the last row actually returned, never from the extra row.
    const params = new URL(request.url).searchParams;
    const listName = params.get('list');
    const afterAt = params.get('after_at');
    const afterId = params.get('after_id');
    if (listName !== null && listName !== 'waiting' && listName !== 'drafts') {
      throw new ValidationError('list must be waiting or drafts.');
    }
    if ((afterAt === null) !== (afterId === null)) throw new ValidationError('after_at and after_id go together.');
    let after: { createdAt: string; publicationId: string } | undefined;
    if (afterAt !== null && afterId !== null) {
      if (listName === null) throw new ValidationError('after_at and after_id need list=waiting or list=drafts.');
      const when = new Date(afterAt);
      if (afterAt.trim() === '' || afterId.trim() === '' || Number.isNaN(when.getTime())) {
        throw new ValidationError('after_at must be a date and after_id a publication id.');
      }
      after = { createdAt: when.toISOString(), publicationId: afterId };
    }
    if (listName !== null && after === undefined) throw new ValidationError('list needs after_at and after_id.');

    const readWaiting = (status: 'pending_review' | 'draft', cursor?: typeof after) =>
      getOrganizationPublications(principal.organizationId, {
        status,
        oldestFirst: true,
        limit: WAITING_PAGE + 1,
        ...(cursor ? { after: cursor } : {}),
      });
    const pageOf = <T extends { created_at: string | Date; publication_id: string }>(rows: T[]) => {
      const more = rows.length > WAITING_PAGE;
      const shown = rows.slice(0, WAITING_PAGE);
      const last = shown[shown.length - 1];
      return {
        shown,
        more,
        next: more && last ? { after_at: new Date(last.created_at).toISOString(), after_id: last.publication_id } : null,
      };
    };

    const [waitingRows, draftRows, publishedRows, retractedRows] = await Promise.all([
      listName === 'drafts' ? Promise.resolve([]) : readWaiting('pending_review', listName === 'waiting' ? after : undefined),
      // Drafts are normally the submitting coach's business, but the submit
      // route deliberately lets an org admin move one into this queue -- the
      // case that needs it is a coach who left the gym with drafts nobody
      // else could reach from any screen (owner decision, 2026-08-14). This
      // console is the approved surface for that lever; do not build another.
      listName === 'waiting' ? Promise.resolve([]) : readWaiting('draft', listName === 'drafts' ? after : undefined),
      // Published and retracted are the retraction workflow's two sides
      // (owner decision, 2026-08-14): an org admin may suppress a live
      // publication from distribution, and may reopen a retracted one back
      // into this review queue -- never directly back to published. The
      // raised limit matters: this Retract lever is the operator fallback
      // when a withdrawal's automatic sweep fails, so it must reach beyond
      // the default 50 newest rows. Anything older still surfaces through
      // pilot-check-videos-missing-consent.mjs and the audit trail.
      listName === null ? getOrganizationPublications(principal.organizationId, { status: 'published', limit: 500 }) : Promise.resolve([]),
      listName === null ? getOrganizationPublications(principal.organizationId, { status: 'retracted', limit: 500 }) : Promise.resolve([]),
    ]);
    // The extra row is dropped HERE, before the consent checks and playback links are built: a page makes at most
    // WAITING_PAGE consent-checked links.
    const waiting = pageOf(waitingRows);
    const publications = waiting.shown;
    const draftsPage = pageOf(draftRows);

    const items = await Promise.all(
      publications.map(async (publication) => {
        const [uploader, athlete, videoSession, latestCheck, clipTags] = await Promise.all([
          getSubjectIdentity(principal.organizationId, publication.submitted_by_account_id),
          getAthleteById(principal.organizationId, publication.athlete_id),
          getVideoSessionById(principal.organizationId, publication.video_session_id),
          // A publication only re-enters this queue via 'request_changes',
          // which always leaves a check row behind -- so a non-'pending'
          // compliance_check_status here means a reviewer has already looked
          // at this once, and what they said must not be invisible to
          // whoever opens it next.
          publication.compliance_check_status !== 'pending'
            ? getLatestPublicationCheck(principal.organizationId, publication.publication_id)
            : null,
          listLiveTagSubjects(principal.organizationId, publication.video_session_id),
        ]);
        // A tagged sparring or bout clip shows athletes this publication does
        // not name, and their consent is not what this queue checks. Tagged
        // clips are staff film study only and cannot be published (owner,
        // 2026-10-03), so the console mints no playback link for one.
        const taggedClip = clipTags.length > 0;
        // WRONGREC-1 (10B-F1): the child on screen is the one the video is
        // attributed to. A row drafted before create refused a mismatch
        // (f8729bf4) can name another child; the queue then names, and checks
        // consent for (OD-2026-10-05-016), the filmed child, never the named
        // one. Approve still refuses the mismatch below (VIDEO_ATHLETE_MISMATCH).
        const filmedAthleteId = videoSession?.athlete_id && videoSession.athlete_id !== publication.athlete_id
          ? videoSession.athlete_id
          : null;
        const onScreenAthleteId = filmedAthleteId ?? publication.athlete_id;
        const onScreenAthlete = filmedAthleteId
          ? await getAthleteById(principal.organizationId, filmedAthleteId)
          : athlete;
        // Only a 'ready' video session has bytes worth streaming -- see
        // GET /api/pilot/video/[videoId], whose SAS-url pattern this reuses
        // directly rather than round-tripping through that route.
        const playback = videoSession && videoSession.status === 'ready' && !taggedClip
          ? await mintQueuePlayback(principal.organizationId, onScreenAthleteId, videoSession.blob_path)
          : { stream_url: null, playback_blocked: null };

        return {
          publication_id: publication.publication_id,
          title: publication.title,
          description: publication.description,
          athlete_id: onScreenAthleteId,
          athlete_name: onScreenAthlete?.full_name ?? null,
          uploader_account_id: publication.submitted_by_account_id,
          // No "display name" field exists on pilot.accounts -- getSubjectIdentity
          // falls back to a formatted login_email, or "Gym member" if even
          // that gives no name (never the account id). Null: nobody is there.
          uploader_name: uploader?.fullName ?? null,
          created_at: publication.created_at,
          compliance_check_status: publication.compliance_check_status,
          previous_review_note: latestCheck?.details || null,
          stream_url: playback.stream_url,
          tagged_clip: taggedClip,
          playback_blocked: playback.playback_blocked,
        };
      }),
    );

    // Lighter than the queue items on purpose: routing or suppressing a
    // publication is not deciding it, so there is no stream URL and no
    // prior-review note to surface on these lists.
    const summarize = async (rows: typeof draftRows) =>
      Promise.all(
        rows.map(async (row) => {
          const [uploader, athlete] = await Promise.all([
            getSubjectIdentity(principal.organizationId, row.submitted_by_account_id),
            getAthleteById(principal.organizationId, row.athlete_id),
          ]);

          return {
            publication_id: row.publication_id,
            title: row.title,
            description: row.description,
            athlete_id: row.athlete_id,
            athlete_name: athlete?.full_name ?? null,
            uploader_account_id: row.submitted_by_account_id,
            uploader_name: uploader?.fullName ?? null,
            created_at: row.created_at,
          };
        }),
      );

    const [drafts, published, retracted] = await Promise.all([
      summarize(draftsPage.shown),
      summarize(publishedRows),
      summarize(retractedRows),
    ]);

    // `items` can carry a SAS `stream_url` per queued publication, and a SAS
    // URL is a bearer credential: for its validity window whoever holds the
    // string can watch a minor's footage with no session at all. This queue
    // hands out a batch of them at once, so a stored copy -- browser cache or
    // any intermediary -- is a batch disclosure. Not storable, therefore, with
    // the same header value the portrait routes use (GATES.md §5).
    // The POST responses below carry no SAS URL and are left alone.
    // A "Show more" answer carries only the named list and its own flag and cursor.
    const noStore = { headers: { 'Cache-Control': 'private, no-store, max-age=0' } };
    if (listName === 'waiting') {
      return NextResponse.json({ ok: true, items, items_more: waiting.more, items_next_cursor: waiting.next }, noStore);
    }
    if (listName === 'drafts') {
      return NextResponse.json({ ok: true, drafts, drafts_more: draftsPage.more, drafts_next_cursor: draftsPage.next }, noStore);
    }
    return NextResponse.json(
      {
        ok: true,
        items,
        items_more: waiting.more,
        items_next_cursor: waiting.next,
        drafts,
        drafts_more: draftsPage.more,
        drafts_next_cursor: draftsPage.next,
        published,
        retracted,
      },
      noStore,
    );
  } catch (error) {
    return jsonError(error);
  }
}

type ComplianceDecision = 'approve' | 'reject' | 'request_changes';

const DECISIONS = new Set<ComplianceDecision>(['approve', 'reject', 'request_changes']);

// Maps the console's vocabulary onto pilot.publication_checks' own
// check_status CHECK constraint values.
const DECISION_TO_CHECK_STATUS: Record<ComplianceDecision, string> = {
  approve: 'passed',
  reject: 'failed',
  request_changes: 'manual_review',
};

const DECISION_TO_NEW_STATUS: Record<ComplianceDecision, string> = {
  approve: 'approved',
  reject: 'rejected',
  // Stays in pending_review -- the whole point of "request changes" is that
  // the uploader fixes the SAME publication and it comes back through this
  // same queue, unlike reject's terminal state.
  request_changes: 'pending_review',
};

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['admin', 'organization_admin']);

    const body = (await request.json().catch(() => null)) as
      | { publication_id?: unknown; decision?: unknown; note?: unknown }
      | null;
    const publicationId = typeof body?.publication_id === 'string' ? body.publication_id.trim() : '';
    const rawDecision: unknown = body?.decision;
    const note = typeof body?.note === 'string' ? body.note.trim() : '';

    if (!publicationId) {
      throw new Error('Missing publication_id');
    }

    // The retraction workflow's two levers (owner decision, 2026-08-14).
    // They are lifecycle transitions, not compliance decisions: no check row
    // is filed. Retracting needs no consent (it removes distribution).
    // Reopening runs the publish claim's consent gate -- signed AND covering
    // video -- because a withdrawal or photo-only retraction
    // (OD-2026-10-05-021) must not be undone while that consent stands;
    // approval and publish still re-run it themselves. An org admin can
    // suppress; nothing here can grant or restore a guardian's consent.
    if (rawDecision === 'retract' || rawDecision === 'reopen_review') {
      // A retraction of a minor's published footage without a stated reason
      // is unauditable; the reason lands on the suppressed shelf row and in
      // the audit event. Checked before any read.
      if (rawDecision === 'retract' && !note) {
        throw new Error('Missing note: a retraction needs a stated reason');
      }

      const publication = await getPublicationForPublish(principal.organizationId, publicationId);
      if (!publication) return hiddenNotFound();

      if (rawDecision === 'retract') {
        const applied = await retractPublication({
          organizationId: principal.organizationId,
          publicationId,
          suppressedByAccountId: principal.accountId,
          reason: note,
        });
        if (!applied) {
          return NextResponse.json(
            { error: 'Only a published publication can be retracted.', status: publication.status },
            { status: 409 },
          );
        }
        await auditComplianceEvent({
          event_type: 'update',
          actor_account_id: principal.accountId,
          actor_role: principal.role,
          organization_id: principal.organizationId,
          entity_type: 'video_publication',
          entity_id: publicationId,
          details: { action: 'publication_retracted', note, prior_status: publication.status },
          shadow_mirror: false,
        });
        return NextResponse.json({ ok: true, publication_id: publicationId, status: 'retracted' });
      }

      let applied: boolean;
      try {
        // Same two layers, same order as publications/publish: a cheap
        // pre-check (coverage first, so withdrawn or photo-only is refused
        // with that reason rather than as missing paperwork), then the same
        // checks inside the reopen's own transaction. There the signed check
        // goes first and takes the guardian_links FOR SHARE lock, and the
        // coverage check second, matching the publish claim.
        // Reopening puts footage back on the way to a new publication: an
        // adult's is refused on a guardian's consent (OD-2026-10-08-015),
        // checked first since no guardian paperwork can cure it.
        if (await assertNewPublicationConsentPath(principal.organizationId, publication.athlete_id) === 'guardian_consent') {
          await assertConsentCoversVideo(principal.organizationId, publication.athlete_id);
          await assertGuardianMediaConsent(principal.organizationId, publication.athlete_id);
        }

        applied = await reopenRetractedPublication({
          organizationId: principal.organizationId,
          publicationId,
          verifyBeforeCommit: async (client) => {
            if (await assertNewPublicationConsentPath(principal.organizationId, publication.athlete_id, client) === 'guardian_consent') {
              await assertGuardianMediaConsentWithClient(client, principal.organizationId, publication.athlete_id);
              await assertConsentCoversVideo(principal.organizationId, publication.athlete_id, client);
            }
          },
        });
      } catch (error) {
        // A blocked reopen is audited like a blocked approve or publish: who
        // tried to put this child's retracted footage back in the queue.
        if (error instanceof GuardianConsentMissingError) {
          await auditComplianceEvent({
            event_type: 'update',
            actor_account_id: principal.accountId,
            actor_role: principal.role,
            organization_id: principal.organizationId,
            entity_type: 'video_publication',
            entity_id: publicationId,
            details: {
              action: 'publication_reopen_blocked_by_consent',
              missing_parent_ids: error.missingParentIds,
              athlete_is_adult: error.athleteIsAdult,
            },
            shadow_mirror: false,
          });
        } else if (error instanceof ConflictError && coverageRefusalKind(error) !== null) {
          await auditComplianceEvent({
            event_type: 'update',
            actor_account_id: principal.accountId,
            actor_role: principal.role,
            organization_id: principal.organizationId,
            entity_type: 'video_publication',
            entity_id: publicationId,
            details: {
              action: 'publication_reopen_blocked_by_consent',
              reason: error.code,
            },
            shadow_mirror: false,
          });
        }
        throw error;
      }
      if (!applied) {
        return NextResponse.json(
          { error: 'Only a retracted publication can be reopened for review.', status: publication.status },
          { status: 409 },
        );
      }
      await auditComplianceEvent({
        event_type: 'update',
        actor_account_id: principal.accountId,
        actor_role: principal.role,
        organization_id: principal.organizationId,
        entity_type: 'video_publication',
        entity_id: publicationId,
        details: { action: 'publication_reopened_for_review', note: note || undefined, prior_status: publication.status },
        shadow_mirror: false,
      });
      return NextResponse.json({ ok: true, publication_id: publicationId, status: 'pending_review' });
    }

    if (!DECISIONS.has(rawDecision as ComplianceDecision)) {
      throw new Error('Unsupported decision: expected "approve", "reject", "request_changes", "retract", or "reopen_review"');
    }
    const decision = rawDecision as ComplianceDecision;
    // A rejection or a request for changes without a stated reason leaves the
    // uploader -- a coach whose footage of a minor was just refused -- with
    // nothing to act on. Approval carries no such requirement.
    if (decision !== 'approve' && !note) {
      throw new Error(
        `Missing note: a ${decision === 'reject' ? 'rejection' : 'request for changes'} needs a stated reason`,
      );
    }

    const publication = await getPublicationForPublish(principal.organizationId, publicationId);
    if (!publication) return hiddenNotFound();

    // Approval checks consent for the one athlete this publication names, so
    // it cannot clear footage attributed to nobody (audit CL-B4) -- nor footage
    // whose attribution cannot be read at all. Reject and request_changes
    // publish nothing and stay open, so the item can still leave the queue.
    // Read once for approve; its release state is checked after consent below.
    let approveVideoStatus: string | null = null;
    if (decision === 'approve') {
      const videoSession = await getVideoSessionById(principal.organizationId, publication.video_session_id);
      approveVideoStatus = videoSession?.status ?? null;
      if (!videoSession?.athlete_id) {
        throw new ConflictError("This video isn't linked to an athlete, so it can't be published. Link it to an athlete in Video Analysis first.", 'VIDEO_NOT_ATTRIBUTED');
      }
      // Create has refused a video attributed to another athlete since f8729bf4
      // (2026-07-31); a row drafted before then can name one child on another
      // child's video, and every consent check reads the child it names.
      if (videoSession.athlete_id !== publication.athlete_id) {
        throw new ConflictError("This video is linked to a different athlete than the one this publication names, so it can't be published. Create a new publication for the athlete on the video instead.", 'VIDEO_ATHLETE_MISMATCH');
      }
    }

    const newStatus = DECISION_TO_NEW_STATUS[decision];
    const checkStatus = DECISION_TO_CHECK_STATUS[decision];

    try {
      // T-008: only 'approve' is gated -- rejecting or requesting changes
      // isn't publishing anything, so there is nothing for guardian consent
      // to block. A cheap pre-check runs first (fails fast, no transaction
      // opened for an obviously-blocked case); the SAME check runs again
      // inside decidePublicationCompliance's own transaction
      // (verifyBeforeCommit), against the same client, immediately before
      // the CAS UPDATE -- closing the race where a guardian's withdrawal
      // could otherwise commit in the gap between the pre-check returning
      // and this transaction's UPDATE landing.
      //
      // Signed is not enough on its own: a guardian can sign photo-only, and
      // approving here clears VIDEO for publication. So approve also runs the
      // playback gate's coverage check (assertConsentCoversVideo), here and
      // again inside the transaction below. Overwatch 2026-10-05, the same
      // lane as the queue's playback check: before this, a photo-only
      // guardian's child's video could be approved.
      if (decision === 'approve') {
        // No approval of an adult's footage on a guardian's consent
        // (OD-2026-10-08-015), checked first since no guardian paperwork can
        // cure it; again inside the transaction below.
        if (await assertNewPublicationConsentPath(principal.organizationId, publication.athlete_id) === 'guardian_consent') {
          await assertGuardianMediaConsent(principal.organizationId, publication.athlete_id);
          await assertConsentCoversVideo(principal.organizationId, publication.athlete_id);
        }
        // VIDPRIV-1 10B-F8: approval clears footage for publication, so it
        // has to be released ('ready') Film Study media, the predicate publish
        // holds; unscanned or quarantined footage is never approved. After the
        // consent checks, so a consent refusal is still audited as one. The
        // full check (teaching footage too) runs again inside the transaction.
        if (approveVideoStatus !== 'ready') {
          throw new ConflictError(
            "This video is no longer released for viewing, so it can't be published. Check its status in Video Analysis.",
            'VIDEO_NOT_PUBLISHABLE',
          );
        }
      }

      // CAS-guarded status transition AND its compliance-check record, as one
      // transaction: two admins can have this queue open at once, and a losing
      // request's UPDATE fails atomically instead of silently overwriting
      // whichever decision committed first. Doing the check-record insert in
      // the SAME transaction (rather than as a second, separate write) means
      // there is no window where the status has moved but no row exists
      // recording who decided it or why.
      const applied = await decidePublicationCompliance({
        organizationId: principal.organizationId,
        publicationId,
        newStatus,
        checkStatus,
        checkType: 'compliance',
        details: note,
        decidedByAccountId: principal.accountId,
        approvedByAccountId: decision === 'approve' ? principal.accountId : undefined,
        expectedCurrentStatus: 'pending_review',
        // Both reads lock this one athlete's guardian links FOR SHARE through
        // guardianConsent.ts's helper, in its order. That is two lock passes,
        // not the one per transaction that helper's comment prefers: a link
        // committed between them is locked out of order, and the worst case
        // is a deadlock victim -- a rolled-back approve, never a wrong one.
        // One pass would mean copying assertConsentCoversVideo's refusals
        // here, which is the drift the shared helper exists to prevent.
        verifyBeforeCommit: decision === 'approve'
          ? async (client) => {
            if (await assertNewPublicationConsentPath(principal.organizationId, publication.athlete_id, client) === 'guardian_consent') {
              await assertGuardianMediaConsentWithClient(client, principal.organizationId, publication.athlete_id);
              await assertConsentCoversVideo(principal.organizationId, publication.athlete_id, client);
            }
            // After the guardian reads, the lock order publish keeps.
            await assertVideoStillPublishable(client, principal.organizationId, publication.video_session_id);
          }
          : undefined,
      });
      if (!applied) {
        throw new Error('Unsupported: publication was already decided by another reviewer');
      }
    } catch (error) {
      // T-008: a blocked approval attempt is itself a safeguarding-relevant
      // fact ("who tried to approve unconsented footage of this child, and
      // when") -- the ticket's own acceptance criteria calls for logging it,
      // not just the successful decisions.
      if (error instanceof GuardianConsentMissingError) {
        await auditComplianceEvent({
          event_type: 'update',
          actor_account_id: principal.accountId,
          actor_role: principal.role,
          organization_id: principal.organizationId,
          entity_type: 'video_publication',
          entity_id: publicationId,
          details: {
            action: 'publication_compliance_approve_blocked_by_consent',
            missing_parent_ids: error.missingParentIds,
            athlete_is_adult: error.athleteIsAdult,
          },
          shadow_mirror: false,
        });
      } else if (error instanceof ConflictError && coverageRefusalKind(error) !== null) {
        await auditComplianceEvent({
          event_type: 'update',
          actor_account_id: principal.accountId,
          actor_role: principal.role,
          organization_id: principal.organizationId,
          entity_type: 'video_publication',
          entity_id: publicationId,
          details: {
            action: 'publication_compliance_approve_blocked_by_consent',
            reason: error.code,
          },
          shadow_mirror: false,
        });
      }
      throw error;
    }

    await auditComplianceEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'video_publication',
      entity_id: publicationId,
      details: {
        action: `publication_compliance_${decision}`,
        note: note || undefined,
        prior_status: publication.status,
        new_status: newStatus,
      },
      shadow_mirror: false,
    });

    return NextResponse.json({ ok: true, publication_id: publicationId, status: newStatus, compliance_check_status: checkStatus });
  } catch (error) {
    return jsonError(error);
  }
}
