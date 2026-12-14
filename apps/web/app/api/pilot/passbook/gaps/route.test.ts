import { NextRequest } from 'next/server';

import { GET } from './route';
import { getCoachPassbookGapQueue } from '@/src/server/pilot/passbook';
import { athleteIdsForCoach } from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/passbook', () => ({
  getCoachPassbookGapQueue: jest.fn(),
}));

// The reach list is faked at its read, not the db: the route's job is to hand
// the coach's whole live gym (organizationActionableRoster; COACHREACH-1,
// OD-2026-10-11-007) to the queue, and null for an organization admin.
// athleteIdsForCoach stays mocked only so a test can prove it is not asked.
jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, athleteIdsForCoach: jest.fn() };
});

jest.mock('@/src/server/pilot/coachAthleteRoster', () => ({ organizationActionableRoster: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockGetGapQueue = getCoachPassbookGapQueue as jest.Mock;
const mockAthleteIdsForCoach = athleteIdsForCoach as jest.Mock;
const mockRoster = organizationActionableRoster as jest.Mock;

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'coach-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  };
}

const request = new NextRequest('http://localhost/api/pilot/passbook/gaps');

afterEach(() => {
  jest.clearAllMocks();
});

describe('GET /api/pilot/passbook/gaps', () => {
  test("COACHREACH-1: a coach assigned no athlete gets every live athlete of their own gym", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockAthleteIdsForCoach.mockResolvedValueOnce([]);
    mockRoster.mockResolvedValueOnce([{ athlete_id: 'ath-own' }, { athlete_id: 'ath-unassigned' }]);
    mockGetGapQueue.mockResolvedValueOnce([{ gap_id: 'gap-1' }]);

    const response = await GET(request);

    expect(response.status).toBe(200);
    expect(mockRoster).toHaveBeenCalledWith('org-1');
    expect(mockAthleteIdsForCoach).not.toHaveBeenCalled();
    expect(mockGetGapQueue).toHaveBeenCalledWith('org-1', ['ath-own', 'ath-unassigned']);
    await expect(response.json()).resolves.toEqual({ items: [{ gap_id: 'gap-1' }] });
  });

  test("COACHREACH-1: a coach's list is read for the principal's own organization only", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ organizationId: 'org-2' }));
    mockRoster.mockResolvedValueOnce([{ athlete_id: 'ath-7' }]);
    mockGetGapQueue.mockResolvedValueOnce([]);

    expect((await GET(request)).status).toBe(200);
    expect(mockRoster).toHaveBeenCalledTimes(1);
    expect(mockRoster).toHaveBeenCalledWith('org-2');
    expect(mockGetGapQueue).toHaveBeenCalledWith('org-2', ['ath-7']);
  });

  test.each(['organization_admin', 'admin'] as const)('%s can read the organization queue', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role, accountId: `${role}-1` }));
    mockGetGapQueue.mockResolvedValueOnce([]);

    const response = await GET(request);

    expect(response.status).toBe(200);
    expect(mockAthleteIdsForCoach).not.toHaveBeenCalled();
    expect(mockRoster).not.toHaveBeenCalled();
    expect(mockGetGapQueue).toHaveBeenCalledWith('org-1', null);
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner'] as const)('rejects %s', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));

    const response = await GET(request);

    expect(response.status).toBe(403);
    expect(mockRoster).not.toHaveBeenCalled();
    expect(mockGetGapQueue).not.toHaveBeenCalled();
  });
});
