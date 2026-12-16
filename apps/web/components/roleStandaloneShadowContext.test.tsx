/**
 * @jest-environment jsdom
 */

import { render, screen, waitFor } from '@testing-library/react';

import RoleStandaloneView from './RoleStandaloneView';
import { useShowArrival } from './TabletArrival';

/* AS-13 CS-16c: the page context SHADOW is handed is the page's door name, not
 * a web address. Where a page has no door it is the page's own heading
 * (roleLabel), OVERWATCH answer Q3 A on #2157. */

const router = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => router }));

jest.mock('./ShadowChatButton', () => ({
  __esModule: true,
  default: ({ context }: { context?: string }) => <span data-testid="shadow-context">{context}</span>,
}));

beforeEach(() => {
  (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ authenticated: true, role: 'coach', auth_provider: 'microsoft' }),
  })) as unknown as typeof fetch;
});

test('a page with a door hands SHADOW the door name', async () => {
  render(
    <RoleStandaloneView roleLabel="Coach Workspace" routeLabel="/coach/performance-analytics" allowedRoles={['coach']}>
      <p>body</p>
    </RoleStandaloneView>,
  );
  await waitFor(() => expect(screen.getByTestId('shadow-context')).toBeTruthy());
  expect(screen.getByTestId('shadow-context').textContent).toBe('Who to See First');
});

test('a page with no door hands SHADOW its own heading, never the address', async () => {
  render(
    <RoleStandaloneView roleLabel="Review Queue" routeLabel="/not/a/door" allowedRoles={['coach']}>
      <p>body</p>
    </RoleStandaloneView>,
  );
  await waitFor(() => expect(screen.getByTestId('shadow-context')).toBeTruthy());
  expect(screen.getByTestId('shadow-context').textContent).toBe('Review Queue');
});

/* ARRIVAL-1 PR d (App Overwatch, answer A on #2813): a gym tablet's arrival
   screen leaves the button out; every other page keeps it where it is. */
function Page({ arrival }: { readonly arrival: boolean }) {
  useShowArrival(arrival);
  return <p>body</p>;
}

test('a gym tablet\'s arrival screen leaves the SHADOW chat button out', async () => {
  render(
    <RoleStandaloneView roleLabel="Athlete Workspace" routeLabel="/athlete/dashboard" allowedRoles={['coach']}>
      <Page arrival />
    </RoleStandaloneView>,
  );
  await waitFor(() => expect(screen.getByText('body')).toBeTruthy());
  expect(screen.queryByTestId('shadow-context')).toBeNull();
});

test('outside arrival mode the button stays, and comes back when arrival mode ends', async () => {
  const shell = (arrival: boolean) => (
    <RoleStandaloneView roleLabel="Athlete Workspace" routeLabel="/athlete/dashboard" allowedRoles={['coach']}>
      <Page arrival={arrival} />
    </RoleStandaloneView>
  );
  const { rerender, unmount } = render(shell(false));
  await waitFor(() => expect(screen.getByTestId('shadow-context')).toBeTruthy());
  expect(screen.getByTestId('shadow-context').textContent).toBe('Athlete Workspace');
  rerender(shell(true));
  expect(screen.queryByTestId('shadow-context')).toBeNull();
  rerender(shell(false));
  expect(screen.getByTestId('shadow-context')).toBeTruthy();
  rerender(shell(true));
  unmount();
  // Leaving the page clears it: the next page's shell draws the button.
  render(
    <RoleStandaloneView roleLabel="Review Queue" routeLabel="/not/a/door" allowedRoles={['coach']}>
      <p>next page</p>
    </RoleStandaloneView>,
  );
  await waitFor(() => expect(screen.getByTestId('shadow-context')).toBeTruthy());
});
