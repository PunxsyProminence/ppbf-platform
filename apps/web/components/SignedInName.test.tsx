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
// Like the real fetch, an aborted request rejects. Off only to stand for an
// answer already on its way when the abort came.
let abortable: boolean;
const fetchMock = jest.fn<Promise<unknown>, [string, RequestInit?]>((...[, init]) => new Promise((resolve, reject) => {
  if (abortable) init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  pending.push(({ name, role = 'coach', authenticated = true, ok = true }) => resolve({
    ok,
    json: async () => ({ authenticated, role, display_name: name }),
  }));
}));
const realFetch = global.fetch;

let now: number;

beforeEach(() => {
  now = 1000;
  jest.spyOn(performance, 'now').mockImplementation(() => now);
  pending = [];
  abortable = true;
  fetchMock.mockClear();
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  global.fetch = realFetch;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const element = () => document.querySelector('[data-signed-in-name]') as HTMLElement | null;
// `invisible` is visibility: hidden -- unseen and unread, but it keeps its room.
const shown = () => (element()?.classList.contains('invisible') === false ? element()!.textContent : null);
const later = () => { now += 1000; };
const fire = (event: Event) => act(async () => { window.dispatchEvent(event); });
const pageshow = (persisted: boolean) => fire(Object.assign(new Event('pageshow'), { persisted }));
const boundary = () => fire(new StorageEvent('storage', { key: 'ppbf.device.gymTabletSignedOutAt' }));
const signal = (index: number) => fetchMock.mock.calls[index][1]!.signal as AbortSignal;
const answer = (index: number, reply: Reply) => act(async () => { pending[index](reply); });
const focus = () => fire(new Event('focus'));
const visibility = (state: string) => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
});

it('asks on mount and shows the person\'s name, saying what it is', async () => {
  render(<SignedInName role="coach" />);
  expect(fetchMock.mock.calls[0]).toEqual([
    '/api/pilot/auth/session?name=1',
    { method: 'POST', credentials: 'include', cache: 'no-store', signal: expect.any(AbortSignal) },
  ]);
  expect(shown()).toBeNull();

  await answer(0, { name: 'Test Coach' });
  expect(shown()).toBe('Signed in as Test Coach');
});

it('writes nothing to storage', async () => {
  const writes = jest.spyOn(Storage.prototype, 'setItem');
  render(<SignedInName role="coach" />);
  await answer(0, { name: 'Test Coach' });
  later();
  await focus();
  await answer(1, { name: 'Test Coach' });

  expect(writes).not.toHaveBeenCalled();
  expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain('Test Coach');
  writes.mockRestore();
});

it('shows only the newest request\'s answer, however late an older one lands', async () => {
  abortable = false;
  render(<SignedInName role="coach" />);
  later();
  await focus();
  await answer(1, { name: 'Test Person B' });
  await answer(0, { name: 'Test Person A' });

  expect(shown()).toBe('Signed in as Test Person B');
});

it('keeps the old name unseen and unread through a second return, until the newest answer', async () => {
  render(<SignedInName role="coach" />);
  await answer(0, { name: 'Test Person A' });
  later();
  await focus();
  later();
  await focus();

  // The first return's request has been aborted and has rejected.
  expect(signal(1).aborted).toBe(true);
  expect(shown()).toBeNull();
  expect(element()!.getAttribute('aria-hidden')).toBe('true');

  await answer(2, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
  expect(element()!.hasAttribute('aria-hidden')).toBe(false);
});

it.each([
  ['the window gets focus', focus],
  ['the tab becomes visible', () => visibility('visible')],
  ['the page is restored', () => pageshow(true)],
  ['another tab records a boundary', boundary],
])('when %s, the name is hidden at once, its room held, until the new answer', async (_label, happen) => {
  render(<SignedInName role="coach" />);
  await answer(0, { name: 'Test Person A' });
  const before = element();
  later();
  await happen();

  expect(shown()).toBeNull();
  // Same elements, still laid out: nothing beside them moves.
  expect(element()).toBe(before);
  expect(element()!.nextElementSibling!.classList.contains('invisible')).toBe(true);
  expect(element()!.className).not.toMatch(/(^| )hidden( |$)/);
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

it('asks once when a return fires both visibilitychange and focus', async () => {
  render(<SignedInName role="coach" />);
  await answer(0, { name: 'Test Coach' });
  later();
  await visibility('visible');
  now += 100;
  await focus();
  await pageshow(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);

  later();
  await focus();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('does not ask again for an ordinary page load', async () => {
  render(<SignedInName role="coach" />);
  later();
  await pageshow(false);

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('never skips a boundary, however soon after a request', async () => {
  render(<SignedInName role="coach" />);
  await boundary();

  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('aborts a request that is superseded, and the last one when it leaves', async () => {
  const view = render(<SignedInName role="coach" />);
  expect(signal(0).aborted).toBe(false);
  later();
  await focus();
  expect([signal(0).aborted, signal(1).aborted]).toEqual([true, false]);

  view.unmount();
  expect(signal(1).aborted).toBe(true);
});

it('drops the held name when the new answer has none', async () => {
  render(<SignedInName role="coach" />);
  await answer(0, { name: 'Test Coach' });
  later();
  await focus();
  await answer(1, { ok: false });

  expect(element()).toBeNull();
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

  const named = element()!;
  expect(Array.from(named.classList)).toEqual(expect.arrayContaining(['[overflow-wrap:anywhere]', 'min-w-0', 'max-w-full']));
  expect(named.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap|hidden/);
  expect(named.textContent).toBe(`Signed in as ${long}`);
});

it('stops listening when it leaves', async () => {
  const view = render(<SignedInName role="coach" />);
  view.unmount();
  later();
  await focus();

  expect(fetchMock).toHaveBeenCalledTimes(1);
});
