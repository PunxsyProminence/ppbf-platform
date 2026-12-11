import { NextRequest } from 'next/server';

import { GET } from './route';
import { athleteIdsForCoach } from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { requirePrincipal } from '@/src/server/pilot/http';
import { getReadinessBoard } from '@/src/server/pilot/readinessBoard';
import { listAthleteIdsCheckedInToday } from '@/src/server/pilot/athleteCheckIns';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, athleteIdsForCoach: jest.fn() };
});

// Scope B: the admin arm reads live athletes only, through the same read the
// coach roster's admin half uses.
jest.mock('@/src/server/pilot/coachAthleteRoster', () => {
  const actual = jest.requireActual('@/src/server/pilot/coachAthleteRoster');
  return { ...actual, organizationActionableRoster: jest.fn() };
});

jest.mock('@/src/server/pilot/readinessBoard', () => {
  const actual = jest.requireActual('@/src/server/pilot/readinessBoard');
  return { ...actual, getReadinessBoard: jest.fn() };
});

jest.mock('@/src/server/pilot/athleteCheckIns', () => ({
  listAthleteIdsCheckedInToday: jest.fn(async () => []),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCheckedIn = listAthleteIdsCheckedInToday as jest.Mock;
const mockCoachIds = athleteIdsForCoach as jest.Mock;
const mockByOrg = organizationActionableRoster as jest.Mock;
const mockBoard = getReadinessBoard as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
  mockCheckedIn.mockImplementation(async () => []);
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const getRequest = () => new NextRequest('http://localhost/api/pilot/coach/readiness-board');

test('a coach reads the whole live gym, not only assigned or covered athletes (OD-2026-10-11-007)', async () => {
  // 18H-F3: a coach with no assigned or covered athlete at all still gets
  // every live athlete of their own gym, the set the workspace roster lists.
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCoachIds.mockResolvedValue([]);
  mockByOrg.mockResolvedValue([{ athlete_id: 'ath-1' }, { athlete_id: 'ath-2' }, { athlete_id: 'ath-3' }]);
  mockBoard.mockResolvedValue([]);

  const response = await GET(getRequest());

  expect(response.status).toBe(200);
  expect(mockByOrg).toHaveBeenCalledTimes(1);
  expect(mockByOrg).toHaveBeenCalledWith('org-1');
  expect(mockCoachIds).not.toHaveBeenCalled();
  expect(mockBoard).toHaveBeenCalledWith('org-1', ['ath-1', 'ath-2', 'ath-3']);
  expect(mockCheckedIn).toHaveBeenCalledWith('org-1', ['ath-1', 'ath-2', 'ath-3']);
});

test("an unassigned gym athlete's real state reaches the coach: band and today's check-in", async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCoachIds.mockResolvedValue(['ath-1']);
  mockByOrg.mockResolvedValue([{ athlete_id: 'ath-1' }, { athlete_id: 'ath-9' }]);
  mockBoard.mockImplementation(async (_organizationId: string, athleteIds: string[]) =>
    athleteIds.map((athleteId) => ({ athlete_id: athleteId, status: 'GREEN', score: 8, measured_at: 'now' })),
  );
  mockCheckedIn.mockImplementation(async (_organizationId: string, athleteIds: string[]) =>
    athleteIds.filter((athleteId) => athleteId === 'ath-9'));

  const payload = await (await GET(getRequest())).json();

  expect(payload.items.map((item: { athlete_id: string }) => item.athlete_id)).toEqual(['ath-1', 'ath-9']);
  expect(payload.checked_in_today).toEqual(['ath-9']);
});

test("another gym's athlete never reaches the board or the response", async () => {
  // The roster is read for the coach's own organization only, and both
  // readers are handed that organization -- never one from the request.
  mockRequirePrincipal.mockResolvedValue(principal({ organizationId: 'org-1' }));
  mockByOrg.mockImplementation(async (organizationId: string) =>
    (organizationId === 'org-1' ? [{ athlete_id: 'ath-1' }] : [{ athlete_id: 'other-gym-ath' }]));
  mockBoard.mockImplementation(async (_organizationId: string, athleteIds: string[]) =>
    athleteIds.map((athleteId) => ({ athlete_id: athleteId, status: 'GREEN', score: 8, measured_at: 'now' })),
  );

  const payload = await (await GET(new NextRequest(
    'http://localhost/api/pilot/coach/readiness-board?organization_id=org-2&athlete_id=other-gym-ath',
  ))).json();

  expect(mockByOrg).toHaveBeenCalledWith('org-1');
  expect(mockByOrg).not.toHaveBeenCalledWith('org-2');
  expect(mockBoard).toHaveBeenCalledWith('org-1', ['ath-1']);
  expect(mockCheckedIn).toHaveBeenCalledWith('org-1', ['ath-1']);
  expect(JSON.stringify(payload)).not.toContain('other-gym-ath');
});

test('an admin reads the organization roster', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin' }));
  mockByOrg.mockResolvedValue([{ athlete_id: 'ath-1' }]);
  mockBoard.mockResolvedValue([{ athlete_id: 'ath-1', status: 'GREEN', score: 8, measured_at: 'now' }]);

  const payload = await (await GET(getRequest())).json();

  expect(mockByOrg).toHaveBeenCalledWith('org-1');
  expect(mockCoachIds).not.toHaveBeenCalled();
  expect(mockBoard).toHaveBeenCalledWith('org-1', ['ath-1']);
  expect(payload.items).toHaveLength(1);
});

test("the legacy 'admin' role reads the organization roster, as before", async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'admin' }));
  mockByOrg.mockResolvedValue([{ athlete_id: 'ath-1' }]);
  mockBoard.mockResolvedValue([]);

  expect((await GET(getRequest())).status).toBe(200);
  expect(mockByOrg).toHaveBeenCalledWith('org-1');
  expect(mockBoard).toHaveBeenCalledWith('org-1', ['ath-1']);
});

test('a parent or athlete gets no readiness board at all', async () => {
  for (const role of ['parent', 'athlete', 'platform_owner', 'board', 'staff', 'volunteer'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(getRequest())).status).toBeGreaterThanOrEqual(400);
  }
  expect(mockBoard).not.toHaveBeenCalled();
  expect(mockByOrg).not.toHaveBeenCalled();
});

test("today's own check-ins are named for the same audience, ids only (F-040)", async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockByOrg.mockResolvedValue([{ athlete_id: 'ath-1' }, { athlete_id: 'ath-2' }]);
  mockBoard.mockResolvedValue([]);
  mockCheckedIn.mockResolvedValue(['ath-2']);

  const payload = await (await GET(getRequest())).json();

  expect(mockCheckedIn).toHaveBeenCalledWith('org-1', ['ath-1', 'ath-2']);
  expect(payload.items).toEqual([]);
  expect(payload.checked_in_today).toEqual(['ath-2']);
});

test('a role refused the board never reads check-ins either', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent' }));
  expect((await GET(getRequest())).status).toBeGreaterThanOrEqual(400);
  expect(mockCheckedIn).not.toHaveBeenCalled();
});
