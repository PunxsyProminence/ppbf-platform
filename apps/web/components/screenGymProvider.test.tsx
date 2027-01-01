/** @jest-environment jsdom */

import { act, cleanup, render } from '@testing-library/react';

import { PPBF_PROFILE, SECOND_GYM_PROFILE } from '@/src/testing/organizationProfileFixtures';
import { useOrganizationProfile } from './OrganizationProfileProvider';
import { announceSessionChange, changingSession, resetSessionChangedForTests } from '@/src/lib/sessionChanged';
import { clearRoleSession, createPersistentRoleSession } from './roleSession';
import ScreenGymProvider from './ScreenGymProvider';

const mockRefresh = jest.fn();
const mockRouter = { refresh: mockRefresh };
let mockPath = '/login';
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, usePathname: () => mockPath }));

const Name = () => <p>{useOrganizationProfile()?.brand ?? 'no name'}</p>;
const layout = (signedIn: boolean, profile = signedIn ? SECOND_GYM_PROFILE : PPBF_PROFILE) => (
  <ScreenGymProvider signedIn={signedIn} profile={profile}><Name /></ScreenGymProvider>
);
const signIn = () => act(async () => { createPersistentRoleSession('coach'); });
const signOut = () => act(async () => { clearRoleSession(); });
/** What the server answers, in turn. A promise is one still on its way. */
const mockFetch = jest.fn<Promise<Response>, [string, RequestInit]>();
const says = (profile: unknown, ok = true) => ({ ok, json: async () => ({ profile }) }) as Response;
const THIRD_GYM = { ...SECOND_GYM_PROFILE, brand: 'Third Gym' };

beforeEach(() => { mockPath = '/login'; mockRefresh.mockClear(); mockFetch.mockReset().mockResolvedValue(says(SECOND_GYM_PROFILE)); global.fetch = mockFetch as unknown as typeof fetch; });
afterEach(() => { cleanup(); clearRoleSession(); resetSessionChangedForTests(); });

test('a page loaded while signed in shows that gym and asks for nothing more', async () => {
  const { container } = render(layout(true));
  await signIn();
  expect(container.textContent).toBe(SECOND_GYM_PROFILE.brand);
  expect([mockFetch.mock.calls.length, mockRefresh.mock.calls.length]).toEqual([0, 0]);
});

test('signing in takes the signed-out name down and reads the right one, without asking for the page again', async () => {
  let answer: (response: Response) => void = () => {};
  mockFetch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const { container } = render(layout(false));
  expect(container.textContent).toBe(PPBF_PROFILE.brand);
  await signIn();
  expect(container.textContent).toBe('no name');
  await act(async () => answer(says(SECOND_GYM_PROFILE)));
  expect(container.textContent).toBe(SECOND_GYM_PROFILE.brand);
  // With the session's cookie, from another origin too, and never an answer kept from before.
  expect(mockFetch.mock.calls).toEqual([[expect.stringMatching(/\/api\/pilot\/auth\/screen-gym$/), expect.objectContaining({ credentials: 'include', cache: 'no-store' })]]);
  // A refresh throws the page they are reading back to its top.
  expect(mockRefresh).not.toHaveBeenCalled();
});

test.each([
  ['refuses', () => Promise.resolve(says(PPBF_PROFILE, false))],
  ['cannot be reached', () => Promise.reject(new Error('offline'))],
])('a server that %s is asked once per page, not in a loop, and no gym is named', async (_how, answer) => {
  mockFetch.mockImplementation(answer);
  const { container, rerender } = render(layout(false));
  await signIn();
  rerender(layout(false));
  rerender(layout(false));
  expect(mockFetch).toHaveBeenCalledTimes(1);
  mockPath = '/dashboard';
  await act(async () => rerender(layout(false)));
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe('no name');
});

test('the next person to sign in on the same tab never sees the last one\'s gym, even if the signed-out page never came', async () => {
  const { container } = render(layout(true));
  await signIn();
  await signOut();
  expect([container.textContent, mockRefresh.mock.calls.length, mockFetch.mock.calls.length]).toEqual(['no name', 1, 0]);
  let answer: (response: Response) => void = () => {};
  mockFetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  await signIn();
  expect(container.textContent).toBe('no name');
  await act(async () => answer(says(THIRD_GYM)));
  expect([container.textContent, mockRefresh.mock.calls.length]).toEqual(['Third Gym', 1]);
  // And what was read for them is not kept for whoever follows.
  await signOut();
  mockFetch.mockResolvedValueOnce(says(SECOND_GYM_PROFILE));
  await signIn();
  expect(container.textContent).toBe(SECOND_GYM_PROFILE.brand);
});

describe('one person signs in over another, and the role cache never empties between them', () => {
  /** A request that changes who is signed in, as the sign-in and sign-out screens send it. */
  const change = async () => {
    let done: () => void = () => {};
    const request = changingSession(new Promise<void>((resolve) => { done = resolve; }));
    return { finish: () => act(async () => { done(); await request; }) };
  };

  test.each([
    ['the page never said who was here (an emailed link, or a PIN at ?logout=true)', false],
    ['the page knew who was here', true],
  ])('%s: the last one\'s gym comes down as the sign-in goes out, and the next one\'s is read', async (_how, known) => {
    const { container } = render(layout(true));
    if (known) await signIn();
    expect(container.textContent).toBe(SECOND_GYM_PROFILE.brand);
    // Asked before the new session is there, the server may still answer for the last one.
    mockFetch.mockResolvedValueOnce(known ? says(SECOND_GYM_PROFILE) : says(THIRD_GYM)).mockResolvedValue(says(THIRD_GYM));
    let going: Awaited<ReturnType<typeof change>>;
    await act(async () => { going = await change(); });
    if (!known) expect([container.textContent, mockFetch.mock.calls.length]).toEqual(['no name', 0]);
    await going!.finish();
    await signIn();
    expect(container.textContent).toBe('Third Gym');
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  test('a read still unanswered when the sign-in ends is asked again, and the late answer is not shown', async () => {
    const { container } = render(layout(true));
    await signIn();
    let late: (response: Response) => void = () => {};
    mockFetch.mockReturnValueOnce(new Promise((resolve) => { late = resolve; })).mockResolvedValue(says(THIRD_GYM));
    let going: Awaited<ReturnType<typeof change>>;
    await act(async () => { going = await change(); });
    await going!.finish();
    await act(async () => late(says(SECOND_GYM_PROFILE)));
    expect([container.textContent, mockFetch.mock.calls.length]).toEqual(['Third Gym', 2]);
  });

  test('signing out where nobody was known takes the name down', async () => {
    const { container } = render(layout(true));
    await act(async () => { (await change()).finish(); });
    await signOut();
    expect(container.textContent).toBe('no name');
  });

  test('a change heard from another tab: read again', async () => {
    const { container } = render(layout(true));
    await signIn();
    mockFetch.mockResolvedValueOnce(says(THIRD_GYM));
    await act(async () => { announceSessionChange(); });
    expect(container.textContent).toBe('Third Gym');
  });
});

test('an answer that comes after they have signed out is not shown', async () => {
  let answer: (response: Response) => void = () => {};
  mockFetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  const { container } = render(layout(false));
  await signIn();
  await signOut();
  await act(async () => answer(says(THIRD_GYM)));
  expect(container.textContent).toBe(PPBF_PROFILE.brand);
  expect(mockFetch.mock.calls[0][1].signal?.aborted).toBe(true);
});
