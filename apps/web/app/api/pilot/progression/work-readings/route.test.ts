import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { requirePrincipal } from '@/src/server/pilot/http';
import { gapAthleteId, readWorkReadings } from '@/src/server/pilot/improvementWorkReadingsLoader';

// The order of the route's checks (design 7.2). The refusals that need a real database, a deleted athlete, a coach of another
// gym and another gym's gap by its id, are in src/server/pilot/improvementWorkReadingsLoader.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/access', () => ({ assertActorCanAccessAthlete: jest.fn() }));
jest.mock('@/src/server/pilot/improvementWorkReadingsLoader', () => ({ gapAthleteId: jest.fn(), readWorkReadings: jest.fn() }));

const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockGap = gapAthleteId as jest.Mock;
const mockRead = readWorkReadings as jest.Mock;

function as(role: string): void {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: 'acct-1', role, organizationId: 'org-1', athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
  } as PilotPrincipal);
}

const get = (search: string) => GET(new NextRequest(`http://localhost/api/pilot/progression/work-readings${search}`));

beforeEach(() => {
  jest.clearAllMocks();
  as('coach');
  mockAccess.mockResolvedValue(undefined);
  mockGap.mockResolvedValue('ath-1');
  mockRead.mockResolvedValue({ state: 'not_measured' });
});

test('signed out is 401, and nothing is read', async () => {
  (requirePrincipal as jest.Mock).mockRejectedValue(new Error('Unauthorized'));
  expect((await get('?athlete_id=ath-1&gap_id=gap-1')).status).toBe(401);
  expect(mockGap).not.toHaveBeenCalled();
});

test.each(['athlete', 'parent', 'platform_owner', 'volunteer', 'board'])('%s is refused before anything is read', async (role) => {
  as(role);
  expect((await get('?athlete_id=ath-1&gap_id=gap-1')).status).toBe(403);
  expect(mockGap).not.toHaveBeenCalled();
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockRead).not.toHaveBeenCalled();
});

test.each([
  ['an unknown field', '?athlete_id=ath-1&gap_id=gap-1&include=all'],
  ['a field twice', '?athlete_id=ath-1&gap_id=gap-1&gap_id=gap-2'],
  ['no athlete', '?gap_id=gap-1'],
  ['no gap or target', '?athlete_id=ath-1'],
  ['a gap and a target', '?athlete_id=ath-1&gap_id=gap-1&target=energy'],
  ['a target that is not energy', '?athlete_id=ath-1&target=load'],
  ['an empty gap id', '?athlete_id=ath-1&gap_id='],
])('%s is a 400, with nothing read', async (_name, search) => {
  expect((await get(search)).status).toBe(400);
  expect(mockGap).not.toHaveBeenCalled();
  expect(mockRead).not.toHaveBeenCalled();
});

test('a gap of another athlete is the plain 404, and access is never asked', async () => {
  mockGap.mockResolvedValue('ath-2');
  const response = await get('?athlete_id=ath-1&gap_id=gap-1');
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockRead).not.toHaveBeenCalled();
});

test('a gap that is not in this gym is the same 404', async () => {
  mockGap.mockResolvedValue(null);
  expect((await get('?athlete_id=ath-1&gap_id=gap-1')).status).toBe(404);
  expect(mockRead).not.toHaveBeenCalled();
});

test('access is asked on the athlete stored on the gap, and a refusal is the same 404', async () => {
  mockAccess.mockRejectedValue(new Error('Forbidden: not your athlete'));
  expect((await get('?athlete_id=ath-1&gap_id=gap-1')).status).toBe(404);
  expect(mockGap).toHaveBeenCalledWith('org-1', 'gap-1');
  expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
  expect(mockRead).not.toHaveBeenCalled();
});

test('a read that finds no live athlete is the same 404', async () => {
  mockRead.mockResolvedValue(null);
  expect((await get('?athlete_id=ath-1&behaviour_key=steps_out')).status).toBe(404);
});

test('an allowed read is given as read, in the signed-in person\'s gym, and never cached', async () => {
  const response = await get('?athlete_id=ath-1&gap_id=gap-1');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ state: 'not_measured' });
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(mockRead).toHaveBeenCalledWith('org-1', 'ath-1', { gapId: 'gap-1' });
});

test.each([
  ['?athlete_id=ath-1&behaviour_key=steps_out', { behaviourKey: 'steps_out' }],
  ['?athlete_id=ath-1&target=energy', { energy: true }],
])('a target by itself is read for the athlete asked (%s)', async (search, subject) => {
  expect((await get(search)).status).toBe(200);
  expect(mockGap).not.toHaveBeenCalled();
  expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-1');
  expect(mockRead).toHaveBeenCalledWith('org-1', 'ath-1', subject);
});

test('every refusal is never cached either', async () => {
  as('parent');
  expect((await get('?athlete_id=ath-1&gap_id=gap-1')).headers.get('Cache-Control')).toBe('private, no-store');
});
