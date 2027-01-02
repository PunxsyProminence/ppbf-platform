import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { requirePrincipal } from '@/src/server/pilot/http';
import { readOtherRawFacts } from '@/src/server/pilot/improvementOtherRawFacts';

// The order of the route's checks (design 7.2). The refusals that need a real database, a deleted athlete and a coach of another
// gym, are in src/server/pilot/improvementOtherRawFacts.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/access', () => ({ assertActorCanAccessAthlete: jest.fn() }));
jest.mock('@/src/server/pilot/improvementOtherRawFacts', () => ({ readOtherRawFacts: jest.fn() }));

const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockRead = readOtherRawFacts as jest.Mock;
const READ = { heights: 'read', tests_left_out: [], pieces: [] };

const person = (role: string) => ({
  accountId: 'acct-1', role, organizationId: 'org-1', athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
} as PilotPrincipal);
const get = (search: string) => GET(new NextRequest(`http://localhost/api/pilot/progression/raw-facts${search}`));

beforeEach(() => {
  jest.clearAllMocks();
  (requirePrincipal as jest.Mock).mockResolvedValue(person('coach'));
  mockAccess.mockResolvedValue(undefined);
  mockRead.mockResolvedValue(READ);
});

test('signed out is 401, and nothing is read', async () => {
  (requirePrincipal as jest.Mock).mockRejectedValue(new Error('Unauthorized'));
  expect((await get('?athlete_id=ath-1')).status).toBe(401);
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockRead).not.toHaveBeenCalled();
});

test.each(['athlete', 'parent', 'platform_owner', 'volunteer', 'board'])('%s is refused before anything is read', async (role) => {
  (requirePrincipal as jest.Mock).mockResolvedValue(person(role));
  expect((await get('?athlete_id=ath-1')).status).toBe(403);
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockRead).not.toHaveBeenCalled();
});

test.each([
  ['no athlete', ''],
  ['an empty athlete', '?athlete_id='],
  ['an athlete twice', '?athlete_id=ath-1&athlete_id=ath-2'],
  ['an unknown field', '?athlete_id=ath-1&include=all'],
  ['a gym', '?athlete_id=ath-1&organization_id=org-2'],
])('%s is a 400, with nothing read', async (_name, search) => {
  expect((await get(search)).status).toBe(400);
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockRead).not.toHaveBeenCalled();
});

test('access is asked on the athlete, and a refusal is the plain 404, with nothing read', async () => {
  mockAccess.mockRejectedValue(new Error('Forbidden: not your athlete'));
  const response = await get('?athlete_id=ath-1');
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
  expect(mockAccess).toHaveBeenCalledWith(person('coach'), 'ath-1');
  expect(mockRead).not.toHaveBeenCalled();
});

test('an access check that could not run is an error, not a 404', async () => {
  mockAccess.mockRejectedValue(new Error('connection lost'));
  expect((await get('?athlete_id=ath-1')).status).toBe(500);
  expect(mockRead).not.toHaveBeenCalled();
});

test('a read that finds no live athlete is the same 404', async () => {
  mockRead.mockResolvedValue(null);
  const response = await get('?athlete_id=ath-1');
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
});

test.each(['coach', 'organization_admin', 'admin'])('%s gets the answer as read, as the signed-in person', async (role) => {
  (requirePrincipal as jest.Mock).mockResolvedValue(person(role));
  const response = await get('?athlete_id=ath-1');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(READ);
  expect(mockRead).toHaveBeenCalledWith(person(role), 'ath-1');
});

test('no answer is cached, a refusal and an error neither', async () => {
  const cached = async () => (await get('?athlete_id=ath-1')).headers.get('Cache-Control');
  expect(await cached()).toBe('private, no-store');
  mockRead.mockRejectedValue(new Error('broken'));
  expect(await cached()).toBe('private, no-store');
  (requirePrincipal as jest.Mock).mockResolvedValue(person('parent'));
  expect(await cached()).toBe('private, no-store');
});
