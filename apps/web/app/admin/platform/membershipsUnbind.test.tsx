/**
 * @jest-environment jsdom
 */

// Lane OFF, OFF-2: two platform owner writes the desk had no control for.
//
//   Gym Membership -> POST /api/pilot/platform/organizations/memberships
//   Reset Microsoft Sign-In -> POST /api/pilot/platform/users/microsoft-unbind
//
// Both routes and their role checks are unchanged and are not exercised here.
// What this proves is the page: each write goes through the desk's own
// press-twice confirmation (F-084), sends exactly what its armed button named,
// and says afterwards only what the answer showed.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import PlatformConsole from './page';
import { usePilotSession, type PilotSessionState } from '@/components/usePilotSession';

jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: jest.fn(),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const mockUsePilotSession = usePilotSession as jest.Mock;
const originalFetch = global.fetch;

const OWNER: PilotSessionState = {
  role: 'platform_owner',
  organizationId: 'ppbf',
  authProvider: 'microsoft',
  accountId: 'owner-1',
  mustChangePin: false,
  loading: false,
};

const GYMS = [
  { organization_id: 'org-punxsy', organization_name: 'Punxsy Prominence', status: 'active' },
  { organization_id: 'org-second', organization_name: 'Second Street Boxing', status: 'active' },
];

const MEMBERSHIPS = '/api/pilot/platform/organizations/memberships';
const UNBIND = '/api/pilot/platform/users/microsoft-unbind';

type Post = { url: string; body: Record<string, unknown> };

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

/** The desk's load GETs, plus a recording POST spy whose answer a test can set. */
function mountDesk(answer: (url: string, body: Record<string, unknown>) => Response = (_url, body) =>
  jsonResponse({ ok: true, ...body })) {
  const posts: Post[] = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const target = String(url);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      posts.push({ url: target, body });
      return answer(target, body);
    }
    if (target.includes('/api/pilot/platform/organizations')) {
      return jsonResponse({ organizations: GYMS });
    }
    return jsonResponse({ ok: true });
  }) as unknown as typeof fetch;
  render(<PlatformConsole />);
  return { posts };
}

async function chooseGym(name = 'Punxsy Prominence') {
  const option = GYMS.find((gym) => gym.organization_name === name);
  await screen.findByRole('option', { name: new RegExp(name, 'i') });
  fireEvent.change(screen.getByLabelText(/choose a gym/i), { target: { value: option?.organization_id } });
  await waitFor(() => expect(screen.queryByText(/Loading summary/i)).toBeNull());
}

function section(heading: string) {
  const found = screen.getByRole('heading', { name: heading }).closest('section');
  if (!found) {
    throw new Error(`no section for ${heading}`);
  }
  return within(found);
}

const membership = () => section('Gym Membership');
const reset = () => section('Reset Microsoft Sign-In');

function fillMembership(accountId: string, role?: string) {
  fireEvent.change(membership().getByPlaceholderText('account-id'), { target: { value: accountId } });
  if (role) {
    fireEvent.change(membership().getByLabelText('Role'), { target: { value: role } });
  }
}

function fillReset(accountId: string) {
  fireEvent.change(reset().getByPlaceholderText('account-id'), { target: { value: accountId } });
}

function postsTo(posts: Post[], route: string) {
  return posts.filter((post) => post.url.endsWith(route));
}

