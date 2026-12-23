/**
 * @jest-environment jsdom
 */

// Jason 2026-12-23: the bar says who is signed in, the name beside the role.
// The name is asked for each time and kept nowhere; a wrong name is never shown.

import { act, cleanup, render } from '@testing-library/react';

import { markSessionBoundary } from '@/src/lib/gymTabletMark';

import SignedInName from './SignedInName';

type Reply = { name?: unknown; role?: string; authenticated?: boolean; ok?: boolean };

let pending: Array<(reply: Reply) => void>;
const fetchMock = jest.fn((_url: string, _init?: RequestInit) => new Promise((resolve) => {
  pending.push(({ name, role = 'coach', authenticated = true, ok = true }) => resolve({
    ok,
    json: async () => ({ authenticated, role, display_name: name }),
  }));
}));
const realFetch = global.fetch;

beforeEach(() => {
  pending = [];
  fetchMock.mockClear();
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  global.fetch = realFetch;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const shown = () => document.querySelector('[data-signed-in-name]')?.textContent ?? null;
const answer = (index: number, reply: Reply) => act(async () => { pending[index](reply); });
const focus = () => act(async () => { window.dispatchEvent(new Event('focus')); });
const visibility = (state: string) => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
});

it('asks on mount and shows the person\'s name, saying what it is', async () => {
  render(<SignedInName role="coach" />);
  expect(fetchMock.mock.calls[0]).toEqual([
    '/api/pilot/auth/session?name=1',
    { method: 'POST', credentials: 'include', cache: 'no-store' },
  ]);
  expect(shown()).toBeNull();

  await answer(0, { name: 'Test Coach' });
  expect(shown()).toBe('Signed in as Test Coach');
});

it('writes nothing to storage', async () => {
  const writes = jest.spyOn(Storage.prototype, 'setItem');
  render(<SignedInName role="coach" />);
  await answer(0, { name: 'Test Coach' });
  await focus();
  await answer(1, { name: 'Test Coach' });

  expect(writes).not.toHaveBeenCalled();
  expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain('Test Coach');
  writes.mockRestore();
});

it('shows only the newest request\'s answer, however late an older one lands', async () => {
  render(<SignedInName role="coach" />);
  await focus();
  await answer(1, { name: 'Test Person B' });
  await answer(0, { name: 'Test Person A' });

  expect(shown()).toBe('Signed in as Test Person B');
});

it.each([
  ['the window gets focus', focus],
  ['the tab becomes visible', () => visibility('visible')],
  ['the page is restored', () => act(async () => { window.dispatchEvent(new Event('pageshow')); })],
  ['another tab signs in or out', () => act(async () => {
    markSessionBoundary();
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.device.gymTabletSignedOutAt' }));
  })],
])('when %s, the name goes at once and waits for the new answer', async (_label, happen) => {
  render(<SignedInName role="coach" />);
  await answer(0, { name: 'Test Person A' });
  await happen();

  expect(shown()).toBeNull();
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

// The key the listener matches is the one a sign-in or sign-out really writes.
it('listens for the key markSessionBoundary writes', () => {
  markSessionBoundary();
  expect(Object.keys(window.localStorage)).toContain('ppbf.device.gymTabletSignedOutAt');
});

it('asks nothing when the tab is hidden or another key is stored', async () => {
  render(<SignedInName role="coach" />);
  await answer(0, { name: 'Test Coach' });
  await visibility('hidden');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.device.gymTabletLastUse' }));
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(shown()).toBe('Signed in as Test Coach');
});

it.each([
  ['another role', { name: 'Test Athlete', role: 'athlete' }],
  ['nobody signed in', { name: 'Test Coach', authenticated: false }],
  ['a refusal', { name: 'Test Coach', ok: false }],
  ['no name', {}],
  ['a blank name', { name: '   ' }],
  ['something that is not text', { name: 42 }],
])('shows nothing for %s', async (_label, reply) => {
  render(<SignedInName role="coach" />);
  await answer(0, reply);

  expect(shown()).toBeNull();
  expect(document.body.textContent).toBe('');
});

it('reads a gym admin\'s server role as the bar\'s', async () => {
  render(<SignedInName role="admin" />);
  await answer(0, { name: 'Test Admin Person', role: 'organization_admin' });

  expect(shown()).toBe('Signed in as Test Admin Person');
});

it('wraps a long name in full, never cut', async () => {
  const long = 'Test Athlete With A Very Long Double Barrelled Family Name';
  render(<SignedInName role="coach" />);
  await answer(0, { name: long });

  const element = document.querySelector('[data-signed-in-name]') as HTMLElement;
  expect(Array.from(element.classList)).toEqual(expect.arrayContaining(['[overflow-wrap:anywhere]', 'min-w-0', 'max-w-full']));
  expect(element.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap|hidden/);
  expect(element.textContent).toBe(`Signed in as ${long}`);
});

it('stops listening when it leaves', async () => {
  const view = render(<SignedInName role="coach" />);
  view.unmount();
  await focus();

  expect(fetchMock).toHaveBeenCalledTimes(1);
});
