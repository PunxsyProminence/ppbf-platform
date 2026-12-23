/**
 * @jest-environment jsdom
 */

// Jason 2026-12-23: the bar says who is signed in, the name beside the role.
// The real session cache runs here (nothing of roleSession is mocked), so the
// path is the one the app takes: session payload, cache, bar.

import type { ReactNode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';

import GlobalRoleHeader from './GlobalRoleHeader';
import {
  clearRoleSession,
  createPersistentRoleSession,
  persistAuthoritativeRoleSession,
  resolveAuthoritativeRoleSession,
} from './roleSession';

jest.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

jest.mock('./TabletIdleSignOut', () => ({ __esModule: true, default: () => null }));

function signInFrom(role: string, displayName?: unknown) {
  const resolution = resolveAuthoritativeRoleSession({
    authenticated: true,
    role,
    auth_provider: 'microsoft',
    ...(displayName === undefined ? {} : { display_name: displayName }),
  });
  if (!resolution.ok) throw new Error(resolution.reason);
  persistAuthoritativeRoleSession(resolution.session);
  render(<GlobalRoleHeader />);
}

const shownName = () => document.querySelector('[data-signed-in-name]');

afterEach(() => {
  cleanup();
  act(() => clearRoleSession());
});

it.each([
  ['athlete', 'ZZ-TEST Athlete', 'Athlete'],
  ['coach', 'Test Coach', 'Coach'],
  ['organization_admin', 'Test Admin Person', 'Gym Admin'],
])('shows a signed-in %s by %s beside the role', (role, name, words) => {
  signInFrom(role, name);

  const shown = shownName() as HTMLElement;
  expect(shown.textContent).toBe(`Signed in as ${name}`);
  // Beside the role plate: the same group holds both, the name first.
  expect(shown.parentElement?.textContent).toBe(`Signed in as ${name}·${words}`);
});

it.each([undefined, null, '', '   ', 42])('shows the role alone when the session carries no name (%p)', (name) => {
  signInFrom('coach', name);

  expect(shownName()).toBeNull();
  expect(screen.getByText('Coach').parentElement?.textContent).toBe('Coach');
  expect(document.body.textContent).not.toMatch(/undefined|null|·/);
});

it('wraps a long name to two lines, whole in the page and said once', () => {
  const long = 'Test Athlete With A Very Long Double Barrelled Family Name';
  signInFrom('athlete', long);

  const shown = shownName() as HTMLElement;
  expect(Array.from(shown.classList)).toEqual(expect.arrayContaining(['line-clamp-2', 'break-words', 'min-w-0']));
  expect(Array.from(shown.classList)).not.toContain('truncate');
  // No tooltip repeating it to a screen reader.
  expect(shown.hasAttribute('title')).toBe(false);
  expect(shown.textContent).toBe(`Signed in as ${long}`);
});

it('stays on the phone bar', () => {
  signInFrom('athlete', 'ZZ-TEST Athlete');

  expect(Array.from((shownName() as HTMLElement).classList)).not.toContain('hidden');
});

it('does not carry one person\'s name over to the next sign-in', () => {
  signInFrom('coach', 'Test Coach');
  act(() => {
    createPersistentRoleSession('athlete');
  });

  expect(shownName()).toBeNull();
});
