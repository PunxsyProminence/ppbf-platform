import { createHash } from 'node:crypto';

import { NextRequest } from 'next/server';

import { GET } from './route';
import { downloadPilotProfilePhoto } from '@/src/server/pilot/blob';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { buildFightCard, FAMILY_NAME_FLOOR } from '@/src/server/pilot/profileIdentity';
import {
  assertViewerMayReachSubject,
  getAccountProfile,
  getSubjectIdentity,
  resolveRelationship,
} from '@/src/server/pilot/profileDb';

// The reads are faked; toProfileSubject and decidePortrait are the real ones,
// so "the coach's portrait is not released" is decided by the real rule.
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
jest.mock('@/src/server/pilot/db', () => ({ queryOne: jest.fn() }));
// The family name reader; what matters here is that the route compares the
// name the card showed with the one this viewer would be shown now.
jest.mock('@/src/server/pilot/achievements', () => ({
  getCoachDisplayName: jest.fn(async () => 'Coach Ray'),
}));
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
const mockQueryOne = jest.mocked(queryOne);
const mockDownload = jest.mocked(downloadPilotProfilePhoto);

const ORG = 'org-a';
const COACH = 'acct-coach-7f3a';
const ATHLETE = 'acct-athlete';
const PARENT = 'acct-parent';
const COACH_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x43]);
// The hash the upload stored for the released photograph, computed for real.
const COACH_SHA256 = createHash('sha256').update(COACH_BYTES).digest('hex');
// A newer upload that overwrote the account-stable blob while the row still
// names the released photograph (FIX-PRIV item 2).
const UNREVIEWED_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x44]);

const IDENTITIES: Record<string, unknown> = {
  [ATHLETE]: {
    accountId: ATHLETE, fullName: 'Marisol Vance', athleteId: 'ath-1', dob: '2013-04-02',
    coachAccountId: COACH, memberSince: '2026-01-01T00:00:00Z',
  },
  'acct-no-coach': {
    accountId: 'acct-no-coach', fullName: 'Devon Pike', athleteId: 'ath-2', dob: '2012-01-01',
    coachAccountId: null, memberSince: '2026-01-01T00:00:00Z',
  },
  [COACH]: {
    accountId: COACH, fullName: 'Ray Nolan', athleteId: null, dob: null,
    coachAccountId: null, memberSince: '2025-01-01T00:00:00Z',
  },
};

function profileFor(accountId: string, overrides: Record<string, unknown> = {}) {
  return {
    organizationId: ORG, accountId, nickname: null, nicknameClearedAt: null,
    corner: 'none', program: 'unstated',
    photoBlobPath: `profile/${accountId}.jpg`, photoContentType: 'image/jpeg',
    photoReviewState: 'released', photoUploadedAt: '2026-08-10 09:00:00+00',
    photoSha256: COACH_SHA256,
    ...overrides,
  } as never;
}

/** Who stands where, as the real resolveRelationship would answer it. */
const RELATIONSHIPS: Record<string, Record<string, string>> = {
  [ATHLETE]: { [ATHLETE]: 'self', [COACH]: 'subject_is_my_staff' },
  [PARENT]: { [ATHLETE]: 'guardian_of_subject', [COACH]: 'subject_is_my_staff', 'acct-no-coach': 'guardian_of_subject' },
  [COACH]: { [ATHLETE]: 'coach_of_subject', [COACH]: 'self' },
  'acct-other-parent': { [ATHLETE]: 'none', [COACH]: 'none' },
};

function principal(role: string, accountId: string, athleteId: string | null = null) {
  currentShownName = shownName(role);
  currentCoachId = role === 'athlete' || role === 'parent' ? '' : `&coach_account_id=${COACH}`;
  return { accountId, role, organizationId: ORG, athleteId } as never;
}

/** The name each viewer's card shows for the coach: families get the family reader's. */
function shownName(role: string): string {
  return role === 'athlete' || role === 'parent' ? 'Coach Ray' : 'Ray Nolan';
}

function request(query = '', coachName: string | null = null): NextRequest {
  const name = coachName ?? currentShownName;
  const join = query ? '&' : '?';
  return new NextRequest(
    `https://ppbf.example/api/pilot/profile/card/coach-photo${query}${join}coach_name=${encodeURIComponent(name)}${currentCoachId}`,
  );
}

