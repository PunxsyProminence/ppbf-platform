import { type NextRequest } from 'next/server';

import { downloadPilotProfilePhoto } from '@/src/server/pilot/blob';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  coachNameForViewer,
  portraitBytesResponse,
  resolveCardSubjectAccountId,
} from '@/src/server/pilot/profileCardSubject';
import {
  assertViewerMayReachSubject,
  getAccountProfile,
  getSubjectIdentity,
  resolveRelationship,
  toProfileSubject,
} from '@/src/server/pilot/profileDb';
import { isFamilyViewer } from '@/src/server/pilot/profileIdentity';
import { photoBytesMatchRecord } from '@/src/server/pilot/profilePhotoIdentity';
import { decidePortrait } from '@/src/server/pilot/profileVisibility';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * THE FACE OF THE COACH IN A CARD'S CORNER, ADDRESSED BY THE CARD.
 *
 * Families see a coach's display name, never the internal account id
 * (OD-2026-10-06-025 ruling 2), so an athlete's or parent's fight card carries
 * coachAccountId: null and cannot name /api/pilot/profile/photo/<coach>. This
 * route takes the same handle the card does (account_id or athlete_id, or
 * nothing for your own card) and finds the coach on the server.
 *
 * TWO SUBJECTS, GATED IN ORDER, EVERY REFUSAL THE SAME 404:
 *
 *   1. The card's subject, exactly as /api/pilot/profile/card gates it:
 *      assertViewerMayReachSubject, then a relationship that is not 'none'.
 *      A viewer who could not open the card cannot reach its coach's face
 *      through it.
 *   2. The coach, from the VIEWER's standpoint: resolveRelationship and
 *      decidePortrait on the coach's own record, the same decision the card
 *      route makes for coachPhotoAvailable and profile/photo/[accountId]
 *      makes for anyone asking by id.
 *
 * Nothing here names the coach in the response: no id in a header, no
 * redirect to the id route. The bytes and the shared portrait headers only.
 *
 * The request also carries coach_name, the name the card displayed, and the
 * portrait is served only while that is still the coach of record's name for
 * this viewer (below). A staff card also carries coach_account_id, checked the
 * same way; a family card carries no account id.
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    const accountId = await resolveCardSubjectAccountId(principal, new URL(request.url));
    if (!accountId) return hiddenNotFound();

    const identity = await getSubjectIdentity(principal.organizationId, accountId);
    if (!identity) return hiddenNotFound();

    try {
      await assertViewerMayReachSubject(principal, identity);
    } catch {
      return hiddenNotFound();
    }

    const relationship = await resolveRelationship(principal, identity, principal.organizationId);
    if (relationship === 'none') return hiddenNotFound();

    if (!identity.coachAccountId) return hiddenNotFound();
    const coachIdentity = await getSubjectIdentity(principal.organizationId, identity.coachAccountId);
    if (!coachIdentity) return hiddenNotFound();
    // The same reach check profile/photo/[accountId] runs on whoever it is
    // asked for, so this route never admits less narrowly than that one. For
    // a coach account with no athlete record it passes; nothing stops
    // athletes.coach_id naming an account that has one, and then it is the
    // athlete boundary that decides, as it would by id.
    try {
      await assertViewerMayReachSubject(principal, coachIdentity);
    } catch {
      return hiddenNotFound();
    }

    // BOUND TO THE COACH THE CARD SHOWS. The card names its coach; this
    // address names only the card, so if the athlete is reassigned between
    // the card loading and this (lazy) image loading, the face served would be
    // the new coach's under the old coach's name. The card sends the name it
    // shows; the name the same viewer would be shown for the coach of record
    // now must match it, or the plate is shown. The name is what the viewer
    // already holds, so the check names no one new (Codex review, #1490).
    const shown = new URL(request.url).searchParams;
    if ((shown.get('coach_name') ?? '') !== await coachNameForViewer(principal, coachIdentity)) return hiddenNotFound();
    // A name is not an identity: every unnamed coach reads "Gym member" to
    // staff (A-016). A staff card holds the coach's account id and sends it.
    if (!isFamilyViewer(principal.role) && shown.get('coach_account_id') !== coachIdentity.accountId) {
      return hiddenNotFound();
    }

    const coachProfile = await getAccountProfile(principal.organizationId, coachIdentity.accountId);
    const coachRelationship = await resolveRelationship(principal, coachIdentity, principal.organizationId);
    const decision = decidePortrait(
      toProfileSubject(coachIdentity, coachProfile),
      coachRelationship,
      new Date(),
    );
    if (decision.show !== 'photo' || !coachProfile.photoBlobPath) return hiddenNotFound();

    const bytes = await downloadPilotProfilePhoto(coachProfile.photoBlobPath);
    // NOT THE BYTES THE RELEASE WAS ABOUT (lane FIX-PRIV item 2). The upload
    // overwrites the account-stable blob before the row leaves 'released', so
    // these bytes can be a newer upload nobody reviewed: mid-upload, or for
    // good if the row write failed. Bytes that do not hash to the row's
    // photo_sha256 are not served; the caller shows the plate. A row with no
    // hash is served as today (Q2 A, OVERWATCH comment 7445501925 on #2458),
    // and a viewer's own portrait is not checked: a person's own upload is
    // theirs to see (lane FIX-PRIV plan, PR #2458, item 2).
    if (
      coachRelationship !== 'self'
      && coachProfile.photoSha256 !== null
      && !photoBytesMatchRecord(bytes, coachProfile.photoSha256)
    ) {
      return hiddenNotFound();
    }
    return portraitBytesResponse(bytes, coachProfile.photoContentType);
  } catch (error) {
    return jsonError(error);
  }
}
