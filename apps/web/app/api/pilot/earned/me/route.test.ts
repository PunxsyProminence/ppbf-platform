import { NextRequest } from 'next/server';

import { GET } from './route';
import { ADULT_CARD_ROLES, readAdultEarnedItems } from '@/src/server/pilot/adultEarnedItems';
import { requirePrincipal } from '@/src/server/pilot/http';

// WHO MAY READ AN ADULT'S CARD (lane FLOORCARD, FC-3a). App Overwatch, plan
// Q4 A: the person only. The route admits the seven adult gym roles and reads
// the signed-in account's own card; no request can name another account. What
// each card holds is adultEarnedItems.pg.test.ts's to show.

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/adultEarnedItems', () => ({
  ...jest.requireActual('@/src/server/pilot/adultEarnedItems'),
  readAdultEarnedItems: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockRead = readAdultEarnedItems as jest.Mock;

const CARD = {
  parts: ['certifications'],
  sessions_coached: [],
  drills_floor_tested: [],
  development_goals_completed: [],
  certifications: [{ clearance_type_id: 'ct-cpr', name: 'CPR', issuing_authority: 'Red Cross', issued_on: '2026-01-05' }],
  family_goals_met: [],
};

function principal(role: string) {
  return {
    accountId: `acct-${role}`,
    role,
    organizationId: 'org-a',
    athleteId: role === 'athlete' ? 'ath-1' : null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  };
}

function request(query = ''): NextRequest {
  return new NextRequest(`https://ppbf.example/api/pilot/earned/me${query}`, { method: 'GET' });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRead.mockResolvedValue(CARD);
});

// Every role there is (contracts.ts PilotRole): the seven adult gym roles are
// admitted, and the other two refused.
const ADMITTED = ['coach', 'organization_admin', 'admin', 'staff', 'volunteer', 'board', 'parent'];
const REFUSED = ['athlete', 'platform_owner'];

describe('GET /api/pilot/earned/me', () => {
  test('the roles the route admits are exactly the roles that have a card', () => {
    expect([...ADULT_CARD_ROLES]).toEqual(ADMITTED);
  });

  test.each(ADMITTED)(
    'a signed-in %s reads their own card',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      const response = await GET(request());

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, ...CARD });
      expect(mockRead).toHaveBeenCalledWith({ organizationId: 'org-a', accountId: `acct-${role}`, role });
    },
  );

  test.each(REFUSED)('a signed-in %s is refused, and nothing is read', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(mockRead).not.toHaveBeenCalled();
  });

  test('signed out: refused, and nothing is read', async () => {
    mockRequirePrincipal.mockRejectedValue(new Error('Unauthorized'));
    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(mockRead).not.toHaveBeenCalled();
  });

  test('an id in the request is ignored: the card read is always the signed-in account\'s', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    await GET(request('?account_id=acct-someone-else&athlete_id=ath-1&organization_id=org-b'));

    expect(mockRead).toHaveBeenCalledTimes(1);
    expect(mockRead).toHaveBeenCalledWith({ organizationId: 'org-a', accountId: 'acct-coach', role: 'coach' });
  });
});
