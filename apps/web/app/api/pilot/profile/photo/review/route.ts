import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { deletePilotProfilePhoto } from '@/src/server/pilot/blob';
import { query } from '@/src/server/pilot/db';
import { ForbiddenError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  assertViewerMayReachSubject,
  clearPhoto,
  getAccountProfile,
  getSubjectIdentity,
  releasePhoto,
  resolveRelationship,
} from '@/src/server/pilot/profileDb';

export const runtime = 'nodejs';

/**
 * THE EXIT FROM PENDING.
 *
 * A portrait is born 'pending_review' and only its own uploader can see it
 * until somebody moves it. This is that somebody: an organization admin, or one
 * of the athlete's own coaches.
 *
 * The video pipeline shipped a quarantine state with no exit in the codebase
 * and every upload died in it. This route exists so that cannot happen here --
 * the state has a door and the door has a person behind it.
 *
 * WHY A HUMAN AND NOT A SCANNER. The platform cannot tell whether a photograph
 * of a child is an appropriate photograph of a child. No classifier this
 * project could honestly ship would, and one that claimed to would be worse
 * than none, because everyone downstream would believe it. The gym is small,
 * the coaches know the members, and a coach looking at a picture is the only
 * review that means anything.
 *
 * 'block' takes the bytes with it. A blocked photograph that stays in the
 * container is a photograph somebody with the storage key can still see, and
 * the whole point of blocking it was that it should not exist here.
 *
 * WHO REACHES THIS, AND THROUGH WHICH SCREEN.
 *
 * The gate below admits organization admins, an athlete's coaches (since issue
 * #1480 C2 every coach of the athlete's gym), and the account itself.
 *
 *   - Coaches decide here from /coach/portrait-review (lane PRIV).
 *     OD-2026-12-03-015: "A: Build the coach screen (Recommended)", which replaces the
 *     owner decision of 2026-08-29 that portrait review stays admin-only, for
 *     the screen. The screen lists from profile/roster, shows the photograph
 *     through admin/portrait-review/photo/[accountId] (which records the look),
 *     and sends its decision here.
 *   - Organization admins decide from /admin/portrait-review, which calls the
 *     SIBLING route (api/pilot/admin/portrait-review), not this one. T-004
 *     built that console and narrowed its own actor to organization admin.
 *   - A staff member's own portrait (self) still has no screen; the route
 *     keeps admitting it (OD-2026-10-06-005, CL-A20).
 *
 * The screen changed nothing below: the role line, the relationship check,
 * the look required before a non-self release and the write bound to the
 * photograph are the rules the coach screen runs on (OD-2026-10-09-002;
 * OD-2026-10-12-016 status note Q5).
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'admin', 'coach']);

    const body = (await request.json().catch(() => null)) as
      | { account_id?: unknown; decision?: unknown; expected_state?: unknown }
      | null;
    const accountId = typeof body?.account_id === 'string' ? body.account_id.trim() : '';
    const decision = body?.decision;
    if (!accountId) {
      return NextResponse.json({ ok: false, error: 'account_id is required.' }, { status: 400 });
    }
    if (decision !== 'release' && decision !== 'block') {
      return NextResponse.json({ ok: false, error: 'decision must be "release" or "block".' }, { status: 400 });
    }

    // WHICH STATE THE REVIEWER ACTED ON (lane FIX-PRIV item 1; reopened Q1 A,
    // OVERWATCH comment 7445894278 on #2460). Absent, it is 'pending_review':
    // the coach screen sends nothing, and a list that is minutes old cannot
    // decide a portrait somebody else already decided. 'released' is sent only
    // to take down a portrait already released -- the documented route for a
    // guardian's request (docs/capabilities/GATES.md:184-188) -- and is
    // accepted for a block only. A release is made from 'pending_review' and
    // nowhere else.
    const rawExpectedState = body?.expected_state;
    const expectedState = rawExpectedState === undefined ? 'pending_review' : rawExpectedState;
    if (expectedState !== 'pending_review' && expectedState !== 'released') {
      return NextResponse.json(
        { ok: false, error: 'expected_state must be "pending_review" or "released".' },
        { status: 400 },
      );
    }
    if (decision === 'release' && expectedState !== 'pending_review') {
      return NextResponse.json(
        { ok: false, error: 'A portrait is released only from pending review.' },
        { status: 400 },
      );
    }

    const identity = await getSubjectIdentity(principal.organizationId, accountId);
    if (!identity) return hiddenNotFound();

    try {
      await assertViewerMayReachSubject(principal, identity);
    } catch {
      return hiddenNotFound();
    }

    // A coach may review the portraits of the athletes they coach -- since
    // issue #1480 C2 every athlete of their own gym ("Any coach all coaches
    // coach all athletes") -- and their own. A release still needs a look at
    // this photograph first (lane W7). The organization admin is admitted by
    // role; anyone else resolves outside the circle and gets the hidden 404.
    const relationship = await resolveRelationship(principal, identity, principal.organizationId);
    const mayReview = isOrganizationAdminRole(principal.role)
      || relationship === 'coach_of_subject'
      || relationship === 'self';
    if (!mayReview) return hiddenNotFound();

    const profile = await getAccountProfile(principal.organizationId, accountId);
    if (!profile.photoBlobPath) return hiddenNotFound();

    // THE DECISION IS BOUND TO THE PHOTOGRAPH IT WAS MADE ABOUT.
    //
    // The read above is what the reviewer acted on; without carrying it into
    // the WHERE clause, the write lands on whatever the row holds by the time
    // it runs. A member may replace their portrait at any moment, and setPhoto
    // sends a replacement back to 'pending_review' -- so between this read and
    // an unguarded UPDATE:
    //
    //   release -- flips a photograph NOBODY HAS LOOKED AT to 'released',
    //     attributed to this reviewer. decidePortrait shows a released
    //     portrait of a minor to their coaches and guardians; the human review
    //     this route exists to be is defeated in one statement.
    //   block -- deletes the blob the reviewer read while nulling the row's
    //     path, stranding the replacement's bytes in the container with
    //     nothing referencing them and no path left that can remove them,
    //     against this route's own promise that a block takes the bytes with
    //     it.
    //
    // Both halves of the CAS ride on the UPDATE: the state, and
    // photo_uploaded_at, which is the photograph's identity (the blob path is
    // deliberately account-stable, so it does NOT move on a replacement --
    // see setPhoto). Zero rows matched is the denial. The sibling admin
    // console (admin/portrait-review) guards its approve on both halves and
    // its reject on the state half only; this route guards both decisions on
    // both. The shape is the one video/[videoId]/release uses, repeating its
    // state predicate on the write.
    //
    // The state half is the state the reviewer said they acted on
    // (expectedState above), never the state this read returned (lane
    // FIX-PRIV item 1; reopened Q1 A, OVERWATCH comment 7445894278 on #2460).
    // A reviewer's list can be minutes old. Matched against the state as
    // read, a stale "block" on a portrait another reviewer had already
    // released deleted it, and a stale "release" re-recorded the reviewer.
    // Now a click made on a pending portrait that another reviewer has since
    // released gets the 409 below; one they have since blocked holds no
    // photograph and already got the hidden 404 above. Either way nothing is
    // written. A takedown says it means a released portrait.
    //
    // Block CASes FIRST and deletes only after it has won, so a reviewer who
    // loses the race never destroys bytes another decision is still using.
    //
    // A row holding a photograph with no photo_uploaded_at has no identity to
    // bind, so there is no safe decision to record about it: refuse rather
    // than fall back to the state guard alone, the same way the admin console
    // fails closed on a null attestation. setPhoto has always stamped this
    // column, so no row any current write path produces reaches here.
    if (profile.photoUploadedAt === null) {
      return NextResponse.json(
        {
          ok: false,
          error: 'This portrait cannot be decided on: the record does not say which photograph it is.',
        },
        { status: 409 },
      );
    }

    // A RELEASE NEEDS THE PHOTOGRAPH'S CONTENT HASH (lane FIX-PRIV item 2; Q2 A,
    // OVERWATCH comment 7445501925 on #2458). photo_uploaded_at says WHEN the
    // record moved to a photograph; photo_sha256 says WHICH BYTES it is. The
    // look route serves, and attests, only bytes that hash to it, and the CAS
    // below binds the release to it. A row without one cannot be bound to the
    // bytes anybody saw, so it is not released from here: the member uploads it
    // again. Block is not refused for it, because refusing is never slowed.
    if (decision === 'release' && profile.photoSha256 === null) {
      return NextResponse.json(
        {
          ok: false,
          // The same words as the null photo_uploaded_at refusal above: no
          // new text reaches a reviewer (lane rule: no new warnings).
          error: 'This portrait cannot be decided on: the record does not say which photograph it is.',
        },
        { status: 409 },
      );
    }

    // A RELEASE BY ANYONE BUT THE PORTRAIT'S OWNER IS ATTESTED (lane W7, FT-7).
    //
    // Releasing a portrait of somebody else -- a coach releasing their own
    // athlete's face, an admin deciding from here instead of the console --
    // has to rest on the reviewer having LOOKED at this photograph. The only
    // server-verifiable record of a look is the 'portrait_review_image_viewed'
    // row admin/portrait-review/photo/[accountId] writes before serving the
    // bytes, carrying the exact photo_uploaded_at it served. The probe is the
    // console's own (admin/portrait-review/route.ts): same actor, same
    // subject, EQUALITY on the photograph's identity, so a look at a
    // replaced photo attests nothing. photo_uploaded_at then rides into
    // releasePhoto's CAS below, closing the gap after the probe. The look must
    // also name the bytes it served (photo_sha256, FIX-PRIV item 2): a look
    // recorded before that existed, or at other bytes, attests nothing.
    //
    // 'self' is exempt: a staff member releasing their OWN portrait has
    // already seen it, and OD-2026-10-06-005 (CL-A20, "Leave as is") keeps
    // that. Only staff roles pass requireRole above, so 'self' is a staff
    // login. That login is a child only if a minor athlete's account was
    // given a staff role, which the account writes are meant to refuse.
    // Block is never gated: refusing is never slowed.
    if (decision === 'release' && relationship !== 'self') {
      const viewed = await query<{ audit_id: string }>(
        `select audit_id
         from pilot.audit_events
         where organization_id = $1
           and actor_account_id = $2
           and entity_type = 'account_profile_photo'
           and entity_id = $3
           and details->>'action' = 'portrait_review_image_viewed'
           and details->>'photo_uploaded_at' = $4
           and details->>'photo_sha256' = $5
         limit 1`,
        [
          principal.organizationId,
          principal.accountId,
          accountId,
          profile.photoUploadedAt,
          profile.photoSha256,
        ],
      );
      if (viewed.length === 0) {
        throw new ForbiddenError('Forbidden: release requires viewing the current photo first');
      }
    }

    const applied = decision === 'release'
      ? await releasePhoto(
          principal.organizationId,
          accountId,
          principal.accountId,
          'pending_review',
          profile.photoUploadedAt,
          profile.photoSha256 ?? undefined,
        )
      : await clearPhoto(
          principal.organizationId,
          accountId,
          'blocked',
          principal.accountId,
          expectedState,
          profile.photoUploadedAt,
          profile.photoSha256 ?? undefined,
        );

    if (!applied) {
      return NextResponse.json(
        {
          ok: false,
          error: 'This portrait changed before your decision was recorded. Reload and look at it again.',
        },
        { status: 409 },
      );
    }

    if (decision === 'block') {
      await deletePilotProfilePhoto(profile.photoBlobPath);
    }

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'account_profile_photo',
      entity_id: accountId,
      details: { action: decision === 'release' ? 'photo_released' : 'photo_blocked' },
      shadow_mirror: false,
    });

    return NextResponse.json({ ok: true, review_state: decision === 'release' ? 'released' : 'blocked' });
  } catch (error) {
    return jsonError(error);
  }
}