let currentShownName = 'Coach Ray';
let currentCoachId = '';

beforeEach(() => {
  jest.clearAllMocks();
  mockIdentity.mockImplementation(async (_org, accountId) => (IDENTITIES[accountId] ?? null) as never);
  mockProfile.mockImplementation(async (_org, accountId) => profileFor(accountId));
  mockReach.mockResolvedValue(undefined);
  mockRelationship.mockImplementation(async (viewer, subject) =>
    (RELATIONSHIPS[viewer.accountId]?.[subject.accountId] ?? 'none') as never);
  mockQueryOne.mockImplementation(async (_sql, params) =>
    ((params as unknown[])[1] === 'ath-1' ? { account_id: ATHLETE } : null) as never);
  mockDownload.mockResolvedValue(COACH_BYTES);
});

async function expectCoachBytes(response: Response) {
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer()).equals(COACH_BYTES)).toBe(true);
  expect(mockDownload).toHaveBeenCalledWith(`profile/${COACH}.jpg`);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
  // Nothing in the response names the coach.
  for (const [, value] of response.headers.entries()) expect(value).not.toContain(COACH);
}

async function expectHidden(response: Response) {
  expect(response.status).toBe(404);
  expect(mockDownload).not.toHaveBeenCalled();
  expect(JSON.stringify(await response.json())).not.toContain(COACH);
}

