import { randomUUID } from 'node:crypto';
import { lockConsentSet } from './consentSetLock';
import { query, queryOne, withTransaction } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError } from './errors';
import { lockGuardianLinksForAthlete, type QueryExecutor } from './guardianConsent';

export type PublicationStatus =
  | 'draft'
  | 'pending_review'
  | 'approved'
  | 'published'
  | 'rejected'
  | 'archived'
  | 'retracted';

export type PublicationComplianceStatus = 'pending' | 'passed' | 'failed' | 'manual_review';

export interface VideoPublication {
  publication_id: string;
  video_session_id: string;
  athlete_id: string;
  // The coach who submitted the publication is the only non-admin who may
  // publish it, so every surface that lists publications has to carry this.
  submitted_by_account_id: string;
  publication_type: 'research_library' | 'public_coaching' | 'private_archive';
  title: string;
  description: string;
  tags: string[];
  compliance_check_status: PublicationComplianceStatus;
  metadata_complete: boolean;
  visibility: 'private' | 'organization' | 'public' | 'research';
  status: PublicationStatus;
  created_at: string;
}

export async function createPublication(params: {
  organizationId: string;
  videoSessionId: string;
  athleteId: string;
  submittedByAccountId: string;
  publicationType: string;
  title: string;
  description: string;
  tags?: string[];
}): Promise<VideoPublication> {
  const publicationId = `pub_${Date.now()}_${randomUUID().split('-')[0]}`;

  const result = await query<VideoPublication>(
    `insert into pilot.video_publications (
      publication_id, organization_id, video_session_id, athlete_id, submitted_by_account_id,
      publication_type, title, description, tags, status, compliance_check_status, metadata_complete
    ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', 'pending', false)
    returning publication_id, video_session_id, athlete_id, submitted_by_account_id, publication_type,
             title, description, tags, compliance_check_status, metadata_complete, visibility, status,
             created_at`,
    [
      publicationId,
      params.organizationId,
      params.videoSessionId,
      params.athleteId,
      params.submittedByAccountId,
      params.publicationType,
      params.title,
      params.description,
      // tags is text[]; node-pg serializes a JS array into a Postgres array
      // literal. JSON.stringify produced '[...]', which array_in rejects.
      params.tags || [],
    ],
  );

  return result[0];
}

// The coach-visible half of the review workflow: a draft reaches the admin
// console's queue only through this transition, because the console's GET
// lists status='pending_review' and nothing else. The CAS predicate on
// 'draft' matters for the same reason decidePublicationCompliance guards on
// its expected status -- a stale submit (a double-click, or a tab left open
// past an admin's decision) must not yank an already-decided publication
// back into the queue.
//
// publication_id is a caller-supplied value and the table's primary key is
// the id alone, so the organization must be part of the WHERE: without it a
// publication_id belonging to another gym is mutated by whoever guesses it.
// Returns false when no draft row in this organization matched.
export async function submitPublicationForReview(
  organizationId: string,
  publicationId: string,
): Promise<boolean> {
  const result = await query<{ publication_id: string }>(
    `update pilot.video_publications
     set status = 'pending_review',
         updated_at = now()
     where organization_id = $1 and publication_id = $2 and status = 'draft'
     returning publication_id`,
    [organizationId, publicationId],
  );

  return result.length > 0;
}

export interface PublicationGateRecord {
  publication_id: string;
  video_session_id: string;
  athlete_id: string;
  submitted_by_account_id: string;
  // Read so publish can refuse a Private Archive (VIDPRIV-1 10E-F1).
  publication_type: VideoPublication['publication_type'];
  title: string;
  description: string;
  tags: string[];
  status: PublicationStatus;
  compliance_check_status: PublicationComplianceStatus;
}

