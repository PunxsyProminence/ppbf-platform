/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';

import { announceSessionChange, changingSession, resetSessionChangedForTests } from '@/src/lib/sessionChanged';

import { readRoleSession } from './roleSession';
import RoleSessionGate, { IN_VIEW_CHECK_MS, NO_ANSWER_MS, RETURN_CHECK_MS } from './RoleSessionGate';

/* A-018 (finding F12-01): an open page is checked again on a session-change
   notice and when the person comes back to it. The real gate, resolver and
   notice; only fetch and the router are stood in for. */

const mockRouter = { replace: jest.fn(), push: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

const originalFetch = global.fetch;
type Asked = { signal: AbortSignal; answer: (status: number, body?: unknown) => Promise<void>; fail: () => Promise<void> };
let asked: Asked[] = [];
// Off by default: a stand-in that answers after an abort proves late answers are dropped.
let honoursAbort = false;
let documentLoads: jest.SpyInstance;
let visibility: DocumentVisibilityState = 'visible';

const COACH = { authenticated: true, role: 'coach', auth_provider: 'microsoft', account_id: 'acct-one', organization_id: 'gym-one' };
const OTHER_COACH = { ...COACH, account_id: 'acct-two' };

beforeEach(() => {
  jest.useFakeTimers();
  asked = [];
  honoursAbort = false;
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  // jsdom cannot load a document: it reports the try as an error instead.
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  documentLoads = jest.spyOn(console, 'error').mockImplementation(() => {});
  global.fetch = jest.fn((_url: string, init: RequestInit) => new Promise((resolve, reject) => {
    if (honoursAbort) init.signal?.addEventListener('abort', () => reject(new DOMException('gone', 'AbortError')));
    asked.push({
      signal: init.signal as AbortSignal,
      answer: (status, body = {}) => act(async () => {
        resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
      }),
      fail: () => act(async () => reject(new TypeError('Failed to fetch'))),
    });
  })) as unknown as typeof fetch;
});

afterEach(() => {
  documentLoads.mockRestore();
  resetSessionChangedForTests();
  global.fetch = originalFetch;
  jest.clearAllMocks();
  jest.useRealTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete (document as { visibilityState?: unknown }).visibilityState;
});

const stopped = jest.fn();
function Page() {
  useEffect(() => stopped, []);
  return (
    <>
      <p>athlete list</p>
      <input aria-label="note" />
      <video />
      {createPortal(<p>open dialog</p>, document.body)}
    </>
  );
}

async function openPage() {
  render(<RoleSessionGate allowedRoles={['coach']}><Page /></RoleSessionGate>);
  await asked[0].answer(200, COACH);
  expect(screen.getByText('athlete list')).toBeVisible();
  fireEvent.change(screen.getByLabelText('note'), { target: { value: 'half a note' } });
}
const pass = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
async function comeBack() {
  await act(async () => {
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
const restoreFromCache = (persisted: boolean) => act(async () => {
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
});
let count = 0;
// What another tab's notice looks like when it arrives here.
const fromOtherTab = (notice: string) => act(async () => {
  count += 1;
  window.dispatchEvent(new StorageEvent('storage', {
    key: 'ppbf.sessionChangedAt', newValue: `${notice} other-tab:${count}`,
  }));
});
const expectHidden = () => {
  for (const text of ['athlete list', 'open dialog']) {
    const shown = screen.queryByText(text);
    if (shown) expect(shown).not.toBeVisible();
  }
};
const expectGone = () => {
  expect(screen.queryByText('athlete list')).toBeNull();
  expect(screen.queryByText('open dialog')).toBeNull();
};
const documentLoadCount = () =>
  documentLoads.mock.calls.filter(([first]) => /navigation/i.test(String(first?.message ?? first))).length;

describe('a session-change notice', () => {
  test('a sign-out in another tab hides the page at once, and the refusal removes it', async () => {
    await openPage();
    await fromOtherTab('changed');
    expectHidden();
    expect(stopped).toHaveBeenCalled();
    expect(asked).toHaveLength(2);
    await asked[1].answer(200, { authenticated: false });
    expectGone();
    expect(mockRouter.replace).toHaveBeenCalledWith('/login');
  });

  test('nothing is asked while the change is still running; its end asks', async () => {
    await openPage();
    await fromOtherTab('start:x');
    expectHidden();
    expect(asked).toHaveLength(1);
    await fromOtherTab('end:x');
    expect(asked).toHaveLength(2);
  });

  test('the same account, still allowed, gets its page back with what was typed', async () => {
    await openPage();
    await fromOtherTab('changed');
    await asked[1].answer(200, COACH);
    expect(screen.getByText('athlete list')).toBeVisible();
    expect(screen.getByText('open dialog')).toBeVisible();
    expect(screen.getByLabelText('note')).toHaveValue('half a note');
  });

  test.each([
    ['a different account', OTHER_COACH],
    ['the same account in another gym', { ...COACH, organization_id: 'gym-two' }],
    ['an answer that names no account', { ...COACH, account_id: undefined }],
  ])('%s never sees the page, even in an allowed role: a new document loads', async (_name, body) => {
    await openPage();
    await fromOtherTab('changed');
    await asked[1].answer(200, body);
    expectGone();
    expect(documentLoadCount()).toBe(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test('a different account is never let in later, even if the document load did not happen', async () => {
    window.sessionStorage.setItem('ppbf.parent.chosenChild', 'child-one');
    await openPage();
    await fromOtherTab('changed');
    await asked[1].answer(200, OTHER_COACH);
    // What the last person picked is not left for the next one.
    expect(window.sessionStorage.getItem('ppbf.parent.chosenChild')).toBeNull();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await asked[2].answer(200, OTHER_COACH);
    expectGone();
    expect(documentLoadCount()).toBe(2);
  });

  test('a change that starts during the first check: its late answer does not show the page', async () => {
    render(<RoleSessionGate allowedRoles={['coach']}><Page /></RoleSessionGate>);
    await fromOtherTab('start:x');
    await asked[0].answer(200, COACH);
    expectGone();
    expect(documentLoadCount()).toBe(0);
    await fromOtherTab('end:x');
    await asked[1].answer(200, { authenticated: false });
    expect(mockRouter.replace).toHaveBeenCalledWith('/login');
  });

  test('a return check answered while a sign-out is running does not bring the page back', async () => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await fromOtherTab('start:x');
    await asked[1].answer(200, COACH);
    expectHidden();
  });

  test('a change in another tab before the first answer: the page starts over', async () => {
    render(<RoleSessionGate allowedRoles={['coach']}><Page /></RoleSessionGate>);
    await asked[0].answer(500);
    await fromOtherTab('changed');
    await asked[1].answer(200, OTHER_COACH);
    expectGone();
    expect(documentLoadCount()).toBe(1);
  });

  test('a sign-out missed while in the back-forward cache hides the page on Back, inside the 30 seconds', async () => {
    await openPage();
    window.localStorage.setItem('ppbf.sessionChangedAt', 'end:x elsewhere:2');
    await restoreFromCache(true);
    expectHidden();
    expect(asked).toHaveLength(2);
  });

  test('a clip playing on the hidden page is paused; a live camera preview is not', async () => {
    const pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    await openPage();
    await fromOtherTab('changed');
    expect(pause).toHaveBeenCalledTimes(1);
    await asked[1].answer(200, COACH);
    Object.defineProperty(document.querySelector('video'), 'srcObject', { value: {} });
    await fromOtherTab('changed');
    expect(pause).toHaveBeenCalledTimes(1);
    pause.mockRestore();
  });

  test('while hidden, a 429 is no answer: the same account still gets its page back', async () => {
    await openPage();
    await fromOtherTab('changed');
    await asked[1].answer(429);
    expectHidden();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await asked[2].answer(200, COACH);
    expect(screen.getByLabelText('note')).toHaveValue('half a note');
  });

  test('two answers that name nobody are not the same account', async () => {
    const unnamed = { ...COACH, account_id: undefined };
    render(<RoleSessionGate allowedRoles={['coach']}><Page /></RoleSessionGate>);
    await asked[0].answer(200, unnamed);
    await fromOtherTab('changed');
    await asked[1].answer(200, unnamed);
    expectGone();
    expect(documentLoadCount()).toBe(1);
  });

  test('no answer keeps it hidden, with Retry; Retry shows it to the same account', async () => {
    await openPage();
    await fromOtherTab('changed');
    await asked[1].fail();
    expectHidden();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expectHidden();
    await asked[2].answer(200, COACH);
    expect(screen.getByLabelText('note')).toHaveValue('half a note');
    expect(screen.getByLabelText('note')).toBeVisible();
  });

  test.each(['focus', 'Retry'])('a change whose end never comes: %s asks', async (how) => {
    await openPage();
    await fromOtherTab('start:x');
    if (how === 'focus') await act(async () => { window.dispatchEvent(new Event('focus')); });
    else fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(asked).toHaveLength(2);
    await asked[1].answer(200, COACH);
    expect(screen.getByText('athlete list')).toBeVisible();
  });

  test('this tab signing out: hidden, no second redirect, and Back to the page leaves for sign-in', async () => {
    await openPage();
    await act(async () => { await changingSession(Promise.resolve()); });
    expectHidden();
    await asked[1].answer(200, { authenticated: false });
    expectGone();
    // The control's own second notice, and focus, must not start a redirect.
    await act(async () => { announceSessionChange(); window.dispatchEvent(new Event('focus')); });
    expect(asked).toHaveLength(2);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(documentLoadCount()).toBe(0);
    expect(screen.getByRole('heading', { name: 'Signed out' })).toBeVisible();
    expect(readRoleSession()).toBeNull();
    // Sign out of every device can end here with the others still signed in.
    expect(screen.getByText('If this screen stays up after you pressed Sign out of every device, sign in and press it again.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await restoreFromCache(true);
    await asked[2].answer(200, { authenticated: false });
    expectGone();
    expect(mockRouter.replace).toHaveBeenCalledWith('/login');
  });

  test('a 403 after a change in this tab does not claim the device is signed out', async () => {
    await openPage();
    await act(async () => { await changingSession(Promise.resolve()); });
    await asked[1].answer(403);
    expectGone();
    expect(screen.queryByText(/signed out/i)).toBeNull();
    // Nothing is being checked, so it does not say so.
    expect(screen.queryByText(/checking/i)).toBeNull();
    expect(screen.getByText("This page isn't available for this sign-in. Retry, or sign in again.")).toBeVisible();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(asked).toHaveLength(3);
    // Now something is being checked. The same sign-in, allowed again, opens the page.
    expect(screen.getByText(/Checking your sign-in/)).toBeVisible();
    await asked[2].answer(200, COACH);
    expect(asked).toHaveLength(3);
    expect(screen.getByText('athlete list')).toBeVisible();
  });

  test('a sign-out in this tab that failed brings the page back', async () => {
    await openPage();
    await act(async () => { announceSessionChange(); });
    expectHidden();
    await asked[1].answer(200, COACH);
    expect(screen.getByText('athlete list')).toBeVisible();
  });
});

describe('coming back to the page', () => {
  test('the same account keeps the page and what was typed, on screen throughout', async () => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    expect(asked).toHaveLength(2);
    expect(screen.getByLabelText('note')).toBeVisible();
    await asked[1].answer(200, COACH);
    expect(screen.getByLabelText('note')).toBeVisible();
    expect(screen.getByLabelText('note')).toHaveValue('half a note');
    expect(stopped).not.toHaveBeenCalled();
  });

  test('a lost role removes the page', async () => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await asked[1].answer(200, { ...COACH, role: 'parent' });
    expectGone();
    expect(documentLoadCount()).toBe(1);
  });

  test('a changed role gets a new document even where both roles may see the page', async () => {
    render(<RoleSessionGate allowedRoles={['coach', 'staff']}><Page /></RoleSessionGate>);
    await asked[0].answer(200, COACH);
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await asked[1].answer(200, { ...COACH, role: 'staff' });
    expectGone();
    expect(documentLoadCount()).toBe(1);
  });

  test.each([401, 403])('a %s removes the page', async (status) => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await asked[1].answer(status);
    expectGone();
    expect(mockRouter.replace).toHaveBeenCalledWith('/login');
  });

  test.each([
    ['another account', 'acct-two'],
    ['the same account', 'acct-one'],
  ])('a session this page cannot use (%s) is a refusal, not a missing answer', async (_name, account_id) => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await asked[1].answer(200, { authenticated: true, role: 'parent', auth_provider: 'magic_link', account_id });
    expectGone();
    expect(mockRouter.replace).toHaveBeenCalledWith('/login');
  });

  test('an answer that arrived whole and names no session is a refusal', async () => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await asked[1].answer(200, { account_id: 'acct-two' });
    expectGone();
  });

  test('a page already leaving asks nothing on more notices, and asks again if the person comes back to it', async () => {
    await openPage();
    await fromOtherTab('changed');
    await asked[1].answer(200, { authenticated: false });
    await fromOtherTab('changed');
    await fromOtherTab('changed');
    expect(asked).toHaveLength(2);
    await pass(RETURN_CHECK_MS);
    // The sign-in page has written this by then.
    window.localStorage.setItem('ppbf.device.gymTabletSignedOutAt', String(Date.now()));
    await restoreFromCache(true);
    expect(asked).toHaveLength(3);
  });

  test('after the page is closed, nothing more is asked', async () => {
    const view = render(<RoleSessionGate allowedRoles={['coach']}><Page /></RoleSessionGate>);
    await asked[0].answer(200, COACH);
    await comeBack();
    view.unmount();
    await fromOtherTab('changed');
    await pass(IN_VIEW_CHECK_MS);
    await comeBack();
    await restoreFromCache(true);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.device.gymTabletSignedOutAt', newValue: '1000' }));
    });
    expect(asked).toHaveLength(1);
  });

  test('closed while held by a running change, focus asks nothing', async () => {
    const view = render(<RoleSessionGate allowedRoles={['coach']}><Page /></RoleSessionGate>);
    await asked[0].answer(200, COACH);
    await fromOtherTab('start:x');
    view.unmount();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(asked).toHaveLength(1);
  });

  test('a different account removes the page', async () => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await asked[1].answer(200, OTHER_COACH);
    expectGone();
    expect(documentLoadCount()).toBe(1);
  });

  test.each(['network', 500, 429, 'cut-off body'] as const)('no usable answer (%s) keeps the page and says it is not confirmed', async (kind) => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await comeBack();
    await (kind === 'network' ? asked[1].fail() : kind === 'cut-off body' ? asked[1].answer(200, null) : asked[1].answer(kind));
    expect(screen.getByLabelText('note')).toBeVisible();
    expect(screen.getByLabelText('note')).toHaveValue('half a note');
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to verify access');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    // Still unconfirmed until the server answers.
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await asked[2].answer(200, COACH);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('note')).toHaveValue('half a note');
  });

  test('restored from the back-forward cache asks; an ordinary pageshow does not', async () => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    await restoreFromCache(false);
    expect(asked).toHaveLength(1);
    await restoreFromCache(true);
    expect(asked).toHaveLength(2);
  });

  test('at most one check every 30 seconds; an early return is asked when the time is up', async () => {
    await openPage();
    await pass(RETURN_CHECK_MS - 1000);
    await comeBack();
    await comeBack();
    await restoreFromCache(true);
    expect(asked).toHaveLength(1);
    await pass(999);
    expect(asked).toHaveLength(1);
    await pass(1);
    expect(asked).toHaveLength(2);
    await comeBack();
    await pass(RETURN_CHECK_MS - 1);
    expect(asked).toHaveLength(2);
    await pass(1);
    expect(asked).toHaveLength(3);
  });

  test('a delayed check is not sent while the person is away', async () => {
    await openPage();
    await comeBack();
    visibility = 'hidden';
    await pass(RETURN_CHECK_MS);
    expect(asked).toHaveLength(1);
    visibility = 'visible';
    await comeBack();
    expect(asked).toHaveLength(2);
  });

  test('a device clock set back does not stop the checks', async () => {
    await openPage();
    await pass(RETURN_CHECK_MS);
    jest.setSystemTime(Date.now() - 3_600_000);
    await comeBack();
    expect(asked).toHaveLength(2);
  });
});

