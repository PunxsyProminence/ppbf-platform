/**
 * @jest-environment jsdom
 */

// AN ATHLETE'S OWN PHONE: worn by that athlete's hours and nobody else's, never by the gym's program, and the marks
// come and never jump. Everybody else, and every tablet of the gym's, sees the gym's wear and asks for nothing.

import { usePathname } from 'next/navigation';

import { LOOK_KEY } from './looks';
import { landed } from './wear/marks';

jest.mock('next/navigation', () => ({ usePathname: jest.fn(() => '/athlete/dashboard') }));
const at = (pathname: string) => (usePathname as unknown as jest.Mock).mockReturnValue(pathname);
const GYM = 0.9;
const HOURS_100 = landed((100 / 2000) ** 0.6);
const HOURS_400 = landed((400 / 2000) ** 0.6);
const asked = jest.fn();
type Answer = { ok: boolean; json: () => Promise<unknown> };
let answer: () => Promise<Answer>;
const said = (body: unknown, ok = true): Answer => ({ ok, json: async () => body });
const minutes = (hours: number) => async () => said({ minutes: hours * 60 });
let left: (() => void)[] = [];

/** A page load of its own: nothing in memory, only what the device keeps. */
async function load(role: string | null = null) {
  jest.resetModules();
  jest.doMock('next/navigation', () => ({ usePathname }));
  /* eslint-disable @typescript-eslint/no-require-imports */
  const React = require('react') as typeof import('react');
  const { default: WallWear } = require('./WallWear') as typeof import('./WallWear');
  await require('./wear/DrawnWear');
  const session = require('@/components/roleSession') as typeof import('@/components/roleSession');
  const wear = require('./wearShare') as typeof import('./wearShare');
  const tablet = require('@/src/lib/gymTabletMark') as typeof import('@/src/lib/gymTabletMark');
  const rtl = require('@testing-library/react/pure') as typeof import('@testing-library/react/pure');
  /* eslint-enable @typescript-eslint/no-require-imports */
  if (role) session.createPersistentRoleSession(role as never);
  const wall = () => React.createElement(WallWear, { gym: GYM });
  const page = rtl.render(wall());
  const settle = () => rtl.act(async () => { await new Promise((done) => { setTimeout(done, 5); }); });
  const seen: number[] = [];
  const look = () => { const now = Number(page.container.querySelector('.wear-wall')?.getAttribute('data-landed') ?? 0); if (seen.at(-1) !== now) seen.push(now); return now; };
  const watch = new MutationObserver(look);
  watch.observe(page.container, { childList: true, subtree: true, attributes: true });
  look();
  await settle();
  const leave = () => { watch.disconnect(); page.unmount(); };
  left.push(leave);
  return {
    drawn: look, seen, settle,
    signIn: async (as: string) => { rtl.act(() => { session.createPersistentRoleSession(as as never); }); await settle(); },
    signOut: async () => { rtl.act(() => { session.clearRoleSession(); }); await settle(); },
    markTablet: async (on: boolean) => { rtl.act(() => { tablet.setGymTabletMark(on); }); await settle(); },
    officeSays: (share: number) => { rtl.act(() => { wear.tellWear(share); }); },
    goTo: async (pathname: string) => { at(pathname); page.rerender(wall()); await settle(); },
    leave,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  at('/athlete/dashboard');
  asked.mockClear();
  answer = minutes(100);
  global.fetch = jest.fn((...call: unknown[]) => { asked(...call); return answer(); }) as unknown as typeof fetch;
});
afterEach(() => { for (const leave of left) leave(); left = []; });

it("draws the athlete's own hours, asked for once, and never the gym's on the way there", async () => {
  const page = await load();
  expect(page.drawn()).toBe(0); // nobody has said yet who it is
  await page.signIn('athlete');
  expect(page.drawn()).toBe(HOURS_100);
  expect(page.seen).toEqual([0, HOURS_100]);
  await page.goTo('/athlete/locker');
  await page.goTo('/schedule');
  expect(page.drawn()).toBe(HOURS_100);
  expect(asked.mock.calls.map(([url]) => String(url).replace(/^https?:\/\/[^/]+/, ''))).toEqual(['/api/pilot/athlete/time-trained']);
});

