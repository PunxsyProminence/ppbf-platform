/**
 * @jest-environment jsdom
 */

/**
 * Two sign-in recovery controls on the Gym Office roster (lane OFF, OFF-1;
 * Overwatch GO on #2395). Both routes and their role checks are unchanged;
 * this is only the screen for them.
 *
 * RESET MICROSOFT SIGN-IN (CL-A19; OD-2026-10-06-016 rulings 1 and 2): POST
 * /api/pilot/admin/accounts/microsoft-unbind. Unlinks the Microsoft account a
 * login is bound to and signs that person out on every device; nothing is
 * linked until they next sign in with Microsoft, and that sign-in can still be
 * refused (switched off, gym closed, directory user on another login). The server
 * refuses the caller's own account and anyone not an active member of this
 * gym, so the row offers it only on another member's Microsoft-provider login
 * that is switched on. `cleared` false means nothing was linked and nothing
 * was written.
 *
 * REPAIR SIGN-IN (the stranded-guardian remediation, #115): POST
 * /api/pilot/admin/accounts/repair-auth-provider. A non-athlete login made on
 * the old PIN path has no way in -- the Microsoft sign-in matches provider
 * 'microsoft' only and a session on a non-athlete ppbf_local account is
 * revoked the moment it is read (auth.ts) -- yet the roster labelled it by
 * role, "Signs in with an email link". The row now says it cannot sign in,
 * and offers the repair on exactly the rows the route's SQL repairs: switched
 * on, with a sign-in address, not the platform owner.
 *
 * Both are armed per row like Deactivate: the first press only says what the
 * second will do. Both routes need a Microsoft-authenticated session, so
 * neither is drawn on any other.
 */

import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import PeopleConsolePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

const mockSession = { loading: false, role: 'organization_admin', accountId: 'admin-1', authProvider: 'microsoft' };

