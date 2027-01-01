import { NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { ForbiddenError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { getMinutesTrained } from '@/src/server/pilot/timeTrained';

import { GET } from './route';

jest.mock('@/src/server/pilot/http', () => ({ ...jest.requireActual('@/src/server/pilot/http'), requirePrincipal: jest.fn() }));
jest.mock('@/src/server/pilot/access', () => ({ ...jest.requireActual('@/src/server/pilot/access'), assertActorCanAccessAthlete: jest.fn() }));
jest.mock('@/src/server/pilot/timeTrained', () => ({ getMinutesTrained: jest.fn() }));

const signedInAs = (role: string, athleteId: string | null = 'ath-1') => jest.mocked(requirePrincipal).mockResolvedValue(
  { accountId: 'acct-1', role, organizationId: 'org-1', athleteId, sessionToken: 'token', authProvider: 'ppbf_local' } as never,
);
const ask = () => GET(new NextRequest('http://localhost/api/pilot/athlete/time-trained?athlete_id=ath-other'));
const access = jest.mocked(assertActorCanAccessAthlete);
const read = jest.mocked(getMinutesTrained);

beforeEach(() => {
  jest.clearAllMocks();
  access.mockResolvedValue(undefined);
  read.mockResolvedValue(135);
});

test("an athlete is told their own minutes: the athlete comes from the sign-in, never from the address, and no copy is kept", async () => {
  signedInAs('athlete');
  const response = await ask();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ minutes: 135 });
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(access).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
  expect(read.mock.calls).toEqual([['org-1', 'ath-1']]);
});

test.each(['parent', 'coach', 'organization_admin', 'admin', 'board', 'staff', 'volunteer', 'platform_owner'])('%s is refused, and nothing is read', async (role) => {
  signedInAs(role);
  expect((await ask()).status).toBeGreaterThanOrEqual(400);
  expect(read).not.toHaveBeenCalled();
});

test('a sign-in without an athlete, or whose athlete is gone, is refused, and nothing is read', async () => {
  signedInAs('athlete', null);
  expect((await ask()).status).toBe(400);
  signedInAs('athlete');
  access.mockRejectedValue(new ForbiddenError('No.'));
  expect((await ask()).status).toBe(403);
  expect(read).not.toHaveBeenCalled();
});
