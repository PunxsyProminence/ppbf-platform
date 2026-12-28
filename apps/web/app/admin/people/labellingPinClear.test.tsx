/**
 * @jest-environment jsdom
 */

/**
 * Clear Labelling PIN on the Gym Office roster (lane OFF, OFF-3; OVERWATCH GO
 * Q2 A on #2395; OD-2026-10-03-001 H3: an organization admin can clear a
 * member's labelling PIN but never see or choose it). DELETE
 * /api/pilot/teach-shadow/labeller-pin is unchanged and not exercised here.
 *
 * Offered on the rows whose role here can hold a PIN (coach, organization
 * admin), switched on. The roster cannot say who has one, so the arming text
 * says "if they have one" and the notice follows the answer's `cleared`.
 */

import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import PeopleConsolePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('@/components/usePilotSession', () => ({
  usePilotSession: () => ({ loading: false, role: 'organization_admin', accountId: 'admin-1', authProvider: 'microsoft' }),
  isOrganizationAdminSessionRole: () => true,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const originalFetch = global.fetch;

/** What each row is called on screen: a name, or the role and that none is held. */
const NAMES: Record<string, string> = {
  'coach@example.com': 'Coach, name not recorded',
  'staff@example.com': 'Staff, name not recorded',
  'admin-1': 'Gym Admin, name not recorded',
  'peer-admin@example.com': 'Peer Admin',
  'legacy-admin@example.com': 'Legacy Admin',
  'gone-coach@example.com': 'Gone Coach',
  'volunteer@example.com': 'Volunteer',
  'parent@example.com': 'Parent',
  'board@example.com': 'Board',
  'athlete-on': 'Athlete, name not recorded',
};
const shown = (id: string): string => NAMES[id] ?? id;

function member(accountId: string, role: string, overrides: Record<string, unknown> = {}) {
  return {
    account_id: accountId,
    login_email: accountId,
    auth_provider: 'microsoft',
    role,
    athlete_id: null,
    active_flag: true,
    has_pin: false,
    membership_active: true,
    ...overrides,
  };
}

type MemberRow = ReturnType<typeof member>;

const MEMBERS: MemberRow[] = [
  member('admin-1', 'organization_admin'),
  member('peer-admin@example.com', 'organization_admin'),
  member('legacy-admin@example.com', 'admin'),
  member('coach@example.com', 'coach'),
  member('gone-coach@example.com', 'coach', { active_flag: false, membership_active: false }),
  member('staff@example.com', 'staff'),
  member('volunteer@example.com', 'volunteer'),
  member('parent@example.com', 'parent'),
  member('board@example.com', 'board'),
  member('athlete-on', 'athlete', { login_email: null, auth_provider: 'ppbf_local', athlete_id: 'ath-on', has_pin: true }),
];

type Outcome = { ok: boolean; status?: number; error?: string; cleared?: unknown };

let serverChange: (change: (rows: MemberRow[]) => MemberRow[]) => void = () => {};

function installFetch(onClear: (body: Record<string, unknown>) => Outcome = () => ({ ok: true, cleared: true })): jest.Mock {
  let members: MemberRow[] = MEMBERS;
  serverChange = (change) => { members = change(members); };
  const mock = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/api/pilot/teach-shadow/labeller-pin')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const outcome = onClear(body);
      return {
        ok: outcome.ok,
        status: outcome.status ?? (outcome.ok ? 200 : 400),
        json: async () => (outcome.ok ? { ok: true, cleared: outcome.cleared } : { error: outcome.error }),
      } as Response;
    }
    if (url.includes('/api/pilot/admin/accounts/deactivate')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { account_id: string; active_flag: boolean };
      members = members.map((m) => (m.account_id === body.account_id
        ? { ...m, active_flag: body.active_flag, membership_active: body.active_flag }
        : m));
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    }
    if (url.includes('/api/pilot/admin/athlete-pin-directory')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, items: [] }) } as Response;
    }
    if (url.includes('/api/pilot/admin/staff')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, organization_id: 'org-1', members, guardian_links: [] }) } as Response;
    }
    return { ok: true, status: 200, json: async () => ({}) } as Response;
  });
  global.fetch = mock as never;
  return mock;
}

async function renderConsole(onClear?: (body: Record<string, unknown>) => Outcome): Promise<jest.Mock> {
  const mock = installFetch(onClear);
  render(<PeopleConsolePage />);
  await screen.findByText('Coach, name not recorded');
  return mock;
}

function clears(mock: jest.Mock): Array<[string, RequestInit]> {
  return mock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/teach-shadow/labeller-pin')) as Array<[string, RequestInit]>;
}

function rowOf(label: string): HTMLElement {
  const row = screen.getAllByText(shown(label)).map((node) => node.closest('tr')).find((tr) => tr !== null);
  if (!row) throw new Error(`no register row for ${label}`);
  return row as HTMLElement;
}