// Read before publishing so the caller can name the exact reason a publish was
// refused. The row -- not the request body -- is the authority for who
// submitted the publication, which video session it covers, and what goes onto
// the library shelf. athlete_id is here (T-008) for the same reason: the
// guardian-consent gate needs the row's own athlete_id, not a caller-supplied
// one that could name a different athlete than the publication actually covers.
export async function getPublicationForPublish(
  organizationId: string,
  publicationId: string,
): Promise<PublicationGateRecord | null> {
  return queryOne<PublicationGateRecord>(
    `select publication_id, video_session_id, athlete_id, submitted_by_account_id, publication_type,
            title, description, tags, status, compliance_check_status
     from pilot.video_publications
     where organization_id = $1 and publication_id = $2
       -- Scope B: a deleted athlete's publication reads as not found, so it
       -- can no longer be submitted, published or decided on.
       and ${athleteNotDeletedSql('pilot.video_publications')}`,
    [organizationId, publicationId],
  );
}

// The one read of whether a publication's video may be cleared or published:
// only a 'ready' Film Study video (no capture take) is ever handed out, the
// predicate the playback gate holds. FOR SHARE, so an archive or re-quarantine
// (a bare UPDATE on the row) waits for the caller's transaction rather than
// landing between this read and its commit. Lock order: guardian links are
// already held, and every other path takes links before the video row. Used
// by publish (audit CL-B10) and by the compliance approve (VIDPRIV-1 10B-F8).
export async function assertVideoStillPublishable(
  client: QueryExecutor,
  organizationId: string,
  videoSessionId: string,
): Promise<void> {
  const result = await client.query<{ status: string; capture_take_id: string | null }>(
    `select status, capture_take_id from pilot.video_sessions
      where organization_id = $1 and video_session_id = $2
      for share`,
    [organizationId, videoSessionId],
  );
  const video = result.rows[0];
  if (!video || video.status !== 'ready' || video.capture_take_id !== null) {
    throw new ConflictError(
      "This video is no longer released for viewing, so it can't be published. Check its status in Video Analysis.",
      'VIDEO_NOT_PUBLISHABLE',
    );
  }
}

