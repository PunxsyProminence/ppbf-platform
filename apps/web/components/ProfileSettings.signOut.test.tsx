/**
 * @jest-environment jsdom
 */

/**
 * "Sign out of every device" (OD-2026-10-06-025 r3 "Build all", feature C7):
 * the self-service caller of /api/pilot/auth/logout-all, which existed with
 * nothing on any screen calling it.
 *
 * Two things must hold. The request names NO account: the route acts on the
 * session's own account and a body naming one would be a route that can be
 * pointed at the wrong person. And a refused call leaves the person signed in
 * HERE and says so, rather than bouncing them to /login as if it had worked.
 */

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import ProfileSettings from './ProfileSettings';
import { subscribeSessionChange } from '@/src/lib/sessionChanged';

const replace = jest.fn();
jest.mock('next/navigation', () => ({
  usePathname: () => '/profile',
  useRouter: () => ({ replace, push: jest.fn() }),
}));

const clearRoleSession = jest.fn();
jest.mock('./roleSession', () => ({
  clearRoleSession: () => clearRoleSession(),
}));

jest.mock('./FightCard', () => ({
  __esModule: true,
  default: () => null,
}));

const SETTINGS = {
  nickname: null,
  nickname_locked: false,
  corner: 'red',
  program: 'fitness',
  has_photo: false,
  photo_review_state: 'none',
};

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

async function renderCorner(onLogoutAll: () => Response): Promise<jest.Mock> {
  const fetchMock = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/auth/logout-all')) return onLogoutAll();
    if (String(url).includes('/api/pilot/profile/me')) return jsonResponse({ settings: SETTINGS, card: null });
    return jsonResponse({}, false);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<ProfileSettings />);
  await screen.findByText('Your sign-in');
  return fetchMock;
}

test('posts to logout-all with the cookie and NO body, clears the client session and goes to /login', async () => {
  const fetchMock = await renderCorner(() => jsonResponse({ ok: true }));
  const told = jest.fn();
  const off = subscribeSessionChange(told);

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

  await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
  expect(told).toHaveBeenCalledTimes(2);
  off();
  const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/auth/logout-all')) as [string, RequestInit];
  expect(call[1].method).toBe('POST');
  expect(call[1].credentials).toBe('include');
  expect(call[1].body).toBeUndefined();
  expect(clearRoleSession).toHaveBeenCalledTimes(1);
});

test('a refused call keeps the person signed in here and says so, in the server\'s words', async () => {
  await renderCorner(() => jsonResponse({ error: 'Account not found or cannot be revoked' }, false));

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Account not found or cannot be revoked');
  // Law 3: the error line carries ▲ as well as its words (lane U1, SC2-4).
  expect(screen.getByRole('alert').textContent).toContain('\u25b2');
  expect(replace).not.toHaveBeenCalled();
  expect(clearRoleSession).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Sign out of every device' })).toBeEnabled();
});

// A start-day save left unanswered in this tab (src/lib/gapStartDayRecords.ts) goes with a confirmed sign-out only.
test.each([
  ['done', () => jsonResponse({ ok: true }), 0],
  ['refused', () => jsonResponse({ error: 'no' }, false), 1],
] as Array<[string, () => Response, number]>)('a sign-out of every device that was %s clears the start-day records only when it is done', async (_name, answer, left) => {
  window.sessionStorage.clear();
  window.sessionStorage.setItem('ppbf.gapStartDay.made-up', '{}');
  await renderCorner(answer);
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));
  if (left === 0) await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
  else await screen.findByRole('alert');
  expect(window.sessionStorage).toHaveLength(left);
});

test('the wording is the member\'s own act, not the admin control\'s', async () => {
  await renderCorner(() => jsonResponse({ ok: true }));

  expect(screen.getByText(/this ends every session you hold here, including this one/)).toBeInTheDocument();
  expect(screen.queryByText('Sign Out Everywhere')).not.toBeInTheDocument();
});

/* Review 21G-F4. The route revokes every session before its audit write, and
   now answers ok even when that row is lost, so the screen leaves for /login.
   When the screen gets no answer it can read, it cannot know whether the
   sign-out happened, and says only that: never "signed out", never "still
   signed in" (Overwatch, #2572). */
