import { NextRequest } from 'next/server';

import { DELETE, POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { deletePilotProfilePhoto, uploadPilotProfilePhoto } from '@/src/server/pilot/blob';
import { clearPhoto, getAccountProfile, markPhotoRemovedBySelf, setPhoto } from '@/src/server/pilot/profileDb';
import { describeProfilePhotoUpload } from '@/src/server/pilot/profilePhotoPolicy';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/blob', () => ({
  uploadPilotProfilePhoto: jest.fn().mockResolvedValue(undefined),
  deletePilotProfilePhoto: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/profileDb', () => ({
  getAccountProfile: jest.fn(),
  setPhoto: jest.fn().mockResolvedValue(undefined),
  clearPhoto: jest.fn().mockResolvedValue(undefined),
  markPhotoRemovedBySelf: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/shadowRateLimit', () => {
  const actual = jest.requireActual('@/src/server/pilot/shadowRateLimit');
  return { ...actual, enforceShadowRateLimit: jest.fn().mockResolvedValue(undefined) };
});

/* The image checks have their own suite (profilePhotoPolicy.test.ts). Here the
   descriptor stays REAL -- it picks the stored name, which is the whole of
   CL-B9 -- and only the byte-level checks are doubled. */
jest.mock('@/src/server/pilot/profilePhotoPolicy', () => {
  const actual = jest.requireActual('@/src/server/pilot/profilePhotoPolicy');
  return {
    ...actual,
    validateProfilePhotoTransport: jest.fn().mockReturnValue({ ok: true }),
    validateProfilePhotoContent: jest.fn().mockReturnValue({ ok: true, dimensions: { width: 400, height: 400 } }),
    stripPhotoMetadata: jest.fn((_type: string, bytes: Uint8Array) => bytes),
  };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockGetAccountProfile = getAccountProfile as jest.Mock;
const mockSetPhoto = setPhoto as jest.Mock;
const mockDelete = deletePilotProfilePhoto as jest.Mock;
const mockUpload = uploadPilotProfilePhoto as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

const member: PilotPrincipal = {
  accountId: 'kid-1',
  role: 'athlete',
  organizationId: 'org-1',
  athleteId: 'ath-1',
  sessionToken: 'token',
  authProvider: 'ppbf_local',
};

function photoRequest(name: string, type: string) {
  const formData = new FormData();
  formData.append('photo', new File([new Uint8Array(64).fill(7)], name, { type }));
  return new NextRequest('http://localhost/api/pilot/profile/photo', { method: 'POST', body: formData });
}

function existingPhoto(blobPath: string | null) {
  mockGetAccountProfile.mockResolvedValue({ photoBlobPath: blobPath });
}

/*
 * Audit CL-B9. The stored name used to follow the type, so a JPEG replaced by
 * a PNG (or the reverse) wrote a second file and the first -- a child's
 * earlier face, possibly one a reviewer would have blocked -- stayed in the
 * container with nothing pointing at it. Now there is one name, and a
 * portrait stored under an old name is deleted once the row has moved off it.
 */
describe('POST /api/pilot/profile/photo -- replacing a portrait', () => {
  test('the stored name does not depend on the type, so a replacement always overwrites', () => {
    expect(describeProfilePhotoUpload({ name: 'a.jpg', type: 'image/jpeg', size: 10 })?.generatedFileName).toBe('portrait');
    expect(describeProfilePhotoUpload({ name: 'a.png', type: 'image/png', size: 10 })?.generatedFileName).toBe('portrait');
  });

  test('a PNG and a JPEG both land on the one path, with the type in the header', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member).mockResolvedValueOnce(member);
    existingPhoto(null);

    await POST(photoRequest('me.png', 'image/png'));
    await POST(photoRequest('me.jpg', 'image/jpeg'));

    expect(mockUpload).toHaveBeenNthCalledWith(1, 'portrait/org-1/kid-1/portrait', expect.anything(), 'image/png');
    expect(mockUpload).toHaveBeenNthCalledWith(2, 'portrait/org-1/kid-1/portrait', expect.anything(), 'image/jpeg');
    expect(mockSetPhoto).toHaveBeenLastCalledWith('org-1', 'kid-1', expect.objectContaining({
      blobPath: 'portrait/org-1/kid-1/portrait',
      contentType: 'image/jpeg',
    }));
  });

  test("the previous path is read for the uploader's own account, nobody else's", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member);
    existingPhoto(null);

    await POST(photoRequest('me.png', 'image/png'));

    expect(mockGetAccountProfile).toHaveBeenCalledWith('org-1', 'kid-1');
  });

  test('a portrait stored under the old .jpg name is deleted after the row moves to the new name', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member);
    existingPhoto('portrait/org-1/kid-1/portrait.jpg');

    const res = await POST(photoRequest('me.png', 'image/png'));

    expect(res.status).toBe(202);
    expect(mockUpload).toHaveBeenCalledWith('portrait/org-1/kid-1/portrait', expect.anything(), 'image/png');
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith('portrait/org-1/kid-1/portrait.jpg');
    // Order: the old file goes only once nothing points at it.
    expect(mockSetPhoto.mock.invocationCallOrder[0]).toBeLessThan(mockDelete.mock.invocationCallOrder[0]);
  });

  test('a portrait stored under the old .png name is deleted too', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member);
    existingPhoto('portrait/org-1/kid-1/portrait.png');

    await POST(photoRequest('me.jpg', 'image/jpeg'));

    expect(mockDelete).toHaveBeenCalledWith('portrait/org-1/kid-1/portrait.png');
  });

  test('already on the one name: the upload overwrote it, so nothing is deleted', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member);
    existingPhoto('portrait/org-1/kid-1/portrait');

    const res = await POST(photoRequest('me.png', 'image/png'));

    expect(res.status).toBe(202);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockAudit.mock.calls[0][0].details).not.toHaveProperty('previous_photo_deleted');
  });

  test('first portrait: nothing to delete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member);
    existingPhoto(null);

    await POST(photoRequest('me.png', 'image/png'));

    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('a stored path outside this account\'s own folder is never deleted from here', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member);
    existingPhoto('portrait/org-1/someone-else/portrait.jpg');

    await POST(photoRequest('me.png', 'image/png'));

    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('if the old file cannot be deleted, the new portrait still stands and the audit says so', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member);
    existingPhoto('portrait/org-1/kid-1/portrait.jpg');
    mockDelete.mockRejectedValueOnce(new Error('storage down'));

    const res = await POST(photoRequest('me.png', 'image/png'));

    expect(res.status).toBe(202);
    expect(mockSetPhoto).toHaveBeenCalledTimes(1);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ previous_photo_deleted: false }),
    }));
  });

  test('a successful replacement records that the old file went', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(member);
    existingPhoto('portrait/org-1/kid-1/portrait.jpg');

    await POST(photoRequest('me.png', 'image/png'));

    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ previous_photo_deleted: true }),
    }));
  });
});