export async function publishToResearchLibrary(params: {
  organizationId: string;
  publicationId: string;
  videoSessionId: string;
  title: string;
  description: string;
  tags?: string[];
  // Same contract as decidePublicationCompliance's verifyBeforeCommit: a
  // precondition re-run on THIS transaction's client immediately before the
  // claim, so a condition checked before the call (guardian consent) cannot
  // change in the gap between that check returning and the publish
  // committing. If it throws, the transaction rolls back and nothing lands
  // on the shelf.
  //
  // REQUIRED, not optional, on purpose: this hook is where the guardian
  // consent re-check runs, and its guardian_links FOR SHARE is the race
  // lock the withdrawal sweep serializes against. A caller that skipped it
  // would publish with no lock at all -- so the type demands it rather than
  // trusting every future call site to remember.
  verifyBeforeCommit: (client: { query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }) => Promise<void>;
}): Promise<string | null> {
  const libraryId = `lib_${Date.now()}_${crypto.randomUUID().split('-')[0]}`;

  // research_library's foreign keys accept any organization's publication_id
  // and video_session_id -- only organization_id says whose shelf the row
  // lands on. Both statements therefore run in one transaction that starts by
  // claiming the publication FOR THIS ORGANIZATION: no claim, no library row,
  // and the caller is told nothing was published rather than being handed a
  // library id for a row that mutated nobody's publication.
  //
  // The claim also carries the clearance predicate. A publication reaches the
  // research library only from 'approved' with its compliance checks passed,
  // and holding that here rather than only in the caller means a check that
  // fails between the caller's read and this write cannot be outrun.
  return withTransaction(async (client) => {
    await params.verifyBeforeCommit(client);

    const claimed = await client.query<{ publication_id: string }>(
      `update pilot.video_publications
       set status = 'published',
           updated_at = now(),
           published_at = now()
       where organization_id = $1
         and publication_id = $2
         and status = 'approved'
         and compliance_check_status = 'passed'
         -- A Private Archive never reaches the gym-wide shelf (VIDPRIV-1
         -- 10E-F1; Overwatch: footage of minors is hard-floor).
         and publication_type <> 'private_archive'
       returning publication_id`,
      [params.organizationId, params.publicationId],
    );

    if (claimed.rows.length === 0) {
      return null;
    }

    await client.query(
      `insert into pilot.research_library (
        library_id, organization_id, publication_id, video_session_id, title, description, tags
      ) values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        libraryId,
        params.organizationId,
        params.publicationId,
        params.videoSessionId,
        params.title,
        params.description,
        params.tags || [],
      ],
    );

    return libraryId;
  });
}

/**
 * The CAS-guarded status transition and its compliance-check record, in one
 * transaction. The two writes were once separate and non-transactional -- a
 * status flip that committed while the check insert failed left a decided
 * row with no record of who decided it or why, and the admin's retry hit
 * the CAS guard as "already decided by another reviewer" (factually wrong)
 * with no way back into the queue, since GET only lists
 * status='pending_review' rows. One transaction, one outcome.
 *
 * The check-row insert carries no organization guard of its own on purpose:
 * it only runs after the CAS UPDATE in the same transaction matched a row
 * scoped by organization_id, so a cross-org publication_id writes nothing.
 *
 * Returns false (and writes nothing) when the CAS predicate does not match
 * -- another reviewer's decision already committed since the caller read the
 * row.
 */
export async function decidePublicationCompliance(params: {
  organizationId: string;
  publicationId: string;
  newStatus: string;
  checkStatus: string;
  checkType: string;
  details: string;
  decidedByAccountId: string;
  approvedByAccountId?: string;
  expectedCurrentStatus: string;
  // T-008: an optional precondition checked on the SAME transaction client,
  // immediately before the CAS UPDATE below. A caller that already checked
  // something (e.g. guardian consent) BEFORE calling this function checked
  // it outside any transaction -- the gap between that check returning and
  // this UPDATE committing is a real window for the checked condition to
  // change underneath it (a guardian withdrawing consent between an admin's
  // click and the write landing). Running the same check again in here,
  // against the same client, closes that window: if it throws, the
  // transaction rolls back and nothing commits.
  verifyBeforeCommit?: (client: { query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }) => Promise<void>;
}): Promise<boolean> {
  return withTransaction(async (client) => {
    if (params.verifyBeforeCommit) {
      await params.verifyBeforeCommit(client);
    }

    const now = new Date().toISOString();

    const updated = await client.query<{ publication_id: string }>(
      `update pilot.video_publications
       set status = $3,
           updated_at = $4,
           compliance_check_status = $5,
           approved_by_account_id = coalesce($6, approved_by_account_id),
           published_at = case when $3 = 'published' then $4::timestamptz else published_at end
       where organization_id = $1 and publication_id = $2 and status = $7
       returning publication_id`,
      [
        params.organizationId,
        params.publicationId,
        params.newStatus,
        now,
        params.checkStatus,
        params.approvedByAccountId ?? null,
        params.expectedCurrentStatus,
      ],
    );

    if (updated.rows.length === 0) {
      return false;
    }

    const checkId = `check_${Date.now()}_${randomUUID().split('-')[0]}`;
    await client.query(
      `insert into pilot.publication_checks
         (check_id, organization_id, publication_id, check_type, check_status, details, checked_by_account_id, checked_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        checkId,
        params.organizationId,
        params.publicationId,
        params.checkType,
        params.checkStatus,
        params.details,
        params.decidedByAccountId,
        now,
      ],
    );

    return true;
  });
}

/**
 * Retraction: the controlled non-distributable state (owner decision,
 * 2026-08-14). One transaction flips the publication off 'published' and
 * suppresses its research-library rows -- attributed, dated, reasoned, and
 * never deleted. The CAS on 'published' means a retract racing another
 * retract (or a reopen) applies nothing rather than double-writing.
 *
 * There is deliberately NO transition out of 'retracted' here except
 * reopenRetractedPublication below, which goes only to 'pending_review'
 * with the compliance check reset -- republishing structurally requires a
 * fresh consent-gated approval and a fresh consent-gated publish. A direct
 * retracted -> published path must never exist.
 */