it('the next load is drawn by what the phone kept, at once and on any page, and moves on when there are more hours', async () => {
  (await load('athlete')).leave();
  window.sessionStorage.clear(); // as when the app was closed
  at('/schedule');
  answer = minutes(400);
  const page = await load();
  expect(page.seen.filter(Boolean)).toEqual([HOURS_100]);
  await page.signIn('athlete');
  expect(page.drawn()).toBe(HOURS_400);
  expect(page.seen).not.toContain(landed(GYM));
});

it('an athlete with no hours yet has a new phone, however worn the gym is', async () => {
  answer = minutes(0);
  const page = await load('athlete');
  await page.goTo('/schedule');
  expect(page.seen).toEqual([0]);
});

it("what the office's page told this tab about the gym is not laid over an athlete's own phone", async () => {
  const page = await load('admin');
  page.officeSays(0.5);
  await page.settle();
  expect(page.drawn()).toBe(landed(0.5));
  await page.signOut();
  await page.signIn('athlete');
  expect(page.drawn()).toBe(HOURS_100);
});

it("an athlete whose answer is slow sees a clean phone meanwhile, on any page, and not the gym's wear", async () => {
  at('/schedule');
  answer = () => new Promise(() => {});
  const page = await load('athlete');
  await page.settle();
  expect(page.seen).toEqual([0]);
});

it.each(['coach', 'parent', 'admin'])("a %s sees the gym's wear, asks for nothing, and an athlete's is let go of", async (role) => {
  (await load('athlete')).leave();
  asked.mockClear();
  at('/schedule');
  const page = await load(role);
  expect(page.drawn()).toBe(landed(GYM));
  expect(asked).not.toHaveBeenCalled();
  expect(window.localStorage.getItem('ppbf.wear.own')).toBeNull();
  await page.signOut();
  expect(page.drawn()).toBe(landed(GYM));
});

it("a tablet of the gym's wears with the gym, whoever signs in on it, and keeps nothing of theirs", async () => {
  window.localStorage.setItem('ppbf.device.gymTablet', '1');
  const page = await load('athlete');
  expect(page.drawn()).toBe(landed(GYM));
  expect(asked).not.toHaveBeenCalled();
  expect(window.localStorage.getItem('ppbf.wear.own')).toBeNull();
  await page.markTablet(false);
  expect(page.drawn()).toBe(HOURS_100);
  await page.markTablet(true);
  expect(page.drawn()).toBe(landed(GYM));
  expect(window.localStorage.getItem('ppbf.wear.own')).toBeNull();
});

it('a visitor on the public pages sees the gym, with nothing asked', async () => {
  at('/');
  const page = await load();
  expect(page.drawn()).toBe(landed(GYM));
  expect(asked).not.toHaveBeenCalled();
});

it.each([
  ['a refusal', async () => said({}, false)],
  ['no answer', async () => { throw new TypeError('offline'); }],
  ['an answer without minutes', async () => said({ minutes: null })],
  ['an answer that is no JSON', async () => ({ ok: true, json: async () => { throw new SyntaxError('<'); } })],
])('%s leaves the phone as it was, and the next page asks again', async (_what, how) => {
  (await load('athlete')).leave();
  asked.mockClear();
  answer = how as () => Promise<Answer>;
  const page = await load('athlete');
  expect(page.drawn()).toBe(HOURS_100);
  answer = minutes(400);
  await page.goTo('/athlete/locker');
  expect(page.drawn()).toBe(HOURS_400);
  expect(asked).toHaveBeenCalledTimes(2);
});