/*
 * HALFSAVE-1, 14C-F9: a self-removal names the photo it removes. The path is
 * account-stable, so an unguarded removal could delete a replacement uploaded
 * at the same moment. The photo goes 'removed' first (no reader names it), the
 * file second, the path last; a failed deletion leaves the path for the purge
 * and a second Remove.
 */
describe('DELETE /api/pilot/profile/photo -- a removal names its photo', () => {
  const VERSION = '2026-12-12 04:00:00.123456+00';
  const PATH = 'portrait/org-1/kid-1/portrait';
  const mockMark = markPhotoRemovedBySelf as jest.Mock;
  const mockClear = clearPhoto as jest.Mock;

  function removal(body: unknown) {
    return new NextRequest('http://localhost/api/pilot/profile/photo', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  /** The row as read before the mark, then as read after it (marked removed, path kept). */
  function onFile(overrides: Record<string, unknown> = {}, afterMark: Record<string, unknown> = {}) {
    const before = {
      photoBlobPath: PATH, removedPhotoBlobPath: null, photoUploadedAt: VERSION, photoSha256: 'abc',
      photoReviewState: 'pending_review', ...overrides,
    };
    mockGetAccountProfile.mockResolvedValueOnce(before).mockResolvedValue({
      ...before, photoBlobPath: null, removedPhotoBlobPath: before.photoBlobPath ?? before.removedPhotoBlobPath,
      photoReviewState: 'removed', ...afterMark,
    });
  }

  beforeEach(() => {
    mockGetAccountProfile.mockReset();
    mockClear.mockReset().mockResolvedValue(true);
    mockRequirePrincipal.mockResolvedValue(member);
    mockMark.mockResolvedValue(true);
    mockDelete.mockResolvedValue(undefined);
  });

  test('the named photo: marked removed, then the file deleted, then the path let go; audited as today', async () => {
    onFile();
    const response = await DELETE(removal({ photo_version: VERSION }));

    expect(response.status).toBe(200);
    expect(mockMark).toHaveBeenCalledWith('org-1', 'kid-1', VERSION, 'abc');
    expect(mockDelete).toHaveBeenCalledWith(PATH);
    expect(mockClear).toHaveBeenCalledWith('org-1', 'kid-1', 'removed', 'kid-1', 'removed', VERSION, 'abc');
    expect(mockMark.mock.invocationCallOrder[0]).toBeLessThan(mockDelete.mock.invocationCallOrder[0]);
    expect(mockDelete.mock.invocationCallOrder[0]).toBeLessThan(mockClear.mock.invocationCallOrder[0]);
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][0].details).toEqual({ action: 'photo_removed_by_self' });
  });

  test('a newer photo than the one named: 409, nothing deleted, nothing recorded', async () => {
    onFile({ photoUploadedAt: '2026-12-12 04:00:05.000001+00' });
    const response = await DELETE(removal({ photo_version: VERSION }));

    expect(response.status).toBe(409);
    expect(mockMark).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockClear).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('replaced between the read and the mark: 409, nothing deleted, nothing recorded', async () => {
    onFile();
    mockMark.mockResolvedValue(false);
    const response = await DELETE(removal({ photo_version: VERSION }));

    expect(response.status).toBe(409);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockClear).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('no photo on file: 409 and no audit row, since nothing was removed', async () => {
    onFile({ photoBlobPath: null });
    const response = await DELETE(removal({ photo_version: VERSION }));

    expect(response.status).toBe(409);
    expect(mockMark).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each([[{}], [{ photo_version: 42 }], [{ photo_version: '' }]])('a removal that names no photo (%j) is 400 and touches nothing', async (body) => {
    onFile();
    const response = await DELETE(removal(body));

    expect(response.status).toBe(400);
    expect(mockGetAccountProfile).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('the file cannot be deleted: 200, the path is kept (not let go), and the audit row says so', async () => {
    onFile();
    mockDelete.mockRejectedValue(new Error('storage down'));
    const response = await DELETE(removal({ photo_version: VERSION }));

    expect(response.status).toBe(200);
    expect(mockMark).toHaveBeenCalled();
    expect(mockClear).not.toHaveBeenCalled();
    expect(mockAudit.mock.calls[0][0].details).toEqual({ action: 'photo_removed_by_self', photo_bytes_deleted: false });
  });

  test('an upload that landed after the mark is not deleted: 409, nothing deleted, nothing recorded', async () => {
    // The re-read just before the file delete sees the new upload's row.
    onFile({}, { photoBlobPath: PATH, removedPhotoBlobPath: null, photoReviewState: 'pending_review',
      photoUploadedAt: '2026-12-12 04:00:09.000001+00' });
    const response = await DELETE(removal({ photo_version: VERSION }));

    expect(response.status).toBe(409);
    expect(mockMark).toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockClear).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('another Remove of the same photo finished first: 200 and no second audit row', async () => {
    mockClear.mockResolvedValueOnce(false);
    // The read after the refused clear: the other removal let go of the path.
    mockGetAccountProfile.mockResolvedValueOnce({ photoBlobPath: PATH, removedPhotoBlobPath: null,
      photoUploadedAt: VERSION, photoSha256: 'abc', photoReviewState: 'pending_review' })
      .mockResolvedValueOnce({ photoBlobPath: null, removedPhotoBlobPath: PATH, photoUploadedAt: VERSION,
        photoSha256: 'abc', photoReviewState: 'removed' })
      .mockResolvedValueOnce({ photoBlobPath: null, removedPhotoBlobPath: null, photoUploadedAt: VERSION,
        photoSha256: 'abc', photoReviewState: 'removed' });
    const response = await DELETE(removal({ photo_version: VERSION }));

    expect(response.status).toBe(200);
    expect(mockDelete).toHaveBeenCalledWith(PATH);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a second Remove after a failed deletion retries it on the kept path', async () => {
    // The row as profileDb reads it after the failure: removed, named to no reader, path kept.
    onFile({ photoBlobPath: null, removedPhotoBlobPath: PATH, photoReviewState: 'removed' });
    const response = await DELETE(removal({ photo_version: VERSION }));

    expect(response.status).toBe(200);
    expect(mockMark).toHaveBeenCalledWith('org-1', 'kid-1', VERSION, 'abc');
    expect(mockDelete).toHaveBeenCalledWith(PATH);
    expect(mockClear).toHaveBeenCalledWith('org-1', 'kid-1', 'removed', 'kid-1', 'removed', VERSION, 'abc');
  });

  test('an upload after a failed deletion deletes the kept file too', async () => {
    mockGetAccountProfile.mockResolvedValue({ photoBlobPath: null, removedPhotoBlobPath: 'portrait/org-1/kid-1/portrait.jpg' });
    const response = await POST(photoRequest('face.jpg', 'image/jpeg'));

    expect(response.status).toBe(202);
    expect(mockDelete).toHaveBeenCalledWith('portrait/org-1/kid-1/portrait.jpg');
  });
});