beforeEach(() => {
  mockUsePilotSession.mockReturnValue(OWNER);
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

describe('Gym Membership', () => {
  test('the role list is the route’s list less the legacy admin alias', async () => {
    mountDesk();
    await chooseGym();

    const options = within(membership().getByLabelText('Role')).getAllByRole('option');
    expect(options.map((option) => (option as HTMLOptionElement).value)).toEqual([
      'organization_admin',
      'coach',
      'staff',
      'volunteer',
      'board',
    ]);
    expect(options.map((option) => option.textContent)).toEqual([
      'Organization Admin',
      'Coach',
      'Staff',
      'Volunteer',
      'Board',
    ]);
  });

  test('the list is read against the route itself, so the two cannot drift', async () => {
    const route = readFileSync(
      path.join(__dirname, '../../api/pilot/platform/organizations/memberships/route.ts'),
      'utf8',
    );
    const literal = /const MANAGEABLE_ROLES: PilotRole\[\] = \[([^\]]*)\]/.exec(route)?.[1] ?? '';
    const routeRoles = [...literal.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    expect(routeRoles.length).toBeGreaterThan(0);

    mountDesk();
    await chooseGym();
    const offered = within(membership().getByLabelText('Role'))
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value);
    expect([...offered].sort()).toEqual(routeRoles.filter((role) => role !== 'admin').sort());
  });

  test('the section says what the write does, including what it leaves alone, and nothing more', async () => {
    mountDesk();
    await chooseGym();
    expect(membership().getByText(/^On sets one account/).textContent).toBe(
      'On sets one account\'s role in the selected gym and switches its membership on; Off changes no role. When no'
        + ' other gym has them, this is their own gym and role, their login goes on or off with it, and they are signed'
        + ' out on every device. When another gym has them, only this gym\'s side changes, and someone not in this gym'
        + ' yet is asked: nothing changes until they accept. Membership Off takes that question back.',
    );
  });

  test('someone another gym has is said to be asked, on both forms, and never to be in the gym', async () => {
    mountDesk((_url, body) => jsonResponse({ ok: true, invited: true, role: body.role }));
    await chooseGym();
    const asked = (who: string, role: string) =>
      `${who} belongs to another gym, so they have been asked to join Punxsy Prominence as ${role}. They are not in it until they accept`;

    fillMembership('acct-7');
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
    fireEvent.click(membership().getByRole('button', { name: /^Press again: set acct-7/ }));
    expect(await screen.findByRole('status')).toHaveTextContent(asked('acct-7', 'Coach'));
    expect(screen.getByRole('status')).not.toHaveTextContent(/membership on|signed out/);

    fireEvent.change(screen.getByPlaceholderText('name@example.org'), { target: { value: 'coach@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add To Gym' }));
    fireEvent.click(screen.getByRole('button', { name: /^Press again: add/ }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(asked('coach@example.org', 'Organization Admin')));
    expect(screen.queryByText(/is now organization admin/)).toBeNull();
  });

  test.each([
    ['their login off', { invited: true, login_off: true, account_id: 'acct-7' }, /so they cannot answer until you switch it on\. To take the question back, use Gym Membership, Membership Off, with the account ID acct-7\./],
    ['the answer\'s words lost', {}, /belongs to another gym, so they have been asked/],
  ])('asked, with %s: says so', async (_label, answer, said) => {
    mountDesk(() => ({ ...jsonResponse(answer), status: 202 }) as Response);
    await chooseGym();
    fillMembership('acct-7');
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
    fireEvent.click(membership().getByRole('button', { name: /^Press again: set acct-7/ }));
    expect(await screen.findByRole('status')).toHaveTextContent(said);
    expect(screen.getByRole('status')).not.toHaveTextContent(/membership on/);
  });

  test.each([[true], [false]])('invited by email, set straight away, with their login switched off %s: says whether they can sign in', async (off) => {
    mountDesk(() => jsonResponse({ ok: true, created: false, login_off: off }));
    await chooseGym();
    fireEvent.change(screen.getByPlaceholderText('name@example.org'), { target: { value: 'coach@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add To Gym' }));
    fireEvent.click(screen.getByRole('button', { name: /^Press again: add/ }));
    const said = await screen.findByText(/coach@example\.org is now/);
    expect(/switched off, so they cannot sign in/.test(said.textContent ?? '')).toBe(off);
    expect(/They sign in with/.test(said.textContent ?? '')).toBe(!off);
  });

  test('what was asked stays to be read; what was set goes after a few seconds, as before', async () => {
    jest.useFakeTimers();
    try {
      let answer: Record<string, unknown> = { ok: true, this_gym_only: true };
      mountDesk(() => jsonResponse(answer));
      await chooseGym();
      fillMembership('acct-7');
      const press = async () => {
        fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
        fireEvent.click(membership().getByRole('button', { name: /^Press again: set acct-7/ }));
        return screen.findByRole('status');
      };
      await press();
      act(() => { jest.advanceTimersByTime(4000); });
      answer = { ok: true, invited: true };
      expect(await press()).toHaveTextContent(/have been asked/);
      act(() => { jest.advanceTimersByTime(60_000); });
      expect(screen.getByRole('status')).toHaveTextContent(/have been asked/);
      answer = { ok: true };
      await press();
      act(() => { jest.advanceTimersByTime(5001); });
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test.each([
    ['On', { this_gym_only: true }, 'acct-7 is Coach in Punxsy Prominence, membership on. They were signed out of it. Their other gym is unchanged.'],
    ['Off', { this_gym_only: true }, 'acct-7 is off in Punxsy Prominence and was signed out of it. Their other gym is unchanged.'],
    ['Off', { this_gym_only: true, login_off: true }, 'Their other gym is unchanged. Their login is switched off, so they cannot sign in to either until you restore it.'],
    ['Off', { question_taken_back: true }, 'The question to acct-7 is taken back. They are not in Punxsy Prominence.'],
  ])('membership %s, answered %j: says what came of it and no more', async (way, answer, said) => {
    mountDesk(() => jsonResponse({ ok: true, ...answer }));
    await chooseGym();
    fillMembership('acct-7');
    fireEvent.click(membership().getByRole('button', { name: way === 'On' ? 'Set Role, Membership On' : 'Membership Off' }));
    fireEvent.click(membership().getByRole('button', { name: /^Press again: (set|switch) acct-7/ }));
    expect((await screen.findByRole('status')).textContent).toContain(said);
    if (!('login_off' in answer)) expect(screen.getByRole('status')).not.toHaveTextContent(/every device|cannot sign in/);
  });

  test('nothing can be pressed before a gym is chosen', async () => {
    mountDesk();
    await screen.findByRole('option', { name: /Punxsy Prominence/i });
    fillMembership('acct-7');

    expect(membership().getByRole('button', { name: 'Set Role, Membership On' })).toBeDisabled();
    expect(membership().getByRole('button', { name: 'Membership Off' })).toBeDisabled();
  });

  test('with no account ID a press arms nothing and sends nothing', async () => {
    const { posts } = mountDesk();
    await chooseGym();

    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the account ID');
    expect(screen.queryByRole('button', { name: /^Press again/ })).toBeNull();
    expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(0);
  });

  const WRITES = [
    {
      button: 'Set Role, Membership On',
      armed:
        'Press again: set acct-7 as Coach in Punxsy Prominence, membership on, and sign them out',
      sent: { organization_id: 'org-punxsy', account_id: 'acct-7', role: 'coach', active_flag: true },
      done:
        'acct-7 is Coach in Punxsy Prominence, membership on. They were signed out on every device.',
    },
    {
      button: 'Membership Off',
      armed:
        'Press again: switch acct-7 off in Punxsy Prominence, and sign them out;'
        + ' if no other gym has them, they cannot sign in until it is switched back on',
      sent: { organization_id: 'org-punxsy', account_id: 'acct-7', role: 'coach', active_flag: false },
      done:
        'acct-7 is off in Punxsy Prominence. They were signed out on every device and cannot'
        + ' sign in until it is switched back on.',
    },
  ];

  test.each(WRITES)('$button: the first press sends nothing and names what the second does', async (write) => {
    const { posts } = mountDesk();
    await chooseGym();
    fillMembership('acct-7', 'coach');

    fireEvent.click(membership().getByRole('button', { name: write.button }));

    expect(membership().getByRole('button', { name: write.armed })).toBeInTheDocument();
    expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(0);
  });

  test.each(WRITES)('$button: the second press sends it once and says what was set', async (write) => {
    const { posts } = mountDesk();
    await chooseGym();
    fillMembership('acct-7', 'coach');

    fireEvent.click(membership().getByRole('button', { name: write.button }));
    fireEvent.click(membership().getByRole('button', { name: write.armed }));

    await waitFor(() => expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(1));
    expect(postsTo(posts, MEMBERSHIPS)[0].body).toEqual(write.sent);
    expect(await screen.findByRole('status')).toHaveTextContent(write.done);
    expect(screen.getByRole('status')).toHaveClass('alert--success');
    expect(await membership().findByRole('button', { name: write.button })).toBeInTheDocument();
  });

  test('changing the role disarms it', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fillMembership('acct-7', 'coach');
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));

    fireEvent.change(membership().getByLabelText('Role'), { target: { value: 'staff' } });

    expect(membership().getByRole('button', { name: 'Set Role, Membership On' })).toBeInTheDocument();
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
    expect(
      membership().getByRole('button', { name: /^Press again: set acct-7 as Staff in Punxsy Prominence, membership on/ }),
    ).toBeInTheDocument();
    expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(0);
  });

  test.each([
    {
      field: 'role',
      away: () => fireEvent.change(membership().getByLabelText('Role'), { target: { value: 'organization_admin' } }),
      back: () => fireEvent.change(membership().getByLabelText('Role'), { target: { value: 'coach' } }),
    },
    { field: 'account', away: () => fillMembership('acct-8'), back: () => fillMembership('acct-7') },
  ])('changing the $field away and back does not re-arm it: the next press only arms', async ({ away, back }) => {
    const { posts } = mountDesk();
    await chooseGym();
    fillMembership('acct-7', 'coach');
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));

    away();
    back();

    expect(membership().getByRole('button', { name: 'Set Role, Membership On' })).toBeInTheDocument();
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
    expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(0);
  });

  test('while the write is out, both buttons are held', async () => {
    let answer: (response: Response) => void = () => {};
    mountDesk(() => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response);
    await chooseGym();
    fillMembership('acct-7', 'coach');
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
    fireEvent.click(membership().getByRole('button', { name: /^Press again: set acct-7/ }));

    await waitFor(() => expect(membership().getAllByRole('button', { name: 'Working...' })).toHaveLength(2));
    for (const button of membership().getAllByRole('button', { name: 'Working...' })) {
      expect(button).toBeDisabled();
    }
    answer(jsonResponse({ ok: true }));
    expect(await membership().findByRole('button', { name: 'Set Role, Membership On' })).toBeEnabled();
  });

  test('changing the account disarms it', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fillMembership('acct-7', 'coach');
    fireEvent.click(membership().getByRole('button', { name: 'Membership Off' }));

    fillMembership('acct-8');

    expect(membership().getByRole('button', { name: 'Membership Off' })).toBeInTheDocument();
    expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(0);
  });

  test('choosing another gym disarms it, and the next write names and goes to the new gym', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fillMembership('acct-7', 'coach');
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));

    await chooseGym('Second Street Boxing');
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
    const armed = membership().getByRole('button', {
      name: /^Press again: set acct-7 as Coach in Second Street Boxing, membership on/,
    });
    expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(0);

    fireEvent.click(armed);
    await waitFor(() => expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(1));
    expect(postsTo(posts, MEMBERSHIPS)[0].body).toEqual(expect.objectContaining({ organization_id: 'org-second' }));
  });

  test('arming Off after On disarms On, and its second press sends membership off', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fillMembership('acct-7', 'coach');
    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
    fireEvent.click(membership().getByRole('button', { name: 'Membership Off' }));

    expect(membership().getByRole('button', { name: 'Set Role, Membership On' })).toBeInTheDocument();
    expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(0);

    fireEvent.click(membership().getByRole('button', { name: /^Press again: switch acct-7 off in Punxsy Prominence/ }));
    await waitFor(() => expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(1));
    expect(postsTo(posts, MEMBERSHIPS)[0].body).toEqual(expect.objectContaining({ active_flag: false }));
  });

  test('a double-click arms and does not write', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fillMembership('acct-7', 'coach');

    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }), { detail: 1 });
    fireEvent.click(membership().getByRole('button', { name: /^Press again: set acct-7/ }), { detail: 2 });

    expect(membership().getByRole('button', { name: /^Press again: set acct-7/ })).toBeInTheDocument();
    expect(postsTo(posts, MEMBERSHIPS)).toHaveLength(0);
  });

  test('a refusal shows the server’s reason and claims nothing was set', async () => {
    mountDesk(() =>
      jsonResponse({ error: 'Forbidden: the platform owner account is not managed through organization memberships' }, false, 403));
    await chooseGym();
    fillMembership('acct-7', 'coach');

    fireEvent.click(membership().getByRole('button', { name: 'Set Role, Membership On' }));
    fireEvent.click(membership().getByRole('button', { name: /^Press again: set acct-7/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Forbidden: the platform owner account is not managed through organization memberships',
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('the role starts on Coach, not the gym’s top role', async () => {
    mountDesk();
    await chooseGym();

    expect(membership().getByLabelText('Role')).toHaveValue('coach');
  });
});

describe('a field edit here drops only its own section\'s armed write', () => {
  test('a write armed in Account Status stays armed while both new sections are typed in', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fireEvent.change(section('Account Status').getByPlaceholderText('account-id'), { target: { value: 'acct-7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));
    const armedDisable = { name: 'Press again: disable acct-7 in Punxsy Prominence and any other gym they are in' };
    expect(screen.getByRole('button', armedDisable)).toBeInTheDocument();

    fillMembership('acct-8', 'staff');
    fillReset('acct-9');

    expect(screen.getByRole('button', armedDisable)).toBeInTheDocument();
    expect(postsTo(posts, '/api/pilot/platform/users/status')).toHaveLength(0);
  });
});

describe('Reset Microsoft Sign-In', () => {
  const ARMED =
    'Press again: if acct-9 has a Microsoft account linked, unlink it and sign them out on every device';

  test('the section says it reaches past the chosen gym and promises no relink', async () => {
    mountDesk();
    await screen.findByRole('option', { name: /Punxsy Prominence/i });
    expect(reset().getByText(/^Any other account/).textContent).toBe(
      'Any other account, in any gym, not only the gym selected above. If a Microsoft account is linked to the'
        + ' login, this unlinks it and signs them out on every device. Nothing is linked until they next sign in'
        + ' with Microsoft.',
    );
  });

  test('needs no gym: it arms and sends only the account ID', async () => {
    const { posts } = mountDesk(() => jsonResponse({ ok: true, account_id: 'acct-9', cleared: true }));
    await screen.findByRole('option', { name: /Punxsy Prominence/i });
    fillReset('acct-9');

    fireEvent.click(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' }));
    expect(postsTo(posts, UNBIND)).toHaveLength(0);
    fireEvent.click(reset().getByRole('button', { name: ARMED }));

    await waitFor(() => expect(postsTo(posts, UNBIND)).toHaveLength(1));
    expect(postsTo(posts, UNBIND)[0].body).toEqual({ account_id: 'acct-9' });
  });

  test('with no account ID a press arms nothing and sends nothing', async () => {
    const { posts } = mountDesk();
    await chooseGym();

    fireEvent.click(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the account ID');
    expect(screen.queryByRole('button', { name: /^Press again/ })).toBeNull();
    expect(postsTo(posts, UNBIND)).toHaveLength(0);
  });

  test.each([
    {
      cleared: true,
      said: 'acct-9’s Microsoft sign-in is reset. They are signed out on every device, and nothing is linked until they next sign in with Microsoft.',
    },
    { cleared: false, said: 'acct-9 had no Microsoft account linked, so nothing changed.' },
    {
      cleared: undefined,
      said: 'The reset for acct-9 was accepted, but the answer did not say whether a Microsoft account was linked.',
    },
  ])('cleared $cleared: the notice says only what the answer showed', async ({ cleared, said }) => {
    mountDesk(() => jsonResponse({ ok: true, account_id: 'acct-9', cleared }));
    await chooseGym();
    fillReset('acct-9');

    fireEvent.click(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' }));
    fireEvent.click(reset().getByRole('button', { name: ARMED }));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent(said);
    expect(notice).toHaveClass('alert--success');
  });

  test('a refusal shows the server’s reason', async () => {
    mountDesk(() =>
      jsonResponse({ error: 'Forbidden: an account cannot unbind its own Microsoft identity' }, false, 403));
    await chooseGym();
    fillReset('acct-9');

    fireEvent.click(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' }));
    fireEvent.click(reset().getByRole('button', { name: ARMED }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Forbidden: an account cannot unbind its own Microsoft identity',
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('changing the account disarms it', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fillReset('acct-9');
    fireEvent.click(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' }));

    fillReset('acct-10');

    expect(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' })).toBeInTheDocument();
    expect(postsTo(posts, UNBIND)).toHaveLength(0);
  });

  test('changing the account away and back does not re-arm it', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fillReset('acct-9');
    fireEvent.click(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' }));

    fillReset('acct-10');
    fillReset('acct-9');

    expect(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' })).toBeInTheDocument();
    expect(postsTo(posts, UNBIND)).toHaveLength(0);
  });

  test('while the reset is out, its button is held', async () => {
    let answer: (response: Response) => void = () => {};
    mountDesk(() => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response);
    await screen.findByRole('option', { name: /Punxsy Prominence/i });
    fillReset('acct-9');
    fireEvent.click(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' }));
    fireEvent.click(reset().getByRole('button', { name: ARMED }));

    await waitFor(() => expect(reset().getByRole('button', { name: 'Working...' })).toBeDisabled());
    answer(jsonResponse({ ok: true, account_id: 'acct-9', cleared: true }));
    expect(await reset().findByRole('button', { name: 'Reset Microsoft Sign-In' })).toBeEnabled();
  });

  test('a double-click arms and does not write', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fillReset('acct-9');

    fireEvent.click(reset().getByRole('button', { name: 'Reset Microsoft Sign-In' }), { detail: 1 });
    fireEvent.click(reset().getByRole('button', { name: ARMED }), { detail: 2 });

    expect(reset().getByRole('button', { name: ARMED })).toBeInTheDocument();
    expect(postsTo(posts, UNBIND)).toHaveLength(0);
  });
});
