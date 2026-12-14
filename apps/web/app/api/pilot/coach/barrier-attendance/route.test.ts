import { NextRequest } from 'next/server';

import { GET } from './route';
import { getBarrierAttendance } from '@/src/server/pilot/barrierAttendance';
import { requirePrincipal } from '@/src/server/pilot/http';

/*
 * Barriers and attendance (lane BARRIER-1a, CAP-AD-006; OVERWATCH: GO on
 * #2518). What is counted and held back is barrierAttendance.test.ts and its pg
 * suite; this file pins who may ask (the barrier-reports roles, with the
 * module's own staff-membership refusal passed through) and the one field.
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/barrierAttendance', () => {
  const actual = jest.requireActual('@/src/server/pilot/barrierAttendance');
  return { ...actual, getBarrierAttendance: jest.fn() };
});

const mockPrincipal = requirePrincipal as jest.Mock;
const mockRead = getBarrierAttendance as jest.Mock;

const URL = 'http://localhost/api/pilot/coach/barrier-attendance';
const ANSWER = {
  scope: 'organization_aggregate',
  quarter: '2026-Q3',
  from: '2026-07-01',
  to: '2026-09-30',
  minimum_group_size: 5,
  time_zone: 'America/New_York',
  kinds: [],
};

function principal(role: string, organizationId = 'org-1') {
  return { accountId: `acct-${role}`, role, organizationId, athleteId: null, sessionToken: 'secret', authProvider: 'microsoft' };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRead.mockResolvedValue(ANSWER);
});

it.each(['coach', 'organization_admin', 'admin'])('a %s reads its own gym for a complete past quarter', async (role) => {
  mockPrincipal.mockResolvedValue(principal(role));
  const response = await GET(new NextRequest(`${URL}?quarter=2026-Q3`));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ ok: true, ...ANSWER });
  const [actor, window] = mockRead.mock.calls[0];
  expect(actor).toMatchObject({ accountId: `acct-${role}`, role, organizationId: 'org-1' });
  expect(window).toEqual({ quarter: '2026-Q3', from: '2026-07-01', to: '2026-09-30' });
});

it.each(['athlete', 'parent', 'board', 'volunteer', 'staff', 'platform_owner'])('a %s is refused before anything is read', async (role) => {
  mockPrincipal.mockResolvedValue(principal(role));
  const response = await GET(new NextRequest(`${URL}?quarter=2026-Q3`));
  expect(response.status).toBe(403);
  expect(mockRead).not.toHaveBeenCalled();
});

it('a coach with no active staff membership here is refused (the module\'s 403 passes through)', async () => {
  mockPrincipal.mockResolvedValue(principal('coach'));
  mockRead.mockImplementation(async () => {
    const { ForbiddenError } = jest.requireActual('@/src/server/pilot/errors');
    throw new ForbiddenError('Forbidden: only a coach or the gym admin of this gym reads barriers and attendance');
  });
  const response = await GET(new NextRequest(`${URL}?quarter=2026-Q3`));
  expect(response.status).toBe(403);
});

it('signed out is a 401 and nothing is read', async () => {
  mockPrincipal.mockRejectedValue(new Error('Unauthorized: sign in'));
  const response = await GET(new NextRequest(`${URL}?quarter=2026-Q3`));
  expect(response.status).toBe(401);
  expect(mockRead).not.toHaveBeenCalled();
});

it.each([
  ['no quarter', ''],
  ['a malformed quarter', '?quarter=2026-3'],
  ['a far-future quarter', '?quarter=2999-Q1'],
  ['the quarter twice', '?quarter=2026-Q3&quarter=2026-Q2'],
  ['an organization field', '?quarter=2026-Q3&organization_id=org-2'],
  ['an athlete field', '?quarter=2026-Q3&athlete_id=a-1'],
])('%s is a 400 and nothing is read', async (_label, search) => {
  mockPrincipal.mockResolvedValue(principal('coach'));
  const response = await GET(new NextRequest(`${URL}${search}`));
  expect(response.status).toBe(400);
  expect(mockRead).not.toHaveBeenCalled();
});

it('the current quarter is a 400: its figures would move day to day', async () => {
  mockPrincipal.mockResolvedValue(principal('coach'));
  const { gymDayIso } = jest.requireActual('@/src/lib/gymTime');
  const today: string = gymDayIso();
  const current = `${today.slice(0, 4)}-Q${Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1}`;
  const response = await GET(new NextRequest(`${URL}?quarter=${current}`));
  expect(response.status).toBe(400);
  expect(mockRead).not.toHaveBeenCalled();
});
