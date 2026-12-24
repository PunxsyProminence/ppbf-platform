/**
 * @jest-environment jsdom
 */

// Jason 2026-12-23: the bar says who is signed in, the name beside the role.
// The name is shown only in the focused window, confirmed after it gained
// focus; anything uncertain hides it.

import { act, cleanup, render } from '@testing-library/react';

import { markSessionBoundary } from '@/src/lib/gymTabletMark';
import {
  announceRedirectSignInEnd,
  announceSessionChange,
  changingSession,
  resetSessionChangedForTests,
} from '@/src/lib/sessionChanged';

import SignedInName from './SignedInName';

type Reply = { name?: unknown; role?: string; authenticated?: boolean; ok?: boolean };

let pending: Array<(reply: Reply) => void>;
// Like the real fetch, an aborted request rejects. Off only to stand for an
// answer already on its way when the abort came.
let abortable: boolean;
let focused: boolean;
let visible: string;
const fetchMock = jest.fn<Promise<unknown>, [string, RequestInit?]>((...[, init]) => new Promise((resolve, reject) => {
  if (abortable) init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  pending.push(({ name, role = 'coach', authenticated = true, ok = true }) => resolve({
    ok,
    json: async () => ({ authenticated, role, display_name: name }),
  }));
}));
const realFetch = global.fetch;

beforeEach(() => {
  resetSessionChangedForTests();
  focused = true;
  visible = 'visible';
  jest.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible });
  pending = [];
  abortable = true;
  fetchMock.mockClear();
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  jest.useRealTimers();
  global.fetch = realFetch;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const element = () => document.querySelector('[data-signed-in-name]') as HTMLElement | null;
const room = () => document.querySelector('[data-signed-in-room]') as HTMLElement | null;
const shown = () => element()?.textContent ?? null;
const fire = (event: Event) => act(async () => { window.dispatchEvent(event); });
const focus = () => { focused = true; return fire(new Event('focus')); };
const blur = () => { focused = false; return fire(new Event('blur')); };
const pageshow = (persisted: boolean) => fire(Object.assign(new Event('pageshow'), { persisted }));
const boundary = () => fire(new StorageEvent('storage', { key: 'ppbf.device.gymTabletSignedOutAt' }));
const notice = () => act(async () => { announceSessionChange(); });
const visibility = (state: string) => act(async () => {
  visible = state;
  document.dispatchEvent(new Event('visibilitychange'));
});
const signal = (index: number) => fetchMock.mock.calls[index][1]!.signal as AbortSignal;
const answer = (index: number, reply: Reply) => act(async () => { pending[index](reply); });
const bar = (role: 'coach' | 'admin' = 'coach') => <SignedInName role={role} />;
const measured = () => {
  jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(123);
  jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(45);
};
async function named(name = 'Test Person A') {
  render(bar());
  await answer(0, { name });
  expect(shown()).toBe(`Signed in as ${name}`);
}

it('asks on mount in a focused window and shows the person\'s name, saying what it is', async () => {
  render(bar());
  expect(fetchMock.mock.calls[0]).toEqual([
    '/api/pilot/auth/session?name=1',
    { method: 'POST', credentials: 'include', cache: 'no-store', signal: expect.any(AbortSignal) },
  ]);
  expect(shown()).toBeNull();

  await answer(0, { name: 'Test Coach' });
  expect(shown()).toBe('Signed in as Test Coach');
});

it.each([
  ['unfocused', () => { focused = false; }],
  ['hidden', () => { visible = 'hidden'; }],
])('an %s window asks nothing and shows nothing, until it is in front', async (_label, away) => {
  away();
  render(bar());
  expect(fetchMock).not.toHaveBeenCalled();

  visible = 'visible';
  await focus();
  await answer(0, { name: 'Test Coach' });
  expect(shown()).toBe('Signed in as Test Coach');
});

it('does not show an answer that arrives after focus was lost, even with no blur event', async () => {
  render(bar());
  focused = false;
  await answer(0, { name: 'Test Person A' });

  expect(shown()).toBeNull();
});