describe('GET /api/pilot/profile/card/coach-photo', () => {
  test('an athlete gets their own coach\'s face from their own card, without naming the coach', async () => {
    mockPrincipal.mockResolvedValue(principal('athlete', ATHLETE, 'ath-1'));
    await expectCoachBytes(await GET(request()));
  });

  test('the same, addressed by the card\'s account id', async () => {
    mockPrincipal.mockResolvedValue(principal('athlete', ATHLETE, 'ath-1'));
    await expectCoachBytes(await GET(request(`?account_id=${ATHLETE}`)));
  });

  test('a linked parent gets their child\'s coach\'s face through the child\'s card', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    await expectCoachBytes(await GET(request('?athlete_id=ath-1')));
    // The card's subject was gated before the coach was even looked up.
    expect(mockReach.mock.calls[0][1]).toMatchObject({ accountId: ATHLETE });
  });

  test('the coach in the corner sees their own face on their athlete\'s card', async () => {
    mockPrincipal.mockResolvedValue(principal('coach', COACH));
    await expectCoachBytes(await GET(request('?athlete_id=ath-1')));
  });

  test('a parent who cannot reach the child is refused before the coach is looked up', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', 'acct-other-parent'));
    // Every relationship answers "guardian", so the reach check alone is
    // what refuses here.
    mockRelationship.mockResolvedValue('guardian_of_subject' as never);
    mockReach.mockRejectedValueOnce(new Error('Forbidden'));
    await expectHidden(await GET(request('?athlete_id=ath-1')));
    expect(mockIdentity).not.toHaveBeenCalledWith(ORG, COACH);
  });

  test('the reach check on the COACH is run too: refused there, nothing is served', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    mockReach.mockImplementation(async (_viewer, subject) => {
      if (subject.accountId === COACH) throw new Error('Forbidden');
    });
    await expectHidden(await GET(request('?athlete_id=ath-1')));
  });

  test('a viewer with no relationship to the card is refused before the coach is looked up', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', 'acct-other-parent'));
    await expectHidden(await GET(request('?athlete_id=ath-1')));
    expect(mockIdentity).not.toHaveBeenCalledWith(ORG, COACH);
  });

  test('the viewer\'s standing toward the COACH is decided separately: none means the plate', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    mockRelationship.mockImplementation(async (_viewer, subject) =>
      (subject.accountId === ATHLETE ? 'guardian_of_subject' : 'none') as never);
    await expectHidden(await GET(request('?athlete_id=ath-1')));
  });

  test('a coach portrait that is not released is not served', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    mockProfile.mockImplementation(async (_org, accountId) =>
      profileFor(accountId, accountId === COACH ? { photoReviewState: 'pending_review' } : {}));
    await expectHidden(await GET(request('?athlete_id=ath-1')));
  });

  test('a coach with no photograph is not served', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    mockProfile.mockImplementation(async (_org, accountId) =>
      profileFor(accountId, accountId === COACH ? { photoBlobPath: null } : {}));
    await expectHidden(await GET(request('?athlete_id=ath-1')));
  });

  test('a card with no coach of record has no coach face', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    await expectHidden(await GET(request('?account_id=acct-no-coach')));
  });

  test('an athlete id with no account in this organization is a 404', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    await expectHidden(await GET(request('?athlete_id=ath-elsewhere')));
    expect(mockQueryOne.mock.calls[0][1]).toEqual([ORG, 'ath-elsewhere']);
  });

  test('every read is scoped to the caller\'s organization', async () => {
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    await GET(request('?athlete_id=ath-1'));
    for (const call of mockIdentity.mock.calls) expect(call[0]).toBe(ORG);
    for (const call of mockProfile.mock.calls) expect(call[0]).toBe(ORG);
  });

  test('a card showing a different coach than the coach of record now gets the plate, not a stranger\'s face', async () => {
    // Reassigned between the card loading and its image loading: the card
    // still says the old coach's name.
    mockPrincipal.mockResolvedValue(principal('parent', PARENT));
    await expectHidden(await GET(request('?athlete_id=ath-1', 'Coach Okafor')));
  });

  // A016-01: two unnamed coaches read the same, so the name cannot tell them
  // apart. The path is the one the real card builds for this viewer.
  test.each(['coach', 'organization_admin', 'admin'] as const)(
    'a %s whose card was built for one unnamed coach never gets another unnamed coach\'s face',
    async (role) => {
      const VIEWER = 'acct-viewer';
      const pathFor = (coachAccountId: string) => buildFightCard({
        accountId: ATHLETE, athleteId: 'ath-1', fullName: 'Marisol Vance', ringName: null, corner: 'none',
        program: 'unstated', coachName: FAMILY_NAME_FLOOR, coachAccountId, coachPhotoAvailable: true,
        memberSince: null, photoAvailable: false, viewerRole: role, viewerAccountId: VIEWER,
      }, new Date()).coachPortraitPath;
      mockPrincipal.mockResolvedValue(principal(role, VIEWER));
      mockRelationship.mockResolvedValue('organization_staff' as never);
      mockIdentity.mockImplementation(async (_org, accountId) => ({
        ...(IDENTITIES[accountId] as object), ...(accountId === COACH ? { fullName: FAMILY_NAME_FLOOR } : {}),
      }) as never);

      // The coach of record is COACH now; the card was built for another.
      await expectHidden(await GET(new NextRequest(`https://ppbf.example${pathFor('acct-coach-before')}`)));
      await expectCoachBytes(await GET(new NextRequest(`https://ppbf.example${pathFor(COACH)}`)));
    },
  );

  test('a request that does not say which coach it shows gets the plate', async () => {
    mockPrincipal.mockResolvedValue(principal('athlete', ATHLETE, 'ath-1'));
    await expectHidden(await GET(new NextRequest('https://ppbf.example/api/pilot/profile/card/coach-photo')));
  });

  describe('only the released bytes are served (FIX-PRIV item 2)', () => {
    test('bytes that do not hash to the released row are not served: the family sees the plate', async () => {
      mockPrincipal.mockResolvedValue(principal('parent', PARENT));
      mockDownload.mockResolvedValue(UNREVIEWED_BYTES);

      const response = await GET(request(`?account_id=${ATHLETE}`));

      expect(response.status).toBe(404);
      expect(response.headers.get('Content-Type')).not.toBe('image/jpeg');
      const body = JSON.stringify(await response.json());
      expect(body).not.toContain(COACH);
    });

    test('a released row with no hash is served as today (Q2 A)', async () => {
      mockPrincipal.mockResolvedValue(principal('parent', PARENT));
      mockProfile.mockImplementation(async (_org, accountId) => profileFor(accountId, { photoSha256: null }));

      await expectCoachBytes(await GET(request(`?account_id=${ATHLETE}`)));
    });

    test('the coach still sees their own upload on the card: a person\'s own upload is theirs to see', async () => {
      mockPrincipal.mockResolvedValue(principal('coach', COACH));
      mockDownload.mockResolvedValue(UNREVIEWED_BYTES);

      const response = await GET(request(`?account_id=${ATHLETE}`));

      expect(response.status).toBe(200);
    });
  });
});
