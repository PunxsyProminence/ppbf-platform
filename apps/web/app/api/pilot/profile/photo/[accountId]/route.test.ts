import { createHash } from 'node:crypto';

import { NextRequest } from 'next/server';

import { GET } from './route';
import { downloadPilotProfilePhoto } from '@/src/server/pilot/blob';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  assertViewerMayReachSubject,
  getAccountProfile,
  getSubjectIdentity,
  resolveRelationship,
} from '@/src/server/pilot/profileDb';

/**
 * THE RELEASED READ SERVES ONLY THE BYTES THAT WERE RELEASED (lane FIX-PRIV
 * item 2).
 *
 * The upload overwrites the account-stable blob before the row moves to the
 * new photograph (profile/photo/route.ts). Until the row moves -- and for good
 * if that write fails -- a row still 'released' points at bytes nobody
 * reviewed. These pin that such bytes are not served, that a row with no hash
 * is served as today (Q2 A, OVERWATCH comment 7445501925 on #2458), and that a
 * person's own portrait is not checked (lane FIX-PRIV plan, PR #2458, item 2).
 *
 * The reads are faked; toProfileSubject and decidePortrait are the real ones,
 * so who may see the photograph at all is decided by the real rule.
 */
jest.mock('@/src/server/pilot/profileDb', () => {
  const actual = jest.requireActual('@/src/server/pilot/profileDb');
  return {
    toProfileSubject: actual.toProfileSubject,
    getSubjectIdentity: jest.fn(),
    getAccountProfile: jest.fn(),
    assertViewerMayReachSubject: jest.fn(),
    resolveRelationship: jest.fn(),
  };
});
jest.mock('@/src/server/pilot/blob', () => ({ downloadPilotProfilePhoto: jest.fn() }));
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

const mockPrincipal = jest.mocked(requirePrincipal);
const mockIdentity = jest.mocked(getSubjectIdentity);
const mockProfile = jest.mocked(getAccountProfile);
const mockReach = jest.mocked(assertViewerMayReachSubject);
const mockRelationship = jest.mocked(resolveRelationship);
const mockDownload = jest.mocked(downloadPilotProfilePhoto);

const ORG = 'org-a';
const SUBJECT = 'acct-athlete';
const RELEASED_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x51]);
// Computed for real, the way the upload route computes it.
const RELEASED_SHA256 = createHash('sha256').update(RELEASED_BYTES).digest('hex');
const UNREVIEWED_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x52]);

function profile(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: ORG,
    accountId: SUBJECT,
    nickname: null,
    nicknameClearedAt: null,
    corner: 'none',
    program: 'unstated',
    photoBlobPath: `portrait/${ORG}/${SUBJECT}/portrait.jpg`,
    photoContentType: 'image/jpeg',
    photoReviewState: 'released',
    photoUploadedAt: '2026-08-10 09:00:00.123456+00',
    photoSha256: RELEASED_SHA256,
    ...overrides,
  } as never;
}

function request(): NextRequest {
  return new NextRequest(`https://ppbf.example/api/pilot/profile/photo/${SUBJECT}`);
}

function routeParams() {
  return { params: Promise.resolve({ accountId: SUBJECT }) };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrincipal.mockResolvedValue({ accountId: 'acct-coach', role: 'coach', organizationId: ORG, athleteId: null } as never);
  mockIdentity.mockResolvedValue({
    accountId: SUBJECT,
    fullName: 'Sample Athlete',
    athleteId: 'ath-1',
    dob: '2014-05-02',
    coachAccountId: 'acct-coach',
    memberSince: '2026-01-01T00:00:00Z',
  } as never);
  mockReach.mockResolvedValue(undefined);
  mockRelationship.mockResolvedValue('coach_of_subject');
  mockProfile.mockResolvedValue(profile());
  mockDownload.mockResolvedValue(RELEASED_BYTES);
});

describe('GET /api/pilot/profile/photo/[accountId] -- only the released bytes (FIX-PRIV item 2)', () => {
  test('the released bytes are served to the athlete\'s coach', async () => {
    const response = await GET(request(), routeParams());

    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(RELEASED_BYTES)).toBe(true);
  });

  test('bytes that do not hash to the released row are not served: the viewer gets the plate', async () => {
    mockDownload.mockResolvedValueOnce(UNREVIEWED_BYTES);

    const response = await GET(request(), routeParams());

    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Type')).not.toBe('image/jpeg');
  });

  test('the same for a guardian', async () => {
    mockPrincipal.mockResolvedValueOnce({ accountId: 'acct-parent', role: 'parent', organizationId: ORG, athleteId: null } as never);
    mockRelationship.mockResolvedValueOnce('guardian_of_subject');
    mockDownload.mockResolvedValueOnce(UNREVIEWED_BYTES);

    const response = await GET(request(), routeParams());

    expect(response.status).toBe(404);
  });

  test('a released row with no hash is served as today (Q2 A)', async () => {
    mockProfile.mockResolvedValueOnce(profile({ photoSha256: null }));
    mockDownload.mockResolvedValueOnce(UNREVIEWED_BYTES);

    const response = await GET(request(), routeParams());

    expect(response.status).toBe(200);
  });

  test('a person\'s own upload is theirs to see, pending and unchecked', async () => {
    mockPrincipal.mockResolvedValueOnce({ accountId: SUBJECT, role: 'athlete', organizationId: ORG, athleteId: 'ath-1' } as never);
    mockRelationship.mockResolvedValueOnce('self');
    mockProfile.mockResolvedValueOnce(profile({ photoReviewState: 'pending_review' }));
    mockDownload.mockResolvedValueOnce(UNREVIEWED_BYTES);

    const response = await GET(request(), routeParams());

    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(UNREVIEWED_BYTES)).toBe(true);
  });

  test('a portrait the viewer may not see is not even downloaded', async () => {
    mockProfile.mockResolvedValueOnce(profile({ photoReviewState: 'pending_review' }));

    const response = await GET(request(), routeParams());

    expect(response.status).toBe(404);
    expect(mockDownload).not.toHaveBeenCalled();
  });
});
