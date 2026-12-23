/**
 * @jest-environment jsdom
 */

// Jason 2026-12-23: the bar says who is signed in, the name beside the role.
// The real session cache runs here (nothing of roleSession is mocked), so the
// path is the one the app takes: session payload, cache, bar.

import type { ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

import GlobalRoleHeader from './GlobalRoleHeader';
import {
  clearRoleSession,
  createPersistentRoleSession,
  persistAuthoritativeRoleSession,
  resolveAuthoritativeRoleSession,
} from './roleSession';

jest.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

jest.mock('./TabletIdleSignOut', () => ({ __esModule: true, default: () => null }));

function signInFrom(role: string, displayName?: unknown) {
  const resolution = resolveAuthoritativeRoleSession({
    authenticated: true,
    role,
    auth_provider: 'microsoft',
    ...(displayName === undefined ? {} : { display_name: displayName }),
  });
  if (!resolution.ok) throw new Error(resolution.reason);
  persistAuthoritativeRoleSession(resolution.session);
  render(<GlobalRoleHeader />);
}

const shownName = () => document.querySelector('[data-signed-in-name]');

afterEach(() => {
  cleanup();
  act(() => clearRoleSession());
});

it.each([
  ['athlete', 'ZZ-TEST Athlete', 'Athlete'],
  ['coach', 'Test Coach', 'Coach'],
  ['organization_admin', 'Test Admin Person', 'Gym Admin'],
])('shows a signed-in %s by %s beside the role', (role, name, words) => {
  signInFrom(role, name);

  const shown = shownName() as HTMLElement;
  expect(shown.textContent).toBe(`Signed in as ${name}`);
  // Beside the role plate: the same group holds both, the name first.
  expect(shown.parentElement?.textContent).toBe(`Signed in as ${name}·${words}`);
});

it.each([undefined, null, '', '   ', 42])('shows the role alone when the session carries no name (%p)', (name) => {
  signInFrom('coach', name);

  expect(shownName()).toBeNull();
  expect(screen.getByText('Coach').parentElement?.textContent).toBe('Coach');
  expect(document.body.textContent).not.toMatch(/undefined|null|·/);
});

it('wraps a long name in full, never cut, and says it once', () => {
  const long = 'Test Athlete With A Very Long Double Barrelled Family Name';
  signInFrom('athlete', long);

  const shown = shownName() as HTMLElement;
  expect(Array.from(shown.classList)).toEqual(expect.arrayContaining(['[overflow-wrap:anywhere]', 'min-w-0', 'max-w-full']));
  expect(shown.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap/);
  // No tooltip repeating it to a screen reader.
  expect(shown.hasAttribute('title')).toBe(false);
  expect(shown.textContent).toBe(`Signed in as ${long}`);
});

it('stays on the phone bar', () => {
  signInFrom('athlete', 'ZZ-TEST Athlete');

  expect(Array.from((shownName() as HTMLElement).classList)).not.toContain('hidden');
});

it('does not carry one person\'s name over to the next sign-in', () => {
  signInFrom('coach', 'Test Coach');
  act(() => {
    createPersistentRoleSession('athlete');
  });

  expect(shownName()).toBeNull();
});

// The last person must not stay named on a tab that was not told.
describe('another account signs in behind this tab', () => {
  const realFetch = global.fetch;
  let answer: () => Promise<unknown>;
  const fetchMock = jest.fn(async (input: unknown) => {
    if (!String(input).endsWith('/api/pilot/auth/session')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: await answer() };
  });
  const sessionAsks = () => fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/api/pilot/auth/session'));
  const accountB = async () => () => Promise.resolve({
    authenticated: true, role: 'athlete', auth_provider: 'microsoft', display_name: 'Test Person B',
  });

  const otherTabBoundary = () => act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.device.gymTabletSignedOutAt', newValue: String(Date.now()) }));
  });
  const restored = (persisted: boolean) => act(async () => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  });

  beforeEach(() => {
    fetchMock.mockClear();
    global.fetch = fetchMock as unknown as typeof fetch;
    answer = accountB;
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  it.each([
    ['another tab signs in or out', otherTabBoundary],
    ['the page is restored', () => restored(true)],
  ])('when %s, account A is replaced by account B', async (_label, happen) => {
    signInFrom('coach', 'Test Person A');
    await happen();

    await waitFor(() => expect(shownName()?.textContent).toBe('Signed in as Test Person B'));
    expect(document.body.textContent).not.toContain('Test Person A');
  });

  it('drops the name at once and keeps it dropped when the server cannot be reached', async () => {
    answer = () => new Promise(() => {});
    signInFrom('coach', 'Test Person A');
    await otherTabBoundary();
    expect(shownName()).toBeNull();

    answer = () => Promise.reject(new Error('offline'));
    await otherTabBoundary();
    expect(shownName()).toBeNull();
    expect(screen.getByText('Coach')).toBeTruthy();
  });

  it('clears the cache when the server says nobody is signed in', async () => {
    answer = async () => () => Promise.resolve({ authenticated: false });
    signInFrom('coach', 'Test Person A');
    await otherTabBoundary();

    await waitFor(() => expect(screen.queryByText('Coach')).toBeNull());
    expect(shownName()).toBeNull();
  });

  it('asks nothing on an ordinary page show or another stored key', async () => {
    signInFrom('coach', 'Test Person A');
    await restored(false);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.device.gymTablet', newValue: '1' }));
    });

    expect(sessionAsks()).toHaveLength(0);
    expect(shownName()?.textContent).toBe('Signed in as Test Person A');
  });
});

// The Microsoft door is a server redirect: the arriving page asks who is signed
// in, and only that answer can mark a switch. Nothing in the address can.
describe('arriving with an address that claims a sign-in', () => {
  const STAMP = 'ppbf.device.gymTabletSignedOutAt';
  const LAST_USE = 'ppbf.device.gymTabletLastUse';
  const realFetch = global.fetch;
  const arrive = async (sessionRef: string) => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ authenticated: true, role: 'coach', auth_provider: 'microsoft', display_name: 'Test Coach', session_ref: sessionRef }),
    })) as unknown as typeof fetch;
    window.history.replaceState(null, '', '/coach#signed-in');
    render(<GlobalRoleHeader />);
    await waitFor(() => expect(shownName()).not.toBeNull());
  };

  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('ppbf.device.gymTablet', '1');
    window.localStorage.setItem('ppbf.device.sessionRef', 'ref-one');
    window.localStorage.setItem(LAST_USE, '123');
  });
  afterEach(() => {
    global.fetch = realFetch;
    window.history.replaceState(null, '', '/');
    window.localStorage.clear();
  });

  it('with the same session: no idle clock reset, older tabs left alone', async () => {
    await arrive('ref-one');

    expect(window.localStorage.getItem(STAMP)).toBeNull();
    expect(window.localStorage.getItem(LAST_USE)).toBe('123');
  });

  it('after a real switch: the clock starts fresh and older tabs are told', async () => {
    await arrive('ref-two');

    expect(window.localStorage.getItem(STAMP)).not.toBeNull();
    expect(window.localStorage.getItem(LAST_USE)).toBeNull();
  });
});