const clearName = (who: string) => `Clear labelling PIN for ${shown(who)}`;

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('where it is offered', () => {
  it('on a switched-on coach or organization admin row (the legacy admin role too), the admin’s own included', async () => {
    await renderConsole();

    for (const who of ['admin-1', 'peer-admin@example.com', 'legacy-admin@example.com', 'coach@example.com']) {
      expect(within(rowOf(who)).getByRole('button', { name: clearName(who) })).not.toBeNull();
    }
  });

  it('not on a switched-off coach, nor on a role that cannot hold a labelling PIN', async () => {
    await renderConsole();

    for (const who of ['gone-coach@example.com', 'staff@example.com', 'volunteer@example.com', 'parent@example.com', 'board@example.com']) {
      expect(within(rowOf(who)).queryByRole('button', { name: /^Clear labelling PIN/ })).toBeNull();
    }
    expect(screen.queryByRole('button', { name: clearName('athlete-on') })).toBeNull();
  });
});

describe('it asks first', () => {
  it('sends nothing on the first press and says what the second does', async () => {
    const mock = await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: clearName('coach@example.com') }));

    expect(clears(mock)).toHaveLength(0);
    expect(within(rowOf('coach@example.com')).getByText(
      /Clears Coach, name not recorded's labelling PIN, if they have one\. They set a new one themselves on Teach Shadow\./,
    )).not.toBeNull();
  });

  it('Keep backs out without sending', async () => {
    const mock = await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: clearName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Keep' }));

    expect(clears(mock)).toHaveLength(0);
    expect(screen.getByRole('button', { name: clearName('coach@example.com') })).not.toBeNull();
  });
});

describe('the clear', () => {
  it('sends a DELETE with only the account, once, and leaves the row unarmed', async () => {
    const mock = await renderConsole(() => ({ ok: true, cleared: true }));

    fireEvent.click(screen.getByRole('button', { name: clearName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Clear' }));

    await waitFor(() => expect(clears(mock)).toHaveLength(1));
    const [url, init] = clears(mock)[0];
    expect(url).toMatch(/\/api\/pilot\/teach-shadow\/labeller-pin$/);
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(String(init.body))).toEqual({ account_id: 'coach@example.com' });
    expect(await screen.findByText(
      "Coach, name not recorded's labelling PIN is cleared. They set a new one themselves on Teach Shadow.",
    )).not.toBeNull();
    expect(within(rowOf('coach@example.com')).queryByRole('button', { name: 'Confirm Clear' })).toBeNull();
    expect(within(rowOf('coach@example.com')).getByRole('button', { name: clearName('coach@example.com') })).not.toBeNull();
  });

  it('says nothing changed when there was no PIN', async () => {
    await renderConsole(() => ({ ok: true, cleared: false }));

    fireEvent.click(screen.getByRole('button', { name: clearName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Clear' }));

    expect(await screen.findByText('Coach, name not recorded had no labelling PIN, so nothing changed.')).not.toBeNull();
    expect(screen.queryByText(/labelling PIN is cleared/)).toBeNull();
  });

  it('claims neither when the answer does not say', async () => {
    await renderConsole(() => ({ ok: true, cleared: undefined }));

    fireEvent.click(screen.getByRole('button', { name: clearName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Clear' }));

    expect(await screen.findByText(/did not say whether there was a PIN/)).not.toBeNull();
    expect(screen.queryByText(/labelling PIN is cleared/)).toBeNull();
    expect(screen.queryByText(/so nothing changed/)).toBeNull();
  });

  it("a refusal is shown in the server's words and claims nothing", async () => {
    await renderConsole(() => ({ ok: false, status: 403, error: 'Only an organization admin of this gym can clear a labelling PIN' }));

    fireEvent.click(screen.getByRole('button', { name: clearName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Clear' }));

    expect(await screen.findByText('Only an organization admin of this gym can clear a labelling PIN')).not.toBeNull();
    expect(screen.queryByText(/labelling PIN is cleared/)).toBeNull();
  });
});

describe('an armed clear is never out of sight, and never comes back armed', () => {
  it('keeps its row in view under the find box', async () => {
    await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: clearName('coach@example.com') }));
    fireEvent.change(screen.getByLabelText('Find a person'), { target: { value: 'peer-admin' } });

    expect(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Clear' })).not.toBeNull();
  });

  it('a re-read that no longer offers it disarms it', async () => {
    await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: clearName('coach@example.com') }));
    serverChange((rows) => rows.map((m) => (m.account_id === 'coach@example.com'
      ? { ...m, active_flag: false, membership_active: false }
      : m)));
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate Gone Coach' }));
    await waitFor(() => expect(within(rowOf('coach@example.com')).getByText('Deactivated')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Confirm Clear' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Reactivate Coach, name not recorded' }));
    await waitFor(() => expect(within(rowOf('coach@example.com')).queryByText('Deactivated')).toBeNull());
    expect(within(rowOf('coach@example.com')).getByRole('button', { name: clearName('coach@example.com') })).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm Clear' })).toBeNull();
  });
});