export async function retractPublication(params: {
  organizationId: string;
  publicationId: string;
  suppressedByAccountId: string;
  reason: string;
}): Promise<boolean> {
  return withTransaction(async (client) => {
    const claimed = await client.query<{ publication_id: string }>(
      `update pilot.video_publications
       set status = 'retracted',
           updated_at = now()
       where organization_id = $1 and publication_id = $2 and status = 'published'
       returning publication_id`,
      [params.organizationId, params.publicationId],
    );

    if (claimed.rows.length === 0) {
      return false;
    }

    await client.query(
      `update pilot.research_library
       set suppressed_at = now(),
           suppressed_by_account_id = $3,
           suppressed_reason = $4,
           updated_at = now()
       where organization_id = $1 and publication_id = $2 and suppressed_at is null`,
      [params.organizationId, params.publicationId, params.suppressedByAccountId, params.reason],
    );

    return true;
  });
}

/**
 * The consent-withdrawal sweep: every currently-published publication FILED
 * UNDER this athlete_id becomes retracted, and its shelf rows suppressed,
 * in one transaction. (One publication names one athlete_id -- footage of
 * this athlete filed under another athlete's publication is outside this
 * sweep, the same single-athlete boundary the compliance console documents.)
 * Returns the retracted publication_ids so the caller can audit each
 * suppression independently of the withdrawal itself.
 *
 * The FOR UPDATE on guardian_links is the race lock against an in-flight
 * publish. The publish claim re-checks consent inside its own transaction
 * (assertGuardianMediaConsentWithClient), whose guardian_links read holds
 * FOR SHARE -- so either the publish commits first and this sweep then sees
 * and retracts it, or this sweep's lock wins and the publish's re-check
 * runs after the withdrawal committed and refuses. In no interleaving does
 * a publish survive a withdrawal unsuppressed.
 * Both sides lock in lockGuardianLinksForAthlete's order (parent_id), so
 * the two cannot deadlock on an athlete with several guardians.
 */
export async function suppressPublishedMediaForAthlete(params: {
  organizationId: string;
  athleteId: string;
  suppressedByAccountId: string;
  reason: string;
}): Promise<string[]> {
  return withTransaction(async (client) => {
    await lockGuardianLinksForAthlete(client, params.organizationId, params.athleteId, 'update');
    return suppressUnderHeldLock(client, params);
  });
}

/**
 * A CONSENT CHANGE AND ITS TAKEDOWN, ONE TRANSACTION. A withdrawal (owner
 * decision 2026-08-14) and a photo-only grant (Jason 2026-10-05: "A: Retract
 * (Recommended)") both take this athlete's published video down. Run as two
 * transactions, a failed sweep left the consent change committed and the video
 * live; even a sweep that succeeded left a window between the two commits.
 * Here the consent row, the retraction and the shelf suppression commit
 * together or not at all, so a failure leaves the consent exactly as it was
 * and the video exactly as it was, and the caller can say nothing was recorded.
 *
 * LOCKS: the athlete's whole guardian-link set FOR UPDATE, ONCE, first --
 * the same statement and order the stand-alone sweep takes. `write` is
 * grantMediaConsent or withdrawMediaConsent handed this transaction; its own
 * one-row lock is a row of that set, already held, so it adds nothing.
 */
