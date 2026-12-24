/**
 * @jest-environment jsdom
 */

// Jason 2026-12-23: the bar says who is signed in, the name beside the role.
// The name is asked for each time and kept nowhere; a wrong name is never shown.

import { act, cleanup, render } from '@testing-library/react';
import { createRoot } from 'react-dom/client';

import { markSessionBoundary } from '@/src/lib/gymTabletMark';
import {
  announceSessionChange,
  resetSessionChangedForTests,
  subscribeSessionChange,
} from '@/src/lib/sessionChanged';

import SignedInName from './SignedInName';

type Reply = { name?: unknown; role?: string; authenticated?: boolean; ok?: boolean; account?: string };

let pending: Array<(reply: Reply) => void>;
// Like the real fetch, an aborted request rejects. Off only to stand for an
// answer already on its way when the abort came.
let abortable: boolean;
const fetchMock = jest.fn<Promise<unknown>, [string, RequestInit?]>((...[, init]) => new Promise((resolve, reject) => {
  if (abortable) init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  pending.push(({ name, role = 'coach', authenticated = true, ok = true, account = 'test-account' }) => resolve({
    ok,
    json: async () => ({ authenticated, account_id: account, role, display_name: name }),
  }));
}));
const realFetch = global.fetch;

let now: number;
let visible: string;
let told: jest.Mock;

beforeEach(() => {
  now = 1000;
  jest.spyOn(performance, 'now').mockImplementation(() => now);
  resetSessionChangedForTests();
  told = jest.fn();
  subscribeSessionChange(told);
  visible = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible });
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
  jest.useRealTimers();
});

const element = () => document.querySelector('[data-signed-in-name]') as HTMLElement | null;
const room = () => document.querySelector('[data-signed-in-room]') as HTMLElement | null;
const shown = () => element()?.textContent ?? null;
const later = () => { now += 1000; };
const fire = (event: Event) => act(async () => { window.dispatchEvent(event); });
const pageshow = (persisted: boolean) => fire(Object.assign(new Event('pageshow'), { persisted }));
const boundary = () => fire(new StorageEvent('storage', { key: 'ppbf.device.gymTabletSignedOutAt' }));
const changed = () => act(async () => { announceSessionChange(told); });
const signal = (index: number) => fetchMock.mock.calls[index][1]!.signal as AbortSignal;
const answer = (index: number, reply: Reply) => act(async () => { pending[index](reply); });
const focus = () => fire(new Event('focus'));
const blur = () => fire(new Event('blur'));
const visibility = (state: string) => act(async () => {
  visible = state;
  document.dispatchEvent(new Event('visibilitychange'));
});
const bar = (role: 'coach' | 'admin' = 'coach', pathname = '/coach') => <SignedInName role={role} pathname={pathname} />;

it('asks on mount and shows the person\'s name, saying what it is', async () => {
  render(bar());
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
  render(bar());
  await answer(0, { name: 'Test Coach' });
  later();
  await focus();
  await answer(1, { name: 'Test Coach' });

  // Only the "session changed" stamp (no BroadcastChannel here): a number.
  expect(writes.mock.calls).toEqual([['ppbf.sessionChangedAt', expect.stringMatching(/^\d+$/)]]);
  expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain('Test Coach');
  writes.mockRestore();
});

it('shows only the newest request\'s answer, however late an older one lands', async () => {
  abortable = false;
  render(bar());
  later();
  await focus();
  await answer(1, { name: 'Test Person B' });
  await answer(0, { name: 'Test Person A' });

  expect(shown()).toBe('Signed in as Test Person B');
});

