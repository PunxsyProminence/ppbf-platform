import { NextResponse, type NextRequest } from 'next/server';
import { assertVideoIsFilmStudyMedia } from '@/src/server/pilot/videoDestination';

import {
  assertActorCanAccessAthlete,
  athleteIdsForCoach,
  isOrganizationAdminRole,
} from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import {
  createPublication,
  getOrganizationPublications,
} from '@/src/server/pilot/publication';
import { ConflictError } from '@/src/server/pilot/errors';
import { hiddenNotFound, requirePrincipal, requireRole, jsonError, parseSafeLimit } from '@/src/server/pilot/http';
import { assertVideoHasNoLiveClipTags } from '@/src/server/pilot/videoClipTags';
import { withdrawnConsentAthleteIds } from '@/src/server/pilot/videoPlaybackConsent';
import { getVideoSessionById } from '@/src/server/pilot/videoSessions';

export const runtime = 'nodejs';

/**
 * Which athletes' publications this caller may read, as the scope the SQL
 * itself is narrowed by.
 *
 * The rule per role, decided from what each role's own gate already does
 * rather than by scoping everybody:
 *
 *   organization_admin / admin  Unscoped, and that is not a concession.
 *                               assertActorCanAccessAthlete for this role is
 *                               assertAthleteBelongsToOrganization, so the
 *                               organization filter IS the per-athlete gate --
 *                               a narrower scope would refuse nothing and
 *                               would break the compliance console's
 *                               deliberate reach into a departed coach's
 *                               drafts (owner decision, 2026-08-14).
 *
 *   coach                       Scoped to athleteIdsForCoach: coach of record
 *                               plus coverage grants that have started and not
 *                               expired. Evaluated per request against
 *                               coach_coverage's own now() predicates, so a
 *                               lapsed grant -- or one ended early by
 *                               revokeCoachCoverage -- stops admitting on the
 *                               very next call, with nothing cached in
 *                               between.
 *
 *   anything else               Empty scope. Nothing else is admitted by the
 *                               requireRole gate below today; if a role is
 *                               ever added there, it reads nothing until
 *                               somebody decides its scope here, rather than
 *                               inheriting the whole organization by default.
 */