export async function recordMediaConsentAndSuppress(params: {
  organizationId: string;
  athleteId: string;
  suppressedByAccountId: string;
  reason: string;
  write: (transaction: QueryExecutor) => Promise<string>;
  /* The adult's own consent writer (athleteMediaConsent.ts) holds the
     consent-set lock EXCLUSIVE, and it must be taken here, first: taking it
     after the link lock below (which holds it shared) would be an upgrade
     that can deadlock against a reader holding it shared. */
  exclusiveConsentSet?: boolean;
}): Promise<{ waiverId: string; publicationIds: string[] }> {
  return withTransaction(async (client) => {
    if (params.exclusiveConsentSet) {
      await lockConsentSet(client, params.organizationId, params.athleteId, 'exclusive');
    }
    await lockGuardianLinksForAthlete(client, params.organizationId, params.athleteId, 'update');
    const waiverId = await params.write(client);
    const publicationIds = await suppressUnderHeldLock(client, params);
    return { waiverId, publicationIds };
  });
}

// Caller holds lockGuardianLinksForAthlete(..., 'update') for this athlete in
// this same transaction.
async function suppressUnderHeldLock(
  client: QueryExecutor,
  params: { organizationId: string; athleteId: string; suppressedByAccountId: string; reason: string },
): Promise<string[]> {
  const retracted = await client.query<{ publication_id: string }>(
    `update pilot.video_publications
     set status = 'retracted',
         updated_at = now()
     where organization_id = $1 and athlete_id = $2 and status = 'published'
     returning publication_id`,
    [params.organizationId, params.athleteId],
  );

  const publicationIds = retracted.rows.map((row) => row.publication_id);
  if (publicationIds.length === 0) {
    return [];
  }

  await client.query(
    `update pilot.research_library
     set suppressed_at = now(),
         suppressed_by_account_id = $3,
         suppressed_reason = $4,
         updated_at = now()
     where organization_id = $1 and publication_id = any($2) and suppressed_at is null`,
    [params.organizationId, publicationIds, params.suppressedByAccountId, params.reason],
  );

  return publicationIds;
}

// The only exit from 'retracted', and it goes backwards, not forwards: into
// the review queue with the compliance check reset to 'pending', so the
// fresh consent-gated approval and the fresh consent-gated publish are both
// structurally required. Re-consent alone republishes nothing.
//
// published_at and approved_by_account_id are cleared too: a reopened row
// is not published and its old approval no longer stands -- leaving the
// prior reviewer's name on a row whose fresh review might reject it would
// be a false attribution in a safeguarding table.
//
// The reopen is consent-gated itself. A withdrawal retracts published media
// (owner decision, 2026-08-14) and a photo-only downgrade retracts published
// video (OD-2026-10-05-021); neither retraction may be undone while that
// consent still stands. Approve and publish would refuse such an item
// later, but reopening it would put a minor's footage back into a review
// queue the ruling took it out of. Same contract as publishToResearchLibrary:
// verifyBeforeCommit runs on THIS transaction's client before the CAS, so a
// withdrawal cannot commit between the check and the reopen, and it is
// REQUIRED so no caller can reopen without the guardian_links FOR SHARE
// lock the withdrawal sweep serializes against.
export async function reopenRetractedPublication(params: {
  organizationId: string;
  publicationId: string;
  verifyBeforeCommit: (client: { query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }) => Promise<void>;
}): Promise<boolean> {
  return withTransaction(async (client) => {
    await params.verifyBeforeCommit(client);

    const result = await client.query<{ publication_id: string }>(
      `update pilot.video_publications
       set status = 'pending_review',
           compliance_check_status = 'pending',
           published_at = null,
           approved_by_account_id = null,
           updated_at = now()
       where organization_id = $1 and publication_id = $2 and status = 'retracted'
       returning publication_id`,
      [params.organizationId, params.publicationId],
    );

    return result.rows.length > 0;
  });
}

export interface PublicationCheckSummary {
  check_status: string;
  details: string;
  checked_at: string | null;
}

// The most recent review verdict on a publication, if any -- surfaced back
// to a reviewer so a re-queued item (e.g. after 'request_changes') does not
// look identical to one nobody has ever looked at.
export async function getLatestPublicationCheck(
  organizationId: string,
  publicationId: string,
): Promise<PublicationCheckSummary | null> {
  return queryOne<PublicationCheckSummary>(
    `select check_status, details, checked_at
     from pilot.publication_checks
     where organization_id = $1 and publication_id = $2
     order by created_at desc
     limit 1`,
    [organizationId, publicationId],
  );
}

