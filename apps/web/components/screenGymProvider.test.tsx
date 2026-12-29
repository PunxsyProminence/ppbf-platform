/** @jest-environment jsdom */

import { act, cleanup, render } from '@testing-library/react';

import { PPBF_PROFILE, SECOND_GYM_PROFILE } from '@/src/testing/organizationProfileFixtures';
import { useOrganizationProfile } from './OrganizationProfileProvider';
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
const signIn = () => act(() => { createPersistentRoleSession('coach'); });
const signOut = () => act(() => { clearRoleSession(); });

beforeEach(() => { mockPath = '/login'; mockRefresh.mockClear(); });
afterEach(() => { cleanup(); clearRoleSession(); });

test('a page loaded while signed in shows that gym and asks for nothing more', () => {
  const { container } = render(layout(true));
  signIn();
  expect(container.textContent).toBe(SECOND_GYM_PROFILE.brand);
  expect(mockRefresh).not.toHaveBeenCalled();
});

test('signing in on the sign-in page takes the signed-out name down and asks for the right one', () => {
  const { container, rerender } = render(layout(false));
  expect(container.textContent).toBe(PPBF_PROFILE.brand);
  signIn();
  expect(container.textContent).toBe('no name');
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  rerender(layout(true));
  expect(container.textContent).toBe(SECOND_GYM_PROFILE.brand);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
});

test('a server that still cannot say is asked once per page, not in a loop', () => {
  const { rerender } = render(layout(false));
  signIn();
  rerender(layout(false));
  rerender(layout(false));
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  mockPath = '/dashboard';
  rerender(layout(false));
  expect(mockRefresh).toHaveBeenCalledTimes(2);
});

test('the next person to sign in on the same tab gets a fresh layout even if the sign-out one never came', () => {
  render(layout(true));
  signIn();
  signOut();
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  signIn();
  expect(mockRefresh).toHaveBeenCalledTimes(2);
});
