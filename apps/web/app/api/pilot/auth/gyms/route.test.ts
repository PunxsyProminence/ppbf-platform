import { NextRequest } from 'next/server';

import { resolvePrincipal } from '@/src/server/pilot/auth';
import { PILOT_SESSION_COOKIE } from '@/src/server/pilot/env';
import { ForbiddenError } from '@/src/server/pilot/errors';
import { listOpenInvitations } from '@/src/server/pilot/gymInvitations';
import { listOwnGyms, switchGym } from '@/src/server/pilot/gymSwitch';

import { GET, POST } from './route';

// The gate is the real one; gymSwitch.pg.test.ts runs the switch itself.
jest.mock('@/src/server/pilot/auth', () => ({ ...jest.requireActual('@/src/server/pilot/auth'), resolvePrincipal: jest.fn() }));
jest.mock('@/src/server/pilot/gymSwitch', () => ({ listOwnGyms: jest.fn(), switchGym: jest.fn() }));
jest.mock('@/src/server/pilot/gymInvitations', () => ({ listOpenInvitations: jest.fn() }));

const principal = { accountId: 'parent-1', role: 'parent', organizationId: 'gym-1', athleteId: null, sessionToken: 'old', authProvider: 'microsoft' };
const post = (body: string) => POST(new NextRequest('http://localhost/api/pilot/auth/gyms', { method: 'POST', body }));
const get = () => GET(new NextRequest('http://localhost/api/pilot/auth/gyms'));

beforeEach(() => {
  jest.resetAllMocks();
  (resolvePrincipal as jest.Mock).mockResolvedValue(principal);
});

test('nobody signed in, or a PIN still to change: neither list nor switch', async () => {
  (resolvePrincipal as jest.Mock).mockResolvedValue(null);
  expect((await get()).status).toBe(401);
  expect((await post('{"organization_id":"gym-2"}')).status).toBe(401);
  (resolvePrincipal as jest.Mock).mockResolvedValue({ ...principal, mustChangePin: true });
  expect((await get()).status).toBe(403);
  expect((await post('{"organization_id":"gym-2"}')).status).toBe(403);
  expect(listOwnGyms).not.toHaveBeenCalled();
  expect(listOpenInvitations).not.toHaveBeenCalled();
  expect(switchGym).not.toHaveBeenCalled();
});

test('the list is not kept by anything on the way', async () => {
  (listOwnGyms as jest.Mock).mockResolvedValue([]);
  (listOpenInvitations as jest.Mock).mockResolvedValue([]);
  const response = await get();
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ gyms: [], invitations: [] });
});

test.each(['', 'null', '[]', '{}', '{"organization_id":3}', '{"organization_id":" "}'])('body %p is refused before the switch', async (body) => {
  const response = await post(body);
  expect(response.status).toBe(400);
  expect(switchGym).not.toHaveBeenCalled();
});

test('a switch sets the new session cookie for what is left of the old one, and says nothing of the token', async () => {
  (switchGym as jest.Mock).mockResolvedValue({ token: 'new-token', organizationId: 'gym-2', role: 'coach', secondsLeft: 321 });
  // An account named in the body is not read.
  const response = await post('{"organization_id":" gym-2 ","account_id":"someone-else"}');
  expect(switchGym).toHaveBeenCalledWith(principal, 'gym-2');
  expect(await response.json()).toEqual({ ok: true, organization_id: 'gym-2', role: 'coach' });
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({ value: 'new-token', maxAge: 321, httpOnly: true, sameSite: 'lax', path: '/' });
});

test('a refusal leaves the cookie alone', async () => {
  (switchGym as jest.Mock).mockRejectedValue(new ForbiddenError('No.', 'WHY'));
  const response = await post('{"organization_id":"gym-2"}');
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'No.', code: 'WHY' });
  expect(response.headers.get('set-cookie')).toBeNull();
});
