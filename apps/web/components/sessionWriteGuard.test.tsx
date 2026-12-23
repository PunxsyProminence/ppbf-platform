/**
 * @jest-environment jsdom
 */

// The answer was found current, and a sign-in lands before it is written. The
// write itself must refuse: person A never over person B, and a stale refusal
// never clears person B.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import MagicLinkPage from '@/app/auth/link/page';
import DashboardEntryPage from '@/app/dashboard/page';
import { markSessionBoundary } from '@/src/lib/gymTabletMark';

import BoardRoleGate from './BoardRoleGate';
import RoleSessionGate from './RoleSessionGate';
import GlobalRoleHeader from './GlobalRoleHeader';
import * as roleSession from './roleSession';
import SignInPanel from './SignInPanel';

const replace = jest.fn();
const mockRouter = { replace: (path: string) => replace(path), push: jest.fn() };

const mockSearch = { get: (key: string) => (key === 'token' ? 'link-token' : null) };

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  usePathname: () => '/coach',
  useSearchParams: () => mockSearch,
}));
jest.mock('./TabletIdleSignOut', () => ({ __esModule: true, default: () => null }));
jest.mock('./AnnouncementBanner', () => ({ __esModule: true, default: () => null }));

/** Runs once, between the passed check and the caller's next step. */
let mockBetween: (() => void) | null = null;
jest.mock('./roleSession', () => {
  const actual = jest.requireActual('./roleSession');
  const then = <T,>(value: T) => {
    const run = mockBetween;
    mockBetween = null;
    run?.();
    return value;
  };
  return {
    ...actual,
    loadAuthoritativeRoleSession: jest.fn(async (...args: unknown[]) => then(await actual.loadAuthoritativeRoleSession(...args))),
    askCurrentSession: jest.fn(async (...args: unknown[]) => then(await actual.askCurrentSession(...args))),
  };
});

const payload = (name: string | null, role = 'coach') => (name === null
  ? { authenticated: false }
  : { authenticated: true, role, auth_provider: 'microsoft', display_name: name });

/** Answers the session asks in order; anything else, and any later ask, hangs. */
const serve = (...answers: Array<ReturnType<typeof payload>>) => {
  const asked = jest.fn();
  for (const answer of answers) asked.mockResolvedValueOnce({ ok: true, status: 200, json: async () => answer });
  asked.mockReturnValue(new Promise(() => {}));
  global.fetch = ((url: unknown) => (String(url).endsWith('/api/pilot/auth/session')
    ? asked()
    : new Promise(() => {}))) as unknown as typeof fetch;
  return asked;
};

/** Person B signs in, behind the asker's back. */
const signInB = (role: 'coach' | 'board' = 'coach') => () => {
  markSessionBoundary();
  roleSession.createPersistentRoleSession(role, undefined, 'Test Person B');
};

const cachedName = () => roleSession.getRoleSessionSnapshot()?.displayName ?? null;
const realFetch = global.fetch;

afterEach(() => {
  cleanup();
  roleSession.clearRoleSession();
  window.localStorage.clear();
  global.fetch = realFetch;
  mockBetween = null;
  jest.clearAllMocks();
});

it('the write refuses an answer from before the boundary', async () => {
  serve(payload('Test Person A'));
  const resolution = await roleSession.loadAuthoritativeRoleSession('/api/pilot/auth/session');
  if (!resolution.ok) throw new Error(resolution.reason);
  await Promise.resolve();
  signInB()();

  expect(roleSession.persistAuthoritativeRoleSession(resolution.session, resolution.askedIn)).toBeNull();
  expect(roleSession.clearRoleSession(resolution.askedIn)).toBe(false);
  expect(cachedName()).toBe('Test Person B');
});