jest.mock('@/components/usePilotSession', () => ({
  usePilotSession: () => mockSession,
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
  'gone@example.com': 'Gone',
  'old-parent@example.com': 'Old Parent',
  'old-staff@example.com': 'Old Staff',
  'old-board@example.com': 'Old Board',
  'old-off@example.com': 'Old Off',
  'old-admin@example.com': 'Old Admin',
  'old-coach@example.com': 'Old Coach',
  'owner@example.com': 'Owner',
  'old-owner@example.com': 'Old Owner',
  'parent@example.com': 'Parent',
  'athlete-on': 'Athlete, name not recorded',
  'old-noemail': 'Staff, name not recorded',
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
  // The signed-in admin's own row.
  member('admin-1', 'organization_admin'),
  member('peer-admin@example.com', 'organization_admin'),
  member('coach@example.com', 'coach'),
  member('gone@example.com', 'coach', { active_flag: false, membership_active: false }),
  member('athlete-on', 'athlete', { login_email: null, auth_provider: 'ppbf_local', athlete_id: 'ath-on', has_pin: true }),
  // Logins made on the old PIN path for someone who is not an athlete.
  member('old-staff@example.com', 'staff', { auth_provider: 'ppbf_local' }),
  member('old-parent@example.com', 'parent', { auth_provider: 'ppbf_local' }),
  member('old-board@example.com', 'board', { auth_provider: 'ppbf_local' }),
  member('old-noemail', 'staff', { auth_provider: 'ppbf_local', login_email: null }),
  member('old-off@example.com', 'staff', { auth_provider: 'ppbf_local', active_flag: false }),
  // The two roles the offline local runtime lets sign in by PIN.
  member('old-admin@example.com', 'organization_admin', { auth_provider: 'ppbf_local' }),
  member('old-coach@example.com', 'coach', { auth_provider: 'ppbf_local' }),
  // Platform owner rows: the routes refuse them.
  member('owner@example.com', 'platform_owner'),
  member('old-owner@example.com', 'platform_owner', { auth_provider: 'ppbf_local' }),
];

interface Options {
  members?: MemberRow[];
  onUnbind?: (body: Record<string, unknown>) => { ok: boolean; status?: number; error?: string; cleared?: unknown };
  /** `bare`: the answer carries no role or address. */
  onRepair?: (body: Record<string, unknown>) => { ok: boolean; status?: number; error?: string; bare?: boolean };
}

/** Changes the server's rows from outside the page (another tab). */
let serverChange: (change: (rows: MemberRow[]) => MemberRow[]) => void = () => {};

function installFetch(options: Options = {}): jest.Mock {
  let members: MemberRow[] = options.members ?? MEMBERS;
  serverChange = (change) => { members = change(members); };
  const mock = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/api/pilot/admin/accounts/microsoft-unbind')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { account_id: string };
      const outcome = options.onUnbind?.(body) ?? { ok: true, cleared: true };
      return {
        ok: outcome.ok,
        status: outcome.status ?? (outcome.ok ? 200 : 400),
        json: async () => (outcome.ok ? { ok: true, account_id: body.account_id, cleared: outcome.cleared } : { error: outcome.error }),
      } as Response;
    }
    if (url.includes('/api/pilot/admin/accounts/repair-auth-provider')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { account_id: string };
      const outcome = options.onRepair?.(body) ?? { ok: true };
      if (outcome.ok) {
        members = members.map((m) => (m.account_id === body.account_id ? { ...m, auth_provider: 'microsoft' } : m));
      }
      const repaired = members.find((m) => m.account_id === body.account_id);
      return {
        ok: outcome.ok,
        status: outcome.status ?? (outcome.ok ? 200 : 400),
        json: async () => (!outcome.ok
          ? { error: outcome.error }
          : outcome.bare
            ? { ok: true, account_id: body.account_id }
            : { ok: true, account_id: body.account_id, role: repaired?.role, login_email: repaired?.login_email, auth_provider: 'microsoft' }),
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

async function renderConsole(options: Options = {}): Promise<jest.Mock> {
  const mock = installFetch(options);
  render(<PeopleConsolePage />);
  await screen.findByText(shown(options.members?.[0]?.account_id ?? 'coach@example.com'));
  return mock;
}

/** Holds every POST to `path` until `release` is called; `mock` records them. */
function holdPosts(path: string): { release: () => void; mock: jest.Mock } {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const inner = global.fetch;
  const mock = jest.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes(path)) await gate;
    return inner(url, init);
  });
  global.fetch = mock as never;
  return { release, mock };
}

function callsTo(mock: jest.Mock, path: string): Array<[string, RequestInit]> {
  return mock.mock.calls.filter(([url]) => String(url).includes(path)) as Array<[string, RequestInit]>;
}

function staffReads(mock: jest.Mock): number {
  return mock.mock.calls.filter(([url, init]) => String(url).includes('/api/pilot/admin/staff') && (init?.method ?? 'GET') === 'GET').length;
}

function rowOf(label: string): HTMLElement {
  const row = screen.getAllByText(shown(label)).map((node) => node.closest('tr')).find((tr) => tr !== null);
  if (!row) throw new Error(`no register row for ${label}`);
  return row as HTMLElement;
}

const resetName = (who: string) => `Reset Microsoft sign-in for ${shown(who)}`;
const repairName = (who: string) => `Repair sign-in for ${shown(who)}`;

afterEach(() => {
  global.fetch = originalFetch;
  mockSession.authProvider = 'microsoft';
  jest.restoreAllMocks();
});

describe('Reset Microsoft Sign-In: where it is offered', () => {
  it("is offered on another member's switched-on Microsoft login, an admin's or a coach's", async () => {
    await renderConsole();

    for (const who of ['peer-admin@example.com', 'coach@example.com']) {
      expect(within(rowOf(who)).getByRole('button', { name: resetName(who) })).not.toBeNull();
    }
  });

  it("is not offered on the admin's own row, a switched-off row, an athlete's PIN login, an old-PIN login or the platform owner", async () => {
    await renderConsole();

    for (const who of ['admin-1', 'gone@example.com', 'old-staff@example.com', 'old-parent@example.com', 'owner@example.com']) {
      expect(within(rowOf(who)).queryByRole('button', { name: /^Reset Microsoft sign-in/ })).toBeNull();
    }
    expect(screen.queryByRole('button', { name: resetName('athlete-on') })).toBeNull();
  });
});

describe('Reset Microsoft Sign-In: it asks first', () => {
  it('sends nothing on the first press and says what the second will do', async () => {
    const mock = await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));

    expect(callsTo(mock, '/accounts/microsoft-unbind')).toHaveLength(0);
    const row = rowOf('coach@example.com');
    expect(within(row).getByText(/this unlinks it and signs them out on every device/)).not.toBeNull();
    expect(within(row).getByText(/Nothing is linked until they next sign in with Microsoft\./)).not.toBeNull();
  });

  it('Keep backs out without sending', async () => {
    const mock = await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Keep' }));

    expect(callsTo(mock, '/accounts/microsoft-unbind')).toHaveLength(0);
    expect(screen.getByRole('button', { name: resetName('coach@example.com') })).not.toBeNull();
  });
});

