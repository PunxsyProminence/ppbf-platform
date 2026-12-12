import { NextRequest } from 'next/server';

import { GET } from './route';
import { athleteIdsForCoach } from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { getAthletesForCoach } from '@/src/server/pilot/entities';
import { requirePrincipal } from '@/src/server/pilot/http';
import { getGapSuggestions } from '@/src/server/pilot/progressionSuggestions';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, athleteIdsForCoach: jest.fn() };
});

jest.mock('@/src/server/pilot/entities', () => ({
  getAthletesForCoach: jest.fn(),
}));

// Scope B: the admin arm reads live athletes only, through the same read the
// coach roster's admin half uses.
jest.mock('@/src/server/pilot/coachAthleteRoster', () => {
  const actual = jest.requireActual('@/src/server/pilot/coachAthleteRoster');
  return { ...actual, organizationActionableRoster: jest.fn() };
});

jest.mock('@/src/server/pilot/progressionSuggestions', () => {
  const actual = jest.requireActual('@/src/server/pilot/progressionSuggestions');
  return { ...actual, getGapSuggestions: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCoachIds = athleteIdsForCoach as jest.Mock;
const mockForCoach = getAthletesForCoach as jest.Mock;
const mockForOrg = organizationActionableRoster as jest.Mock;
const mockSuggestions = getGapSuggestions as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  } as PilotPrincipal;
}

const request = () => new NextRequest('http://localhost/api/pilot/progression/suggestions');

const SUGGESTION = {
  athlete_id: 'ath-1',
  rule: 'readiness_falling',
  gap_type: 'endurance',
  suggested_description: 'Readiness fell.',
  evidence: { readiness_early_avg: 7, readiness_late_avg: 5.5 },
};

// A suggestion is a machine's unconfirmed observation. Confirmed gaps are
// readable by the athlete and their guardian; suggestions must be readable by
// staff only: a coach and an admin, each for their own gym's live athletes.
describe('suggestions stay staff-side', () => {
  test.each(['athlete', 'parent', 'board', 'volunteer'] as const)('%s is forbidden', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));

    const response = await GET(request());

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mockForOrg).not.toHaveBeenCalled();
    expect(mockSuggestions).not.toHaveBeenCalled();
  });

  // COACHREACH-1 (OD-2026-10-11-007): "Suggested Gaps" is not a labelled
  // "my athletes" list, so a coach reads their whole gym, as an admin does.
  test('COACHREACH-1: a coach assigned no athlete gets suggestions for every live athlete of their own gym', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach', accountId: 'coach-9' }));
    mockCoachIds.mockResolvedValue([]);
    mockForOrg.mockResolvedValue([
      { athlete_id: 'ath-1', full_name: 'Jordan Doe' },
      { athlete_id: 'ath-2', full_name: 'Riley Doe' },
    ]);
    mockSuggestions.mockImplementation(async (_organizationId: string, athleteIds: string[]) =>
      athleteIds.map((athleteId) => ({ ...SUGGESTION, athlete_id: athleteId })),
    );

    const payload = await (await GET(request())).json();

    expect(mockForOrg).toHaveBeenCalledWith('org-1');
    expect(mockSuggestions).toHaveBeenCalledWith('org-1', ['ath-1', 'ath-2']);
    expect(payload.items.map((item: { full_name: string }) => item.full_name)).toEqual(['Jordan Doe', 'Riley Doe']);
    expect(payload.items[0].rule).toBe('readiness_falling');
    // Neither the "my athletes" list nor the unfiltered display read decides it.
    expect(mockCoachIds).not.toHaveBeenCalled();
    expect(mockForCoach).not.toHaveBeenCalled();
  });

  test("COACHREACH-1: a coach's roster is read for the principal's own organization only", async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach', accountId: 'coach-9', organizationId: 'org-2' }));
    mockForOrg.mockResolvedValue([{ athlete_id: 'ath-7', full_name: 'Sam Roe' }]);
    mockSuggestions.mockResolvedValue([]);

    await GET(request());

    expect(mockForOrg).toHaveBeenCalledTimes(1);
    expect(mockForOrg).toHaveBeenCalledWith('org-2');
    expect(mockSuggestions).toHaveBeenCalledWith('org-2', ['ath-7']);
  });

  test('an organization admin reads the whole roster', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin' }));
    mockForOrg.mockResolvedValue([{ athlete_id: 'ath-1', full_name: 'Jordan Doe' }]);
    mockSuggestions.mockResolvedValue([]);

    const payload = await (await GET(request())).json();

    expect(mockForOrg).toHaveBeenCalledWith('org-1');
    expect(payload.items).toEqual([]);
  });
});
