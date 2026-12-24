/**
 * SIGNOUT-3: signOutsAnswered() is what every sign-in on the sign-in panel
 * waits on, so a late sign-out answer (which clears the session cookie) can
 * never land after a fresh sign-in's cookie. endThisSession's own answers are
 * unchanged.
 */

import { endThisSession, endThisSessionWithOutcome, signOutsAnswered } from './signOut';
import { resetSessionChangedForTests, subscribeSessionChange } from './sessionChanged';

type Held = { resolve: (status: number) => void; reject: () => void };

function heldFetcher() {
  const held: Held[] = [];
  const fetcher = jest.fn(() => new Promise<Response>((resolve, reject) => {
    held.push({
      resolve: (status) => resolve({ ok: status >= 200 && status < 300, status } as Response),
      reject: () => reject(new TypeError('Failed to fetch')),
    });
  })) as unknown as typeof fetch;
  return { held, fetcher };
}

async function settledYet(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => { settled = true; }, () => { settled = true; });
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  return settled;
}

describe('SIGNOUT-3: signOutsAnswered', () => {
  test('settles at once when no sign-out is out', async () => {
    expect(await settledYet(signOutsAnswered())).toBe(true);
  });

  test('waits for every sign-out this page sent, not only the first', async () => {
    const { held, fetcher } = heldFetcher();
    void endThisSession(fetcher);
    void endThisSessionWithOutcome(fetcher);
    const waiting = signOutsAnswered();

    expect(await settledYet(waiting)).toBe(false);
    held[0].resolve(200);
    expect(await settledYet(waiting)).toBe(false);
    held[1].resolve(500);
    expect(await settledYet(waiting)).toBe(true);
  });

  test('a sign-out sent while a sign-in is waiting is waited for too', async () => {
    const { held, fetcher } = heldFetcher();
    void endThisSession(fetcher);
    const waiting = signOutsAnswered();
    void endThisSession(fetcher);

    held[0].resolve(200);
    expect(await settledYet(waiting)).toBe(false);
    held[1].resolve(200);
    expect(await settledYet(waiting)).toBe(true);
  });

  test('a sign-out that failed counts as answered, and the wait never rejects', async () => {
    const { held, fetcher } = heldFetcher();
    void endThisSession(fetcher);
    const waiting = signOutsAnswered();
    held[0].reject();
    await expect(waiting).resolves.toBeUndefined();
  });

  test.each<[string, number | 'throw', boolean]>([
    ['200', 200, true],
    ['401', 401, true],
    ['500', 500, false],
    ['no answer', 'throw', false],
  ])('endThisSession still answers %s as before', async (_name, answer, expected) => {
    const { held, fetcher } = heldFetcher();
    const ended = endThisSession(fetcher);
    if (answer === 'throw') held[0].reject();
    else held[0].resolve(answer);
    expect(await ended).toBe(expected);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/api/pilot/auth/logout'), {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
    });
  });
});

// Every sign-out control goes through endThisSession, /login?logout=true and
// the tablet's idle sign-out included.
describe('a sign-out says the session is changing, whatever comes back', () => {
  const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  beforeEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { addEventListener: () => {}, removeEventListener: () => {}, localStorage: { setItem: () => {} } },
    });
  });
  afterEach(() => {
    // Node has a real BroadcastChannel: close it, or the run never ends.
    resetSessionChangedForTests();
    if (realWindow) Object.defineProperty(globalThis, 'window', realWindow);
    else delete (globalThis as { window?: unknown }).window;
  });

  test.each<[number | 'throw']>([[200], [401], [500], [503], ['throw']])('on %s: as it goes out and as it ends', async (status) => {
    const told = jest.fn();
    subscribeSessionChange(told);
    let heardBeforeSending = -1;
    const fetcher = (async () => {
      await Promise.resolve();
      heardBeforeSending = told.mock.calls.length;
      if (status === 'throw') throw new TypeError('Failed to fetch');
      return { ok: status < 300, status };
    }) as unknown as typeof fetch;
    await endThisSession(fetcher);

    expect(heardBeforeSending).toBe(1);
    expect(told).toHaveBeenCalledTimes(2);
  });
});