it.each([
  ['a signed-in answer', 'Test Person A'],
  ['a signed-out answer', null],
  ['a refused role answer', 'Test Person A', 'nonsense'],
])('RoleSessionGate: %s overtaken by a sign-in writes nothing and is asked again', async (_label, first, role = 'coach') => {
  const fetchMock = serve(payload(first, role), payload('Test Person B'));
  const written: Array<string | null> = [];
  const off = roleSession.subscribeRoleSession(() => written.push(cachedName()));
  mockBetween = signInB();

  render(<RoleSessionGate allowedRoles={['coach']}><p>inside</p></RoleSessionGate>);

  await waitFor(() => expect(screen.getByText('inside')).toBeTruthy());
  off();
  expect(written.every((name) => name === 'Test Person B')).toBe(true);
  expect(cachedName()).toBe('Test Person B');
  expect(replace).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  ['a signed-in answer', 'Test Person A', 'board'],
  ['a signed-out answer', null, 'board'],
  ['a refused role answer', 'Test Person A', 'nonsense'],
  ['another room\'s answer', 'Test Person A', 'coach'],
])('BoardRoleGate: %s overtaken by a sign-in writes nothing and is asked again', async (_label, first, role) => {
  const fetchMock = serve(payload(first, role), payload('Test Person B', 'board'));
  const written: Array<string | null> = [];
  const off = roleSession.subscribeRoleSession(() => written.push(cachedName()));
  mockBetween = signInB('board');

  render(<BoardRoleGate><p>inside</p></BoardRoleGate>);

  await waitFor(() => expect(screen.getByText('inside')).toBeTruthy());
  off();
  expect(written.every((name) => name === 'Test Person B')).toBe(true);
  expect(cachedName()).toBe('Test Person B');
  expect(replace).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

// A server redirect announces nothing, so a switch is seen by the session
// changing, and only by that.
describe('a session different from the last one confirmed here', () => {
  const STAMP = 'ppbf.device.gymTabletSignedOutAt';
  const LAST_USE = 'ppbf.device.gymTabletLastUse';
  const confirm = (sessionRef: string) =>
    roleSession.persistAuthoritativeRoleSession({ role: 'coach', expiresAt: 0, sessionRef });

  it('is a boundary: a fresh idle clock and older tabs told', () => {
    confirm('ref-one');
    window.localStorage.setItem(LAST_USE, '123');
    confirm('ref-two');

    expect(window.localStorage.getItem(STAMP)).not.toBeNull();
    expect(window.localStorage.getItem(LAST_USE)).toBeNull();
  });

  it('is not: the same session again, or the first one seen', () => {
    window.localStorage.setItem(LAST_USE, '123');
    confirm('ref-one');
    confirm('ref-one');

    expect(window.localStorage.getItem(STAMP)).toBeNull();
    expect(window.localStorage.getItem(LAST_USE)).toBe('123');
  });

  it('is not marked twice after an announced sign-in', () => {
    confirm('ref-one');
    roleSession.announceSignIn();
    const announced = window.localStorage.getItem(STAMP);
    window.localStorage.setItem(LAST_USE, '123');
    confirm('ref-two');

    expect(window.localStorage.getItem(STAMP)).toBe(announced);
    expect(window.localStorage.getItem(LAST_USE)).toBe('123');
  });

  it('is never kept in the role cache', () => {
    expect(confirm('ref-one')).not.toHaveProperty('sessionRef');
  });
});

it('BoardRoleGate: a 401 overtaken by a sign-in clears nothing and is asked again', async () => {
  const asked = serve();
  asked.mockReset();
  asked.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => payload('Test Person B', 'board') })
    .mockReturnValue(new Promise(() => {}));
  mockBetween = signInB('board');

  render(<BoardRoleGate><p>inside</p></BoardRoleGate>);

  await waitFor(() => expect(screen.getByText('inside')).toBeTruthy());
  expect(cachedName()).toBe('Test Person B');
  expect(replace).not.toHaveBeenCalled();
});

