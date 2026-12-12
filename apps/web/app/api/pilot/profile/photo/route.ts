import { createHash } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { deletePilotProfilePhoto, uploadPilotProfilePhoto } from '@/src/server/pilot/blob';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { clearPhoto, getAccountProfile, markPhotoRemovedBySelf, setPhoto } from '@/src/server/pilot/profileDb';
import {
  describeProfilePhotoUpload,
  stripPhotoMetadata,
  validateProfilePhotoContent,
  validateProfilePhotoTransport,
} from '@/src/server/pilot/profilePhotoPolicy';
import {
  enforceShadowRateLimit,
  resolveShadowRateLimit,
  shadowRateLimitMessage,
  ShadowRateLimitExceeded,
} from '@/src/server/pilot/shadowRateLimit';

export const runtime = 'nodejs';

/**
 * Upload your own portrait.
 *
 * The route deliberately takes no account id. A member uploads their own face
 * and nobody else's -- a coach cannot upload a photograph of an athlete, and a
 * guardian cannot upload one of their child. That is a policy decision, not an
 * oversight: a portrait is a thing you put up about yourself, and letting an
 * adult publish a picture of a child from a form that never showed the child
 * the picture is the wrong shape for this platform. Staff can TAKE ONE DOWN
 * (see DELETE and /photo/review), which is the direction that needs to be easy.
 *
 * Every role uploads through here -- coach, parent, athlete, staff, admin --
 * because "who's in your corner" only works if the coach has a face too.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);

    const transport = validateProfilePhotoTransport(request.headers);
    if (!transport.ok) {
      return NextResponse.json({ ok: false, error: transport.error }, { status: transport.status });
    }

    await enforceShadowRateLimit({
      organizationId: principal.organizationId,
      accountId: principal.accountId,
      ...resolveShadowRateLimit('shadow_upload'),
    });

    const formData = await request.formData();
    const uploaded = formData.get('photo');
    if (!(uploaded instanceof File)) {
      return NextResponse.json({ ok: false, error: 'Missing photo upload.' }, { status: 400 });
    }

    const descriptor = describeProfilePhotoUpload(uploaded);
    if (!descriptor) {
      return NextResponse.json(
        { ok: false, error: 'Only bounded JPEG and PNG photos are accepted.' },
        { status: 415 },
      );
    }

    const uploadBytes = new Uint8Array(await uploaded.arrayBuffer());
    const validation = validateProfilePhotoContent(descriptor, uploadBytes);
    if (!validation.ok || !validation.dimensions) {
      return NextResponse.json(
        { ok: false, error: validation.error },
        { status: validation.status ?? 415 },
      );
    }

    // Strip before storing, never after. A portrait that reaches the container
    // with its EXIF intact has already leaked the coordinates it was taken at,
    // and a later cleanup pass cannot un-store it.
    const storedBytes = stripPhotoMetadata(descriptor.contentType, uploadBytes);
    const contentSha256 = createHash('sha256').update(storedBytes).digest('hex');

    // Path is derived from the account, not from a random id, so one account
    // holds exactly one portrait and a replacement overwrites rather than
    // accumulating a history of a child's faces in a container.
    const accountFolder = `portrait/${principal.organizationId}/${principal.accountId}/`;
    const blobPath = `${accountFolder}${descriptor.generatedFileName}`;

    // Portraits stored before audit CL-B9 are named portrait.jpg or
    // portrait.png; every upload now writes the one name above. Read what the
    // row points at now, and once the row points at the new file, delete a
    // differently-named old one: a child's earlier face must not stay in the
    // container with nothing naming it. Only a path inside this account's own
    // folder is ever deleted here. Two uploads racing each other both write
    // the same name, so neither can delete the file the other just recorded.
    // A removal whose file deletion failed still names its file (14C-F9): a
    // replacement deletes it too.
    const previous = await getAccountProfile(principal.organizationId, principal.accountId);
    const previousBlobPath = previous.photoBlobPath ?? previous.removedPhotoBlobPath;

    await uploadPilotProfilePhoto(blobPath, storedBytes, descriptor.contentType);
    await setPhoto(principal.organizationId, principal.accountId, {
      blobPath,
      contentType: descriptor.contentType,
      bytes: storedBytes.byteLength,
      width: validation.dimensions.width,
      height: validation.dimensions.height,
      sha256: contentSha256,
    });

    let previousPhotoDeleted: boolean | null = null;
    if (previousBlobPath && previousBlobPath !== blobPath && previousBlobPath.startsWith(accountFolder)) {
      // The new portrait is already stored and recorded; a storage failure
      // here must not report the upload as failed. It is recorded instead, so
      // the leftover file is findable from the audit trail.
      previousPhotoDeleted = await deletePilotProfilePhoto(previousBlobPath).then(() => true, () => false);
    }

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'account_profile_photo',
      entity_id: principal.accountId,
      details: {
        action: 'photo_uploaded',
        content_type: descriptor.contentType,
        stored_bytes: storedBytes.byteLength,
        width: validation.dimensions.width,
        height: validation.dimensions.height,
        metadata_stripped_bytes: uploadBytes.byteLength - storedBytes.byteLength,
        review_state: 'pending_review',
        ...(previousPhotoDeleted === null ? {} : { previous_photo_deleted: previousPhotoDeleted }),
      },
      shadow_mirror: false,
    });

    return NextResponse.json(
      {
        ok: true,
        review_state: 'pending_review',
        width: validation.dimensions.width,
        height: validation.dimensions.height,
        stored_bytes: storedBytes.byteLength,
        // Say what actually happens next, rather than reporting success and
        // leaving the member to work out why nobody can see it.
        message: 'Uploaded. Only you can see it until a coach or an administrator releases it.',
      },
      { status: 202 },
    );
  } catch (error) {
    if (error instanceof ShadowRateLimitExceeded) {
      return NextResponse.json(
        { ok: false, error: shadowRateLimitMessage(error.retryAfterSeconds, 'photo upload') },
        { status: 429, headers: { 'Retry-After': String(error.retryAfterSeconds) } },
      );
    }
    return jsonError(error);
  }
}

/**
 * Remove your own portrait. The bytes go, not a flag.
 *
 * THE REMOVAL NAMES THE PHOTO IT REMOVES (HALFSAVE-1, 14C-F9): photo_version,
 * the upload time profile/me gave the screen. The blob path is account-stable,
 * so removing "whatever is there" could delete a replacement uploaded at the
 * same moment. A photo that is no longer the one named (replaced, or none on
 * file) is 409, and nothing is deleted or recorded.
 *
 * In order: the named photo becomes 'removed' (no reader names or serves it
 * from then on), then the file is deleted, then the row lets go of the path.
 * A deletion that fails leaves the row 'removed' and still naming the file,
 * so the deleted-data purge finds it and the member's next Remove retries
 * it; the audit row says so (photo_bytes_deleted: false), as an upload's
 * failed clean-up does (previous_photo_deleted, above).
 */