// The route test is what proves the lost-audit-row ok (logout-all/route.test.ts);
// this pins only that the screen leaves on that ok.
test('an ok answer (as the route now sends after a lost audit row) signs this device out', async () => {
  await renderCorner(() => jsonResponse({ ok: true }));

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

  await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
  expect(clearRoleSession).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('no answer at all says the sign-out could not be confirmed, not that you are still signed in', async () => {
  await renderCorner(() => {
    throw new TypeError('Failed to fetch');
  });

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Could not confirm the sign-out. Try again.');
  expect(alert.textContent).not.toMatch(/signed (in|out)/i);
  expect(replace).not.toHaveBeenCalled();
  expect(clearRoleSession).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Sign out of every device' })).toBeEnabled();
});

test('an OK answer whose body did not arrive is not called a failure either', async () => {
  await renderCorner(() => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } }) as unknown as Response);

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Could not confirm the sign-out. Try again.');
  expect(alert.textContent).not.toMatch(/signed (in|out)/i);
  expect(replace).not.toHaveBeenCalled();
});

test('a server that did not revoke still says you are still signed in here', async () => {
  await renderCorner(() => jsonResponse({}, false));

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('That did not sign you out. You are still signed in here.');
  expect(replace).not.toHaveBeenCalled();
  expect(clearRoleSession).not.toHaveBeenCalled();
});

/* SIGNOUT-4 (review 24F-F6): logout-all answers 401 before it reads whose
   account this is, so a 401 means NOTHING was revoked -- this device's session
   had already expired or been ended, and every other device stays signed in.
   The screen must never treat that as done. */
describe('SIGNOUT-4: a 401 from logout-all is never reported as done', () => {
  const ALREADY_OUT = 'This device was already signed out. Sign in again, then use Sign out of every device.';
  const unauthorized = () =>
    ({ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) }) as unknown as Response;

  test('a 401 says this device was already signed out, and stays on the page', async () => {
    await renderCorner(unauthorized);
    const told = jest.fn();
    const off = subscribeSessionChange(told);

    fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(ALREADY_OUT);
    expect(alert.textContent).not.toMatch(/every device (is|was|has been) signed out|signed out everywhere/i);
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    // The bar is told: this device's session has ended.
    expect(told).toHaveBeenCalledTimes(2);
    off();
    expect(replace).not.toHaveBeenCalled();
    expect(clearRoleSession).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Sign out of every device' })).toBeEnabled();
  });

  test('"Sign in again" takes the ordinary sign-out exit to /login', async () => {
    await renderCorner(unauthorized);

    fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));

    expect(clearRoleSession).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/login');
  });

  test('a real success still leaves for /login with no line and no "Sign in again"', async () => {
    await renderCorner(() => jsonResponse({ ok: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
    expect(clearRoleSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in again' })).not.toBeInTheDocument();
  });

  test('after the 401 line, pressing it again and succeeding leaves for /login', async () => {
    const answers = [unauthorized, () => jsonResponse({ ok: true })];
    await renderCorner(() => (answers.shift() ?? unauthorized)());

    fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(ALREADY_OUT);

    fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
    expect(clearRoleSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Sign in again' })).not.toBeInTheDocument();
  });

  test('a refusal after the 401 line drops the "Sign in again" offer and says you are still signed in', async () => {
    const answers = [unauthorized, () => jsonResponse({}, false)];
    await renderCorner(() => (answers.shift() ?? unauthorized)());

    fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));
    await screen.findByRole('button', { name: 'Sign in again' });

    fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

    expect(await screen.findByText('That did not sign you out. You are still signed in here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in again' })).not.toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });
});

test('a gateway\'s 504 says the sign-out could not be confirmed', async () => {
  await renderCorner(() => ({ ok: false, status: 504, json: async () => { throw new SyntaxError('not json'); } }) as unknown as Response);

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of every device' }));

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Could not confirm the sign-out. Try again.');
  expect(alert.textContent).not.toMatch(/signed (in|out)/i);
  expect(replace).not.toHaveBeenCalled();
});
