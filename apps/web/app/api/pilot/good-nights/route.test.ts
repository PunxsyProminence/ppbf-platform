import { NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { ForbiddenError } from '@/src/server/pilot/errors';
import { gymGoodNights, ownGoodNights } from '@/src/server/pilot/goodNights';
import { requirePrincipal } from '@/src/server/pilot/http';

import { GET } from './route';

jest.mock('@/src/server/pilot/http', () => ({ ...jest.requireActual('@/src/server/pilot/http'), requirePrincipal: jest.fn() }));
jest.mock('@/src/server/pilot/access', () => ({ ...jest.requireActual('@/src/server/pilot/access'), assertActorCanAccessAthlete: jest.fn() }));
jest.mock('@/src/server/pilot/goodNights', () => ({ gymGoodNights: jest.fn(), ownGoodNights: jest.fn() }));

const signedInAs = (role: string, athleteId: string | null = null) => jest.mocked(requirePrincipal).mockResolvedValue(
  { accountId: 'acct-1', role, organizationId: 'org-1', athleteId, sessionToken: 'token', authProvider: 'ppbf_local' } as never,
);
const ask = () => GET(new NextRequest('http://localhost/api/pilot/good-nights?athlete_id=ath-other&organization_id=org-other'));
const access = jest.mocked(assertActorCanAccessAthlete);
const own = jest.mocked(ownGoodNights);
const gym = jest.mocked(gymGoodNights);

beforeEach(() => {
  jest.clearAllMocks();
  access.mockResolvedValue(undefined);
  own.mockResolvedValue(['2026-12-29']);
  gym.mockResolvedValue(['2026-12-30', '2026-12-29']);
});

test('an athlete is told their own days: the athlete comes from the sign-in, never from the address, and no copy is kept', async () => {
  signedInAs('athlete', 'ath-1');
  const response = await ask();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ days: ['2026-12-29'] });
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(access).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
  expect(own.mock.calls).toEqual([['org-1', 'ath-1']]);
  expect(gym).not.toHaveBeenCalled();
});

test("a coach is told the days of their own gym, and nothing else about them", async () => {
  signedInAs('coach');
  const response = await ask();
  expect(await response.json()).toEqual({ days: ['2026-12-30', '2026-12-29'] });
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(gym.mock.calls).toEqual([['org-1']]);
  expect(own).not.toHaveBeenCalled();
});

test.each(['parent', 'organization_admin', 'admin', 'board', 'staff', 'volunteer', 'platform_owner'])('%s is refused, and nothing is read', async (role) => {
  signedInAs(role, 'ath-1');
  expect((await ask()).status).toBeGreaterThanOrEqual(400);
  expect(own).not.toHaveBeenCalled();
  expect(gym).not.toHaveBeenCalled();
});

test("an athlete's sign-in without an athlete, or whose athlete is gone, is refused, and nothing is read", async () => {
  signedInAs('athlete');
  expect((await ask()).status).toBe(400);
  signedInAs('athlete', 'ath-1');
  access.mockRejectedValue(new ForbiddenError('No.'));
  expect((await ask()).status).toBe(403);
  expect(own).not.toHaveBeenCalled();
  expect(gym).not.toHaveBeenCalled();
});