export async function DELETE(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    const body = (await request.json().catch(() => null)) as { photo_version?: unknown } | null;
    const version = body?.photo_version;
    if (typeof version !== 'string' || version.length === 0) {
      return NextResponse.json({ ok: false, error: 'Missing photo_version: say which photo to remove.' }, { status: 400 });
    }
    const replaced = NextResponse.json(
      { ok: false, error: 'That photo is no longer the one on file. Look again before removing.' },
      { status: 409 },
    );
    const profile = await getAccountProfile(principal.organizationId, principal.accountId);
    const blobPath = profile.photoBlobPath ?? profile.removedPhotoBlobPath;
    if (!blobPath || profile.photoUploadedAt !== version) return replaced;
    if (!(await markPhotoRemovedBySelf(principal.organizationId, principal.accountId, version, profile.photoSha256))) {
      return replaced;
    }

    // Read again just before the file goes: the path is account-stable, so an
    // upload that landed since the mark has put the NEW photo's bytes there.
    // That upload replaced the named photo (bytes and row), so nothing is
    // deleted. An upload still between its file write and its row write is
    // not visible here; that narrow window stays (the plan says so).
    const current = await getAccountProfile(principal.organizationId, principal.accountId);
    if (current.photoReviewState !== 'removed' || current.photoUploadedAt !== version || !current.removedPhotoBlobPath) {
      return replaced;
    }

    const deleted = await deletePilotProfilePhoto(blobPath).then(() => true, () => false);
    if (deleted) {
      // Guarded on the same photo: a replacement since is left as it is.
      const cleared = await clearPhoto(
        principal.organizationId, principal.accountId, 'removed', principal.accountId,
        'removed', version, profile.photoSha256 ?? undefined,
      );
      if (!cleared) {
        const after = await getAccountProfile(principal.organizationId, principal.accountId);
        // Another Remove of the same photo finished it first and wrote its audit row.
        if (after.photoReviewState === 'removed' && !after.removedPhotoBlobPath && after.photoUploadedAt === version) {
          return NextResponse.json({ ok: true });
        }
        console.error({ event: 'pilot-profile-photo-removal-overlapped-upload' });
      }
    }

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'account_profile_photo',
      entity_id: principal.accountId,
      details: { action: 'photo_removed_by_self', ...(deleted ? {} : { photo_bytes_deleted: false }) },
      shadow_mirror: false,
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}
