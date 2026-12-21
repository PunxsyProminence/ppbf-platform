import { NextResponse, type NextRequest } from 'next/server';

import {
  assertActorCanAccessAthlete,
  assertAthleteBelongsToOrganization,
  isOrganizationAdminRole,
  requireRole,
} from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { query } from '@/src/server/pilot/db';
import { athleteNotDeletedSql } from '@/src/server/pilot/deletedAthletes';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, parseSafeLimit, requirePrincipal } from '@/src/server/pilot/http';
import { HELD_VIDEO_LIST_MAX, listHeldVideos } from '@/src/server/pilot/heldVideos';
import { listRefusedTeamClips } from '@/src/server/pilot/refusedTeamClips';
import { staffNamesByAccount } from '@/src/server/pilot/staffNameLookup';
import { untaggedVideoSql } from '@/src/server/pilot/videoClipTags';
import { isFamilyVideoCaller, toFamilyVideoListItem } from '@/src/server/pilot/videoFamilyView';
import { STAFF_LIST_NAME_FLOOR } from '@/src/shared/staffListNames';

export const runtime = 'nodejs';

// NO GUARDIAN-CONSENT GATE HERE, UNLIKE THE SIBLING [videoId] READ ROUTE.
//
// /api/pilot/video/[videoId] refuses to mint a playback SAS for an athlete
// whose guardian signed a photo-only consent (covers_video = false). This route
// deliberately does not, for two reasons worth writing down before someone
// makes the two "consistent":
//
//   1. No media crosses this boundary. The rows below are metadata -- title,
//      notes, file name, scan state. A guardian limiting consent to photos
//      limited the use of the FOOTAGE; it is not a request to hide from the
//      gym's coaches that a session was filmed at all, and a coach who cannot
//      see the row cannot tell a missing upload from a withheld one.
//   2. The unfiltered coach branch below lists every unassigned clip plus every
//      live athlete of the coach's gym, so a consent gate here would mean a
//      per-athlete consent lookup on every page load of the coach's main video
//      screen -- and would degrade toward a blank list, which reads as "your
//      uploads vanished" rather than as a refusal.
//
// Whether the metadata itself should be scoped is a real question, but it is a
// product decision about what a coach may know, not a gap in consent
// enforcement, and it is not settled here.

interface VideoSessionRow {
  video_session_id: string;
  title: string;
  notes: string;
  file_name: string;
  file_size_bytes: number;
  mime_type: string;
  status: string;
  // Why a video is still quarantined (#49). 'pending'/'scanning' while the
  // scan is in flight, 'needs_human_review' or 'blocked' when it will not
  // clear on its own. Without this a coach could only ever see 'quarantined'
  // and had no way to tell a scan in progress from one that gave up.
  scan_state: string;
  athlete_id: string | null;
  uploaded_by_account_id: string;
  created_at: string;
}

/*
 * THIS ROUTE ANSWERS FOR A PURPOSE, NOT FOR A ROLE, and the difference was a
 * defect the first time.
 *
 * Teach Shadow capture stores an athlete_id -- it must, because the
 * guardian-consent sweep only runs for a video that names one -- so a teaching
 * example recorded on the gym floor turns up in that athlete's film library
 * unless something excludes it. Two recorders are not two areas if their media
 * mixes on the read side.
 *
 * The first repair filtered by ROLE: everyone except an organization admin got
 * Film-Study-only, because /admin/video-review needs every file. But an admin
 * is also allowed on /coach/video-analysis, which is Film Study, and it reads
 * this same route -- so the one person who can see everything saw teaching
 * footage in the film library. The filter has to follow what the SURFACE is
 * for, not who is looking.
 *
 * SO FILM STUDY IS THE DEFAULT, FOR EVERY ROLE, and a caller opts out. That
 * direction matters: a surface that forgets to say what it is gets the
 * separated view, which is the safe mistake. `scope=all` is the opt-out, it is
 * refused to anyone who is not an organization admin, and exactly one surface
 * sends it -- the safeguarding review, whose whole job is to look at every
 * file in the organization.
 *
 * It only ever NARROWS what a caller would otherwise be allowed: the role
 * branches below still decide what they may see at all. A parameter that could
 * widen access would not be safe to take from a client.
 *
 * `capture_take_id is null` is the discriminator because Teach Shadow capture
 * always sends a take and Film Study never does. Ungrouped uploads predating
 * takes are null too, and belong in Film Study, which is where they already
 * appear.
 */
