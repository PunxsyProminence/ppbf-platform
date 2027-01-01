/**
 * @jest-environment jsdom
 */

// THE SHORT STOP IN BOTH LOOKS, through the page itself: it waits, it sends on, or it says the check failed and offers the
// same two ways on. There is no role gate on this page: it is where a role is asked for.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { toldBy } from '@/src/testing/bothLooks';

import DashboardEntryPage from './page';

// One object for the whole file: a fresh one for every render would start the page's effect again each time.
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));
let mockAnswers: ('waiting' | 'lost' | object)[] = [];
const mockLoad: jest.Mock<Promise<unknown>, unknown[]> = jest.fn(() => {
  const next = mockAnswers.length > 1 ? mockAnswers.shift() : mockAnswers[0];
  if (next === 'waiting') return new Promise<unknown>(() => {});
  return next === 'lost' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(next);
});
const mockClear = jest.fn();
const mockKeep = jest.fn();
jest.mock('@/components/roleSession', () => ({
  loadAuthoritativeRoleSession: (...sent: unknown[]) => mockLoad(...sent),
  clearRoleSession: () => mockClear(),
  persistAuthoritativeRoleSession: (session: unknown) => mockKeep(session),
}));
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function bothWays(answers: typeof mockAnswers, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    cleanup();
    jest.clearAllMocks();
    window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
    mockAnswers = [...answers];
    const { container } = render(<DashboardEntryPage />);
    await settle();
    expect(container.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push({
      ...toldBy(container), asked: mockLoad.mock.calls.map(([url]) => String(url).replace(/^https?:\/\/[^/]+/, '')), sent: mockRouter.replace.mock.calls, cleared: mockClear.mock.calls.length, kept: mockKeep.mock.calls,
    });
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words).toEqual(expect.arrayContaining(['Dashboard Entry', 'Home', 'One moment — we are checking who you are and sending you to your own page.']));
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

it('waits, with nothing to press', async () => {
  const seen = await bothWays(['waiting']);
  expect(seen.offers).toEqual([]);
  expect(seen.asked).toEqual(['/api/pilot/auth/session']);
});

it('sends a signed-in person on to their own page', async () => {
  const session = { role: 'coach' };
  const seen = await bothWays([{ ok: true, session, destination: '/coach' }]);
  expect(seen.sent).toEqual([['/coach']]);
  expect(seen.kept).toEqual([[session]]);
});

it('sends anybody else to sign in', async () => {
  const seen = await bothWays([{ ok: false, reason: 'unauthenticated' }]);
  expect(seen.sent).toEqual([['/login']]);
  expect(seen.cleared).toBe(1);
});

it.each([['answered with an error', { ok: false, reason: 'server_error' }], ['never answered', 'lost']] as const)('says so when the check %s, and offers the two ways on', async (_what, answer) => {
  const seen = await bothWays([answer]);
  expect(seen.words).toContain('Session check failed');
  expect(seen.offers.map((one) => one.split('|').slice(3, 5))).toEqual([['Retry', ''], ['Back to sign in', '/login']]);
  expect(seen.sent).toEqual([]);
  expect(seen.cleared).toBe(0);
});

it('asks again on Retry, and waits again while it does', async () => {
  const seen = await bothWays(['lost', 'waiting'], async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); await settle(); });
  expect(seen.asked).toHaveLength(2);
  expect(seen.words).not.toContain('Session check failed');
  expect(seen.offers).toEqual([]);
});