describe('Reset Microsoft Sign-In: the reset', () => {
  it('posts the account once and says they are signed out everywhere when a link was cleared', async () => {
    const mock = await renderConsole({ onUnbind: () => ({ ok: true, cleared: true }) });

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Reset' }));

    await waitFor(() => expect(callsTo(mock, '/accounts/microsoft-unbind')).toHaveLength(1));
    const [url, init] = callsTo(mock, '/accounts/microsoft-unbind')[0];
    expect(url).toMatch(/\/api\/pilot\/admin\/accounts\/microsoft-unbind$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ account_id: 'coach@example.com' });
    expect(await screen.findByText(
      "Coach, name not recorded's Microsoft sign-in is reset. They are signed out on every device, and nothing is linked until they next sign in with Microsoft.",
    )).not.toBeNull();
    // Never a heavier sibling.
    expect(callsTo(mock, '/accounts/deactivate')).toHaveLength(0);
    expect(callsTo(mock, '/accounts/pin-reset')).toHaveLength(0);
  });

  it('says nothing changed when no Microsoft account was linked', async () => {
    await renderConsole({ onUnbind: () => ({ ok: true, cleared: false }) });

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Reset' }));

    expect(await screen.findByText('Coach, name not recorded had no Microsoft account linked, so nothing changed.')).not.toBeNull();
    expect(screen.queryByText(/is reset\. They are signed out/)).toBeNull();
  });

  it('claims neither outcome when the answer does not say', async () => {
    await renderConsole({ onUnbind: () => ({ ok: true, cleared: undefined }) });

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Reset' }));

    expect(await screen.findByText(/did not say whether a Microsoft account was linked/)).not.toBeNull();
    expect(screen.queryByText(/is reset\. They are signed out/)).toBeNull();
    expect(screen.queryByText(/so nothing changed/)).toBeNull();
  });

  it("a refusal is shown in the server's words and claims nothing", async () => {
    await renderConsole({ onUnbind: () => ({ ok: false, status: 404, error: 'Not found: account' }) });

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Reset' }));

    expect(await screen.findByText('Not found: account')).not.toBeNull();
    expect(screen.queryByText(/is reset\. They are signed out/)).toBeNull();
  });
});

describe('an old-PIN login says it cannot sign in', () => {
  it('reads "Cannot sign in: old PIN login", not "Signs in with an email link"', async () => {
    await renderConsole();

    for (const who of ['old-staff@example.com', 'old-parent@example.com', 'old-board@example.com']) {
      const row = rowOf(who);
      expect(within(row).getByText('Cannot sign in: old PIN login')).not.toBeNull();
      expect(within(row).queryByText('Signs in with an email link')).toBeNull();
      expect(within(row).queryByText('Signs in with Microsoft')).toBeNull();
    }
    // Without an address too: the label is true even where the repair cannot run.
    expect(within(rowOf('old-noemail')).getByText('Cannot sign in: old PIN login')).not.toBeNull();
  });

  it('a switched-off old-PIN login still reads Deactivated', async () => {
    await renderConsole();

    expect(within(rowOf('old-off@example.com')).getByText('Deactivated')).not.toBeNull();
  });

  it('a Microsoft-provider coach still reads as signing in with an email link', async () => {
    await renderConsole();

    expect(within(rowOf('coach@example.com')).getByText('Signs in with an email link')).not.toBeNull();
  });
});