async function readableAthleteScope(principal: PilotPrincipal): Promise<readonly string[] | undefined> {
  if (isOrganizationAdminRole(principal.role)) {
    return undefined;
  }

  if (principal.role === 'coach') {
    return athleteIdsForCoach(principal.organizationId, principal.accountId);
  }

  return [];
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const status = request.nextUrl.searchParams.get('status');
    const publicationType = request.nextUrl.searchParams.get('publication_type');
    // See publications/library/route.ts: Math.min(parseInt(...) || 50, 100)
    // never rejected a negative value, letting it reach Postgres and crash
    // with an unhandled "LIMIT must not be negative".
    const limit = parseSafeLimit(request.nextUrl.searchParams.get('limit'), 50, 100);
    if (limit === null) {
      return NextResponse.json({ error: 'Invalid limit parameter' }, { status: 400 });
    }

    // THIS LIST IS THE SAME FOOTAGE THE VIDEO LIST SCOPES, SO IT SCOPES TOO.
    //
    // This read was `where organization_id = $1` and nothing else, for every
    // allowed role. Its sibling GET /api/pilot/video/list narrows a coach's
    // view of the SAME video sessions in SQL to the athletes on that coach's
    // roster -- so a coach who is refused a minor's video row could still read
    // that video's publication here: publication_id, video_session_id,
    // athlete_id, title, description, and the status and
    // compliance_check_status that say where a child's footage stands in the
    // consent and compliance workflow.
    //
    // The scope is applied as a predicate on the statement rather than to the
    // rows it returns: an unreachable child's record is never fetched, so
    // there is nothing here for a later refactor to forget to drop.
    const athleteIds = await readableAthleteScope(principal);

    const publications = await getOrganizationPublications(principal.organizationId, {
      status: status || undefined,
      publicationType: publicationType || undefined,
      limit,
      athleteIds,
      // A coach's own submissions stay on their list whatever the athlete
      // (issue #1480 PR B): they may draft for any athlete of the gym, and
      // "my athletes" alone would hide those drafts from their author.
      orSubmittedBy: principal.role === 'coach' ? principal.accountId : undefined,
    });

    // CONSENTFIX-1 10E-F2: an approved, passed publication whose athlete's
    // media consent now stands withdrawn is one publish refuses
    // (publish/route.ts, assertConsentCoversVideo); the takedown retracts only
    // what is published, so the row would still read "ready". Asked only for
    // those rows, and only for athletes in this caller's own scope
    // (athleteIds: every athlete for an org admin, a coach's reachable ones).
    // Those are athletes whose playback refusal already tells the caller the
    // same thing (videoPlaybackConsent.ts), so nothing new is learned. A
    // coach's own draft for an athlete outside their reach (orSubmittedBy)
    // gets no mark: playback answers not-found there, and for an adult the
    // publish refusal names no withdrawal (review finding on #2539). A consent
    // fault fails the read, as a consent read must, rather than answering
    // "not withdrawn".
    const inScope = (athleteId: string) => athleteIds === undefined || athleteIds.includes(athleteId);
    const cleared = (pub: (typeof publications)[number]) =>
      pub.status === 'approved' && pub.compliance_check_status === 'passed' && inScope(pub.athlete_id);
    const withdrawn = await withdrawnConsentAthleteIds(
      principal.organizationId,
      publications.filter(cleared).map((pub) => pub.athlete_id),
    );

    return NextResponse.json({
      items: publications.map((pub) => ({ ...pub, consent_withdrawn: cleared(pub) && withdrawn.has(pub.athlete_id) })),
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const body = (await request.json()) as {
      video_session_id?: string;
      athlete_id?: string;
      publication_type?: string;
      title?: string;
      description?: string;
      tags?: string[];
    };

    if (!body.video_session_id || !body.athlete_id || !body.publication_type) {
      throw new Error('Missing required fields');
    }

    await assertActorCanAccessAthlete(principal, body.athlete_id);

    // Reject a video_session_id that belongs to another organization, or that
    // is attributed to a different athlete than the one being published,
    // without revealing whether it exists at all.
    const videoSession = await getVideoSessionById(principal.organizationId, body.video_session_id);
    if (!videoSession || (videoSession.athlete_id && videoSession.athlete_id !== body.athlete_id)) {
      return hiddenNotFound();
    }

    // A publication names one athlete, and approval and publish check that one
    // child's consent. Footage attributed to nobody -- team footage -- shows
    // children those checks never read, so it cannot be published under any
    // single name (audit CL-B4). Not hidden: coaches can already open untagged
    // team footage (GET /api/pilot/video/[videoId]).
    if (!videoSession.athlete_id) {
      throw new ConflictError("This video isn't linked to an athlete, so it can't be published. Link it to an athlete in Video Analysis first.", 'VIDEO_NOT_ATTRIBUTED');
    }

    // Footage nobody has released is footage nobody has looked at. A
    // publication drafted from it would carry a quarantined -- or infected --
    // file all the way to a passing compliance check, since every later step
    // reads the publication row rather than the video.
    if (videoSession.status !== 'ready') {
      return NextResponse.json(
        {
          error: 'That video has not been released for playback yet. Release it first, then create the publication.',
          video_status: videoSession.status,
        },
        { status: 409 },
      );
    }

    /*
     * A PUBLICATION IS FILM STUDY'S OUTPUT. Teaching footage was recorded to
     * show a recognizer what a punch looks like, not to be published, and
     * every later step reads the publication row rather than the video -- so a
     * draft made from it would carry that footage past every subsequent check.
     */
    await assertVideoIsFilmStudyMedia(principal.organizationId, body.video_session_id);
    // A tagged sparring or bout clip shows more than the one athlete a
    // publication names; tagged clips are staff film study only (owner,
    // 2026-10-03).
    await assertVideoHasNoLiveClipTags(principal.organizationId, body.video_session_id);

    const publication = await createPublication({
      organizationId: principal.organizationId,
      videoSessionId: body.video_session_id,
      athleteId: body.athlete_id,
      submittedByAccountId: principal.accountId,
      publicationType: body.publication_type,
      title: body.title || 'Untitled Video',
      description: body.description || '',
      tags: body.tags || [],
    });

    return NextResponse.json(publication, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
