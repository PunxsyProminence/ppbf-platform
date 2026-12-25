/**
 * @jest-environment jsdom
 */

// Closing a gym is the most consequential thing on this desk and there is no
// delete behind it -- this control IS what people go looking for a delete to
// do. Every assertion here is one of the four things that made it safe to
// name it in the owner's words:
//
//   1. the POST does not fire until somebody confirms;
//   2. the session revocation is stated BEFORE the click, not only after it;
//   3. the copy says plainly that closing is not a deletion;
//   4. `pending` and `suspended` are still reachable.
//
// The server side is untouched by that work and is not exercised here: the
// route is platform_owner-only via requireRole and writes its own audit event,
// and this page is a UI affordance over machinery that was already correct.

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
  accountId: 'owner@punxsyprominence.org',
  mustChangePin: false,
  loading: false,
};

const GYMS = [
  { organization_id: 'org-punxsy', organization_name: 'Punxsy Prominence', status: 'active' },
  { organization_id: 'org-second', organization_name: 'Second Street Boxing', status: 'pending' },
];

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

/** Every GET this page makes on load, plus a recording POST spy. */
function mountDesk() {
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const target = String(url);
    if (init?.method === 'POST') {
      posts.push({ url: target, body: JSON.parse(String(init.body ?? '{}')) });
      const sent = JSON.parse(String(init.body ?? '{}'));
      return jsonResponse({ ok: true, ...sent });
    }
    if (target.includes('/api/pilot/platform/organizations')) {
      return jsonResponse({ organizations: GYMS });
    }
    return jsonResponse({ ok: true });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const view = render(<PlatformConsole />);
  return { posts, fetchMock, view };
}

/** The desk does nothing until a gym is chosen, so every test starts here. */
async function chooseGym(name = 'Punxsy Prominence') {
  const option = GYMS.find((gym) => gym.organization_name === name);
  // Wait for the roster fetch, not just for the label: changing a <select> to
  // a value it does not yet carry an <option> for silently leaves it on ''.
  await screen.findByRole('option', { name: new RegExp(name, 'i') });
  fireEvent.change(screen.getByLabelText(/choose a gym/i), { target: { value: option?.organization_id } });
  // Let the gym-summary effect settle inside act() before the test asserts,
  // so its state update is not reported as an un-acted-on one.
  await waitFor(() => expect(screen.queryByText(/Loading summary/i)).toBeNull());
  return option;
}

function statusPosts(posts: { url: string; body: Record<string, unknown> }[]) {
  return posts.filter((post) => post.url.includes('/api/pilot/platform/organizations/status'));
}

