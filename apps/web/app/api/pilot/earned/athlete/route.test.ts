import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { readEarnedItems } from '@/src/server/pilot/earnedItems';
import { requirePrincipal } from '@/src/server/pilot/http';

// WHO MAY READ AN ATHLETE'S EARNED PAGE (lane FLOORCARD, FC-1a). App Overwatch,
// plan Q1 A: the athlete, any coach of the gym and a linked guardian, and
// nobody else. Which athlete is assertActorCanAccessAthlete's to decide, and
// it is mocked here; access.ts carries its own tests.

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/earnedItems', () => ({
  readEarnedItems: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAssertAccess = assertActorCanAccessAthlete as jest.Mock;
const mockRead = readEarnedItems as jest.Mock;

const EARNED = {
  athlete_id: 'ath-1',
  session_seals: [{ sessions: 5, earned_on: '2026-10-02' }],
  milestones: [],
  recognitions: [],
  recognitions_capped: false,
  goals_reached: [],
  one_percent_club: [],
};

function principal(role: string) {
  return {
    accountId: `acct-${role}`,
    role,
    organizationId: 'org-a',
    athleteId: role === 'athlete' ? 'ath-1' : undefined,
    sessionToken: 'token',
    authProvider: 'pin',
  };
}

function request(query = '?athlete_id=ath-1'): NextRequest {
  return new NextRequest(`https://ppbf.example/api/pilot/earned/athlete${query}`, { method: 'GET' });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAssertAccess.mockResolvedValue(undefined);
  mockRead.mockResolvedValue(EARNED);
});

describe('GET /api/pilot/earned/athlete', () => {
  test.each(['athlete', 'coach', 'parent'])('the %s is admitted, through the athlete access check', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ...EARNED });
    expect(mockAssertAccess).toHaveBeenCalledWith(expect.objectContaining({ role }), 'ath-1');
    expect(mockRead).toHaveBeenCalledWith({ organizationId: 'org-a', athleteId: 'ath-1', readerRole: role });
  });

  test.each(['organization_admin', 'admin', 'staff', 'volunteer', 'board', 'platform_owner'])(
    'the %s is refused before any athlete is looked at (plan Q1 A)',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));

      const response = await GET(request());

      expect(response.status).toBe(403);
      expect(mockAssertAccess).not.toHaveBeenCalled();
      expect(mockRead).not.toHaveBeenCalled();
    },
  );

  test('an athlete the caller may not open is refused, and nothing is read', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('parent'));
    mockAssertAccess.mockRejectedValue(new Error('Forbidden: parent not linked to athlete'));

    const response = await GET(request('?athlete_id=ath-someone-else'));

    expect(response.status).toBe(403);
    expect(mockRead).not.toHaveBeenCalled();
  });

  test.each(['', '?athlete_id=', '?athlete_id=%20%20'])('no athlete named (%s) is a 400, and nothing is read', async (query) => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));

    const response = await GET(request(query));

    expect(response.status).toBe(400);
    expect(mockAssertAccess).not.toHaveBeenCalled();
    expect(mockRead).not.toHaveBeenCalled();
  });

  test('a signed-out caller is refused', async () => {
    mockRequirePrincipal.mockRejectedValue(new Error('Unauthorized: no session'));

    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(mockRead).not.toHaveBeenCalled();
  });
});