describe('a page left in view', () => {
  test('a membership ended on another device removes the page at the 5-minute check', async () => {
    await openPage();
    await pass(IN_VIEW_CHECK_MS - 1);
    expect(asked).toHaveLength(1);
    await pass(1);
    expect(asked).toHaveLength(2);
    // On screen while asking, so nothing typed is lost.
    expect(screen.getByLabelText('note')).toBeVisible();
    await asked[1].answer(200, { authenticated: false });
    expectGone();
    expect(mockRouter.replace).toHaveBeenCalledWith('/login');
  });

  test('a check that never answers says the page is not confirmed', async () => {
    honoursAbort = true;
    await openPage();
    await pass(IN_VIEW_CHECK_MS);
    await pass(NO_ANSWER_MS - 1);
    expect(screen.queryByRole('alert')).toBeNull();
    await pass(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to verify access');
    expect(screen.getByLabelText('note')).toHaveValue('half a note');
  });

  test('a tab nobody is looking at is not asked about', async () => {
    await openPage();
    visibility = 'hidden';
    await pass(IN_VIEW_CHECK_MS);
    expect(asked).toHaveLength(1);
  });

  test('a page held by a running change is not asked about by the clock', async () => {
    await openPage();
    await fromOtherTab('start:x');
    await pass(IN_VIEW_CHECK_MS);
    expect(asked).toHaveLength(1);
  });
});

describe('the "nobody is signed in" mark from another tab', () => {
  const mark = (newValue: string | null, key = 'ppbf.device.gymTabletSignedOutAt') => act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  });

  test('hides the page at once and asks', async () => {
    await openPage();
    await mark('1000');
    expectHidden();
    expect(asked).toHaveLength(2);
    await asked[1].answer(200, { authenticated: false });
    expectGone();
  });

  test('one written while this page was in the back-forward cache is found on Back', async () => {
    await openPage();
    await pass(1000);
    window.localStorage.setItem('ppbf.device.gymTabletSignedOutAt', String(Date.now()));
    await restoreFromCache(true);
    expectHidden();
    expect(asked).toHaveLength(2);
  });

  test('its removal, and other keys, change nothing', async () => {
    await openPage();
    await mark(null);
    await mark('1000', 'ppbf.device.gymTabletLastUse');
    expect(screen.getByText('athlete list')).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  test('after this tab ended its own session, it does not send a second redirect', async () => {
    await openPage();
    await act(async () => { await changingSession(Promise.resolve()); });
    await mark('1000');
    await asked[2].answer(200, { authenticated: false });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});

describe('a page opened while a change is running', () => {
  test('nothing is asked or shown until it ends; then the page starts over', async () => {
    const earlier = render(<RoleSessionGate allowedRoles={['parent']}><Page /></RoleSessionGate>);
    await fromOtherTab('start:x');
    earlier.unmount();
    const before = asked.length;
    render(<RoleSessionGate allowedRoles={['coach']}><Page /></RoleSessionGate>);
    expect(asked).toHaveLength(before);
    expectGone();
    // Retry, with the end lost: what the page itself read may be the last person's.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await asked[before].answer(200, COACH);
    expectGone();
    expect(documentLoadCount()).toBe(1);
  });

  test('a browser that can hear no notices still opens the page, and recovers from its own failed sign-out', async () => {
    const storage = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    await openPage();
    await act(async () => { await changingSession(Promise.resolve()); });
    await asked[1].answer(200, COACH);
    expect(screen.getByText('athlete list')).toBeVisible();
    storage.mockRestore();
  });
});

test('a role this page does not allow is never shown it, and goes to its own home', async () => {
  render(<RoleSessionGate allowedRoles={['coach']}><Page /></RoleSessionGate>);
  await asked[0].answer(200, { ...COACH, role: 'parent' });
  expectGone();
  expect(mockRouter.replace).toHaveBeenCalledWith('/parent/dashboard');
});

test('a late answer is dropped: only the newest check changes what is shown', async () => {
  await openPage();
  await pass(RETURN_CHECK_MS);
  await comeBack();
  await fromOtherTab('changed');
  expect(asked).toHaveLength(3);
  expect(asked[1].signal.aborted).toBe(true);
  // This stand-in fetch ignores the abort, as an answer already read would.
  await asked[1].answer(200, COACH);
  expectHidden();
  await asked[2].answer(200, { authenticated: false });
  expectGone();
});