describe('Repair Sign-In: where it is offered', () => {
  it('is offered on a switched-on old-PIN login with an address', async () => {
    await renderConsole();

    for (const who of ['old-staff@example.com', 'old-parent@example.com', 'old-board@example.com']) {
      expect(within(rowOf(who)).getByRole('button', { name: repairName(who) })).not.toBeNull();
    }
  });

  it('is not offered with no address, switched off, on a Microsoft login, on an athlete or on the platform owner', async () => {
    await renderConsole();

    expect(within(rowOf('old-noemail')).queryByRole('button', { name: /^Repair sign-in/ })).toBeNull();
    for (const who of ['old-off@example.com', 'coach@example.com', 'peer-admin@example.com', 'old-owner@example.com']) {
      expect(within(rowOf(who)).queryByRole('button', { name: /^Repair sign-in/ })).toBeNull();
    }
    expect(screen.queryByRole('button', { name: repairName('athlete-on') })).toBeNull();
  });
});

describe('Repair Sign-In: it asks first, then repairs', () => {
  it('sends nothing on the first press and names how they will sign in', async () => {
    const mock = await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: repairName('old-staff@example.com') }));
    expect(callsTo(mock, '/accounts/repair-auth-provider')).toHaveLength(0);
    expect(within(rowOf('old-staff@example.com')).getByText(
      /Moves Old Staff's login off the old PIN record, which signs in athletes only\. After this they sign in with an emailed link sent to old-staff@example\.com\./,
    )).not.toBeNull();

    // An admin-type role signs in with Microsoft, and the arming text says so.
    fireEvent.click(screen.getByRole('button', { name: repairName('old-board@example.com') }));
    expect(within(rowOf('old-board@example.com')).getByText(/After this they sign in with Microsoft, as old-board@example\.com\./)).not.toBeNull();
  });

  it('Keep backs out without sending', async () => {
    const mock = await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: repairName('old-staff@example.com') }));
    fireEvent.click(within(rowOf('old-staff@example.com')).getByRole('button', { name: 'Keep' }));

    expect(callsTo(mock, '/accounts/repair-auth-provider')).toHaveLength(0);
    expect(screen.getByRole('button', { name: repairName('old-staff@example.com') })).not.toBeNull();
  });

  it('posts the account once, re-reads the roster, and the row then signs in and offers no repair', async () => {
    const mock = await renderConsole();
    const readsBefore = staffReads(mock);

    fireEvent.click(screen.getByRole('button', { name: repairName('old-parent@example.com') }));
    fireEvent.click(within(rowOf('old-parent@example.com')).getByRole('button', { name: 'Confirm Repair' }));

    await waitFor(() => expect(callsTo(mock, '/accounts/repair-auth-provider')).toHaveLength(1));
    const [url, init] = callsTo(mock, '/accounts/repair-auth-provider')[0];
    expect(url).toMatch(/\/api\/pilot\/admin\/accounts\/repair-auth-provider$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ account_id: 'old-parent@example.com' });

    expect(await screen.findByText(
      'Old Parent can now sign in, with an emailed link sent to old-parent@example.com.',
    )).not.toBeNull();
    await waitFor(() => expect(staffReads(mock)).toBeGreaterThan(readsBefore));
    await waitFor(() => {
      const row = rowOf('old-parent@example.com');
      expect(within(row).queryByText('Cannot sign in: old PIN login')).toBeNull();
      expect(within(row).queryByRole('button', { name: /^Repair sign-in/ })).toBeNull();
    });
  });

  it("a refusal is shown in the server's words and claims nothing", async () => {
    await renderConsole({
      onRepair: () => ({ ok: false, status: 404, error: 'Not found: no active, stranded (ppbf_local) non-athlete account with a login email matches that account_id in this organization' }),
    });

    fireEvent.click(screen.getByRole('button', { name: repairName('old-staff@example.com') }));
    fireEvent.click(within(rowOf('old-staff@example.com')).getByRole('button', { name: 'Confirm Repair' }));

    expect(await screen.findByText(/no active, stranded \(ppbf_local\) non-athlete account/)).not.toBeNull();
    expect(screen.queryByText(/can now sign in/)).toBeNull();
  });
});

