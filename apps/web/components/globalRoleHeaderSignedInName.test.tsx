/**
 * @jest-environment jsdom
 */

// The bar puts the name beside the role, and each new page starts without one
// until the server answers for it.

import type { ReactNode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';

import GlobalRoleHeader from './GlobalRoleHeader';
import { clearRoleSession, createPersistentRoleSession } from './roleSession';

let pathname = '/dashboard';
jest.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));
jest.mock('./TabletIdleSignOut', () => ({ __esModule: true, default: () => null }));

let names: Array<(name: string) => void>;
const realFetch = global.fetch;

beforeEach(() => {
  pathname = '/dashboard';
  names = [];
  jest.spyOn(document, 'hasFocus').mockReturnValue(true);
  global.fetch = jest.fn((url: string) => (url.endsWith('/api/pilot/auth/session?name=1')
    ? new Promise((resolve) => {
      names.push((name) => resolve({ ok: true, json: async () => ({ authenticated: true, role: 'coach', display_name: name }) }));
    })
    : Promise.resolve({ ok: false, status: 404, json: async () => ({}) }))) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  act(() => { clearRoleSession(); });
  global.fetch = realFetch;
});

const shown = () => document.querySelector('[data-signed-in-name]') as HTMLElement | null;
const answer = (index: number, name: string) => act(async () => { names[index](name); });

it('puts the name before the role, in the same group, and drops it on a new page until that page is answered', async () => {
  createPersistentRoleSession('coach');
  const view = render(<GlobalRoleHeader />);
  await answer(0, 'Test Coach');
  expect(shown()?.parentElement?.textContent).toBe('Signed in as Test Coach·Coach');

  pathname = '/coach';
  view.rerender(<GlobalRoleHeader />);
  expect(shown()).toBeNull();
  expect(screen.getByText('Coach').parentElement?.textContent).toBe('Coach');

  // Back again before anything answers: the earlier page's name does not return.
  pathname = '/dashboard';
  view.rerender(<GlobalRoleHeader />);
  await answer(1, 'Test Person Stale');
  expect(shown()).toBeNull();
  await answer(2, 'Test Coach');
  expect(shown()?.textContent).toBe('Signed in as Test Coach');
});

it('on the page Microsoft sign-in lands on, takes the mark once and asks again', async () => {
  createPersistentRoleSession('coach');
  document.cookie = 'ppbf_session_changed=1; Path=/';
  const view = render(<GlobalRoleHeader />);

  expect(document.cookie).not.toContain('ppbf_session_changed');
  expect(names).toHaveLength(2);
  view.rerender(<GlobalRoleHeader />);
  expect(names).toHaveLength(2);
});

it('asks for no name when nobody is signed in', () => {
  render(<GlobalRoleHeader />);

  expect(names).toHaveLength(0);
});