export async function getResearchLibrary(
  organizationId: string,
  filters?: {
    tags?: string[];
    limit?: number;
    offset?: number;
  },
): Promise<Array<{ library_id: string; publication_id?: string; video_session_id?: string; title: string; tags: string[] }>> {
  let sql = `
    select library_id, publication_id, video_session_id, title, description, tags, view_count, published_at
    from pilot.research_library
    where organization_id = $1 and archived_at is null and suppressed_at is null
      -- Scope B: the shelf entry of a deleted athlete's footage leaves the
      -- shelf with them. The shelf row carries no athlete, so it is asked of
      -- the publication it came from.
      and not exists (
        select 1 from pilot.video_publications shelved
          join pilot.athletes shelved_athlete
            on shelved_athlete.organization_id = shelved.organization_id
           and shelved_athlete.athlete_id = shelved.athlete_id
         where shelved.organization_id = pilot.research_library.organization_id
           and shelved.publication_id = pilot.research_library.publication_id
           and shelved_athlete.deleted_at is not null)
      -- The source video must still be served. Archiving a video
      -- (videoArchive.ts setVideoArchiveState) only moves video_sessions.status
      -- and writes nothing on the shelf, so without this an archived clip's
      -- title, description and tags stayed on the gym-wide shelf. Only a
      -- 'ready' video is distributable; restoring it to 'ready' brings the
      -- entry back, because nothing on the shelf row was changed.
      and not exists (
        select 1 from pilot.video_sessions source_video
         where source_video.organization_id = pilot.research_library.organization_id
           and source_video.video_session_id = pilot.research_library.video_session_id
           and source_video.status <> 'ready')
      -- A Private Archive is never on the gym-wide shelf. Publish refuses one
      -- now; this hides any published before it did (VIDPRIV-1 10E-F1,
      -- Overwatch ruling C on #2670). The row itself is not changed, so an
      -- admin's Retract still works on it.
      and not exists (
        select 1 from pilot.video_publications archived_pub
         where archived_pub.organization_id = pilot.research_library.organization_id
           and archived_pub.publication_id = pilot.research_library.publication_id
           and archived_pub.publication_type = 'private_archive')
  `;
  const params: unknown[] = [organizationId];

  if (filters?.tags && filters.tags.length > 0) {
    sql += ` and tags && $${params.length + 1}`;
    params.push(filters.tags);
  }

  sql += ` order by published_at desc limit $${params.length + 1} offset $${params.length + 2}`;
  params.push(
    filters?.limit || 20,
    filters?.offset || 0,
  );

  return query(sql, params);
}

/**
 * Publications for an organization, optionally narrowed to a set of athletes.
 *
 * `athleteIds` is the relationship scope, and it belongs HERE rather than in a
 * caller's post-query filter: a row for a child the caller cannot reach must
 * never be fetched into the process at all. A publication carries a named
 * minor's video_session_id together with its status and
 * compliance_check_status -- where that footage stands in the consent and
 * compliance workflow -- so the caller-side alternative would have the
 * database hand over exactly the material the gate exists to withhold and then
 * trust every future caller to drop it.
 *
 *   undefined  organization-wide. The admin compliance console reads it this
 *              way on purpose: for an org admin
 *              assertActorCanAccessAthlete IS
 *              assertAthleteBelongsToOrganization, so the organization filter
 *              already is that role's per-athlete gate, and the console must
 *              reach a departed coach's drafts (owner decision, 2026-08-14).
 *
 *   []         a real scope that matches nothing. A gym with no live athlete
 *              reaches nobody, and that has to read as "nothing", never as
 *              "unfiltered".
 *
 * The one caller that passes athleteIds (publications/create GET) passes a
 * coach every live athlete of their own organization
 * (organizationActionableRoster in coachAthleteRoster.ts): a coach's reach is
 * the whole gym (OD-2026-10-11-007, issue #1480; COACHREACH-1 PR b). The
 * admin compliance console (admin/video-compliance) passes none.
 */