beforeEach(() => {
  mockUsePilotSession.mockReturnValue(OWNER);
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

describe('closing a gym is a named action', () => {
  test('the desk names the job in the owner’s words, not as a status field', async () => {
    mountDesk();
    await chooseGym();

    expect(screen.getByRole('heading', { name: 'Close A Gym' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close This Gym' })).toBeInTheDocument();

    // The generic status list this replaced. If "Set inactive" ever comes
    // back, closing a gym has gone back to being a value in a dropdown.
    expect(screen.queryByRole('button', { name: /^Set (active|inactive|suspended|pending)$/i })).toBeNull();
  });

  test('the current standing carries a glyph and an uppercase label, not just a colour', async () => {
    const { view } = mountDesk();
    await chooseGym();

    const badge = view.container.querySelector('.badge');
    expect(badge).toBeTruthy();
    // Law 3: colour is never the only channel.
    expect(badge?.querySelector('i')).toBeTruthy();
    expect(badge?.textContent).toContain('open');
    expect(badge && getComputedStyle(badge)).toBeTruthy();
    expect(badge?.className).toContain('badge--cleared');
  });
});

describe('the warning comes before the action, not after it', () => {
  test('session revocation is on screen before anything is clicked', async () => {
    mountDesk();
    await chooseGym();

    // Present with no click at all -- this is the whole point. The old page
    // only ever said this in the success message, after the sessions were
    // already gone.
    const form = screen.getByText(/Everyone is signed out\./i).closest('li');
    expect(form).toBeTruthy();
    expect(form?.textContent).toMatch(/Every session scoped to this gym is revoked/i);
    expect(form?.textContent).toMatch(/can sign\s+back in while it is closed/i);
  });

  test('the copy says plainly that closing is not a deletion', async () => {
    mountDesk();
    await chooseGym();

    const notADelete = screen.getByText(/Nothing is deleted\./i).closest('li');
    expect(notADelete).toBeTruthy();
    expect(notADelete?.textContent).toMatch(/Closing is not a delete/i);
    expect(notADelete?.textContent).toMatch(/there is no delete on this desk/i);
    expect(notADelete?.textContent).toMatch(/stay exactly where they are/i);
  });

  // signInWithMicrosoft refuses a non-active organization only for accounts
  // that are NOT platform owners (src/server/pilot/auth.ts). "Nobody can sign
  // back in" was therefore untrue of the one person who reads this warning,
  // and it is the sentence that decides whether closing a gym feels like
  // locking yourself out of it.
  test('the warning does not overstate: the owner keeps their way back in', async () => {
    mountDesk();
    await chooseGym();

    const signedOut = screen.getByText(/Everyone is signed out\./i).closest('li');
    expect(signedOut?.textContent).toMatch(/none of them can sign\s+back in while it is closed/i);
    expect(signedOut?.textContent).toMatch(/a platform owner is the one sign-in a\s+closed gym still lets through/i);
    // The absolute claim must not come back.
    expect(signedOut?.textContent).not.toMatch(/nobody can sign back in/i);
  });

  test('the copy says closing is reversible, before it is done', async () => {
    mountDesk();
    await chooseGym();

    const reversible = screen.getByText(/You can open it again\./i).closest('li');
    expect(reversible).toBeTruthy();
    expect(reversible?.textContent).toMatch(/Set the gym open whenever you want it back/i);
  });
});

describe('a deliberate confirmation is required', () => {
  test('pressing Close This Gym asks first and posts nothing', async () => {
    const { posts } = mountDesk();
    await chooseGym();

    fireEvent.click(screen.getByRole('button', { name: 'Close This Gym' }));

    const slip = await screen.findByRole('alertdialog');
    expect(within(slip).getByText('Close Punxsy Prominence?')).toBeInTheDocument();
    // Nothing has been written. The click armed the confirmation, it did not
    // take a gym offline.
    expect(statusPosts(posts)).toHaveLength(0);
  });

  test('the confirmation restates all three facts', async () => {
    mountDesk();
    await chooseGym();
    fireEvent.click(screen.getByRole('button', { name: 'Close This Gym' }));

    const slip = await screen.findByRole('alertdialog');
    expect(slip.textContent).toMatch(/not a delete/i);
    expect(slip.textContent).toMatch(/Every session scoped to this gym is revoked/i);
    expect(slip.textContent).toMatch(/No records are deleted/i);
    expect(slip.textContent).toMatch(/Reversible/i);
  });

  test('backing out of the confirmation posts nothing', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fireEvent.click(screen.getByRole('button', { name: 'Close This Gym' }));

    const slip = await screen.findByRole('alertdialog');
    fireEvent.click(within(slip).getByRole('button', { name: /KEEP IT AS IT IS/i }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(statusPosts(posts)).toHaveLength(0);
  });

  test('confirming posts inactive to the existing status route, once', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fireEvent.click(screen.getByRole('button', { name: 'Close This Gym' }));

    const slip = await screen.findByRole('alertdialog');
    fireEvent.click(within(slip).getByRole('button', { name: /YES, CLOSE THIS GYM/i }));

    await waitFor(() => expect(statusPosts(posts)).toHaveLength(1));
    expect(statusPosts(posts)[0].body).toEqual({ organization_id: 'org-punxsy', status: 'inactive' });
    // Same route, same shape. This ticket added no API surface.
    expect(statusPosts(posts)[0].url).toContain('/api/pilot/platform/organizations/status');
  });

  test('the done message still says what happened, and still says nothing was deleted', async () => {
    mountDesk();
    await chooseGym();
    fireEvent.click(screen.getByRole('button', { name: 'Close This Gym' }));
    const slip = await screen.findByRole('alertdialog');
    fireEvent.click(within(slip).getByRole('button', { name: /YES, CLOSE THIS GYM/i }));

    const done = await screen.findByText(/Punxsy Prominence is closed\./i);
    expect(done.textContent).toMatch(/signed out/i);
    expect(done.textContent).toMatch(/Nothing was deleted/i);
  });
});

describe('nothing was taken away', () => {
  test('suspended is still reachable, through the same confirmation', async () => {
    const { posts } = mountDesk();
    await chooseGym();

    fireEvent.click(screen.getByRole('button', { name: 'Put This Gym On Hold' }));
    const slip = await screen.findByRole('alertdialog');
    expect(statusPosts(posts)).toHaveLength(0);
    fireEvent.click(within(slip).getByRole('button', { name: /YES, PUT IT ON HOLD/i }));

    await waitFor(() => expect(statusPosts(posts)).toHaveLength(1));
    expect(statusPosts(posts)[0].body).toEqual({ organization_id: 'org-punxsy', status: 'suspended' });
  });

  test('pending is still reachable, through the same confirmation', async () => {
    const { posts } = mountDesk();
    await chooseGym();

    fireEvent.click(screen.getByRole('button', { name: 'Mark Not Open Yet' }));
    const slip = await screen.findByRole('alertdialog');
    expect(statusPosts(posts)).toHaveLength(0);
    fireEvent.click(within(slip).getByRole('button', { name: /YES, MARK IT NOT OPEN YET/i }));

    await waitFor(() => expect(statusPosts(posts)).toHaveLength(1));
    expect(statusPosts(posts)[0].body).toEqual({ organization_id: 'org-punxsy', status: 'pending' });
  });

  test('opening a gym is the way back and is not gated behind a confirmation', async () => {
    const { posts } = mountDesk();
    await chooseGym('Second Street Boxing');

    fireEvent.click(screen.getByRole('button', { name: 'Open Second Street Boxing' }));

    await waitFor(() => expect(statusPosts(posts)).toHaveLength(1));
    expect(statusPosts(posts)[0].body).toEqual({ organization_id: 'org-second', status: 'active' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('every standing the route accepts is named on the desk', async () => {
    mountDesk();
    await chooseGym();

    // The four values setOrganizationStatus and the status route accept. If a
    // standing stops being reachable from this page, it stops being listed.
    for (const status of ['active', 'inactive', 'suspended', 'pending']) {
      expect(screen.getByText(status, { selector: '.t-data' })).toBeInTheDocument();
    }
  });
});

describe('room DNA -- Front Office', () => {
  test('the page paints the office wall and nothing paints over it', async () => {
    const { view } = mountDesk();
    await chooseGym();

    // #498: the base .room class is required. --plate is declared by the
    // modifier but consumed by .room::after, and the light is .room::before,
    // so a modifier-only page gets neither.
    const room = view.container.querySelector('main');
    expect(room?.className).toContain('room');
    expect(room?.className).toContain('room--office');

    // A child full-viewport background wins over the unlayered wall, because
    // ppbf.css is unlayered and Tailwind's utilities sit in @layer utilities.
    const painters = Array.from(view.container.querySelectorAll('*')).filter(
      (node) => node !== room
        && node.className
        && typeof node.className === 'string'
        && node.className.includes('min-h-screen')
        && /bg-\[/.test(node.className),
    );
    expect(painters).toEqual([]);
  });

  test('the buttons on the paper form are levers, not ghosts', async () => {
    mountDesk();
    await chooseGym();

    // ppbf.css documents ghost-on-light as grey-on-grey.
    const close = screen.getByRole('button', { name: 'Close This Gym' });
    expect(close.className).toContain('btn--lever');
    expect(close.className).not.toContain('btn--ghost');
    expect(close.closest('.mat-paper')).toBeTruthy();
  });
});

describe('lane N4-02: the desk says what its buttons do', () => {
  test('adding staff is named as a role mapping, and nothing claims an email was sent', async () => {
    const { posts } = mountDesk();
    await chooseGym();

    expect(screen.queryByText(/Send Invite/)).toBeNull();
    expect(screen.queryByText(/Sends a Microsoft-authenticated invite/)).toBeNull();
    expect(screen.getByText(/Gives an email address a role in the selected gym\. Nothing is emailed\./)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('name@example.org'), { target: { value: 'coach@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add To Gym' }));
    fireEvent.click(screen.getByRole('button', { name: /^Press again: add/ }));

    // Default role is organization_admin: a Microsoft credential.
    expect(await screen.findByText(/coach@example\.org is now organization admin in this gym\. Nothing was emailed; tell them\. They sign in with Microsoft once they are in the PPBF Microsoft tenant/)).toBeTruthy();
    expect(screen.queryByText(/invited as/)).toBeNull();
    // The workflow itself is unchanged: one POST to the same staff route.
    expect(posts.filter((post) => post.url.includes('/api/pilot/platform/staff'))).toHaveLength(1);
  });

  test('a coach is told they sign in with an email link, not that they need the Microsoft tenant', async () => {
    mountDesk();
    await chooseGym();

    fireEvent.change(screen.getByPlaceholderText('name@example.org'), { target: { value: 'coach@example.org' } });
    fireEvent.change(screen.getByDisplayValue('Organization Admin'), { target: { value: 'coach' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add To Gym' }));
    fireEvent.click(screen.getByRole('button', { name: /^Press again: add/ }));

    expect(await screen.findByText(/coach@example\.org is now coach in this gym\. Nothing was emailed; tell them\. They sign in with an email link: on the login page they enter coach@example\.org\. No Microsoft account is needed\./)).toBeTruthy();
    expect(screen.queryByText(/PPBF Microsoft tenant/)).toBeNull();
  });

  test('the account switch says a parent can be disabled but not restored, as the route does', async () => {
    mountDesk();
    await chooseGym();
    const text = screen.getByText(/any coach, staff, volunteer, board, or admin account/).textContent;
    expect(text).toContain('A parent account can be disabled here but not restored');
    expect(text).toContain('Athlete accounts are refused here');
  });
});

describe('lane N4-02: the refusal sends each visitor to their own home (#1430 leftover)', () => {
  function refusalHrefs(session: Partial<PilotSessionState>) {
    mockUsePilotSession.mockReturnValue({ ...OWNER, ...session });
    global.fetch = jest.fn(async () => jsonResponse({})) as unknown as typeof fetch;
    const { container } = render(<PlatformConsole />);
    expect(screen.getByText('Platform Owner Access Required')).toBeTruthy();
    return [...container.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);
  }

  test('an organization admin is offered the Gym Office, their home (lane U2)', () => {
    expect(refusalHrefs({ role: 'organization_admin', authProvider: 'microsoft' })).toEqual([
      ['Sign In With Microsoft', '/login'],
      ['Back to Gym Office', '/admin/people'],
    ]);
  });

  test('a coach is offered their own workspace, not /admin, which refuses them', () => {
    expect(refusalHrefs({ role: 'coach', authProvider: 'ppbf_local' })).toEqual([
      ['Sign In With Microsoft', '/login'],
      ['Go To My Workspace', '/coach/environment/intake-router'],
    ]);
  });

  test('a parent is offered the parent hub', () => {
    expect(refusalHrefs({ role: 'parent', authProvider: 'ppbf_local' })).toEqual([
      ['Sign In With Microsoft', '/login'],
      ['Go To My Workspace', '/parent/dashboard'],
    ]);
  });

  test('a platform owner not signed in with Microsoft gets only Sign In', () => {
    expect(refusalHrefs({ role: 'platform_owner', authProvider: 'ppbf_local' })).toEqual([
      ['Sign In With Microsoft', '/login'],
    ]);
  });

  test('a signed-out visitor gets only Sign In', () => {
    expect(refusalHrefs({ role: null, authProvider: null, accountId: null })).toEqual([
      ['Sign In With Microsoft', '/login'],
    ]);
  });
});

// F-084: every account write on this desk used to fire at one press, and the
// gym it acted on was named only in the picker at the top of the page. Each
// one now arms on the first press, and the armed button names the gym (or,
// for master SHADOW access, says it is every gym) before the second press
// sends anything -- the Cancel Class pattern from /schedule.
describe('F-084: no desk write without the gym named at the press', () => {
  function sectionNamed(heading: string) {
    const section = screen.getByRole('heading', { name: heading }).closest('section');
    if (!section) {
      throw new Error(`no section for ${heading}`);
    }
    return within(section);
  }
  function accountStatusField() {
    return sectionNamed('Account Status').getByPlaceholderText('account-id');
  }
  function shadowField() {
    return sectionNamed('Master SHADOW Access').getByPlaceholderText('account-id');
  }
  function postsTo(posts: { url: string; body: Record<string, unknown> }[], route: string) {
    return posts.filter((post) => post.url.endsWith(route));
  }

  const ACCOUNT_WRITES: {
    button: string;
    route: string;
    fill: () => void;
    armed: RegExp;
    sent: Record<string, unknown>;
  }[] = [
    {
      button: 'Add To Gym',
      route: '/api/pilot/platform/staff',
      fill: () => fireEvent.change(screen.getByPlaceholderText('name@example.org'), { target: { value: 'coach@example.org' } }),
      armed: /^Press again: add coach@example\.org as organization admin to Punxsy Prominence$/,
      sent: { organization_id: 'org-punxsy', login_email: 'coach@example.org', role: 'organization_admin' },
    },
    {
      button: 'Prepare The Account',
      route: '/api/pilot/platform/athlete-shell',
      fill: () => {
        fireEvent.change(screen.getByPlaceholderText('southpaw12'), { target: { value: 'kid-1' } });
        fireEvent.change(screen.getByPlaceholderText('Existing athlete roster ID'), { target: { value: 'roster-1' } });
      },
      armed: /^Press again: prepare kid-1 in Punxsy Prominence$/,
      sent: { organization_id: 'org-punxsy', account_id: 'kid-1', athlete_id: 'roster-1' },
    },
    {
      button: 'Promote To Organization Admin',
      route: '/api/pilot/platform/organizations/assign-admin',
      fill: () => fireEvent.change(screen.getByLabelText(/already a member of this gym/i), { target: { value: 'acct-9' } }),
      armed: /^Press again: make acct-9 admin of Punxsy Prominence$/,
      sent: { organization_id: 'org-punxsy', account_id: 'acct-9' },
    },
    {
      button: 'Transfer Admin Seat',
      route: '/api/pilot/platform/organizations/transfer-admin',
      fill: () => {
        fireEvent.change(screen.getByPlaceholderText('current-admin-account-id'), { target: { value: 'old-admin' } });
        fireEvent.change(screen.getByPlaceholderText('incoming-admin-account-id'), { target: { value: 'new-admin' } });
      },
      armed: /^Press again: hand Punxsy Prominence’s admin seat from old-admin to new-admin; old-admin becomes Coach$/,
      sent: { organization_id: 'org-punxsy', from_account_id: 'old-admin', to_account_id: 'new-admin', demote_role: 'coach' },
    },
    {
      button: 'Disable Account',
      route: '/api/pilot/platform/users/status',
      fill: () => fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } }),
      armed: /^Press again: disable acct-7 in Punxsy Prominence$/,
      sent: { organization_id: 'org-punxsy', account_id: 'acct-7', active_flag: false },
    },
    {
      button: 'Restore Account',
      route: '/api/pilot/platform/users/status',
      fill: () => fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } }),
      armed: /^Press again: restore acct-7 in Punxsy Prominence$/,
      sent: { organization_id: 'org-punxsy', account_id: 'acct-7', active_flag: true },
    },
    {
      button: 'Grant Access',
      route: '/api/pilot/platform/users/master-shadow-access',
      fill: () => fireEvent.change(shadowField(), { target: { value: 'acct-5' } }),
      armed: /^Press again: grant acct-5 SHADOW access in every gym$/,
      sent: { account_id: 'acct-5', granted: true },
    },
    {
      button: 'Revoke Access',
      route: '/api/pilot/platform/users/master-shadow-access',
      fill: () => fireEvent.change(shadowField(), { target: { value: 'acct-5' } }),
      armed: /^Press again: revoke acct-5’s SHADOW access in every gym$/,
      sent: { account_id: 'acct-5', granted: false },
    },
  ];

  test.each(ACCOUNT_WRITES)('$button: the first press sends nothing and names where it acts', async (write) => {
    const { posts } = mountDesk();
    await chooseGym();
    write.fill();

    fireEvent.click(screen.getByRole('button', { name: write.button }));

    expect(screen.getByRole('button', { name: write.armed })).toBeInTheDocument();
    expect(postsTo(posts, write.route)).toHaveLength(0);
  });

  test.each(ACCOUNT_WRITES)('$button: the second press sends it once, to the gym it named', async (write) => {
    const { posts } = mountDesk();
    await chooseGym();
    write.fill();

    fireEvent.click(screen.getByRole('button', { name: write.button }));
    fireEvent.click(screen.getByRole('button', { name: write.armed }));

    await waitFor(() => expect(postsTo(posts, write.route)).toHaveLength(1));
    expect(postsTo(posts, write.route)[0].body).toEqual(expect.objectContaining(write.sent));
    expect(await screen.findByRole('button', { name: write.button })).toBeInTheDocument();
  });

  test('choosing another gym disarms the button, so the next press only arms it again', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));

    await chooseGym('Second Street Boxing');
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));

    expect(screen.getByRole('button', { name: 'Press again: disable acct-7 in Second Street Boxing' })).toBeInTheDocument();
    expect(postsTo(posts, '/api/pilot/platform/users/status')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Press again: disable acct-7 in Second Street Boxing' }));
    await waitFor(() => expect(postsTo(posts, '/api/pilot/platform/users/status')).toHaveLength(1));
    expect(postsTo(posts, '/api/pilot/platform/users/status')[0].body).toEqual(
      expect.objectContaining({ organization_id: 'org-second', account_id: 'acct-7' }),
    );
  });

  test('changing what the write would send disarms it', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));
    fireEvent.change(accountStatusField(), { target: { value: 'acct-8' } });

    expect(screen.getByRole('button', { name: 'Disable Account' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));
    expect(screen.getByRole('button', { name: 'Press again: disable acct-8 in Punxsy Prominence' })).toBeInTheDocument();
    expect(postsTo(posts, '/api/pilot/platform/users/status')).toHaveLength(0);
  });

  test('a double-click arms and does not write', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }), { detail: 1 });
    fireEvent.click(screen.getByRole('button', { name: /^Press again: disable acct-7/ }), { detail: 2 });

    expect(screen.getByRole('button', { name: /^Press again: disable acct-7/ })).toBeInTheDocument();
    expect(postsTo(posts, '/api/pilot/platform/users/status')).toHaveLength(0);
  });

  test('a held Enter key does not repeat a press into a write', async () => {
    mountDesk();
    await chooseGym();
    fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } });
    const button = screen.getByRole('button', { name: 'Disable Account' });

    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
  });

  test('opening a gym disarms an account write', async () => {
    mountDesk();
    await chooseGym('Second Street Boxing');
    fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open Second Street Boxing' }));

    expect(await screen.findByRole('button', { name: 'Disable Account' })).toBeInTheDocument();
  });

  test('arming an account write closes an open gym standing slip', async () => {
    mountDesk();
    await chooseGym();
    fireEvent.click(screen.getByRole('button', { name: 'Close This Gym' }));
    fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('arming one write disarms another', async () => {
    const { posts } = mountDesk();
    await chooseGym();
    fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore Account' }));

    expect(screen.getByRole('button', { name: 'Disable Account' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Press again: restore acct-7/ })).toBeInTheDocument();
    expect(postsTo(posts, '/api/pilot/platform/users/status')).toHaveLength(0);
  });

  test('starting a gym standing change disarms an account write', async () => {
    mountDesk();
    await chooseGym();
    fireEvent.change(accountStatusField(), { target: { value: 'acct-7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close This Gym' }));

    expect(screen.getByRole('button', { name: 'Disable Account' })).toBeInTheDocument();
  });

  test('a write with a blank account is refused at the first press and never armed', async () => {
    const { posts } = mountDesk();
    await chooseGym();

    fireEvent.click(screen.getByRole('button', { name: 'Disable Account' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Enter the account ID');
    expect(screen.queryByRole('button', { name: /^Press again/ })).toBeNull();
    expect(postsTo(posts, '/api/pilot/platform/users/status')).toHaveLength(0);
  });

  test('opening a gym stays one press, and that press names the gym', async () => {
    mountDesk();
    await chooseGym('Second Street Boxing');

    expect(screen.queryByRole('button', { name: 'Open This Gym' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Second Street Boxing' })).toBeInTheDocument();
  });
});

// F-102, Jason: "B: Change the guidance (Recommended)". An athlete's sign-in ID
// outlives their record, so the athlete shell steers away from a real name.
describe('the athlete sign-in ID guidance', () => {
  test('asks for a ring name or a number, not the athlete\'s real name', async () => {
    mountDesk();
    await chooseGym();

    expect(screen.getByText('Their ring name or a number, not their real name.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('southpaw12')).toBeInTheDocument();
  });
});

// Lane BT, BOA-19: a figure below the cohort floor reads "Suppressed", the one
// word the board pages use for it, not a third wording of the same state.
describe('a suppressed figure on the gym summary', () => {
  test('reads "Suppressed", and a counted figure still reads its count', async () => {
    const summary = {
      organization_id: 'org-punxsy',
      board: {
        activeAthletes: { status: 'insufficient_data', count: null },
        trainingSessions30Days: { status: 'available', count: 40, completedCount: 30, completionRate: 0.75 },
        goalStatusBuckets: {
          active: { status: 'unavailable', count: null },
          completed: { status: 'unavailable', count: null },
          other: { status: 'unavailable', count: null },
        },
        coachReviews30Days: { status: 'unavailable', count: null, approvedCount: null, approvalRate: null },
      },
      // Suppressed by the route: this gym's Active Athletes figure is (lane W5-BUG, B4; Q1 A).
      shadow_uses: { status: 'insufficient_data', count: null },
      capabilityAccess: {},
      trackAssignments: {},
    };
    global.fetch = jest.fn(async (url: string) => {
      const target = String(url);
      if (target.includes('/api/pilot/platform/gym-summary')) return jsonResponse(summary);
      if (target.includes('/api/pilot/platform/organizations')) return jsonResponse({ organizations: GYMS });
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    render(<PlatformConsole />);
    await chooseGym();

    const tile = (label: string) => screen.getByText(label).parentElement as HTMLElement;
    expect(within(tile('Active Athletes')).getByText('Suppressed')).toBeInTheDocument();
    expect(within(tile('SHADOW Uses (30d)')).getByText('Suppressed')).toBeInTheDocument();
    expect(within(tile('Sessions (30d)')).getByText('40')).toBeInTheDocument();
    expect(screen.queryByText('Too few athletes to show')).toBeNull();
  });
});

// Lane W5-BUG, B4 (App Overwatch Q1 A on #2269): the SHADOW Uses tile reads only the route's floored
// figure -- a count from 5 up or "Suppressed" -- and anything else as "Could not be checked". It used to
// print growth.totalInteractions raw, so a gym with 3 SHADOW chats, or with too few athletes to show,
// read "3" or "7" beside a Suppressed Active Athletes.
describe('the SHADOW Uses tile', () => {
  const baseSummary = {
    organization_id: 'org-punxsy',
    board: {
      activeAthletes: { status: 'available', count: 12 },
      trainingSessions30Days: { status: 'available', count: 40, completedCount: 30, completionRate: 0.75 },
      goalStatusBuckets: {
        active: { status: 'unavailable', count: null },
        completed: { status: 'unavailable', count: null },
        other: { status: 'unavailable', count: null },
      },
      coachReviews30Days: { status: 'unavailable', count: null, approvedCount: null, approvalRate: null },
    },
    capabilityAccess: {},
    trackAssignments: {},
    on_the_floor: { status: 'insufficient_data', count: null },
  };

  async function tileFor(extra: Record<string, unknown>): Promise<HTMLElement> {
    const summary = { ...baseSummary, ...extra };
    global.fetch = jest.fn(async (url: string) => {
      const target = String(url);
      if (target.includes('/api/pilot/platform/gym-summary')) return jsonResponse(summary);
      if (target.includes('/api/pilot/platform/organizations')) return jsonResponse({ organizations: GYMS });
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    render(<PlatformConsole />);
    await chooseGym();
    return screen.getByText('SHADOW Uses (30d)').parentElement as HTMLElement;
  }

  test('a count from 5 up reads its number', async () => {
    expect(within(await tileFor({ shadow_uses: { status: 'available', count: 41 } })).getByText('41')).toBeInTheDocument();
  });

  test('the floor itself reads "5"', async () => {
    expect(within(await tileFor({ shadow_uses: { status: 'available', count: 5 } })).getByText('5')).toBeInTheDocument();
  });

  test('a suppressed figure reads "Suppressed"', async () => {
    expect(within(await tileFor({ shadow_uses: { status: 'insufficient_data', count: null } })).getByText('Suppressed')).toBeInTheDocument();
  });

  test('the old raw growth figure is never printed', async () => {
    const tile = await tileFor({ growth: { totalInteractions: 3 } });
    expect(within(tile).getByText('Could not be checked')).toBeInTheDocument();
    expect(within(tile).queryByText('3')).toBeNull();
  });

  test('a count under the floor, even marked available, is not printed', async () => {
    const tile = await tileFor({ shadow_uses: { status: 'available', count: 4 } });
    expect(within(tile).getByText('Could not be checked')).toBeInTheDocument();
    expect(within(tile).queryByText('4')).toBeNull();
  });
});

// Lane W4-3, FN-4c (GO on #2192, 7206014991): the platform owner's on-the-floor tile reads a count from
// 5 up or "Suppressed" (FN-0 flag 3), and anything else as "Could not be checked", never a number.
describe('the on-the-floor tile', () => {
  const baseSummary = {
    organization_id: 'org-punxsy',
    board: {
      activeAthletes: { status: 'available', count: 12 },
      trainingSessions30Days: { status: 'available', count: 40, completedCount: 30, completionRate: 0.75 },
      goalStatusBuckets: {
        active: { status: 'unavailable', count: null },
        completed: { status: 'unavailable', count: null },
        other: { status: 'unavailable', count: null },
      },
      coachReviews30Days: { status: 'unavailable', count: null, approvedCount: null, approvalRate: null },
    },
    shadow_uses: { status: 'available', count: 7 },
    capabilityAccess: {},
    trackAssignments: {},
  };

  async function tileFor(onTheFloor: unknown, present = true): Promise<HTMLElement> {
    const summary = present ? { ...baseSummary, on_the_floor: onTheFloor } : baseSummary;
    global.fetch = jest.fn(async (url: string) => {
      const target = String(url);
      if (target.includes('/api/pilot/platform/gym-summary')) return jsonResponse(summary);
      if (target.includes('/api/pilot/platform/organizations')) return jsonResponse({ organizations: GYMS });
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    render(<PlatformConsole />);
    await chooseGym();
    return screen.getByText('On the floor now').parentElement as HTMLElement;
  }

  test('a count from 5 up reads its number', async () => {
    expect(within(await tileFor({ status: 'available', count: 9 })).getByText('9')).toBeInTheDocument();
  });

  test('the floor itself: 5 reads "5"', async () => {
    expect(within(await tileFor({ status: 'available', count: 5 })).getByText('5')).toBeInTheDocument();
  });

  test('a suppressed count reads "Suppressed"', async () => {
    expect(within(await tileFor({ status: 'insufficient_data', count: null })).getByText('Suppressed')).toBeInTheDocument();
  });

  // A re-read of the same gym (away to "Select a gym..." and back) that is still running, or that
  // fails, must not leave the first read's number on screen as current.
  test('a read cancelled by a newer one never lands over it', async () => {
    let reads = 0;
    let releaseFirst: (value: Response) => void = () => {};
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/api/pilot/platform/gym-summary')) {
        reads += 1;
        // The first read ignores its cancel and answers late; the second is still running.
        if (reads === 1) return new Promise<Response>((resolve) => { releaseFirst = resolve; });
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      if (target.includes('/api/pilot/platform/organizations')) return jsonResponse({ organizations: GYMS });
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    render(<PlatformConsole />);
    await screen.findByRole('option', { name: /Punxsy Prominence/i });
    const select = screen.getByLabelText(/choose a gym/i);
    fireEvent.change(select, { target: { value: 'org-punxsy' } });
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.change(select, { target: { value: 'org-punxsy' } });
    expect(reads).toBe(2);
    await act(async () => {
      releaseFirst(jsonResponse({ ...baseSummary, on_the_floor: { status: 'available', count: 9 } }));
    });
    expect(screen.getByText(/Loading summary/i)).toBeInTheDocument();
    expect(screen.queryByText('On the floor now')).toBeNull();
    expect(screen.queryByText('9')).toBeNull();
  });

  // A failed count fails the whole summary on the server (route.test.ts), so the page shows no tile.
  test.each([
    ['still running', 'pending'],
    ['failed', 'throws'],
    ['answered with an error', 'error'],
  ])('a re-read that is %s never leaves the last number on screen', async (_label, second) => {
    let reads = 0;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/api/pilot/platform/gym-summary')) {
        reads += 1;
        if (reads === 1) return jsonResponse({ ...baseSummary, on_the_floor: { status: 'available', count: 9 } });
        if (second === 'throws') throw new Error('network down');
        if (second === 'error') return jsonResponse({ error: 'Internal server error' }, false, 500);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      if (target.includes('/api/pilot/platform/organizations')) return jsonResponse({ organizations: GYMS });
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    render(<PlatformConsole />);
    await chooseGym();
    expect(within(screen.getByText('On the floor now').parentElement as HTMLElement).getByText('9')).toBeInTheDocument();

    const select = screen.getByLabelText(/choose a gym/i);
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.change(select, { target: { value: 'org-punxsy' } });
    if (second === 'pending') {
      expect(screen.getByText(/Loading summary/i)).toBeInTheDocument();
    } else {
      await waitFor(() => expect(screen.queryByText(/Loading summary/i)).toBeNull());
    }
    expect(reads).toBe(2);
    expect(screen.queryByText('On the floor now')).toBeNull();
    expect(screen.queryByText('9')).toBeNull();
  });

  test.each([
    ['a missing field', undefined, false],
    ['a count under the floor', { status: 'available', count: 3 }, true],
    ['a count of 4, one under the floor', { status: 'available', count: 4 }, true],
    ['a zero marked available', { status: 'available', count: 0 }, true],
    ['an unknown status', { status: 'unavailable', count: null }, true],
    ['an unknown status carrying a count from 5 up', { status: 'unavailable', count: 9 }, true],
    ['a suppressed status carrying a count', { status: 'insufficient_data', count: 9 }, true],
    ['a count that is not a number', { status: 'available', count: '9' }, true],
    ['not an object', 12, true],
  ])('%s reads "Could not be checked", never a number', async (_label, value, present) => {
    const tile = await tileFor(value, present as boolean);
    expect(within(tile).getByText('Could not be checked')).toBeInTheDocument();
    expect(within(tile).queryByText(/\d/)).toBeNull();
  });
});

// AS12-2, BOA-11 (OD-2026-10-17-001 ruling 1): the link to the new-gym wizard
// reads that page's title.
describe('the link to the new-gym wizard', () => {
  test('reads "Get Your Gym Online", the title of /admin/organizations', async () => {
    mountDesk();
    const link = await screen.findByRole('link', { name: 'Get Your Gym Online' });
    expect(link).toHaveAttribute('href', '/admin/organizations');
    expect(screen.queryByText('Onboard A New Gym')).toBeNull();
  });
});