it('keeps the old name out of the page through a second return, until the newest answer', async () => {
  render(bar());
  await answer(0, { name: 'Test Person A' });
  later();
  await focus();
  await blur();
  later();
  await focus();

  // The first return's request has been aborted and has rejected.
  expect(signal(1).aborted).toBe(true);
  expect(document.body.innerHTML).not.toContain('Test Person A');
  expect(room()).not.toBeNull();

  await answer(2, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

const width = (w: number, h: number) => {
  jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(w);
  jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(h);
};

it.each([
  ['the window gets focus', focus],
  ['the tab becomes visible', () => visibility('visible')],
  ['the page is restored', () => pageshow(true)],
  ['another tab records a boundary', boundary],
  ['the session changes', changed],
])('when %s, the name leaves the page at once and its room is held empty', async (_label, happen) => {
  width(123, 45);
  render(bar());
  await answer(0, { name: 'Test Person A' });
  later();
  await happen();

  expect(element()).toBeNull();
  expect(document.body.textContent).not.toContain('Test Person A');
  expect(document.body.innerHTML).not.toContain('Test Person A');
  expect(room()!.getAttribute('aria-hidden')).toBe('true');
  expect([room()!.style.minWidth, room()!.style.minHeight]).toEqual(['123px', '45px']);
  expect(room()!.textContent).toBe('');
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
  expect(room()).toBeNull();
});

it('a session change drops the answer still out, however late it lands', async () => {
  abortable = false;
  render(bar());
  await changed();
  await answer(0, { name: 'Test Person A' });

  expect(shown()).toBeNull();
  expect(signal(0).aborted).toBe(true);
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

it('a new page takes the name down with no room held, and A to B to A brings nothing old back', async () => {
  const view = render(bar('coach', '/a'));
  await answer(0, { name: 'Test Person A' });
  view.rerender(bar('coach', '/b'));
  expect(shown()).toBeNull();
  expect(room()).toBeNull();
  view.rerender(bar('coach', '/a'));
  expect(shown()).toBeNull();
  await answer(2, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

// A navigation is committed before its effects run; an answer for the page just
// left can land in that gap, where neither the abort nor the counter has acted.
it('never shows the last page\'s answer, even one landing as the new page is drawn', async () => {
  const environment = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean };
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const drawn = () => new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => { observer.disconnect(); resolve(); });
    observer.observe(host, { childList: true, subtree: true });
  });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
  try {
    root.render(bar('coach', '/a'));
    await settled();
    pending[0]({ name: 'Test Person A' });
    await settled();
    later();
    window.dispatchEvent(new Event('focus'));
    await settled();

    const newPage = drawn();
    root.render(bar('coach', '/b'));
    await newPage;
    pending[1]({ name: 'Test Person A' });
    await settled();

    expect(host.textContent).not.toContain('Test Person A');
  } finally {
    root.unmount();
    host.remove();
    environment.IS_REACT_ACT_ENVIRONMENT = true;
  }
});

it('tells the others once on a page\'s first signed-in answer, and not for the same person again', async () => {
  const view = render(bar('coach', '/a'));
  await answer(0, { name: 'Test Coach', account: 'one' });
  expect(told).toHaveBeenCalledTimes(1);
  view.rerender(bar('coach', '/b'));
  await answer(1, { name: 'Test Coach', account: 'one' });
  expect(told).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  ['another account', { name: 'Test Person B', account: 'two' }],
  ['nobody', { authenticated: false }],
])('tells the others when a later answer shows %s, even on another page', async (_label, reply) => {
  announceSessionChange();
  told.mockClear();
  const view = render(bar('coach', '/a'));
  await answer(0, { name: 'Test Person A', account: 'one' });
  expect(told).not.toHaveBeenCalled();
  view.rerender(bar('coach', '/b'));
  await answer(1, reply);

  expect(told).toHaveBeenCalledTimes(1);
  // It saw this itself: it does not ask again for its own news.
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('says nothing when nobody was ever signed in, or an answer fails', async () => {
  render(bar());
  await answer(0, { authenticated: false });
  later();
  await focus();
  await answer(1, { ok: false });

  expect(told).not.toHaveBeenCalled();
});

it.each([
  ['a blur', blur],
  ['the tab hiding', () => visibility('hidden')],
])('after %s a return asks again however soon', async (_label, leave) => {
  render(bar());
  await answer(0, { name: 'Test Coach' });
  await leave();
  now += 10;
  await visibility('visible');

  expect(fetchMock).toHaveBeenCalledTimes(2);
  now += 10;
  await focus();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('takes the name out before the page is kept for Back, and asks again when restored', async () => {
  width(100, 20);
  render(bar());
  await answer(0, { name: 'Test Person A' });
  later();
  await focus();
  // No act(), so React warns: the page may be frozen the moment the handler returns.
  jest.spyOn(console, 'error').mockImplementation(() => {});
  window.dispatchEvent(new Event('pagehide'));
  expect(element()).toBeNull();
  expect(room()).toBeNull();
  expect(signal(1).aborted).toBe(true);

  now += 10;
  await pageshow(true);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});


it('asks again every five minutes while visible, and not while hidden', async () => {
  jest.useFakeTimers({ doNotFake: ['performance'] });
  render(bar());
  await answer(0, { name: 'Test Coach' });
  await act(async () => { jest.advanceTimersByTime(5 * 60 * 1000 - 1); });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(shown()).toBeNull();

  visible = 'hidden';
  await act(async () => { jest.advanceTimersByTime(5 * 60 * 1000); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('asks once when a return fires both visibilitychange and focus', async () => {
  render(bar());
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
  render(bar());
  later();
  await pageshow(false);

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('never skips a boundary, however soon after a request', async () => {
  render(bar());
  await boundary();

  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('aborts a request that is superseded, and the last one when it leaves', async () => {
  const view = render(bar());
  expect(signal(0).aborted).toBe(false);
  later();
  await focus();
  expect([signal(0).aborted, signal(1).aborted]).toEqual([true, false]);

  view.unmount();
  expect(signal(1).aborted).toBe(true);
  announceSessionChange();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('drops the held name when the new answer has none', async () => {
  render(bar());
  await answer(0, { name: 'Test Coach' });
  later();
  await focus();
  await answer(1, { ok: false });

  expect(element()).toBeNull();
  expect(room()).toBeNull();
});

// The key the listener matches is the one a sign-in or sign-out really writes.
it('listens for the key markSessionBoundary writes', () => {
  markSessionBoundary();
  expect(Object.keys(window.localStorage)).toContain('ppbf.device.gymTabletSignedOutAt');
});

it('asks nothing when the tab is hidden or another key is stored', async () => {
  render(bar());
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
  render(bar());
  await answer(0, reply);

  expect(shown()).toBeNull();
  expect(document.body.textContent).toBe('');
});

it('reads a gym admin\'s server role as the bar\'s', async () => {
  render(bar('admin'));
  await answer(0, { name: 'Test Admin Person', role: 'organization_admin' });

  expect(shown()).toBe('Signed in as Test Admin Person');
});

it('wraps a long name in full, never cut', async () => {
  const long = 'Test Athlete With A Very Long Double Barrelled Family Name';
  render(bar());
  await answer(0, { name: long });

  const named = element()!;
  expect(Array.from(named.classList)).toEqual(expect.arrayContaining(['[overflow-wrap:anywhere]', 'min-w-0', 'max-w-full']));
  expect(named.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap|hidden/);
  expect(named.textContent).toBe(`Signed in as ${long}`);
});

it('stops listening when it leaves', async () => {
  const view = render(bar());
  view.unmount();
  later();
  await focus();

  expect(fetchMock).toHaveBeenCalledTimes(1);
});