const FILM_STUDY_ONLY = 'and capture_take_id is null';

const REFUSED_TEAM_LIST_MAX = 101;

/*
 * WHO FILMED IT, BY NAME, on the safeguarding view only (scope=all, which is
 * organization-admin only). The review page printed uploaded_by_account_id,
 * which is not attribution (OD-2026-10-06-025, "Show coach name, hide ID").
 * Only this view pays for the reads: Film Study lists never show the uploader.
 * The id stays on the row for callers that key on it.
 */
async function withFilmerNames<T extends { uploaded_by_account_id: string }>(
  organizationId: string,
  rows: T[],
): Promise<Array<T & { uploaded_by_name: string }>> {
  const names = await staffNamesByAccount(organizationId, rows.map((row) => row.uploaded_by_account_id));
  return rows.map((row) => ({
    ...row,
    uploaded_by_name: names.get(row.uploaded_by_account_id) ?? STAFF_LIST_NAME_FLOOR,
  }));
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'admin', 'coach', 'athlete', 'parent']);

    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athlete_id');
    const limit = parseSafeLimit(searchParams.get('limit'), 50, 100);
    if (limit === null) {
      return NextResponse.json({ error: 'Invalid limit parameter' }, { status: 400 });
    }

    /*
     * ALL MEDIA, OR THE FILM STUDY VIEW. Refused rather than silently
     * downgraded for a role that may not ask: a safeguarding surface that
     * quietly received a filtered list would be a review with a blind spot
     * nobody chose, which is worse than an error somebody can see.
     */
    const scope = searchParams.get('scope');
    if (scope !== null && scope !== 'all' && scope !== 'film_study') {
      return NextResponse.json({ error: 'Invalid scope parameter' }, { status: 400 });
    }
    if (scope === 'all' && !isOrganizationAdminRole(principal.role)) {
      throw new Error('Forbidden: only an organization admin may list every video');
    }
    const mediaFilter = scope === 'all' ? '' : FILM_STUDY_ONLY;

    /*
     * "SHOW OLDER" ON THE COACH LIST (COACHREACH-1 PR c; REVIEW-3P 30C-F2).
     * The coach list with no athlete is every live athlete's and every
     * unassigned clip of the gym, newest first, cut at `limit`. The cursor is
     * the last row the reader holds -- both halves or neither, the same shape
     * as training-attempts (CAPS-1) -- and the answer says whether older rows
     * exist (`has_more`). Only that list takes a cursor: any other caller that
     * sends one is refused rather than handed its first page again, which a
     * "Show older" button would append as duplicates.
     */
    const beforeAt = searchParams.get('before_at');
    const beforeId = searchParams.get('before_id');
    if ((beforeAt === null) !== (beforeId === null)) {
      throw new ValidationError('before_at and before_id go together.');
    }
    let before: { createdAt: string; videoSessionId: string } | null = null;
    if (beforeAt !== null && beforeId !== null) {
      const when = new Date(beforeAt);
      if (beforeAt.trim() === '' || beforeId.trim() === '' || Number.isNaN(when.getTime())) {
        throw new ValidationError('before_at must be a date and before_id a video id.');
      }
      // The organization admin's Video Analysis list (VIDLIST-1; REVIEW-3P
      // 31C-F2) pages the same way: no athlete named and not the scope=all
      // safeguarding view, which stays one page as before.
      // The athlete's own My Film pages the same way (VIDREVIEW-1 PR b1): only the athlete's own list, no athlete_id named.
      // A parent's list still refuses a cursor.
      const pagedList =
        !athleteId &&
        (principal.role === 'coach' || principal.role === 'athlete' || (isOrganizationAdminRole(principal.role) && scope !== 'all'));
      if (!pagedList) {
        throw new ValidationError('before_at and before_id are only for the coach and admin video lists.');
      }
      before = { createdAt: when.toISOString(), videoSessionId: beforeId };
    }

    /*
     * filter=refused_team: the refused team clips no administrator has decided
     * yet, and nothing else (#1445; refusedTeamClips.ts). The same predicate as
     * the top bar's count route, so the review page behind the badge shows
     * exactly the clips the badge counted. Only with scope=all, which already
     * admits organization admins alone.
     */
    const filter = searchParams.get('filter');
    if (filter !== null && filter !== 'refused_team' && filter !== 'held' && filter !== 'blocked_by_person') {
      return NextResponse.json({ error: 'Invalid filter parameter' }, { status: 400 });
    }
    /*
     * filter=held | blocked_by_person (VIDREVIEW-1; heldVideos.ts): the review
     * page's two views, filtered here rather than from a capped page of every
     * video. Only with scope=all, as refused_team. At most 100, with has_more.
     * The decider is a name (OD-2026-10-06-025); their account id is not sent.
     */
    if (filter === 'held' || filter === 'blocked_by_person') {
      if (scope !== 'all') {
        return NextResponse.json({ error: `Invalid filter parameter: ${filter} needs scope=all` }, { status: 400 });
      }
      // The whole organization's held film, never one athlete's: refused
      // rather than ignored, so no client believes it got a narrowed list.
      if (athleteId) {
        return NextResponse.json({ error: `Invalid filter parameter: ${filter} takes no athlete_id` }, { status: 400 });
      }
      const heldLimit = parseSafeLimit(searchParams.get('limit'), HELD_VIDEO_LIST_MAX, HELD_VIDEO_LIST_MAX);
      if (heldLimit === null) {
        return NextResponse.json({ error: 'Invalid limit parameter' }, { status: 400 });
      }
      const blocked = filter === 'blocked_by_person';
      const { rows: held, hasMore: moreHeld } = await listHeldVideos(
        principal.organizationId,
        blocked ? 'blocked_by_person' : 'waiting',
        heldLimit,
      );
      const named = await withFilmerNames(principal.organizationId, held);
      const deciders = blocked
        ? await staffNamesByAccount(principal.organizationId, held.map((row) => row.human_review_by))
        : new Map<string, string>();
      const items = named.map(({ human_review_by, human_review_at, human_review_notes, ...row }) => (
        blocked
          ? {
            ...row,
            human_review: {
              decided_by_name: (human_review_by && deciders.get(human_review_by)) || STAFF_LIST_NAME_FLOOR,
              decided_at: human_review_at ?? null,
              notes: human_review_notes ?? null,
            },
          }
          : row
      ));
      return NextResponse.json({ items, has_more: moreHeld });
    }
    if (filter === 'refused_team') {
      if (scope !== 'all') {
        return NextResponse.json({ error: 'Invalid filter parameter: refused_team needs scope=all' }, { status: 400 });
      }
      // One past the review page's 100, so it can tell "more than 100" from
      // "exactly 100" (admin/video-review REFUSED_TEAM_LIMIT). Local to this
      // branch: the general list keeps its ceiling.
      const refusedLimit = parseSafeLimit(searchParams.get('limit'), 50, REFUSED_TEAM_LIST_MAX);
      const refused = await listRefusedTeamClips(principal.organizationId, refusedLimit ?? limit);
      return NextResponse.json({ items: await withFilmerNames(principal.organizationId, refused) });
    }

    let rows: VideoSessionRow[];
    // Set by the coach list and the admin Video Analysis list (no athlete,
    // not scope=all) only; every other answer is unchanged.
    let hasMore: boolean | undefined;

    if (principal.role === 'athlete') {
      if (!principal.athleteId) {
        return NextResponse.json({ items: [] });
      }
      // Live row required: a session that outlived the athlete's deletion
      // carries the same id (OD-2026-09-29-002 item 10).
      await assertAthleteBelongsToOrganization(principal.organizationId, principal.athleteId);
      // My Film pages (VIDREVIEW-1 PR b1): newest first on both keys, a strict "<" on the position, the SAME millisecond
      // truncation in the order and in the comparison (the column holds microseconds, a JSON date keeps milliseconds), one
      // row past the limit to learn whether older film exists.
      const page = await query<VideoSessionRow>(
        `select video_session_id, title, notes, file_name, file_size_bytes, mime_type, status, scan_state, athlete_id, uploaded_by_account_id, created_at
         from pilot.video_sessions
         where organization_id = $1
           and athlete_id = $2
           and status = 'ready'
           ${mediaFilter}
           ${await untaggedVideoSql('pilot.video_sessions')}
           and ($4::timestamptz is null
                or (date_trunc('milliseconds', created_at), video_session_id) < ($4::timestamptz, $5::text))
         order by date_trunc('milliseconds', created_at) desc, video_session_id desc
         limit $3`,
        [principal.organizationId, principal.athleteId, limit + 1, before?.createdAt ?? null, before?.videoSessionId ?? null],
      );
      hasMore = page.length > limit;
      rows = page.slice(0, limit);
    } else if (principal.role === 'parent') {
      if (!athleteId) {
        throw new Error('Missing athlete_id: parents must specify an athlete_id parameter');
      }
      await assertActorCanAccessAthlete(principal, athleteId);
      rows = await query<VideoSessionRow>(
        `select video_session_id, title, notes, file_name, file_size_bytes, mime_type, status, scan_state, athlete_id, uploaded_by_account_id, created_at
         from pilot.video_sessions
         where organization_id = $1 and athlete_id = $2 and status = 'ready' ${mediaFilter}
           ${await untaggedVideoSql('pilot.video_sessions')}
         order by created_at desc limit $3`,
        [principal.organizationId, athleteId, limit],
      );
    } else if (principal.role === 'coach') {
      if (athleteId) {
        await assertActorCanAccessAthlete(principal, athleteId);
        rows = await query<VideoSessionRow>(
          `select video_session_id, title, notes, file_name, file_size_bytes, mime_type, status, scan_state, athlete_id, uploaded_by_account_id, created_at
           from pilot.video_sessions
           where organization_id = $1 and athlete_id = $2 ${mediaFilter}
           order by created_at desc limit $3`,
          [principal.organizationId, athleteId, limit],
        );
      } else {
        // BREADTH HERE IS DELIBERATE, AND WAS CONFIRMED BY THE OWNER
        //
        // Two things about this branch look like bugs and are not. An audit
        // flagged both on 2026-08-08; the owner confirmed both as intended.
        //
        //   athlete_id is null   every coach sees unassigned footage, not only
        //                        their own athletes'. Unassigned video is
        //                        general gym footage that any coach may triage.
        //
        //   no status filter     unlike the athlete and parent branches above,
        //                        which both pin status = 'ready', a coach sees
        //                        quarantined and scanning rows too. That is the
        //                        point: a coach whose upload was quarantined
        //                        needs to see that it was, and scan_state tells
        //                        them whether a scan is in flight or gave up.
        //                        Hiding it would leave them with an upload that
        //                        silently never appeared.
        //
        // A NAMED athlete still passes the access gate first -- the athleteId
        // branch above calls assertActorCanAccessAthlete (any live athlete of
        // the coach's own gym since issue #1480).
        //
        // Written here rather than in a doc because this is where the next
        // audit will look, and it has already been raised once.
        // deleted_at is null: a deleted athlete's footage is marked deleted
        // with them (scope B, deletedAthletes.ts), so it leaves this list
        // too. Unassigned footage is untouched.
        //
        // The attributed half is every live athlete of the coach's own gym
        // (OD-2026-10-11-007, issue #1480; COACHREACH-1): the same set the
        // named-athlete branch above admits through the access gate. Video
        // Analysis and Video Publications are not labelled "my athletes"
        // lists, so a coach's unassigned athletes' footage is no longer
        // silently left off them. Metadata only; playback still runs the
        // consent gate in video/[videoId].
        //
        // An older page (before_at/before_id) is the SAME statement with one
        // more predicate, so it hides exactly what the first page hides. The
        // order has a tie-breaker so the cursor is exact, and created_at is
        // compared at millisecond precision because that is all the ISO
        // string the reader sends back carries (as in training-attempts).
        // One row past the limit says whether older rows exist.
        const reach = (await organizationActionableRoster(principal.organizationId))
          .map((athlete) => athlete.athlete_id);
        const page = await query<VideoSessionRow>(
          `select video_session_id, title, notes, file_name, file_size_bytes, mime_type, status, scan_state, athlete_id, uploaded_by_account_id, created_at
           from pilot.video_sessions
           where organization_id = $1
             ${mediaFilter}
             and (athlete_id is null or athlete_id = any($2::text[]))
             and ($4::timestamptz is null
                  or (date_trunc('milliseconds', created_at), video_session_id) < ($4::timestamptz, $5::text))
           order by date_trunc('milliseconds', created_at) desc, video_session_id desc
           limit $3`,
          [principal.organizationId, reach, limit + 1, before?.createdAt ?? null, before?.videoSessionId ?? null],
        );
        hasMore = page.length > limit;
        rows = page.slice(0, limit);
      }
    } else if (isOrganizationAdminRole(principal.role)) {
      if (!athleteId && scope !== 'all') {
        /*
         * "SHOW OLDER" FOR THE ORGANIZATION ADMIN (VIDLIST-1; REVIEW-3P
         * 31C-F2). Video Analysis admits an admin and reads this list with no
         * athlete; it was cut at `limit` with nothing saying so, and the
         * "Show older" a re-read offered was refused. Same rows as before --
         * every predicate of the one-page statement below, word for word --
         * with the coach list's cursor, tie-broken order and one-row-past
         * look-ahead. An older page is this same statement with the cursor
         * bound, so it hides exactly what the first page hides. Metadata
         * only; playback still runs the consent gate in video/[videoId].
         */
        const page = await query<VideoSessionRow>(
          `select video_session_id, title, notes, file_name, file_size_bytes, mime_type, status, scan_state, athlete_id, uploaded_by_account_id, created_at
           from pilot.video_sessions
           where organization_id = $1 ${mediaFilter}
             and ${athleteNotDeletedSql('pilot.video_sessions')}
             and ($3::timestamptz is null
                  or (date_trunc('milliseconds', created_at), video_session_id) < ($3::timestamptz, $4::text))
           order by date_trunc('milliseconds', created_at) desc, video_session_id desc
           limit $2`,
          [principal.organizationId, limit + 1, before?.createdAt ?? null, before?.videoSessionId ?? null],
        );
        hasMore = page.length > limit;
        rows = page.slice(0, limit);
      } else {
        const params: (string | number)[] = [principal.organizationId, limit];
        let athleteFilter = '';
        if (athleteId) {
          params.push(athleteId);
          athleteFilter = `and athlete_id = $${params.length}`;
        }
        rows = await query<VideoSessionRow>(
          `select video_session_id, title, notes, file_name, file_size_bytes, mime_type, status, scan_state, athlete_id, uploaded_by_account_id, created_at
           from pilot.video_sessions
           where organization_id = $1 ${mediaFilter} ${athleteFilter}
             and ${athleteNotDeletedSql('pilot.video_sessions')}
           order by created_at desc limit $2`,
          params,
        );
      }
    } else {
      throw new Error('Forbidden: your role does not have permission to list videos');
    }

    // A FAMILY READS METADATA ONLY (videoFamilyView.ts). The coach's notes and
    // the coach's account id leave the row here for an athlete or a guardian:
    // the notes reach them on the single-video read, after the playback
    // consent check, and the id never does (OD-2026-10-06-025).
    if (isFamilyVideoCaller(principal.role)) {
      if (principal.role === 'athlete' && hasMore !== undefined) {
        // next_cursor is built from the last row actually returned, never from the extra row read to learn has_more.
        const last = rows[rows.length - 1];
        const nextCursor =
          hasMore && last ? { before_at: new Date(last.created_at).toISOString(), before_id: last.video_session_id } : null;
        return NextResponse.json({ items: rows.map(toFamilyVideoListItem), has_more: hasMore, next_cursor: nextCursor });
      }
      return NextResponse.json({ items: rows.map(toFamilyVideoListItem) });
    }
    if (scope === 'all') {
      return NextResponse.json({ items: await withFilmerNames(principal.organizationId, rows) });
    }
    return NextResponse.json(hasMore === undefined ? { items: rows } : { items: rows, has_more: hasMore });
  } catch (error) {
    return jsonError(error);
  }
}
