import { NextResponse, type NextRequest } from 'next/server';

import { athleteIdsForCoach, isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import { query } from '@/src/server/pilot/db';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { getAccountProfiles } from '@/src/server/pilot/profileDb';
import { initialsFor, normalizeCorner } from '@/src/server/pilot/profileIdentity';
import { decidePortrait, decideRingName, normalizePhotoReviewState } from '@/src/server/pilot/profileVisibility';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RosterRow {
  athlete_id: string;
  account_id: string | null;
  full_name: string;
  dob: string | null;
  coach_id: string;
}

/**
 * A coach's roster, with faces.
 *
 * The roster this replaces was a column of names. A coach who works with twenty
 * people recognises them by face long before they read a name, and a list of
 * strings makes the person on the tablet do a lookup the room already did for
 * them.
 *
 * TWO THINGS THIS ROUTE DELIBERATELY DOES NOT CARRY.
 *
 * Readiness, injury flags and attendance: the coach roster component already
 * documents that none of those has a backend feed and that fabricating them is
 * a safety bug, not a cosmetic one. This route does not invent them either.
 *
 * Photographs follow the per-athlete decision on every row -- the same answer
 * the single-portrait route gives, produced by the same function. Since issue
 * #1480 C2 every coach of the gym is inside a child's circle; an organization
 * admin browsing the organization roster still gets plates for children.
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'organization_admin', 'admin']);

    const url = new URL(request.url);
    // Default to the coach's own athletes. `scope=organization` changes WHICH
    // ROWS come back -- never what may be seen on one. Since issue #1480
    // (OD-2026-10-11-007, which replaced OD-2026-10-05-024 ruling 2) a coach
    // reaches every athlete of their own gym, so the whole-organization list
    // is open to a coach as well as an organization admin.
    const wholeOrganization = url.searchParams.get('scope') === 'organization';

    // `a.deleted_at is null` on both branches, and it is not a performance
    // filter. A withdrawn athlete is soft-deleted: the row stays for the
    // retention window so the purge can run against it later, which means
    // every read path has to exclude it or the withdrawal never reaches the
    // screen. Without this the roster kept a child who had left the gym --
    // name, date of birth and portrait -- in front of every coach for two
    // years after the family asked to be removed. The retention migration
    // indexes for exactly this predicate
    // (idx_athletes_active_org ... where deleted_at is null) because the
    // active-record path is meant to be every read.
    //
    // A login marked deleted is nobody here either (lane PRIV review): the
    // join drops it, as getSubjectIdentity does for the portrait routes, so
    // its row carries no account_id and nothing keyed by one -- no face, no
    // portrait waiting for a review nobody could open.
    const rows = wholeOrganization
      ? await query<RosterRow>(
        `select a.athlete_id, acc.account_id, a.full_name, a.dob, a.coach_id
           from pilot.athletes a
           left join pilot.accounts acc
             on acc.organization_id = a.organization_id and acc.athlete_id = a.athlete_id
            and acc.deleted_at is null
          where a.organization_id = $1
            and a.deleted_at is null
          order by a.full_name asc`,
        [principal.organizationId],
      )
      // The coach's own list is athleteIdsForCoach: coach of record UNION
      // active coverage (OD-2026-10-05-024 item 2). A covering coach gets the
      // covered athletes' ROWS; the portrait decision below still runs per
      // row, so coverage changes which rows come back, never what may be
      // seen on one (is_mine stays coach-of-record; coach_of_subject is every
      // coach of the gym since issue #1480 C2, see below).
      : await query<RosterRow>(
        `select a.athlete_id, acc.account_id, a.full_name, a.dob, a.coach_id
           from pilot.athletes a
           left join pilot.accounts acc
             on acc.organization_id = a.organization_id and acc.athlete_id = a.athlete_id
            and acc.deleted_at is null
          where a.organization_id = $1
            and a.athlete_id = any($2::text[])
            and a.deleted_at is null
          order by a.full_name asc`,
        [principal.organizationId, await athleteIdsForCoach(principal.organizationId, principal.accountId)],
      );

    const accountIds = rows.map((row) => row.account_id).filter((id): id is string => Boolean(id));
    const profiles = await getAccountProfiles(principal.organizationId, accountIds);
    const now = new Date();

    const items = rows.map((row) => {
      const profile = row.account_id ? profiles.get(row.account_id) : undefined;
      // The relationship is known without a query here, and it is
      // profileDb.resolveRelationship's answer: every coach of the athlete's
      // gym is coach_of_subject (issue #1480 C2, "Any coach all coaches coach
      // all athletes"). An admin is 'organization_staff', which decidePortrait
      // refuses for a minor -- the plate, deliberately, for the person who
      // runs the gym as much as for anyone else.
      const relationship = principal.role === 'coach'
        ? 'coach_of_subject' as const
        : isOrganizationAdminRole(principal.role)
          ? 'organization_staff' as const
          : 'none' as const;

      const subject = {
        accountId: row.account_id ?? row.athlete_id,
        isAthlete: true,
        dob: row.dob,
        hasPhoto: Boolean(profile?.photoBlobPath),
        photoReviewState: normalizePhotoReviewState(profile?.photoReviewState),
        nickname: profile?.nickname ?? null,
        nicknameClearedAt: profile?.nicknameClearedAt ?? null,
      };

      const portrait = decidePortrait(subject, relationship, now);

      // A PORTRAIT WAITING FOR A COACH TO LOOK AND DECIDE (lane PRIV;
      // OD-2026-12-03-015, "A: Build the coach screen (Recommended)", which replaces
      // the 2026-08-29 admin-only decision for the screen; OD-2026-10-09-002;
      // OD-2026-10-12-016 status note Q5). /coach/portrait-review lists these.
      // Only a coach is told: an organization admin decides from
      // /admin/portrait-review, whose own route lists the whole gym. The value
      // is the photograph's identity (photo_uploaded_at, exact text), so the
      // screen can tell a replaced photo from the one the coach looked at. A
      // row with no upload time is left out: the decision route refuses it
      // (profile/photo/review), so listing it would offer a decision that
      // cannot be made. The face itself is still never served from here.
      const portraitPendingSince = principal.role === 'coach'
        && row.account_id
        && profile?.photoBlobPath
        && subject.photoReviewState === 'pending_review'
        && profile.photoUploadedAt
        ? profile.photoUploadedAt
        : null;

      return {
        athlete_id: row.athlete_id,
        account_id: row.account_id,
        full_name: row.full_name,
        initials: initialsFor(row.full_name),
        ring_name: decideRingName(subject, relationship, now),
        corner: normalizeCorner(profile?.corner),
        photo_available: portrait.show === 'photo' && Boolean(row.account_id),
        is_mine: row.coach_id === principal.accountId,
        ...(portraitPendingSince ? { portrait_pending_since: portraitPendingSince } : {}),
      };
    });

    return NextResponse.json({ ok: true, items }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