export async function getOrganizationPublications(
  organizationId: string,
  filters?: {
    status?: string;
    publicationType?: string;
    limit?: number;
    athleteIds?: readonly string[];
    /* With athleteIds: ALSO the rows this account submitted, whatever the
       athlete, so an author never loses their own draft (Overwatch, #1480 PR
       B). Since a coach's scope became every live athlete of the gym
       (COACHREACH-1 PR b) it adds no row for a live athlete; kept by
       Overwatch's ruling (Q1 = A). Still inside the organization and the
       deleted-athlete rule above. Ignored without athleteIds. */
    orSubmittedBy?: string;
    /* OLDEST first (VIDREVIEW-1 PR b2): the compliance queue's two waiting lists, so the one that has waited longest is
       never the one cut. Both keys ascending, the same millisecond truncation in the order and in the position
       comparison (the column holds microseconds; a JSON date keeps milliseconds). `after` is the last row already read;
       only with oldestFirst. */
    oldestFirst?: boolean;
    after?: { createdAt: string; publicationId: string };
  },
): Promise<VideoPublication[]> {
  let sql = `
    select publication_id, video_session_id, athlete_id, submitted_by_account_id, publication_type,
           title, description, tags, compliance_check_status, metadata_complete, visibility, status,
           created_at
    from pilot.video_publications
    where organization_id = $1
      and ${athleteNotDeletedSql('pilot.video_publications')}
  `;
  const params: unknown[] = [organizationId];

  if (filters?.status) {
    sql += ` and status = $${params.length + 1}`;
    params.push(filters.status);
  }

  if (filters?.publicationType) {
    sql += ` and publication_type = $${params.length + 1}`;
    params.push(filters.publicationType);
  }

  // Tested for `undefined`, never for truthiness or length -- unlike the two
  // filters above, where an absent value legitimately means "no filter". An
  // empty scope is still a scope, and `[]` is falsy: a truthiness check here
  // would widen a coach's read to the whole organization, deleted athletes'
  // rows aside, exactly when the gym has no live athlete to scope to.
  if (filters?.athleteIds !== undefined) {
    if (filters.orSubmittedBy) {
      sql += ` and (athlete_id = any($${params.length + 1}::text[]) or submitted_by_account_id = $${params.length + 2})`;
      params.push([...filters.athleteIds], filters.orSubmittedBy);
    } else {
      sql += ` and athlete_id = any($${params.length + 1}::text[])`;
      params.push([...filters.athleteIds]);
    }
  }

  if (filters?.oldestFirst) {
    if (filters.after) {
      sql += ` and (date_trunc('milliseconds', created_at), publication_id) > ($${params.length + 1}::timestamptz, $${params.length + 2}::text)`;
      params.push(filters.after.createdAt, filters.after.publicationId);
    }
    sql += ` order by date_trunc('milliseconds', created_at) asc, publication_id asc limit $${params.length + 1}`;
  } else {
    sql += ` order by created_at desc limit $${params.length + 1}`;
  }
  params.push(filters?.limit || 50);

  return query<VideoPublication>(sql, params);
}

// No callers yet. Org-scoped and suppression-aware anyway, so whoever wires
// it up cannot count a view against another gym's shelf or against a
// suppressed/archived row.
export async function trackLibraryView(organizationId: string, libraryId: string): Promise<void> {
  const now = new Date().toISOString();

  await query(
    `update pilot.research_library
     set view_count = view_count + 1, last_accessed_at = $1
     where organization_id = $2 and library_id = $3
       and suppressed_at is null and archived_at is null`,
    [now, organizationId, libraryId],
  );
}