it.each([
  ['a signed-in answer', 'Test Person A'],
  ['a signed-out answer', null],
])('the dashboard door: %s overtaken by a sign-in writes nothing and is asked again', async (_label, first) => {
  const fetchMock = serve(payload(first, 'athlete'), payload('Test Person B'));
  mockBetween = signInB();

  render(<DashboardEntryPage />);

  await waitFor(() => expect(replace).toHaveBeenCalled());
  expect(replace.mock.calls).toEqual([['/coach/environment/intake-router']]);
  expect(cachedName()).toBe('Test Person B');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

describe('the session bar', () => {
  // A boundary with no cache write: a write of B would re-run the bar's own
  // check and abort it, hiding what the write itself does.
  it('a signed-in answer overtaken by a boundary is not written, and is asked again', async () => {
    serve(payload('Test Person A'), payload('Test Person B'));
    const written: Array<string | null> = [];
    const off = roleSession.subscribeRoleSession(() => written.push(cachedName()));
    mockBetween = () => markSessionBoundary();

    render(<GlobalRoleHeader />);

    await waitFor(() => expect(cachedName()).toBe('Test Person B'));
    off();
    expect(written).not.toContain('Test Person A');
  });

  it('a signed-out answer overtaken by a boundary marks nothing and is asked again', async () => {
    const fetchMock = serve(payload(null), payload('Test Person B'));
    mockBetween = () => markSessionBoundary();

    render(<GlobalRoleHeader />);

    await waitFor(() => expect(cachedName()).toBe('Test Person B'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a signed-in answer', 'Test Person A'],
    ['a signed-out answer', null],
  ])('asking again: %s overtaken by a sign-in leaves person B', async (_label, first) => {
    roleSession.createPersistentRoleSession('coach', undefined, 'Test Person Z');
    const fetchMock = serve(payload(first), payload('Test Person B'));
    const written: Array<string | null> = [];
    render(<GlobalRoleHeader />);
    mockBetween = signInB();
    const off = roleSession.subscribeRoleSession(() => written.push(
      roleSession.getRoleSessionSnapshot() ? cachedName() : 'nobody',
    ));

    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.device.gymTabletSignedOutAt', newValue: '1' }));
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => {});
    off();
    expect(written).not.toContain('Test Person A');
    expect(written).not.toContain('nobody');
  });
});

describe('the sign-in page\'s own check on arrival', () => {
  it.each([
    ['a signed-in answer', 'Test Person A'],
    ['a signed-out answer', null],
  ])('%s overtaken by a sign-in writes nothing and goes nowhere', async (_label, first) => {
    serve(payload(first));
    mockBetween = signInB();

    render(<SignInPanel />);
    await act(async () => {});

    expect(cachedName()).toBe('Test Person B');
    expect(replace).not.toHaveBeenCalled();
  });
});

// Each door asks who it just signed in; someone else signs in before the write.
describe('a sign-in door\'s own check, overtaken by a later sign-in', () => {
  // A local session the server has not attested: the door clears on it.
  const refused = { authenticated: true, role: 'coach', auth_provider: 'ppbf_local' };
  const serveDoor = (check: unknown, consume: unknown = { ok: true }) => {
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      const body = url.endsWith('/session') ? check : url.endsWith('/consume') ? consume : { ok: true, role: 'coach' };
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;
  };

  async function throughPanel(door: 'pin' | 'password', check: unknown) {
    serve(payload(null));
    const { container } = render(<SignInPanel />);
    await act(async () => {});
    serveDoor(check);
    mockBetween = signInB();
    const fill = (selector: string, value: string) => fireEvent.change(container.querySelector(selector)!, { target: { value } });
    await act(async () => {
      if (door === 'pin') {
        fill('#login-account-id', 'test-coach');
        fill('#login-pin', '482913');
      } else {
        fill('#magic-link-email', 'coach@example.com');
        fill('#magic-link-password', 'three small boats');
      }
    });
    await act(async () => {
      fireEvent.click(door === 'pin'
        ? within(screen.getByRole('form', { name: 'Account ID & PIN' })).getByRole('button', { name: /^sign in$/i })
        : screen.getByRole('button', { name: /sign in with password/i }));
    });
  }

  it.each([
    ['pin', 'a signed-in answer', payload('Test Person A')],
    ['pin', 'a refusal', refused],
    ['password', 'a signed-in answer', payload('Test Person A')],
    ['password', 'a refusal', refused],
  ] as const)('%s: %s leaves person B', async (door, _label, check) => {
    await throughPanel(door, check);

    expect(cachedName()).toBe('Test Person B');
  });

  it.each([
    ['the link itself', { ok: true }],
    ['a spent link in a signed-in browser', { ok: false, reason: 'TOKEN_ALREADY_USED' }],
  ])('%s leaves person B', async (_label, consume) => {
    serveDoor(payload('Test Person A'), consume);
    mockBetween = signInB();

    render(<MagicLinkPage />);
    await act(async () => {});

    expect(cachedName()).toBe('Test Person B');
  });
});