describe('an armed control is never out of sight, and never comes back armed', () => {
  it('an armed Reset or Repair keeps its row in view under the find box', async () => {
    await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));
    fireEvent.click(screen.getByRole('button', { name: repairName('old-staff@example.com') }));
    fireEvent.change(screen.getByLabelText('Find a person'), { target: { value: 'peer-admin' } });

    expect(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Reset' })).not.toBeNull();
    expect(within(rowOf('old-staff@example.com')).getByRole('button', { name: 'Confirm Repair' })).not.toBeNull();
    expect(screen.getByText(/and 2 kept in view until what is open on them is confirmed or cancelled/)).not.toBeNull();
  });

  it('a re-read that no longer offers the control disarms it, so it does not come back armed', async () => {
    await renderConsole();

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));
    fireEvent.click(screen.getByRole('button', { name: repairName('old-staff@example.com') }));
    // Both are switched off in another tab; the next re-read (after an
    // unrelated reactivation here) must drop both armed controls.
    serverChange((rows) => rows.map((m) => (m.account_id === 'coach@example.com' || m.account_id === 'old-staff@example.com'
      ? { ...m, active_flag: false, membership_active: false }
      : m)));
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate Gone' }));

    await waitFor(() => expect(within(rowOf('coach@example.com')).getByText('Deactivated')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Confirm Reset' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm Repair' })).toBeNull();

    // Switched back on: each row offers its control again, unarmed, one press
    // from arming and two from acting.
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate Coach, name not recorded' }));
    await waitFor(() => expect(within(rowOf('coach@example.com')).queryByText('Deactivated')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate Old Staff' }));
    await waitFor(() => expect(within(rowOf('old-staff@example.com')).queryByText('Deactivated')).toBeNull());

    expect(within(rowOf('coach@example.com')).getByRole('button', { name: resetName('coach@example.com') })).not.toBeNull();
    expect(within(rowOf('old-staff@example.com')).getByRole('button', { name: repairName('old-staff@example.com') })).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm Reset' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm Repair' })).toBeNull();
  });
});