it('gives up on a question nobody answers after ten seconds, and the next page asks again', async () => {
  const patience: (() => void)[] = [];
  const real = window.setTimeout;
  const timers = jest.spyOn(window, 'setTimeout').mockImplementation(((work: () => void, wait?: number) => {
    if (wait !== 10_000) return real(work, wait);
    patience.push(work);
    return 0;
  }) as never);
  try {
    // As a browser does it: never an answer, and a refusal once it is given up.
    answer = () => new Promise((_done, refuse) => { (asked.mock.calls.at(-1)![1] as RequestInit).signal!.addEventListener('abort', () => refuse(new Error('AbortError'))); });
    const page = await load('athlete');
    await page.goTo('/athlete/locker');
    expect(asked).toHaveBeenCalledTimes(1); // still waiting for the first
    expect(patience).toHaveLength(1);
    patience[0]();
    await page.settle();
    answer = minutes(100);
    await page.goTo('/athlete/dashboard');
    expect(asked).toHaveBeenCalledTimes(2);
    expect(page.drawn()).toBe(HOURS_100);
  } finally { timers.mockRestore(); }
});

it('an app left open asks again on the next page after ten minutes, and not before', async () => {
  const page = await load('athlete');
  const real = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(real + 9 * 60_000);
  await page.goTo('/athlete/locker');
  expect(asked).toHaveBeenCalledTimes(1);
  answer = minutes(400);
  clock.mockReturnValue(real + 11 * 60_000);
  await page.goTo('/athlete/dashboard');
  expect(page.drawn()).toBe(HOURS_400);
  clock.mockRestore();
});

it("the next athlete on the same phone never sees the wear of the one before, and is asked for at once", async () => {
  answer = minutes(400);
  const page = await load('athlete');
  await page.signOut();
  expect(window.localStorage.getItem('ppbf.wear.own')).toBeNull();
  const before = page.seen.length;
  let mine: (one: Answer) => void = () => {};
  answer = () => new Promise((done) => { mine = done; });
  await page.signIn('athlete');
  expect(page.drawn()).toBe(0);
  mine(said({ minutes: 6000 }));
  await page.settle();
  expect(page.drawn()).toBe(HOURS_100);
  expect(page.seen.slice(before - 1)).toEqual([HOURS_400, 0, HOURS_100].slice(page.seen[before - 1] === 0 ? 1 : 0));
  expect(asked).toHaveBeenCalledTimes(2);
});

it.each(['1.5', '-0.2', 'all of it', ''])('a kept share of "%s" is none', async (odd) => {
  window.localStorage.setItem('ppbf.wear.own', odd);
  answer = () => new Promise(() => {});
  const page = await load('athlete');
  expect(page.seen).toEqual([0]);
});

it("the next athlete on the same phone gets their own hours, and an answer still on its way for the one before is dropped", async () => {
  let late: (one: Answer) => void = () => {};
  answer = () => new Promise((done) => { late = done; });
  const page = await load('athlete');
  await page.signOut();
  answer = minutes(400);
  await page.signIn('athlete');
  expect(page.drawn()).toBe(HOURS_400);
  late(said({ minutes: 6000 }));
  await page.settle();
  expect(page.drawn()).toBe(HOURS_400);
});

it('asks nothing in the old look, nor in a room that never wears', async () => {
  at('/athlete/dashboard/sparring');
  await load('athlete');
  expect(asked).not.toHaveBeenCalled();
  window.localStorage.setItem(LOOK_KEY, 'old');
  at('/athlete/dashboard');
  const page = await load('athlete');
  expect(page.drawn()).toBe(0);
  expect(asked).not.toHaveBeenCalled();
});

it('a device that keeps nothing still wears with the hours, for as long as the page is open', async () => {
  const blocked = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  const alsoBlocked = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  try {
    const page = await load('athlete');
    expect(page.drawn()).toBe(HOURS_100);
  } finally { blocked.mockRestore(); alsoBlocked.mockRestore(); }
});
