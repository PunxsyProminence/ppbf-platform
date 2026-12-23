/**
 * @jest-environment jsdom
 */

// A session answer asked for before the latest sign-in or sign-out must never
// be handed to a writer of the role cache, however late it lands.

import { markSessionBoundary } from '@/src/lib/gymTabletMark';

import { askCurrentSession, clearRoleSession, loadAuthoritativeRoleSession } from './roleSession';

const STAMP = 'ppbf.device.gymTabletSignedOutAt';

const response = (name: string) => ({
  ok: true,
  status: 200,
  json: async () => ({ authenticated: true, role: 'coach', auth_provider: 'microsoft', display_name: name }),
}) as unknown as Response;

/** The first ask hangs until released; later ones answer at once. */
function accounts(first: string, later: string) {
  let release!: () => void;
  const held = new Promise<Response>((resolve) => { release = () => resolve(response(first)); });
  const fetcher = jest.fn().mockReturnValueOnce(held).mockResolvedValue(response(later));
  return { fetcher: fetcher as unknown as typeof fetch, calls: fetcher, release: () => release() };
}

afterEach(() => window.localStorage.clear());

it.each([
  ['a sign-in in this tab', () => markSessionBoundary()],
  ['a sign-out in this tab', () => clearRoleSession()],
  // No storage event: the stored stamp alone is read.
  ['a boundary stored by another tab', () => window.localStorage.setItem(STAMP, '12345')],
])('asks again when the answer was begun before %s', async (_label, boundary) => {
  const { fetcher, calls, release } = accounts('Test Person A', 'Test Person B');

  const loading = loadAuthoritativeRoleSession('/session', { fetcher });
  boundary();
  release();

  await expect(loading).resolves.toMatchObject({ ok: true, session: { displayName: 'Test Person B' } });
  expect(calls).toHaveBeenCalledTimes(2);
});

it('takes the first answer when nothing changed', async () => {
  const { fetcher, calls, release } = accounts('Test Person A', 'Test Person B');

  const loading = loadAuthoritativeRoleSession('/session', { fetcher });
  release();

  await expect(loading).resolves.toMatchObject({ session: { displayName: 'Test Person A' } });
  expect(calls).toHaveBeenCalledTimes(1);
});

it('gives no session, and no sign-out, when boundaries keep arriving', async () => {
  const fetcher = jest.fn(async () => {
    markSessionBoundary();
    return response('Test Person A');
  });

  await expect(loadAuthoritativeRoleSession('/session', { fetcher: fetcher as unknown as typeof fetch }))
    .resolves.toEqual({ ok: false, reason: 'server_error' });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('still answers where storage is blocked, counting this tab\'s own boundaries', async () => {
  const blocked = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  let asked = 0;
  await expect(askCurrentSession(async () => {
    asked += 1;
    if (asked === 1) markSessionBoundary();
    return asked;
  })).resolves.toMatchObject({ answer: 2 });
  blocked.mockRestore();
});