describe('after the write', () => {
  it('a cleared reset re-reads the roster and leaves the row unarmed', async () => {
    const mock = await renderConsole({ onUnbind: () => ({ ok: true, cleared: true }) });
    const readsBefore = staffReads(mock);

    fireEvent.click(screen.getByRole('button', { name: resetName('coach@example.com') }));
    fireEvent.click(within(rowOf('coach@example.com')).getByRole('button', { name: 'Confirm Reset' }));

    await screen.findByText(/Coach, name not recorded's Microsoft sign-in is reset/);
    await waitFor(() => expect(staffReads(mock)).toBeGreaterThan(readsBefore));
    expect(within(rowOf('coach@example.com')).queryByRole('button', { name: 'Confirm Reset' })).toBeNull();
    expect(within(rowOf('coach@example.com')).getByRole('button', { name: resetName('coach@example.com') })).not.toBeNull();
  });

  it('a repair answer without a role or address claims no particular way in', async () => {
    await renderConsole({ onRepair: () => ({ ok: true, bare: true }) });

    fireEvent.click(screen.getByRole('button', { name: repairName('old-staff@example.com') }));
    fireEvent.click(within(rowOf('old-staff@example.com')).getByRole('button', { name: 'Confirm Repair' }));

    expect(await screen.findByText('Old Staff can now sign in.')).not.toBeNull();
  });

  it.each([
    { control: 'Reset', path: '/accounts/microsoft-unbind', arm: resetName('coach@example.com'), who: 'coach@example.com', confirm: 'Confirm Reset' },
    { control: 'Repair', path: '/accounts/repair-auth-provider', arm: repairName('old-staff@example.com'), who: 'old-staff@example.com', confirm: 'Confirm Repair' },
  ])('$control: while the write is out, its Confirm cannot be pressed again', async ({ path, arm, who, confirm }) => {
    await renderConsole();
    const { release, mock } = holdPosts(path);

    fireEvent.click(screen.getByRole('button', { name: arm }));
    fireEvent.click(within(rowOf(who)).getByRole('button', { name: confirm }));

    await waitFor(() => expect(
      (within(rowOf(who)).getByRole('button', { name: confirm }) as HTMLButtonElement).disabled,
    ).toBe(true));
    fireEvent.click(within(rowOf(who)).getByRole('button', { name: confirm }));
    release();
    await waitFor(() => expect(within(rowOf(who)).queryByRole('button', { name: confirm })).toBeNull());
    expect(callsTo(mock, path)).toHaveLength(1);
  });
});

describe('seen from a session that is not Microsoft (the offline local runtime)', () => {
  it('offers neither control, since both routes refuse that session', async () => {
    mockSession.authProvider = 'ppbf_local';
    await renderConsole();

    expect(screen.queryByRole('button', { name: /^Reset Microsoft sign-in/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Repair sign-in/ })).toBeNull();
  });

  it('does not call an organization admin or coach PIN login stranded, and still calls the rest so', async () => {
    mockSession.authProvider = 'ppbf_local';
    await renderConsole();

    for (const who of ['old-admin@example.com', 'old-coach@example.com']) {
      expect(within(rowOf(who)).queryByText('Cannot sign in: old PIN login')).toBeNull();
    }
    for (const who of ['old-staff@example.com', 'old-parent@example.com']) {
      expect(within(rowOf(who)).getByText('Cannot sign in: old PIN login')).not.toBeNull();
    }
  });

  it('on a Microsoft session, those two read as old PIN logins and offer the repair', async () => {
    await renderConsole();

    for (const who of ['old-admin@example.com', 'old-coach@example.com']) {
      expect(within(rowOf(who)).getByText('Cannot sign in: old PIN login')).not.toBeNull();
      expect(within(rowOf(who)).getByRole('button', { name: repairName(who) })).not.toBeNull();
    }
  });
});

describe('a guardian linked to no athlete', () => {
  it('on an old PIN login: the notice and the row say to repair its sign-in before adding it again', async () => {
    await renderConsole();

    expect(screen.getByText(/needs Repair Sign-In on its row first/)).not.toBeNull();
    expect(screen.queryByText(/signs? in successfully/)).toBeNull();
    expect(within(rowOf('old-parent@example.com')).getByText(/Use Repair Sign-In first\. Then ask them which email address this login uses/)).not.toBeNull();
    expect(within(rowOf('old-parent@example.com')).queryByText(/they sign in to an empty page/)).toBeNull();
  });

  it('names the repair step only where the row draws Repair Sign-In', async () => {
    await renderConsole({
      members: [
        member('coach@example.com', 'coach'),
        // An old PIN login with no address: no Repair button on its row.
        member('old-nomail-parent', 'parent', { auth_provider: 'ppbf_local', login_email: null }),
      ],
    });

    expect(screen.getByText(/1 guardian linked to no athlete/)).not.toBeNull();
    expect(screen.queryByText(/needs Repair Sign-In on its row first/)).toBeNull();
    expect(screen.queryByText(/Use Repair Sign-In first/)).toBeNull();
    expect(screen.queryByText(/they sign in to an empty page/)).toBeNull();
  });

  it('on a PIN session the repair step is not named either', async () => {
    mockSession.authProvider = 'ppbf_local';
    await renderConsole();

    expect(screen.queryByText(/needs Repair Sign-In on its row first/)).toBeNull();
    expect(screen.queryByText(/Use Repair Sign-In first/)).toBeNull();
  });

  it('on a Microsoft login: no repair step is named', async () => {
    await renderConsole({
      members: [
        member('coach@example.com', 'coach'),
        member('parent@example.com', 'parent'),
      ],
    });

    expect(screen.getByText(/1 guardian linked to no athlete/)).not.toBeNull();
    expect(screen.queryByText(/needs Repair Sign-In on its row first/)).toBeNull();
    expect(within(rowOf('parent@example.com')).getByText(/they sign in to an empty page/)).not.toBeNull();
  });
});