it.each([
  ['the window loses focus', blur],
  ['the tab is hidden', () => { focused = false; return visibility('hidden'); }],
  ['the page is put away', () => fire(new Event('pagehide'))],
])('when %s the name leaves the page, its room held empty, and nothing is asked', async (_label, leave) => {
  measured();
  await named();
  await leave();

  expect(element()).toBeNull();
  expect(document.body.innerHTML).not.toContain('Test Person A');
  expect(room()!.getAttribute('aria-hidden')).toBe('true');
  expect([room()!.style.minWidth, room()!.style.minHeight]).toEqual(['123px', '45px']);
  expect(room()!.textContent).toBe('');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('has the name out of the page inside the pagehide handler itself', async () => {
  await named();
  // No act(), so React warns: the page may be frozen the moment the handler returns.
  jest.spyOn(console, 'error').mockImplementation(() => {});
  window.dispatchEvent(new Event('pagehide'));

  expect(document.body.textContent).not.toContain('Test Person A');
});

it('a request out when focus is lost is worthless, however late it lands', async () => {
  abortable = false;
  render(bar());
  await blur();
  expect(signal(0).aborted).toBe(true);
  await focus();
  await answer(0, { name: 'Test Person A' });

  expect(shown()).toBeNull();
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

it.each([
  ['focus', focus],
  ['becoming visible', () => visibility('visible')],
  ['being restored for Back', () => pageshow(true)],
])('%s asks afresh, even straight after a background notice', async (_label, back) => {
  await named();
  await blur();
  await notice();
  await boundary();
  // Nothing was asked from the background.
  expect(fetchMock).toHaveBeenCalledTimes(1);

  focused = true;
  await back();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

it('does not ask again for an ordinary page load', async () => {
  render(bar());
  await pageshow(false);

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  ['a session notice', notice],
  ['another tab\'s boundary', boundary],
])('%s in the focused window takes the name out and asks again', async (_label, happen) => {
  await named();
  await happen();

  expect(element()).toBeNull();
  expect(document.body.innerHTML).not.toContain('Test Person A');
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
  expect(room()).toBeNull();
});

it('asks again every five minutes, only while in front', async () => {
  jest.useFakeTimers();
  await named();
  await act(async () => { jest.advanceTimersByTime(5 * 60 * 1000 - 1); });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(shown()).toBeNull();

  focused = false;
  await act(async () => { jest.advanceTimersByTime(5 * 60 * 1000); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('writes nothing to storage', async () => {
  const writes = jest.spyOn(Storage.prototype, 'setItem');
  await named('Test Coach');
  await focus();
  await answer(1, { name: 'Test Coach' });

  expect(writes).not.toHaveBeenCalled();
});

it.each([
  ['another role', { name: 'Test Athlete', role: 'athlete' }],
  ['nobody signed in', { name: 'Test Coach', authenticated: false }],
  ['a refusal', { name: 'Test Coach', ok: false }],
  ['no name', {}],
  ['a blank name', { name: '   ' }],
  ['something that is not text', { name: 42 }],
])('shows nothing, and holds no room, after %s', async (_label, reply) => {
  await named();
  await focus();
  await answer(1, reply);

  expect(element()).toBeNull();
  expect(room()).toBeNull();
  expect(document.body.textContent).toBe('');
});

it('reads a gym admin\'s server role as the bar\'s', async () => {
  render(bar('admin'));
  await answer(0, { name: 'Test Admin Person', role: 'organization_admin' });

  expect(shown()).toBe('Signed in as Test Admin Person');
});

// The key the listener matches is the one a sign-in or sign-out really writes.
it('listens for the key markSessionBoundary writes', () => {
  markSessionBoundary();
  expect(Object.keys(window.localStorage)).toContain('ppbf.device.gymTabletSignedOutAt');
});

it('wraps a long name in full, never cut', async () => {
  const long = 'Test Athlete With A Very Long Double Barrelled Family Name';
  await named(long);

  expect(Array.from(element()!.classList)).toEqual(expect.arrayContaining(['[overflow-wrap:anywhere]', 'min-w-0', 'max-w-full']));
  expect(element()!.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap|hidden/);
});

it('stops listening and aborts when it leaves', async () => {
  const view = render(bar());
  view.unmount();
  expect(signal(0).aborted).toBe(true);
  await focus();
  await notice();

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

// A session change in progress: nothing may put the earlier name back.
async function changing() {
  let answer!: () => void;
  let done!: Promise<void>;
  await act(async () => { done = changingSession(new Promise<void>((resolve) => { answer = resolve; })); });
  return () => act(async () => { answer(); await done; });
}

it('after a change starts, time, refreshes and other notices ask nothing until it ends', async () => {
  jest.useFakeTimers();
  measured();
  await named();
  const end = await changing();

  await act(async () => { jest.advanceTimersByTime(30 * 60 * 1000); });
  await pageshow(true);
  await boundary();
  await notice();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(element()).toBeNull();
  expect(room()!.style.minWidth).toBe('123px');

  await end();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

it.each([
  ['focus', focus],
  ['becoming visible', () => visibility('visible')],
])('%s after a change that never ends asks afresh, and shows only that answer', async (_label, back) => {
  await named();
  await changing();
  expect(element()).toBeNull();

  await back();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(element()).toBeNull();
  await answer(1, { name: 'Test Person B' });
  expect(shown()).toBe('Signed in as Test Person B');
});

it('asks on every focus while the sign-in mark is there', async () => {
  await named();
  document.cookie = 'ppbf_session_changed=1; Path=/';
  await blur();
  await focus();
  await blur();
  await focus();

  expect(fetchMock).toHaveBeenCalledTimes(3);
  document.cookie = 'ppbf_session_changed=; Max-Age=0; Path=/';
});

it('drops an answer asked before the change, however late it lands', async () => {
  abortable = false;
  render(bar());
  await changing();
  await answer(0, { name: 'Test Person A' });

  expect(shown()).toBeNull();
});

it('a name mounted while a change is running asks nothing until it ends', async () => {
  const end = await changing();
  // The module hears of a change before any name is on the page.
  render(bar());
  expect(fetchMock).not.toHaveBeenCalled();

  await end();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

// A notice is a hint. Nothing it or storage carries is ever put on screen.
it('shows only the server\'s answer, never anything from a notice or from storage', async () => {
  window.localStorage.setItem('ppbf.sessionChangedAt', 'Test Forged Name');
  window.sessionStorage.setItem('ppbf.name', 'Test Forged Name');
  document.cookie = 'ppbf_name=Test Forged Name; Path=/';
  render(bar());
  expect(document.body.textContent).toBe('');
  for (const newValue of ['Test Forged Name', 'end:microsoft Test Forged Name', 'changed Test-Forged-Name']) {
    await fire(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt', newValue }));
    expect(element()).toBeNull();
  }

  await answer(fetchMock.mock.calls.length - 1, { name: 'Test Coach' });
  expect(shown()).toBe('Signed in as Test Coach');
  expect(document.body.textContent).not.toContain('Forged');
  document.cookie = 'ppbf_name=; Max-Age=0; Path=/';
});

// Two windows: this one shows the name; the other is a second copy of the
// notice module, reached only through BroadcastChannel.
it('another window signing in with Microsoft takes the name down until the page it lands on says so', async () => {
  let channels: FakeChannel[] = [];
  class FakeChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor() { channels.push(this); }
    postMessage(data: unknown) { channels.filter((other) => other !== this).forEach((other) => other.onmessage?.({ data })); }
    close() { channels = channels.filter((other) => other !== this); }
  }
  const owner = window as unknown as { BroadcastChannel?: unknown };
  const real = owner.BroadcastChannel;
  owner.BroadcastChannel = FakeChannel;
  try {
    await named();
    let other!: typeof import('@/src/lib/sessionChanged');
    let signIn!: (base: string) => void;
    jest.isolateModules(() => {
      other = jest.requireActual('@/src/lib/sessionChanged');
      signIn = jest.requireActual('@/src/client/loginPageHelpers').signInWithMicrosoft;
    });
    // jsdom does not navigate, and says so on the console.
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => { signIn(''); });

    expect(element()).toBeNull();
    await notice();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    document.cookie = 'ppbf_session_changed=1; Path=/';
    await act(async () => { other.announceRedirectSignInEnd(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await answer(1, { name: 'Test Person B' });
    expect(shown()).toBe('Signed in as Test Person B');
    other.resetSessionChangedForTests();
  } finally {
    owner.BroadcastChannel = real;
  }
});

it('says nothing about a sign-in the callback did not mark', async () => {
  await named();
  await act(async () => { announceRedirectSignInEnd(); });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(shown()).toBe('Signed in as Test Person A');
});

// Where neither way of hearing other windows can be set up, no name shows.
const noChannel = () => {
  const owner = window as unknown as { BroadcastChannel?: unknown };
  const real = owner.BroadcastChannel;
  owner.BroadcastChannel = class { constructor() { throw new Error('blocked'); } };
  return () => { owner.BroadcastChannel = real; };
};

it('shows no name and asks for none when no notice could ever be heard', async () => {
  const restore = noChannel();
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  try {
    render(bar());
    await focus();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(element()).toBeNull();
  } finally {
    restore();
  }
});

it('with a channel that cannot be set up, still shows the name and hears storage', async () => {
  const restore = noChannel();
  try {
    await named();
    await fire(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt', newValue: 'start:one 1' }));

    expect(element()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    restore();
  }
});
