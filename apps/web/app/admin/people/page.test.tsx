/**
 * @jest-environment jsdom
 */

// The console is the surface that decided a stranded guardian looked healthy:
// an account row with no pilot.parents/pilot.guardian_links pair signs in and
// resolves no children, and this list used to render it as "Signs in with
// Microsoft" like any working account. These tests hold that line, and hold
// the invite form to refusing a parent it cannot link.

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import PeopleConsolePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

// A Microsoft session unless a test says otherwise: name edits are Microsoft-only.
let mockSessionAuthProvider: 'microsoft' | 'ppbf_local' = 'microsoft';
function mockSession() {
  return { loading: false, role: 'organization_admin', accountId: 'admin-1', authProvider: mockSessionAuthProvider };
}

jest.mock('@/components/usePilotSession', () => ({
  usePilotSession: () => mockSession(),
  isOrganizationAdminSessionRole: () => true,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const originalFetch = global.fetch;

interface MockOptions {
  /** organization_name in the staff read; omitted when undefined (F-008). */
  organizationName?: string | null;
  members?: unknown[];
  guardianLinks?: unknown[] | null;
  roster?: unknown[];
  rosterOk?: boolean;
  onPost?: (body: Record<string, unknown>) => { ok: boolean; status?: number; error?: string };
  // 'network-error': the removal is sent and no answer comes back (ADMINRECS-1).
  onDelete?: (body: Record<string, unknown>) => { ok: boolean; status?: number; error?: string } | 'network-error';
  onPatch?: (body: Record<string, unknown>) => { ok: boolean; status?: number; error?: string };
  onGuardianMove?: (body: Record<string, unknown>) => Record<string, unknown>;
  onActivationReset?: (body: Record<string, unknown>) => Record<string, unknown>;
  onAthleteAccount?: (body: Record<string, unknown>) => Record<string, unknown>;
  onAthleteRecord?: (body: Record<string, unknown>) => Record<string, unknown>;
  // Decides the Nth GET of the staff list (1-based): a refusal, or a request
  // that never gets an answer at all. Unset, every read succeeds.
  onStaffGet?: (call: number) => { ok: false; status: number } | 'network-error' | undefined;
}

function fetchMock(options: MockOptions = {}) {
  let staffGets = 0;
  return jest.fn(async (url: string, init?: RequestInit) => {
    // POST /api/pilot/athletes -- the roster half of adding a new athlete.
    if (url.endsWith('/api/pilot/athletes')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const payload = options.onAthleteRecord?.(body) ?? { ok: true };
      return { ok: payload.ok === true, status: payload.ok === true ? 201 : 409, json: async () => payload } as Response;
    }
    if (url.includes('/api/pilot/admin/guardian-login')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const payload = options.onGuardianMove?.(body) ?? { ok: true, to_account_id: body.to_email, old_login_switched_off: true };
      return { ok: payload.ok === true, status: payload.ok === true ? 200 : 409, json: async () => payload } as Response;
    }
    if (url.includes('/api/pilot/admin/accounts/pin-reset')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const payload = options.onActivationReset?.(body) ?? { ok: true, activation_code: 'ABCD-2345-EFGH', expires_at: '2026-08-26T00:00:00Z' };
      return { ok: payload.ok === true, status: payload.ok === true ? 200 : 400, json: async () => payload } as Response;
    }
    if (url.includes('/api/pilot/admin/athlete-accounts')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const payload = options.onAthleteAccount?.(body) ?? { ok: true, activation_code: 'ABCD-2345-EFGH', expires_at: '2026-08-26T00:00:00Z' };
      return { ok: payload.ok === true, status: payload.ok === true ? 200 : 400, json: async () => payload } as Response;
    }
    if (url.includes('/api/pilot/admin/athlete-pin-directory')) {
      return {
        ok: options.rosterOk !== false,
        status: options.rosterOk === false ? 500 : 200,
        json: async () =>
          // A fresh array per read, as a real response is: handing back the
          // same reference would let React skip a roster that has grown.
          options.rosterOk === false ? { ok: false } : { ok: true, items: [...(options.roster ?? [])] },
      } as Response;
    }

    if (url.includes('/api/pilot/admin/staff')) {
      const method = init?.method ?? 'GET';

      if (method === 'POST' || method === 'DELETE' || method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const handler = method === 'POST' ? options.onPost : method === 'DELETE' ? options.onDelete : options.onPatch;
        const outcome = handler ? handler(body) : { ok: true };
        if (outcome === 'network-error') throw new TypeError('Failed to fetch');
        return {
          ok: outcome.ok,
          status: outcome.status ?? (outcome.ok ? 200 : 400),
          json: async () => (outcome.ok ? { ok: true } : { error: outcome.error }),
        } as Response;
      }

      staffGets += 1;
      const staffOutcome = options.onStaffGet?.(staffGets);
      if (staffOutcome === 'network-error') {
        throw new TypeError('Failed to fetch');
      }
      if (staffOutcome) {
        return { ok: false, status: staffOutcome.status, json: async () => ({}) } as Response;
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          organization_id: 'org-1',
          ...(options.organizationName === undefined ? {} : { organization_name: options.organizationName }),
          members: options.members ?? [],
          ...(options.guardianLinks === null ? {} : { guardian_links: options.guardianLinks ?? [] }),
        }),
      } as Response;
    }

    if (url.includes('/api/pilot/on-the-floor/classes')) {
      // The classes and rounds above the names (lane W4-3, FN-4b): no class running.
      return { ok: true, status: 200, json: async () => ({ ok: true, read_at: '2026-08-28T16:00:00.000Z', classes: [], rounds: [] }) } as Response;
    }

    if (url.includes('/api/pilot/on-the-floor')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, day: '2026-11-25', athletes: [{ athlete_id: 'ath-2', full_name: 'Sam Rivera' }] }),
      } as Response;
    }

    return { ok: true, status: 200, json: async () => ({}) } as Response;
  });
}

function guardianMember(overrides: Record<string, unknown> = {}) {
  return {
    account_id: 'dana@example.com',
    login_email: 'dana@example.com',
    auth_provider: 'microsoft',
    role: 'parent',
    athlete_id: null,
    active_flag: true,
    has_pin: false,
    membership_active: true,
    ...overrides,
  };
}

const ROSTER = [
  { athlete_id: 'ath-1', full_name: 'Alex Johnson', account_id: null, account_active: null, has_pin: false, account_updated_at: null },
  { athlete_id: 'ath-2', full_name: 'Sam Rivera', account_id: 'sriv', account_active: true, has_pin: true, account_updated_at: null },
];

afterEach(() => {
  global.fetch = originalFetch;
  mockSessionAuthProvider = 'microsoft';
});

describe("the console's header names the gym, never its id (F-008)", () => {
  test("prints the gym's registered name", async () => {
    global.fetch = fetchMock({ organizationName: 'Punxsy Prominence Boxing & Fitness', roster: ROSTER }) as never;

    render(<PeopleConsolePage />);

    expect(await screen.findByText('Punxsy Prominence Boxing & Fitness')).toBeTruthy();
    expect(screen.queryByText('org-1')).toBeNull();
  });

  test('prints no gym line at all when the name is missing', async () => {
    global.fetch = fetchMock({ organizationName: null, roster: ROSTER }) as never;

    render(<PeopleConsolePage />);

    await waitFor(() => {
      expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes('/api/pilot/admin/staff'))).toBe(true);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText('org-1')).toBeNull();
    expect(screen.queryByText(/Gym:/)).toBeNull();
  });
});

describe('who is on the floor now, on the admin home (lane W4-3, FN-3; Jason Q3.3 A)', () => {
  test('the line names who is counted, directly under the morning safety check, read once', async () => {
    global.fetch = fetchMock({ roster: ROSTER }) as never;

    render(<PeopleConsolePage />);

    const line = await screen.findByText('On the floor now: Sam Rivera');
    const strip = screen.getByRole('heading', { name: 'Morning check' }).closest('section');
    expect(strip).not.toBeNull();
    expect(line.closest('section')?.previousElementSibling).toBe(strip);
    const floorReads = (route: string) => (global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).endsWith(route));
    expect(floorReads('/api/pilot/on-the-floor')).toHaveLength(1);
    expect(floorReads('/api/pilot/on-the-floor/classes')).toHaveLength(1);
  });
});

describe('a guardian who resolves no children', () => {
  test('is reported as broken rather than as a working Microsoft account', async () => {
    global.fetch = fetchMock({ members: [guardianMember()], guardianLinks: [], roster: ROSTER }) as never;

    render(<PeopleConsolePage />);

    // Both the row status and the summary banner say it, which is the point.
    expect((await screen.findAllByText(/Linked to no athlete/i)).length).toBeGreaterThan(0);
    expect(screen.queryByText('Signs in with Microsoft')).toBeNull();
    expect(screen.getByText(/1 guardian linked to no athlete/i)).toBeTruthy();
    expect(screen.getByText(/would see nothing/i)).toBeTruthy();
  });

  test('names the children a linked guardian can actually see', async () => {
    global.fetch = fetchMock({
      members: [guardianMember()],
      guardianLinks: [
        {
          account_id: 'dana@example.com',
          parent_id: 'par-1',
          athlete_id: 'ath-1',
          athlete_full_name: 'Alex Johnson',
          relationship_to_athlete: 'mother',
        },
      ],
      roster: ROSTER,
    }) as never;

    render(<PeopleConsolePage />);

    expect(await screen.findByText('Alex Johnson')).toBeTruthy();
    // The door is decided by role, not by the stored auth_provider: this
    // guardian row carries provider 'microsoft', and still signs in with the
    // emailed link because the magic-link paths key on the parent role.
    expect(screen.getByText('Signs in with an email link')).toBeTruthy();
    expect(screen.queryByText('Signs in with Microsoft')).toBeNull();
    expect(screen.queryByText(/linked to no athlete/i)).toBeNull();
  });

  // A failed read must never render as "linked to nobody" -- that would send an
  // admin to repair an account that is fine.
  test('says the links could not be read instead of showing zero of them', async () => {
    global.fetch = fetchMock({ members: [guardianMember()], guardianLinks: null, roster: ROSTER }) as never;

    render(<PeopleConsolePage />);

    expect((await screen.findAllByText(/Guardian links could not be read/i)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/would see nothing/i)).toBeNull();
    expect(screen.queryByText(/guardians? linked to no athlete/i)).toBeNull();
  });
});

describe('the invite form', () => {
  async function openInviteTab(options: MockOptions) {
    global.fetch = fetchMock(options) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /Add Coach, Staff Or Guardian/i }));
  }

  test('will not submit a parent invite until an athlete is chosen', async () => {
    await openInviteTab({ roster: ROSTER });

    fireEvent.change(screen.getByLabelText(/^Email address$/i), {
      target: { value: 'dana@example.com' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /Parent \/ Guardian/i }));

    const submit = screen.getByRole('button', { name: /Add To My Gym/i }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(/Guardian's full name/i), { target: { value: 'Dana Johnson' } });
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    expect(submit.disabled).toBe(false);
  });

  test('sends the guardian link with the invite and names the child back', async () => {
    const posted: Record<string, unknown>[] = [];
    await openInviteTab({
      roster: ROSTER,
      onPost: (body) => {
        posted.push(body);
        return { ok: true };
      },
    });

    fireEvent.change(screen.getByLabelText(/^Email address$/i), {
      target: { value: 'dana@example.com' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /Parent \/ Guardian/i }));
    fireEvent.change(screen.getByLabelText(/Guardian's full name/i), { target: { value: 'Dana Johnson' } });
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Add To My Gym/i }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({
      login_email: 'dana@example.com',
      role: 'parent',
      guardian: { athlete_id: 'ath-1', full_name: 'Dana Johnson', relationship_to_athlete: 'mother' },
    });
    expect(await screen.findByText(/is now a guardian of Alex Johnson/i)).toBeTruthy();
  });

  /* Lane L31: re-inviting is how a role changes, so a role change is named
     before it is made, the confirm is a separate button that does not sit
     where the submit was, and the server holds the same line. */
  const COACH_MEMBER = { account_id: 'coach-acct', login_email: 'Coach.Alvarez@example.com', auth_provider: 'microsoft', role: 'coach', athlete_id: null, active_flag: true, has_pin: false, membership_active: true };

  test('inviting a coach address as a volunteer names the change, sends nothing, and only the confirm button saves', async () => {
    const posted: Record<string, unknown>[] = [];
    await openInviteTab({ roster: ROSTER, members: [COACH_MEMBER], onPost: (body) => { posted.push(body); return { ok: true }; } });

    fireEvent.change(screen.getByLabelText(/^Email address$/i), { target: { value: ' coach.alvarez@example.com ' } });
    fireEvent.click(screen.getByRole('radio', { name: /Volunteer/ }));
    fireEvent.click(screen.getByRole('button', { name: /Add To My Gym/i }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(posted).toEqual([]);
    expect(screen.getByRole('status').textContent).toMatch(
      /coach\.alvarez@example\.com is a coach here\. Saving this makes them a volunteer instead \(a person holds one role here\) and signs them out; they sign back in as a volunteer\./i,
    );
    // The submit button is gone, so a second click or Enter on its spot cannot confirm.
    expect(screen.queryByRole('button', { name: /Add To My Gym/i })).toBeNull();
    const confirm = screen.getByRole('button', { name: /Change coach\.alvarez@example\.com To Volunteer/i });
    expect(confirm.getAttribute('type')).toBe('button');

    fireEvent.click(confirm);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ login_email: 'coach.alvarez@example.com', role: 'volunteer', confirm_role_change_from: 'coach' });
  });

  test('a second submit while a change is named sends nothing', async () => {
    const posted: Record<string, unknown>[] = [];
    await openInviteTab({ roster: ROSTER, members: [COACH_MEMBER], onPost: (body) => { posted.push(body); return { ok: true }; } });
    fireEvent.change(screen.getByLabelText(/^Email address$/i), { target: { value: 'coach.alvarez@example.com' } });
    fireEvent.click(screen.getByRole('radio', { name: /Staff/ }));
    const form = screen.getByLabelText(/^Email address$/i).closest('form') as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(posted).toEqual([]);
    expect(screen.getByRole('button', { name: /Change coach\.alvarez@example\.com To Staff/i })).toBeTruthy();
  });

  test('editing the role or Keep Their Role takes a named change back without saving', async () => {
    const posted: Record<string, unknown>[] = [];
    await openInviteTab({ roster: ROSTER, members: [COACH_MEMBER], onPost: (body) => { posted.push(body); return { ok: true }; } });
    fireEvent.change(screen.getByLabelText(/^Email address$/i), { target: { value: 'coach.alvarez@example.com' } });
    fireEvent.click(screen.getByRole('radio', { name: /Staff/ }));
    fireEvent.click(screen.getByRole('button', { name: /Add To My Gym/i }));
    fireEvent.click(screen.getByRole('radio', { name: /Volunteer/ }));
    expect(screen.queryByRole('button', { name: /^Change /i })).toBeNull();
    expect(screen.getByRole('button', { name: /Add To My Gym/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Add To My Gym/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep Their Role' }));
    expect(screen.getByRole('button', { name: /Add To My Gym/i })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(posted).toEqual([]);
  });

  test('a change the page did not know about is named from the server refusal, then confirmed with the role it gave', async () => {
    const posted: Record<string, unknown>[] = [];
    global.fetch = fetchMock({ roster: ROSTER, members: [] }) as never;
    const inner = global.fetch as unknown as jest.Mock;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/admin/staff') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        posted.push(body);
        return body.confirm_role_change_from
          ? ({ ok: true, status: 200, json: async () => ({ ok: true }) } as Response)
          : ({ ok: false, status: 409, json: async () => ({ error: 'x', code: 'ROLE_CHANGE_UNCONFIRMED', current_role: 'staff' }) } as Response);
      }
      return inner(url, init);
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /Add Coach, Staff Or Guardian/i }));

    fireEvent.change(screen.getByLabelText(/^Email address$/i), { target: { value: 'unlisted@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /Add To My Gym/i }));

    expect(await screen.findByRole('button', { name: /Change unlisted@example\.com To Coach/i })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/unlisted@example\.com is a staff here/i);
    expect(posted).toEqual([{ login_email: 'unlisted@example.com', role: 'coach' }]);

    fireEvent.click(screen.getByRole('button', { name: /Change unlisted@example\.com To Coach/i }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toEqual({ login_email: 'unlisted@example.com', role: 'coach', confirm_role_change_from: 'staff' });
  });

  test('a role an invite cannot change is said plainly, with nothing armed', async () => {
    await openInviteTab({
      roster: ROSTER,
      members: [{ ...COACH_MEMBER, login_email: 'office@example.com', role: 'organization_admin' }],
    });
    fireEvent.change(screen.getByLabelText(/^Email address$/i), { target: { value: 'office@example.com' } });
    expect(screen.getByRole('status').textContent).toMatch(/office@example\.com is a .* here\. An invite cannot change that role\./i);
    expect(screen.queryByRole('button', { name: /^Change /i })).toBeNull();
    expect(screen.getByRole('button', { name: /Add To My Gym/i })).toBeTruthy();
  });

  test('re-inviting a member at the same role is one press, as before', async () => {
    const posted: Record<string, unknown>[] = [];
    await openInviteTab({ roster: ROSTER, members: [COACH_MEMBER], onPost: (body) => { posted.push(body); return { ok: true }; } });
    fireEvent.change(screen.getByLabelText(/^Email address$/i), { target: { value: 'coach.alvarez@example.com' } });
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Add To My Gym/i }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ login_email: 'coach.alvarez@example.com', role: 'coach' });
  });

  test('a coach invite carries no guardian block at all', async () => {
    const posted: Record<string, unknown>[] = [];
    await openInviteTab({
      roster: ROSTER,
      onPost: (body) => {
        posted.push(body);
        return { ok: true };
      },
    });

    fireEvent.change(screen.getByLabelText(/^Email address$/i), {
      target: { value: 'coach@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Add To My Gym/i }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ login_email: 'coach@example.com', role: 'coach' });
  });

  // Linking to an id typed blind against a roster this page could not read is
  // how an adult ends up holding another family's records.
  test('refuses the parent role, with the reason, when the roster could not be read', async () => {
    await openInviteTab({ rosterOk: false });

    expect((screen.getByRole('radio', { name: /Parent \/ Guardian/i }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/roster could not be read/i)).toBeTruthy();
  });

  test('refuses the parent role when the gym has no athlete records yet', async () => {
    await openInviteTab({ roster: [] });

    expect((screen.getByRole('radio', { name: /Parent \/ Guardian/i }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/no athlete records in your gym yet/i)).toBeTruthy();
  });

  // credentialPolicy is the single source of truth: every role this form can
  // invite signs in with an emailed link. The form used to claim the opposite
  // -- a Microsoft address, an Entra guest invite, "sign-in will be rejected"
  // -- which sent admins to arrange tenant guesting no parent needs.
  test('the form says invitees sign in by emailed link, with no Entra step', async () => {
    await openInviteTab({ roster: ROSTER });

    expect(screen.getByText(/sign in with an emailed link/i)).toBeTruthy();
    expect(screen.getByText(/No Entra ID guest invite is involved/i)).toBeTruthy();
    expect(screen.queryByText(/Two steps, not one/i)).toBeNull();
    expect(screen.queryByText(/their sign-in will be rejected/i)).toBeNull();
  });

  test('a guardian invite\'s success notice explains the email link, not the Microsoft tenant', async () => {
    await openInviteTab({ roster: ROSTER, onPost: () => ({ ok: true }) });

    fireEvent.change(screen.getByLabelText(/^Email address$/i), {
      target: { value: 'dana@example.com' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /Parent \/ Guardian/i }));
    fireEvent.change(screen.getByLabelText(/Guardian's full name/i), { target: { value: 'Dana Johnson' } });
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Add To My Gym/i }));

    const notice = await screen.findByText(/is now a guardian of Alex Johnson/i);
    expect(notice.textContent).toContain('They sign in with an email link');
    expect(notice.textContent).toContain('No Microsoft account is needed');
    expect(notice.textContent).not.toContain('Microsoft tenant');
  });
});

describe('sign-in status labels follow the credential policy', () => {
  test('an org admin shows Microsoft; a parent with no email on file is flagged, not labelled a link user', async () => {
    global.fetch = fetchMock({
      members: [
        guardianMember({ account_id: 'admin-2', login_email: 'admin2@example.org', role: 'organization_admin' }),
        guardianMember({ account_id: 'no-mail', login_email: null }),
      ],
      guardianLinks: [
        { account_id: 'no-mail', parent_id: 'par-9', athlete_id: 'ath-1', athlete_full_name: 'Alex Johnson', relationship_to_athlete: 'father' },
      ],
      roster: ROSTER,
    }) as never;

    render(<PeopleConsolePage />);

    expect(await screen.findByText('Signs in with Microsoft')).toBeTruthy();
    expect(screen.getByText(/No email on file/i)).toBeTruthy();
    expect(screen.queryByText('Signs in with an email link')).toBeNull();
  });

  test('an inactive local athlete with no PIN is awaiting activation, not deactivated', async () => {
    global.fetch = fetchMock({ members: [{ account_id: 'ath-pending', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-1', active_flag: false, has_pin: false, membership_active: false }], roster: ROSTER }) as never;
    render(<PeopleConsolePage />);
    expect(await screen.findByText('Awaiting activation')).toBeTruthy();
    expect(screen.queryByText('Deactivated')).toBeNull();
  });

  // DR-29 (part): the banner says "athletes cannot sign in yet", so it counts
  // athletes only. A local staff row with no PIN (what repair-auth-provider
  // exists for) is not an athlete waiting for a code.
  test('the Pending banner counts athletes only, not a local staff row with no PIN', async () => {
    global.fetch = fetchMock({
      members: [
        { account_id: 'ath-pending', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-1', active_flag: false, has_pin: false, membership_active: false },
        { account_id: 'staff-local', login_email: 'Front.Desk@example.com', auth_provider: 'ppbf_local', role: 'staff', athlete_id: null, active_flag: true, has_pin: false, membership_active: true },
      ],
      roster: ROSTER,
    }) as never;
    render(<PeopleConsolePage />);
    const badge = await screen.findByText((_, element) => element?.tagName === 'SPAN' && /^▲\d+ Pending$/.test(element.textContent ?? ''));
    expect(badge.textContent).toBe('▲1 Pending');
    expect(screen.getByText('athlete cannot sign in yet')).toBeTruthy();
  });

  test('reset sends no shared PIN and displays the returned one-time code', async () => {
    const bodies: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      members: [{ account_id: 'sriv', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-2', active_flag: true, has_pin: true, membership_active: true }],
      roster: ROSTER,
      onActivationReset: (body) => { bodies.push(body); return { ok: true, activation_code: 'WXYZ-2345-6789', expires_at: '2026-08-26T00:00:00Z' }; },
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Issue New Activation Code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Issue The New Code' }));
    await waitFor(() => expect(bodies).toEqual([{ account_id: 'sriv' }]));
    expect(await screen.findByText('WXYZ-2345-6789')).toBeTruthy();
  });

  /* Lane L31: the heavy athlete action is armed per row, like Sign Out and
     Deactivate beside it. */
  test('the first press of a new activation code only names what it does; Keep Their PIN takes it back', async () => {
    const bodies: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      members: [{ account_id: 'sriv', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-2', active_flag: true, has_pin: true, membership_active: true }],
      roster: ROSTER,
      onActivationReset: (body) => { bodies.push(body); return { ok: true, activation_code: 'WXYZ-2345-6789', expires_at: '2026-08-26T00:00:00Z' }; },
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Issue New Activation Code' }));

    // Named from the roster, never by the account id (UXB-12).
    expect(screen.getByText(/Issues Sam Rivera a new one-time activation code now\. Their PIN stops working and they are signed out on every device until they redeem the new code\./)).toBeTruthy();
    expect(screen.queryByText(/Issues sriv/)).toBeNull();
    expect(bodies).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Keep Their PIN' }));
    expect(screen.queryByRole('button', { name: 'Issue The New Code' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Issue New Activation Code' })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bodies).toEqual([]);
  });

  test('for an athlete still awaiting activation, the armed sentence says only that the earlier code stops working', async () => {
    global.fetch = fetchMock({
      members: [{ account_id: 'ath-new', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-3', active_flag: false, has_pin: false, membership_active: false }],
      roster: ROSTER,
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Issue New Activation Code' }));
    // ath-3 is not on the roster this page read: the role, never the login id.
    expect(screen.getByText('Issues Athlete, name not recorded a new one-time activation code now. The code issued before stops working.')).toBeTruthy();
    expect(screen.queryByText(/Their PIN stops working/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Keep The Current Code' })).toBeTruthy();
  });

  test('an athlete awaiting activation is named from the roster too, and the code still takes two presses', async () => {
    const bodies: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      members: [{ account_id: 'ajohnson', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-1', active_flag: false, has_pin: false, membership_active: false }],
      roster: ROSTER,
      onActivationReset: (body) => { bodies.push(body); return { ok: true, activation_code: 'WXYZ-2345-6789', expires_at: '2026-08-26T00:00:00Z' }; },
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Issue New Activation Code' }));

    expect(screen.getByText('Issues Alex Johnson a new one-time activation code now. The code issued before stops working.')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bodies).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Issue The New Code' }));
    await waitFor(() => expect(bodies).toEqual([{ account_id: 'ajohnson' }]));
  });

  test('an unread roster withholds the athlete row controls, and none comes back armed once it is read', async () => {
    const options: MockOptions = {
      members: [
        { account_id: 'sriv', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-2', active_flag: true, has_pin: true, membership_active: true },
        guardianMember({ account_id: 'coach-1', login_email: 'coach@example.test', role: 'coach' }),
      ],
      roster: ROSTER,
    };
    global.fetch = fetchMock(options) as never;
    render(<PeopleConsolePage />);
    const athleteControls = () => [
      screen.queryByRole('button', { name: 'Issue New Activation Code' }),
      screen.queryByRole('button', { name: 'Deactivate Sam Rivera' }),
      screen.queryByRole('button', { name: 'Sign Sam Rivera out on every device' }),
    ];
    const notice = () => screen.queryByText(/The athlete roster could not be read/);
    // Any save re-reads both lists.
    const reread = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Set Name' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save Name' }));
    };

    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate Sam Rivera' }));
    expect(screen.getByRole('button', { name: 'Confirm Deactivate' })).toBeTruthy();

    options.rosterOk = false;
    reread();
    await waitFor(() => expect(notice()).not.toBeNull());
    // The stale name is still held, so the controls are looked for by any name.
    expect(screen.queryByRole('button', { name: 'Confirm Deactivate' })).toBeNull();
    expect(athleteControls()).toEqual([null, null, null]);
    // The coach's row keeps its own.
    expect(screen.getByRole('button', { name: /^Deactivate Coach/ })).toBeTruthy();

    options.rosterOk = true;
    reread();
    await waitFor(() => expect(notice()).toBeNull());
    expect(athleteControls()).not.toContain(null);
    expect(screen.queryByRole('button', { name: 'Confirm Deactivate' })).toBeNull();
  });

  test('an unread roster withholds Microsoft sign-in reset on an athlete row, and drops it if armed', async () => {
    const options: MockOptions = {
      members: [
        { account_id: 'ath-ms', login_email: 'athlete@example.test', auth_provider: 'microsoft', role: 'athlete', athlete_id: 'ath-2', active_flag: true, has_pin: false, membership_active: true },
        guardianMember({ account_id: 'coach-1', login_email: 'coach@example.test', role: 'coach' }),
      ],
      roster: ROSTER,
    };
    global.fetch = fetchMock(options) as never;
    render(<PeopleConsolePage />);
    const reread = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Set Name' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save Name' }));
    };
    fireEvent.click(await screen.findByRole('button', { name: 'Reset Microsoft sign-in for Sam Rivera' }));
    expect(screen.getByRole('button', { name: 'Confirm Reset' })).toBeTruthy();

    options.rosterOk = false;
    reread();
    await waitFor(() => expect(screen.getByText(/The athlete roster could not be read/)).toBeTruthy());
    expect(screen.getByText(/or Microsoft sign-in reset\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm Reset' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset Microsoft sign-in for Sam Rivera' })).toBeNull();
    // The coach's row keeps its own.
    expect(screen.getByRole('button', { name: /^Reset Microsoft sign-in for Coach/ })).toBeTruthy();

    options.rosterOk = true;
    reread();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reset Microsoft sign-in for Sam Rivera' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Confirm Reset' })).toBeNull();
  });

  test('a first read with no roster offers no athlete row control', async () => {
    global.fetch = fetchMock({
      members: [{ account_id: 'sriv', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-2', active_flag: true, has_pin: true, membership_active: true },
        { account_id: 'ath-new', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-1', active_flag: false, has_pin: false, membership_active: false },
        // Switched off, so it would otherwise offer Reactivate.
        { account_id: 'ath-off', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-1', active_flag: false, has_pin: true, membership_active: false }],
      rosterOk: false,
    }) as never;
    render(<PeopleConsolePage />);
    expect(await screen.findByText(/The athlete roster could not be read/)).toBeTruthy();
    expect(screen.queryByText(/Issue New Activation Code/)).toBeNull();
    expect(within(screen.getByRole('table')).queryAllByRole('button')).toEqual([]);
  });
});

describe('removing a guardian link', () => {
  const LINKED = {
    members: [guardianMember()],
    guardianLinks: [
      {
        account_id: 'dana@example.com',
        parent_id: 'par-1',
        athlete_id: 'ath-1',
        athlete_full_name: 'Alex Johnson',
        relationship_to_athlete: 'mother',
      },
      {
        account_id: 'dana@example.com',
        parent_id: 'par-1',
        athlete_id: 'ath-2',
        athlete_full_name: 'Sam Rivera',
        relationship_to_athlete: 'mother',
      },
    ],
    roster: ROSTER,
  };

  test('takes a second, explicit confirmation before detaching a child', async () => {
    const deleted: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      ...LINKED,
      onDelete: (body) => {
        deleted.push(body);
        return { ok: true };
      },
    }) as never;

    render(<PeopleConsolePage />);

    const removeButtons = await screen.findAllByRole('button', { name: 'Remove' });
    fireEvent.click(removeButtons[1]);
    expect(deleted).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /Confirm Remove/i }));

    await waitFor(() => expect(deleted).toHaveLength(1));
    expect(deleted[0]).toEqual({ account_id: 'dana@example.com', athlete_id: 'ath-2' });
  });

  test('shows the server refusal rather than reporting the link gone', async () => {
    global.fetch = fetchMock({
      ...LINKED,
      onDelete: () => ({
        ok: false,
        status: 403,
        error: 'Forbidden: this is the only athlete this guardian is linked to',
      }),
    }) as never;

    render(<PeopleConsolePage />);

    const removeButtons = await screen.findAllByRole('button', { name: 'Remove' });
    fireEvent.click(removeButtons[0]);
    fireEvent.click(screen.getByRole('button', { name: /Confirm Remove/i }));

    expect(await screen.findByText(/only athlete this guardian is linked to/i)).toBeTruthy();
  });

  /* GUARDREC-1, 8A-F3: "can no longer see" is said only when the re-read
     agrees. The links below are the ones the staff read returns, so a
     removal that takes them out of the array is the server having removed them. */
  describe('GUARDREC-1 the notice follows the re-read', () => {
    function linkedTwice() {
      return [
        ...LINKED.guardianLinks,
        // A second guardian record held by the same login, linking the same child.
        { ...LINKED.guardianLinks[1], parent_id: 'par-2' },
      ];
    }

    test('every link to the child gone in the re-read: "can no longer see"', async () => {
      const links = linkedTwice();
      global.fetch = fetchMock({
        ...LINKED,
        guardianLinks: links,
        onDelete: (body) => {
          for (let i = links.length - 1; i >= 0; i -= 1) {
            if (links[i].account_id === body.account_id && links[i].athlete_id === body.athlete_id) links.splice(i, 1);
          }
          return { ok: true };
        },
      }) as never;

      render(<PeopleConsolePage />);
      const removeButtons = await screen.findAllByRole('button', { name: 'Remove' });
      fireEvent.click(removeButtons[1]);
      fireEvent.click(screen.getByRole('button', { name: /Confirm Remove/i }));

      expect(await screen.findByText(/can no longer see Sam Rivera\./)).toBeTruthy();
      expect(screen.queryByText(/can still see Sam Rivera/)).toBeNull();
    });

    test('a child linked through two records is listed once, with one Remove', async () => {
      global.fetch = fetchMock({ ...LINKED, guardianLinks: linkedTwice() }) as never;
      render(<PeopleConsolePage />);
      await screen.findAllByRole('button', { name: 'Remove' });
      expect(screen.getAllByText('Sam Rivera')).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
    });

    test('a re-read that fails after the removal never says "can no longer see"', async () => {
      global.fetch = fetchMock({
        ...LINKED,
        guardianLinks: linkedTwice(),
        onDelete: () => ({ ok: true }),
        // The first read loads the page; the one after the removal fails.
        onStaffGet: (call) => (call >= 2 ? { ok: false, status: 500 } : undefined),
      }) as never;

      render(<PeopleConsolePage />);
      const removeButtons = await screen.findAllByRole('button', { name: 'Remove' });
      fireEvent.click(removeButtons[1]);
      fireEvent.click(screen.getByRole('button', { name: /Confirm Remove/i }));

      expect(await screen.findByText(/The list could not be reloaded to confirm it\./)).toBeTruthy();
      expect(screen.queryByText(/can no longer see Sam Rivera/)).toBeNull();
    });

    test('a link to the child still in the re-read: says they can still see them, never "can no longer see"', async () => {
      const links = linkedTwice();
      global.fetch = fetchMock({
        ...LINKED,
        guardianLinks: links,
        // The server removed one record's link; another record's still links the child.
        onDelete: () => {
          links.splice(links.findIndex((link) => link.parent_id === 'par-1' && link.athlete_id === 'ath-2'), 1);
          return { ok: true };
        },
      }) as never;

      render(<PeopleConsolePage />);
      const removeButtons = await screen.findAllByRole('button', { name: 'Remove' });
      fireEvent.click(removeButtons[1]);
      fireEvent.click(screen.getByRole('button', { name: /Confirm Remove/i }));

      expect(await screen.findByText(/can still see Sam Rivera: another guardian record still links them\./)).toBeTruthy();
      expect(screen.queryByText(/can no longer see Sam Rivera/)).toBeNull();
    });
  });

  /* ADMINRECS-1, 32B-F4: a removal whose reply is lost is not reported as
     failed. The page says it is not known, reads the list again, then says
     what the record shows; a failed re-read keeps the list on screen. */
  describe('ADMINRECS-1 a lost reply to removing a guardian link', () => {
    async function removeSam() {
      render(<PeopleConsolePage />);
      const removeButtons = await screen.findAllByRole('button', { name: 'Remove' });
      fireEvent.click(removeButtons[1]);
      fireEvent.click(screen.getByRole('button', { name: /Confirm Remove/i }));
    }

    test('the re-read shows the link gone: says what the record shows, never "failed"', async () => {
      const links = [...LINKED.guardianLinks];
      global.fetch = fetchMock({
        ...LINKED,
        guardianLinks: links,
        onDelete: (body) => {
          links.splice(links.findIndex((link) => link.account_id === body.account_id && link.athlete_id === body.athlete_id), 1);
          return 'network-error';
        },
      }) as never;
      await removeSam();
      expect(await screen.findByText(/^The record shows .* no longer linked to Sam Rivera\.$/)).toBeTruthy();
      expect(screen.queryByText(/Could not remove that guardian link/)).toBeNull();
      expect(screen.queryByText(/can no longer see Sam Rivera/)).toBeNull();
    });

    test('the re-read still shows the link: says it was not removed', async () => {
      global.fetch = fetchMock({ ...LINKED, onDelete: () => 'network-error' }) as never;
      await removeSam();
      expect(await screen.findByText(/^The record still shows .* linked to Sam Rivera: not removed\.$/)).toBeTruthy();
      expect(screen.queryByText(/Could not remove that guardian link/)).toBeNull();
    });

    test('the re-read fails too: still not known, and the list on screen is kept', async () => {
      global.fetch = fetchMock({
        ...LINKED,
        onDelete: () => 'network-error',
        onStaffGet: (call) => (call >= 2 ? 'network-error' : undefined),
      }) as never;
      await removeSam();
      expect(await screen.findByText(/^Still not known whether .* link to Sam Rivera was removed: the list could not be read\.$/)).toBeTruthy();
      expect(screen.getByText('Sam Rivera')).toBeTruthy();
      expect(screen.getAllByRole('button', { name: 'Remove' }).length).toBeGreaterThan(0);
    });

    test.each(['refused roster', 'thrown staff'])('a %s re-read takes the athlete row controls away and keeps the list', async (how) => {
      const options: MockOptions = {
        ...LINKED,
        roster: ROSTER,
        members: [
          ...LINKED.members,
          { account_id: 'sriv', login_email: null, auth_provider: 'ppbf_local', role: 'athlete', athlete_id: 'ath-2', active_flag: true, has_pin: true, membership_active: true },
        ],
        onDelete: () => {
          if (how === 'refused roster') options.rosterOk = false;
          return 'network-error';
        },
        onStaffGet: (call) => (how === 'thrown staff' && call >= 2 ? 'network-error' : undefined),
      };
      global.fetch = fetchMock(options) as never;
      render(<PeopleConsolePage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Deactivate Sam Rivera' }));
      const region = screen.getAllByRole('status').find((node) => node.textContent === '');
      expect(region).toBeTruthy();
      const removeButtons = screen.getAllByRole('button', { name: 'Remove' });
      fireEvent.click(removeButtons[1]);
      fireEvent.click(screen.getByRole('button', { name: /Confirm Remove/i }));

      // The same region that was there before now carries the sentence.
      await waitFor(() => expect(region?.textContent).toMatch(/The athlete roster could not be read/));
      expect(screen.queryByRole('button', { name: 'Confirm Deactivate' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Deactivate Sam Rivera' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Sign Sam Rivera out on every device' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Issue New Activation Code' })).toBeNull();
      // The kept roster still names the athlete on their own row.
      const ownRow = within(screen.getByRole('table')).getAllByRole('row')
        .find((row) => row.querySelector('td span')?.textContent === 'Sam Rivera');
      expect(ownRow).toBeTruthy();
    });
  });

  test('moves the guardian record to a new email only after it is typed and confirmed', async () => {
    const moves: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      ...LINKED,
      onGuardianMove: (body) => {
        moves.push(body);
        return { ok: true, to_account_id: 'dana.new@example.com', old_login_switched_off: true };
      },
    }) as never;

    render(<PeopleConsolePage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Move Alex Johnson, Sam Rivera To New Email' }));
    const confirm = screen.getByRole('button', { name: 'Confirm Move' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('New email'), { target: { value: ' dana.new@example.com ' } });
    fireEvent.click(confirm);

    await waitFor(() => expect(moves).toHaveLength(1));
    expect(moves[0]).toEqual({
      parent_id: 'par-1',
      from_account_id: 'dana@example.com',
      to_email: 'dana.new@example.com',
    });
    expect(await screen.findByText(/Moved to dana\.new@example\.com\. Nothing was sent.*The old sign-in is switched off\./)).toBeTruthy();
    expect(screen.queryByText(/dana@example\.com/)).toBeNull();
  });

  test('shows the server refusal of a move verbatim', async () => {
    global.fetch = fetchMock({
      ...LINKED,
      onGuardianMove: () => ({ ok: false, error: 'Conflict: login "x" is already a guardian of ath-1' }),
    }) as never;

    render(<PeopleConsolePage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Move Alex Johnson, Sam Rivera To New Email' }));
    fireEvent.change(screen.getByLabelText('New email'), { target: { value: 'x@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Move' }));

    expect(await screen.findByText(/is already a guardian of ath-1/)).toBeTruthy();
  });
});

/**
 * The add-athlete form is how a gym onboards its first athlete, and it went out
 * with a submit button gated on EIGHT conditions that said nothing about which
 * one was unmet. An admin filled in what looked like the whole form, found the
 * button dead, and reported it as "it won't let me save" -- which is exactly
 * what it looks like from the outside.
 */
describe('the add-athlete form', () => {
  async function openAddAthlete(roster = ROSTER) {
    global.fetch = fetchMock({ members: [], guardianLinks: [], roster }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));
  }

  test('says every coach sees every athlete, and that no screen takes a verified contact', async () => {
    global.fetch = fetchMock({ members: [guardianMember({ account_id: 'coach-1', login_email: 'coach@example.com', role: 'coach' })], guardianLinks: [], roster: ROSTER }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));

    expect(await screen.findByText('Every coach in your gym can see every athlete. An athlete record still has to name one, so pick whoever will be working with them.')).toBeTruthy();
    expect(screen.getByText('Who to call, and the number. Required. This is a note. The app has no screen yet to enter a verified contact record.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/only sees the athletes assigned|through intake review/);

    fireEvent.click(screen.getByRole('button', { name: 'Add Coach, Staff Or Guardian' }));
    expect(screen.getByText('Can see every athlete in the gym, assigned or not.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Works with assigned athletes');
  });

  test('the submit button promises the one-time code the server mints', async () => {
    await openAddAthlete();

    expect(screen.getByRole('button', { name: 'Add Athlete & Get Code' })).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /Already on the roster/i }));
    expect(screen.getByRole('button', { name: 'Create Sign-In & Get Code' })).toBeTruthy();
  });

  test('existing-roster handoff posts the identity and displays the one-time code returned once', async () => {
    const bodies: Record<string, unknown>[] = [];
    global.fetch = fetchMock({ members: [], guardianLinks: [], roster: ROSTER, onAthleteAccount: (body) => {
      bodies.push(body);
      return { ok: true, activation_code: 'CDEF-3456-GHJK', expires_at: '2026-08-26T00:00:00Z' };
    } }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));
    fireEvent.click(screen.getByRole('radio', { name: /Already on the roster/i }));
    fireEvent.change(screen.getByLabelText(/Which athlete/i), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Sign-in ID'), { target: { value: 'alex-login' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Sign-In & Get Code' }));
    await waitFor(() => expect(bodies).toEqual([{ account_id: 'alex-login', athlete_id: 'ath-1' }]));
    expect(await screen.findByText('CDEF-3456-GHJK')).toBeTruthy();
    // The new login is not on the member list yet: the roster names it.
    // The button can be far down the page and the code is shown once: the slip gets the focus, and so comes into sight.
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Activation code for Alex Johnson' }));
  });

  // F-102, Jason: "B: Change the guidance (Recommended)". The sign-in ID
  // outlives the athlete's record, so the form steers away from a real name.
  test('the sign-in ID guidance asks for a ring name or a number, not the athlete\'s real name', async () => {
    await openAddAthlete();

    const field = screen.getByLabelText('Sign-in ID') as HTMLInputElement;
    expect(field.placeholder).toBe('southpaw12');
    expect(screen.getByText(/Use their ring name or a number, not their real name/)).toBeTruthy();
    expect(screen.queryByText(/jsmith/)).toBeNull();
  });

  test('names every field still holding the submit button down', async () => {
    await openAddAthlete();

    // Nothing filled in yet, so it should name the fields rather than just
    // greying out.
    const stillNeeded = await screen.findByText(/Still needed before this can be saved/i);
    expect(stillNeeded.textContent).toMatch(/Full name/);
    expect(stillNeeded.textContent).toMatch(/Date of birth/);
    expect(stillNeeded.textContent).toMatch(/Sign-in ID/);
    // The record ID is auto-filled, so it is NOT among the missing.
    expect(stillNeeded.textContent).not.toMatch(/Athlete record ID/);
  });

  test('the message shrinks as fields are filled', async () => {
    await openAddAthlete();
    await screen.findByText(/Still needed before this can be saved/i);

    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: 'Jo Fighter' } });

    const stillNeeded = screen.getByText(/Still needed before this can be saved/i);
    expect(stillNeeded.textContent).not.toMatch(/Full name/);
    expect(stillNeeded.textContent).toMatch(/Date of birth/);
  });

  // The request: stop making an admin invent an id, and stop them landing on
  // one that is taken.
  test('fills the record ID with the next free one for the gym', async () => {
    await openAddAthlete();

    const idField = (await screen.findByLabelText(/Athlete record ID/i)) as HTMLInputElement;
    // ath-1 and ath-2 exist, but neither matches ath-NNN, so the first
    // suggestion is ath-001. The point under test is that it is populated and
    // not blank.
    expect(idField.value).toMatch(/^ath-\d{3}$/);
  });

  test('skips over ids already used rather than counting rows', async () => {
    await openAddAthlete([
      { athlete_id: 'ath-001', full_name: 'A', account_id: null, account_active: null, has_pin: false, account_updated_at: null },
      { athlete_id: 'ath-007', full_name: 'B', account_id: null, account_active: null, has_pin: false, account_updated_at: null },
    ]);

    const idField = (await screen.findByLabelText(/Athlete record ID/i)) as HTMLInputElement;
    // Counting rows would offer ath-003 and collide later; the highest+1 rule
    // gives ath-008.
    expect(idField.value).toBe('ath-008');
  });

  test('an admin can still type their own id, and a cleared box stays cleared', async () => {
    await openAddAthlete();

    const idField = (await screen.findByLabelText(/Athlete record ID/i)) as HTMLInputElement;
    fireEvent.change(idField, { target: { value: 'fighter-12' } });
    expect(idField.value).toBe('fighter-12');

    // Deliberately emptied. A plain `value || suggestion` fallback would snap
    // back to the suggestion here, which reads as the form fighting them.
    fireEvent.change(idField, { target: { value: '' } });
    expect(idField.value).toBe('');
    expect(screen.getByText(/Still needed before this can be saved/i).textContent).toMatch(/Athlete record ID/);
  });

  // Switching mode empties the box, and used to leave it marked as typed-in,
  // so coming back to "new" showed an empty box instead of the next free id.
  test('switching mode after typing an id offers the next free id again', async () => {
    await openAddAthlete([
      { athlete_id: 'ath-004', full_name: 'A', account_id: null, account_active: null, has_pin: false, account_updated_at: null },
    ]);

    fireEvent.change(await screen.findByLabelText(/Athlete record ID/i), { target: { value: 'fighter-12' } });
    fireEvent.click(screen.getByRole('radio', { name: /Already on the roster/i }));
    fireEvent.click(screen.getByRole('radio', { name: /New to the gym/i }));

    expect((screen.getByLabelText(/Athlete record ID/i) as HTMLInputElement).value).toBe('ath-005');
    expect(screen.getByText(/next free one for your gym \(ath-005\)/i)).toBeTruthy();
  });

  /**
   * The duplicate that actually costs something. Two records can never share an
   * id -- the create route is create-only and the primary key refuses it. What
   * nothing prevents is the same CHILD entered twice under two ids, and
   * auto-filling the id makes that MORE likely by removing the moment where an
   * admin types a taken id and reconsiders.
   */
  test('warns when the name is already on the roster, and does not block', async () => {
    await openAddAthlete();
    await screen.findByLabelText(/Athlete record ID/i);

    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: 'alex   johnson' } });

    // Case and spacing insensitive, so a retyped name still matches.
    const warning = await screen.findByText(/Alex Johnson is already on your roster\./i);
    expect(warning).toBeTruthy();
    // The shared warning style (readable on this ground), and the name only (UXB-07).
    expect(warning.closest('.alert--warning')).not.toBeNull();
    expect(warning.textContent).not.toMatch(/ath-1/);
    // A warning, not a wall: two children can share a name.
    expect(warning.textContent).toMatch(/If they are different people who share a name, carry on/i);
  });

  test('does not warn about a name nobody on the roster has', async () => {
    await openAddAthlete();
    await screen.findByLabelText(/Athlete record ID/i);

    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: 'Nobody Here' } });

    expect(screen.queryByText(/is already on your roster as/i)).toBeNull();
  });

  // highest+1 over a roster nobody could read is ath-001, and the field used
  // to present that as the gym's next free id.
  test('leaves the record ID empty, and says why, when the roster could not be read', async () => {
    global.fetch = fetchMock({ members: [], guardianLinks: [], rosterOk: false }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));

    const idField = (await screen.findByLabelText(/Athlete record ID/i)) as HTMLInputElement;
    expect(idField.value).toBe('');
    expect(screen.queryByText(/next free one/i)).toBeNull();
    expect(screen.getByText(/Your gym roster could not be read, so no ID was filled in/i)).toBeTruthy();
    expect(screen.getByText(/Still needed before this can be saved/i).textContent).toMatch(/Athlete record ID/);
  });

  /**
   * The roster record and the sign-in are two writes. When the second fails,
   * the page reloads the roster -- which now holds the record just written. An
   * auto-filled id that was still derived from the roster then moved on to the
   * next number and unlocked, so correcting the sign-in ID and pressing the
   * button again created a second record for the same child.
   */
  test('a retry after a failed sign-in step reuses the auto-filled record, never a second one', async () => {
    const liveRoster: Record<string, unknown>[] = [
      { athlete_id: 'ath-001', full_name: 'Alex Johnson', account_id: null, account_active: null, has_pin: false, account_updated_at: null },
    ];
    const recordPosts: Record<string, unknown>[] = [];
    const accountPosts: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      members: [guardianMember({ account_id: 'coach-1', login_email: 'coach@example.com', role: 'coach' })],
      guardianLinks: [],
      roster: liveRoster,
      onAthleteRecord: (body) => {
        recordPosts.push(body);
        liveRoster.push({ athlete_id: body.athlete_id, full_name: body.full_name, account_id: null, account_active: null, has_pin: false, account_updated_at: null });
        return { ok: true };
      },
      onAthleteAccount: (body) => {
        accountPosts.push(body);
        return accountPosts.length === 1
          ? { ok: false, error: 'Account already exists' }
          : { ok: true, activation_code: 'JKLM-4567-NPQR', expires_at: '2026-08-26T00:00:00Z' };
      },
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));

    const idField = (await screen.findByLabelText(/Athlete record ID/i)) as HTMLInputElement;
    expect(idField.value).toBe('ath-002');

    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: 'Jo Fighter' } });
    fireEvent.change(screen.getByLabelText(/Date of birth/i), { target: { value: '2012-04-01' } });
    fireEvent.change(screen.getByLabelText(/Weight class/i), { target: { value: '80 lb' } });
    fireEvent.change(screen.getByLabelText(/Emergency contact note/i), { target: { value: 'Mum 555-0100' } });
    fireEvent.change(screen.getByLabelText(/^Coach$/i), { target: { value: 'coach-1' } });
    fireEvent.change(screen.getByLabelText('Sign-in ID'), { target: { value: 'jo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Athlete & Get Code' }));

    expect(await screen.findByText(/Account already exists/i)).toBeTruthy();
    expect(recordPosts).toHaveLength(1);
    expect(recordPosts[0].athlete_id).toBe('ath-002');
    // The row's creation time is the server's clock, not this device's: the
    // page must not send one for the route to be tempted by.
    expect(recordPosts[0]).not.toHaveProperty('created_at');
    expect(recordPosts[0]).not.toHaveProperty('updated_at');

    // The reload has put ath-002 on the roster. The field must still hold it,
    // locked, rather than having moved on to ath-003.
    expect((screen.getByLabelText(/Athlete record ID/i) as HTMLInputElement).value).toBe('ath-002');
    expect(screen.getByText(/Roster record saved, so these details are locked/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Sign-in ID'), { target: { value: 'jo-fighter' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Athlete & Get Code' }));

    expect(await screen.findByText('JKLM-4567-NPQR')).toBeTruthy();
    expect(recordPosts).toHaveLength(1);
    expect(accountPosts).toEqual([
      { account_id: 'jo', athlete_id: 'ath-002' },
      { account_id: 'jo-fighter', athlete_id: 'ath-002' },
    ]);

    // The id was pinned for the retry. Once the athlete is added the pin must
    // come off again, or every admin faces an empty ID box after their first
    // successful add. The page returns to the people list first.
    await screen.findByText('Everyone in this gym');
    fireEvent.click(screen.getByRole('button', { name: /^Add Athlete$/i }));
    expect((screen.getByLabelText(/Athlete record ID/i) as HTMLInputElement).value).toBe('ath-003');
    expect(screen.getByText(/next free one for your gym \(ath-003\)/i)).toBeTruthy();
  });

  // The locked note says "to start a different athlete instead, switch modes
  // above and back". That round trip must give a clean form under the next
  // free id -- not the saved child's details unlocked under a new number, one
  // press from a second record for them.
  test('switching mode and back after a failed sign-in step starts a clean athlete', async () => {
    const liveRoster: Record<string, unknown>[] = [
      { athlete_id: 'ath-001', full_name: 'Alex Johnson', account_id: null, account_active: null, has_pin: false, account_updated_at: null },
    ];
    const recordPosts: Record<string, unknown>[] = [];
    const accountPosts: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      members: [guardianMember({ account_id: 'coach-1', login_email: 'coach@example.com', role: 'coach' })],
      guardianLinks: [],
      roster: liveRoster,
      onAthleteRecord: (body) => {
        recordPosts.push(body);
        liveRoster.push({ athlete_id: body.athlete_id, full_name: body.full_name, account_id: null, account_active: null, has_pin: false, account_updated_at: null });
        return { ok: true };
      },
      onAthleteAccount: (body) => {
        accountPosts.push(body);
        return accountPosts.length === 1
          ? { ok: false, error: 'Account already exists' }
          : { ok: true, activation_code: 'JKLM-4567-NPQR', expires_at: '2026-08-26T00:00:00Z' };
      },
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));

    expect(((await screen.findByLabelText(/Athlete record ID/i)) as HTMLInputElement).value).toBe('ath-002');
    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: 'Jo Fighter' } });
    fireEvent.change(screen.getByLabelText(/Date of birth/i), { target: { value: '2012-04-01' } });
    fireEvent.change(screen.getByLabelText(/Weight class/i), { target: { value: '80 lb' } });
    fireEvent.change(screen.getByLabelText(/Emergency contact note/i), { target: { value: 'Mum 555-0100' } });
    fireEvent.change(screen.getByLabelText(/^Coach$/i), { target: { value: 'coach-1' } });
    fireEvent.change(screen.getByLabelText('Sign-in ID'), { target: { value: 'jo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Athlete & Get Code' }));

    expect(await screen.findByText(/Account already exists/i)).toBeTruthy();
    expect(recordPosts).toHaveLength(1);

    fireEvent.click(screen.getByRole('radio', { name: /Already on the roster/i }));
    fireEvent.click(screen.getByRole('radio', { name: /New to the gym/i }));

    // ath-002 is on the roster now, so the next free id is ath-003, unlocked,
    // with nothing of Jo's left in the form.
    expect((screen.getByLabelText(/Athlete record ID/i) as HTMLInputElement).value).toBe('ath-003');
    expect(screen.getByText(/next free one for your gym \(ath-003\)/i)).toBeTruthy();
    expect(screen.queryByText(/Roster record saved, so these details are locked/i)).toBeNull();
    expect((screen.getByLabelText(/Full name/i) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Date of birth/i) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Sign-in ID') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/Still needed before this can be saved/i).textContent).toMatch(/Full name/);
    expect(recordPosts).toHaveLength(1);
  });
});

/**
 * After a successful add the page reloads, and the suggestion for the NEXT
 * athlete is worked out from whatever roster that reload leaves standing. The
 * reload reads the staff list and the roster together, and a staff read that
 * failed used to skip the roster entirely: the roster from before the add stayed
 * marked current, and the box offered the id just written as the gym's next
 * free one.
 */
describe('the reload after a successful add', () => {
  async function addOneAthleteThenReopen(onStaffGet: MockOptions['onStaffGet']) {
    const liveRoster: Record<string, unknown>[] = [
      { athlete_id: 'ath-001', full_name: 'Alex Johnson', account_id: null, account_active: null, has_pin: false, account_updated_at: null },
    ];
    const recordPosts: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      members: [guardianMember({ account_id: 'coach-1', login_email: 'coach@example.com', role: 'coach' })],
      guardianLinks: [],
      roster: liveRoster,
      onStaffGet,
      onAthleteRecord: (body) => {
        recordPosts.push(body);
        liveRoster.push({ athlete_id: body.athlete_id, full_name: body.full_name, account_id: null, account_active: null, has_pin: false, account_updated_at: null });
        return { ok: true };
      },
      onAthleteAccount: () => ({ ok: true, activation_code: 'JKLM-4567-NPQR', expires_at: '2026-08-26T00:00:00Z' }),
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));
    expect(((await screen.findByLabelText(/Athlete record ID/i)) as HTMLInputElement).value).toBe('ath-002');

    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: 'Jo Fighter' } });
    fireEvent.change(screen.getByLabelText(/Date of birth/i), { target: { value: '2012-04-01' } });
    fireEvent.change(screen.getByLabelText(/Weight class/i), { target: { value: '80 lb' } });
    fireEvent.change(screen.getByLabelText(/Emergency contact note/i), { target: { value: 'Mum 555-0100' } });
    fireEvent.change(screen.getByLabelText(/^Coach$/i), { target: { value: 'coach-1' } });
    fireEvent.change(screen.getByLabelText('Sign-in ID'), { target: { value: 'jo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Athlete & Get Code' }));

    expect(await screen.findByText('JKLM-4567-NPQR')).toBeTruthy();
    expect(recordPosts.map((body) => body.athlete_id)).toEqual(['ath-002']);
    // The reload's own failure is on screen, and the page is back on the list.
    expect((await screen.findByRole('alert')).textContent).toMatch(/Unable to load your gym roster|Failed to fetch/);
    await screen.findByText('Everyone in this gym');

    fireEvent.click(screen.getByRole('button', { name: /^Add Athlete$/i }));
    return screen.getByLabelText(/Athlete record ID/i) as HTMLInputElement;
  }

  test('a refused staff read still takes the fresh roster, so the next id moves on', async () => {
    const idField = await addOneAthleteThenReopen((call) => (call === 2 ? { ok: false, status: 503 } : undefined));

    expect(idField.value).toBe('ath-003');
    expect(screen.getByText(/next free one for your gym \(ath-003\)/i)).toBeTruthy();
    expect(screen.queryByText(/next free one for your gym \(ath-002\)/i)).toBeNull();
  });

  test('a reload that got no answer at all claims no next free id', async () => {
    const idField = await addOneAthleteThenReopen((call) => (call === 2 ? 'network-error' : undefined));

    // Nothing was read, so nothing is suggested -- least of all ath-002.
    expect(idField.value).toBe('');
    expect(screen.queryByText(/next free one/i)).toBeNull();
    expect(screen.getByText(/Your gym roster could not be read, so no ID was filled in/i)).toBeTruthy();
  });
});

/**
 * THE ROSTER IS THE OFFICE'S CANONICAL TABLE, AND THE DNA'S OWN EMPTY STATE.
 *
 * ROOM-PURPOSE-DNA gives the front office "forms, tables, invite buttons,
 * 'Nobody here yet'" as its Motion line. This page had none of it: the roster
 * was a <ul> with hand-rolled dividers, and "Nobody here yet." was written in
 * raw utilities while seventeen sibling pages used .empty / .empty-title /
 * .empty-msg -- so the one empty state the DNA names by name was the one
 * off-system empty state in the building, and it had no invite button on it at
 * all. It told you to go and do it somewhere else.
 */
describe('the roster is a ruled register', () => {
  test('renders as a table, not a list', async () => {
    global.fetch = fetchMock({
      members: [guardianMember({ account_id: 'coach@example.com', login_email: 'coach@example.com', role: 'coach' })],
      roster: ROSTER,
    }) as never;

    const { container } = render(<PeopleConsolePage />);

    await screen.findByText('Coach, name not recorded');
    const table = container.querySelector('table');
    expect(table).not.toBeNull();
    expect(table?.querySelector('caption')?.textContent).toBe('Everyone in this gym');
    expect(screen.getByText('Coach, name not recorded').closest('tr')).not.toBeNull();
  });

  test('the empty roster is on the system, and carries the invite the DNA names', async () => {
    global.fetch = fetchMock({ members: [], roster: ROSTER }) as never;

    const { container } = render(<PeopleConsolePage />);

    const title = await screen.findByText('Nobody here yet.');
    expect(title.className).toContain('empty-title');
    expect(title.closest('.empty')).not.toBeNull();
    expect(container.querySelector('.empty-msg')).not.toBeNull();
    expect(container.querySelector('.empty-action')).not.toBeNull();

    // The button is the point: an empty roster with no way to fill it from
    // where you are standing is the state this replaced.
    const invite = screen.getByRole('button', { name: 'Add A Coach Or Guardian' });
    expect(invite.closest('.empty-action')).not.toBeNull();
    fireEvent.click(invite);
    expect(await screen.findByRole('heading', { name: /Add a coach, staff member, or guardian/i })).toBeTruthy();
  });
});

// The #991 class: a staff read that failed must never be rendered as an empty
// gym, on the roster or in the add-athlete coach hint.
describe.each([
  ['refused', { ok: false as const, status: 500 }],
  ['rejected', 'network-error' as const],
])('a %s staff read', (_label, outcome) => {
  test('says the roster could not be loaded instead of "Nobody here yet"', async () => {
    global.fetch = fetchMock({ roster: ROSTER, onStaffGet: () => outcome }) as never;

    render(<PeopleConsolePage />);

    expect(await screen.findByText(/gym roster could not be loaded/i)).toBeTruthy();
    expect(screen.queryByText('Nobody here yet.')).toBeNull();
  });

  test('the coach hint says the staff list could not be loaded, not that there are no coaches', async () => {
    global.fetch = fetchMock({ roster: ROSTER, onStaffGet: () => outcome }) as never;

    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));

    expect(await screen.findByText(/staff list could not be loaded/i)).toBeTruthy();
    expect(screen.queryByText(/No coaches in your gym yet/i)).toBeNull();
  });
});

test('before the staff read answers, the coach hint claims neither a failure nor an empty gym', async () => {
  global.fetch = jest.fn(() => new Promise<Response>(() => {})) as never;

  render(<PeopleConsolePage />);
  fireEvent.click(await screen.findByRole('button', { name: /^Add Athlete$/i }));

  expect(screen.getByText(/Loading the staff list/i)).toBeTruthy();
  expect(screen.queryByText(/staff list could not be loaded/i)).toBeNull();
  expect(screen.queryByText(/No coaches in your gym yet/i)).toBeNull();
});

describe('the name the gym types for a coach or staff member (Q1 part B)', () => {
  function coachMember(overrides: Record<string, unknown> = {}) {
    return guardianMember({
      account_id: 'coach@example.com',
      login_email: 'coach@example.com',
      role: 'coach',
      staff_display_name: null,
      ...overrides,
    });
  }

  test('a coach row offers Set Name; a guardian row offers no name at all', async () => {
    global.fetch = fetchMock({ members: [coachMember(), guardianMember()], roster: ROSTER }) as never;

    render(<PeopleConsolePage />);

    expect(await screen.findByText('No name typed yet.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Set Name' })).toHaveLength(1);
  });

  test('saves the name as the server will store it, then re-reads the list', async () => {
    const patched: Record<string, unknown>[] = [];
    // The list the server answers with; a save changes what the next read returns.
    const members = [coachMember()];
    global.fetch = fetchMock({
      members,
      roster: ROSTER,
      onPatch: (body) => {
        patched.push(body);
        members[0] = coachMember({ staff_display_name: body.display_name });
        return { ok: true };
      },
    }) as never;

    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set Name' }));
    const input = screen.getByLabelText(/Name for Coach, name not recorded/);
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '  Jordan   Smith ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Name' }));

    await waitFor(() => expect(patched).toEqual([{ account_id: 'coach@example.com', display_name: 'Jordan Smith' }]));
    expect(await screen.findByText(/Saved the name "Jordan Smith"/)).toBeTruthy();
    // Shown from the re-read list, not from what was typed.
    expect(await screen.findAllByText('Jordan Smith')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Edit Name' })).toBeTruthy();
  });

  test('one row edits at a time: the other rows cannot open while a name is being typed', async () => {
    global.fetch = fetchMock({
      members: [coachMember(), coachMember({ account_id: 'staff@example.com', login_email: 'staff@example.com', role: 'staff' })],
      roster: ROSTER,
    }) as never;

    render(<PeopleConsolePage />);
    await screen.findAllByRole('button', { name: 'Set Name' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Set Name' })[0]);

    const others = screen.getAllByRole('button', { name: 'Set Name' });
    expect(others).toHaveLength(1);
    expect((others[0] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    for (const button of screen.getAllByRole('button', { name: 'Set Name' })) {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }
  });

  test('a stored name is shown, Edit Name starts from it, and an emptied box clears it', async () => {
    const patched: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      members: [coachMember({ staff_display_name: 'Jordan Smith' })],
      roster: ROSTER,
      onPatch: (body) => {
        patched.push(body);
        return { ok: true };
      },
    }) as never;

    render(<PeopleConsolePage />);
    expect(await screen.findAllByText('Jordan Smith')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Name' }));
    const input = screen.getByLabelText(/Name for Jordan Smith/) as HTMLInputElement;
    expect(input.value).toBe('Jordan Smith');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Name' }));

    await waitFor(() => expect(patched).toEqual([{ account_id: 'coach@example.com', display_name: '' }]));
    expect(await screen.findByText(/Cleared the name/)).toBeTruthy();
  });

  test('a name over the limit is refused on the page and nothing is sent', async () => {
    const patched: Record<string, unknown>[] = [];
    global.fetch = fetchMock({
      members: [coachMember()],
      roster: ROSTER,
      onPatch: (body) => {
        patched.push(body);
        return { ok: true };
      },
    }) as never;

    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set Name' }));
    fireEvent.change(screen.getByLabelText(/Name for Coach, name not recorded/), { target: { value: 'm'.repeat(61) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Name' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('A display name is at most 60 characters.');
    expect(screen.getByLabelText(/Name for Coach, name not recorded/).getAttribute('aria-describedby')).toContain(alert.id);
    expect(patched).toHaveLength(0);
  });

  test('a local PIN session sees the name but is told to sign in with Microsoft to set one', async () => {
    mockSessionAuthProvider = 'ppbf_local';
    global.fetch = fetchMock({ members: [coachMember({ staff_display_name: 'Jordan Smith' })], roster: ROSTER }) as never;

    render(<PeopleConsolePage />);

    expect(await screen.findAllByText('Jordan Smith')).toHaveLength(2);
    expect(screen.getByText('Sign in with Microsoft to set a name.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit Name|Set Name/ })).toBeNull();
  });

  test('shows the server refusal and keeps the box open', async () => {
    global.fetch = fetchMock({
      members: [coachMember()],
      roster: ROSTER,
      onPatch: () => ({ ok: false, status: 404, error: 'Not found: no coach or staff member with that account in this gym' }),
    }) as never;

    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set Name' }));
    fireEvent.change(screen.getByLabelText(/Name for Coach, name not recorded/), { target: { value: 'Mike' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Name' }));

    expect(await screen.findByText(/no coach or staff member with that account in this gym/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save Name' })).toBeTruthy();
  });
});

/* The roster and the stranded-guardian notice named people by sign-in address
   or account id. They give a name, else the role and that none is held
   (OD-2026-10-06-025). */
describe('a person is never shown by sign-in address or account id', () => {
  const person = (accountId: string, role: string, overrides: Record<string, unknown> = {}) =>
    guardianMember({ account_id: accountId, login_email: `${accountId}@example.test`, role, ...overrides });

  async function renderPeople(members: unknown[], options: Partial<MockOptions> = {}) {
    global.fetch = fetchMock({ members, roster: ROSTER, ...options }) as never;
    const view = render(<PeopleConsolePage />);
    await screen.findByRole('table');
    return view;
  }

  /** Text, control labels and every other attribute a person or a screen reader is given. */
  function expectNeither(container: HTMLElement, ...secrets: string[]) {
    const given = [
      container.textContent ?? '',
      ...[...container.querySelectorAll('*')].flatMap((element) =>
        ['aria-label', 'title', 'placeholder', 'value', 'alt'].map((name) => element.getAttribute(name) ?? '')),
    ].join('\n');
    for (const secret of secrets) expect(given).not.toContain(secret);
  }

  const banner = () => screen.getByText(/linked to no athlete$/).parentElement as HTMLElement;
  const listed = () => within(banner()).getAllByRole('listitem').map((item) => item.textContent);

  test('a guardian linked to nobody is listed by the name the login gives, never the address or the id', async () => {
    const { container } = await renderPeople([person('acct-7f3', 'parent', { login_email: 'dana.fixture@example.test' })]);
    expect(listed()).toEqual(['Dana Fixture']);
    expectNeither(container, 'acct-7f3', '@example.test', 'dana.fixture');
  });

  test('with no name to give, the role; rows that read the same are numbered and dated, in the list as on the rows', async () => {
    const { container } = await renderPeople([
      person('acct-1a', 'parent', { login_email: 'office@example.test', created_at: '2026-01-15T17:00:00.000Z' }),
      person('acct-2b', 'parent', { login_email: null, created_at: '2026-03-02T17:00:00.000Z' }),
    ]);
    const labels = [
      'Parent, name not recorded (1 of 2, added Jan 15, 2026)',
      'Parent, name not recorded (2 of 2, added Mar 2, 2026)',
    ];
    expect(listed()).toEqual(labels);
    for (const label of labels) {
      expect(within(screen.getByRole('table')).getByText(label)).toBeTruthy();
    }
    expectNeither(container, 'acct-1a', 'acct-2b', '@example.test');
  });

  // Lane PEOPLE-GUARDIAN-NAME: a login that gives no name ("office@") left a
  // guardian listed as a role and a date.
  test('a guardian whose login gives no name has the name the gym recorded, in the list, on the row and on its controls', async () => {
    const { container } = await renderPeople([
      person('acct-g1', 'parent', { login_email: 'office@example.test', guardian_recorded_name: 'Test Guardian One' }),
      person('acct-g2', 'parent', { login_email: null, guardian_recorded_name: 'Test Guardian Two' }),
      person('acct-g3', 'parent', { login_email: 'info@example.test', guardian_recorded_name: null }),
    ]);
    expect(listed()).toEqual(['Test Guardian One', 'Test Guardian Two', 'Parent, name not recorded']);
    const table = within(screen.getByRole('table'));
    for (const label of listed()) expect(table.getByText(label as string)).toBeTruthy();
    fireEvent.click(table.getByRole('button', { name: 'Sign Test Guardian One out on every device' }));
    expect(table.getByText(/^Signs Test Guardian One out on every device now/)).toBeTruthy();
    expectNeither(container, 'acct-g', '@example.test');
  });

  test('two guardians recorded under one name are numbered and dated, never told apart by address or id', async () => {
    const { container } = await renderPeople([
      person('acct-g1', 'parent', { login_email: null, guardian_recorded_name: 'Test Guardian', created_at: '2026-01-15T17:00:00.000Z' }),
      person('acct-g2', 'parent', { login_email: null, guardian_recorded_name: 'Test Guardian', created_at: '2026-03-02T17:00:00.000Z' }),
    ]);
    expect(listed()).toEqual(['Test Guardian (1 of 2, added Jan 15, 2026)', 'Test Guardian (2 of 2, added Mar 2, 2026)']);
    expectNeither(container, 'acct-g', '@example.test');
  });

  test('the recorded name comes before the one the login gives, or a roster name, and on a guardian row only', async () => {
    await renderPeople([
      person('acct-g1', 'parent', { login_email: 'dana.fixture@example.test', guardian_recorded_name: 'Test Recorded Name' }),
      person('acct-g2', 'parent', { athlete_id: 'ath-1', guardian_recorded_name: 'Test Second Name' }),
      person('acct-g3', 'parent', { login_email: 'robin.fixture@example.test', guardian_recorded_name: null }),
      person('acct-c1', 'coach', { login_email: 'coach@example.test', guardian_recorded_name: 'Test Coach Record' }),
    ]);
    expect(listed()).toEqual(['Test Recorded Name', 'Test Second Name', 'Robin Fixture']);
    expect(within(screen.getByRole('table')).getByText('Coach, name not recorded')).toBeTruthy();
    expect(screen.queryByText(/Dana Fixture|Test Coach Record/)).toBeNull();
  });

  test('a guardian row that carries an athlete_id is never named by that athlete', async () => {
    await renderPeople([
      person('acct-g1', 'parent', { athlete_id: 'ath-1', login_email: 'dana.fixture@example.test', guardian_recorded_name: null }),
      person('acct-g2', 'parent', { athlete_id: 'ath-2', login_email: null, guardian_recorded_name: null }),
    ]);
    expect(listed()).toEqual(['Dana Fixture', 'Parent, name not recorded']);
    const table = within(screen.getByRole('table'));
    expect(table.getByRole('button', { name: 'Sign Dana Fixture out on every device' })).toBeTruthy();
    expect(table.queryByText(/Alex Johnson|Sam Rivera/)).toBeNull();
    expect(table.queryByRole('button', { name: /Alex Johnson|Sam Rivera/ })).toBeNull();
  });

  test.each(['guardian', 'parent', 'GuArDiAn', 'PARENT', 'parent.guardian2'])(
    'a guardian whose login is only a role word (%s@) has no name from it',
    async (local) => {
      await renderPeople([person('acct-g1', 'parent', { login_email: `${local}@example.test`, guardian_recorded_name: null })]);
      expect(listed()).toEqual(['Parent, name not recorded']);
    },
  );

  test('the guardian role words are refused on a guardian row only, and inside a longer name they stay', async () => {
    await renderPeople([
      person('acct-g1', 'parent', { login_email: 'dana.guardian@example.test', guardian_recorded_name: null }),
      person('acct-c1', 'coach', { login_email: 'guardian@example.test' }),
    ]);
    expect(listed()).toEqual(['Dana Guardian']);
    expect(within(screen.getByRole('table')).getByText('Guardian')).toBeTruthy();
  });

  test('a staff name left from an earlier role does not name a guardian; the recorded name does', async () => {
    await renderPeople([
      person('acct-g1', 'parent', { login_email: null, staff_display_name: 'Test Old Staff Name', guardian_recorded_name: 'Test Guardian One' }),
    ]);
    expect(listed()).toEqual(['Test Guardian One']);
  });

  test('a staff row and its controls give the typed name, or the role', async () => {
    const { container } = await renderPeople([
      person('acct-c1', 'coach', { staff_display_name: 'Jordan Fixture' }),
      person('acct-c2', 'coach', { login_email: 'coach@example.test' }),
    ]);
    expect(screen.getByRole('button', { name: 'Deactivate Jordan Fixture' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deactivate Coach, name not recorded' })).toBeTruthy();
    expectNeither(container, 'acct-c1', 'acct-c2', '@example.test');
  });

  test.each([
    ['not on the roster', { roster: ROSTER }, 'Athlete, name not recorded'],
    ['on a roster that could not be read', { rosterOk: false }, 'Athlete, name could not be read'],
  ])('an athlete %s is not named by the login id', async (_case, options, label) => {
    const { container } = await renderPeople(
      [person('southpaw-9', 'athlete', { login_email: null, auth_provider: 'ppbf_local', athlete_id: 'ath-9', has_pin: true })],
      options,
    );
    expect(within(screen.getByRole('table')).getByText(label)).toBeTruthy();
    expectNeither(container, 'southpaw-9');
  });
});

/* Lane U1, SC2-5 (dry-run line 23): the Add Athlete coach picker showed a bare
   login email. It names each coach as the gym typed it, or as their login
   reads when no name is typed; two coaches who read the same are numbered,
   never told apart by sign-in address or account id (OD-2026-10-06-025). */
describe('the Add Athlete coach picker names coaches', () => {
  const coach = (account_id: string, login_email: string, staff_display_name: string | null) => ({
    account_id, login_email, staff_display_name, auth_provider: 'microsoft', role: 'coach',
    athlete_id: null, active_flag: true, has_pin: false, membership_active: true,
  });

  test('by the typed name, never the bare login; a shared name is numbered', async () => {
    global.fetch = fetchMock({
      roster: ROSTER,
      members: [
        coach('c-1', 'jrivera@example.com', 'Jordan Rivera'),
        coach('c-2', 'sam.ruiz@example.com', null),
        coach('c-3', 'alex.one@example.com', 'Alex Kim'),
        coach('c-4', 'alex.two@example.com', 'Alex Kim'),
      ],
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Athlete' }));

    const picker = await screen.findByLabelText(/^Coach$/);
    const labels = Array.from((picker as HTMLSelectElement).options).map((option) => option.textContent);
    expect(labels).toContain('Jordan Rivera');
    expect(labels).toContain('Sam Ruiz');
    expect(labels).toContain('Alex Kim (1 of 2)');
    expect(labels).toContain('Alex Kim (2 of 2)');
    expect(labels.join(' ')).not.toMatch(/@/);
  });

  test('two who read the same are told apart by the date each account was added, never by address or id', async () => {
    global.fetch = fetchMock({
      roster: ROSTER,
      members: [
        { ...coach('acct-1', 'alex.one@example.com', 'Alex Kim'), created_at: '2026-01-15T17:00:00.000Z' },
        { ...coach('acct-2', 'alex.two@example.com', 'Alex Kim'), created_at: '2026-03-02T17:00:00.000Z' },
      ],
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Athlete' }));

    const picker = await screen.findByLabelText(/^Coach$/);
    const labels = Array.from((picker as HTMLSelectElement).options).map((option) => option.textContent);
    expect(labels).toEqual(['Choose a coach...', 'Alex Kim (1 of 2, added Jan 15, 2026)', 'Alex Kim (2 of 2, added Mar 2, 2026)']);
    expect(labels.join(' ')).not.toMatch(/@|acct-|alex\.|example/);
  });

  test('a stored address or account id is not shown, and a typed look-alike of a label stays distinct', async () => {
    global.fetch = fetchMock({
      roster: ROSTER,
      members: [
        { ...coach('acct-1', 'pat.lee@example.com', 'someone@example.com'), created_at: '2026-01-15T17:00:00.000Z' },
        { ...coach('acct-2', 'sam.ruiz@example.com', 'acct-2'), created_at: '2026-01-15T17:00:00.000Z' },
        { ...coach('acct-3', 'sam.ruiz+b@example.com', null), created_at: '2026-03-02T17:00:00.000Z' },
        coach('acct-4', 'other@example.com', 'Sam Ruiz (1 of 2, added Jan 15, 2026)'),
      ],
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Athlete' }));

    const picker = await screen.findByLabelText(/^Coach$/);
    const labels = Array.from((picker as HTMLSelectElement).options).map((option) => option.textContent);
    expect(labels[1]).toBe('Pat Lee');
    expect(new Set(labels).size).toBe(5);
    expect(labels.join(' ')).not.toMatch(/@|acct-/);
  });

  test('a coach typed as the placeholder words does not read the same as the placeholder', async () => {
    global.fetch = fetchMock({ roster: ROSTER, members: [coach('acct-1', 'pat.lee@example.com', 'Choose a coach...')] }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Athlete' }));

    const picker = await screen.findByLabelText(/^Coach$/);
    const labels = Array.from((picker as HTMLSelectElement).options).map((option) => option.textContent);
    expect(labels).toEqual(['Choose a coach...', 'Choose a coach... (2 of 2)']);
  });

  test('a "+tag" login reads as a name, numbered if shared, never the tag or the account id (U-06)', async () => {
    global.fetch = fetchMock({
      roster: ROSTER,
      members: [
        coach('acct-1', 'pat.lee@example.com', null),
        coach('acct-2', 'pat.lee+test@example.com', null),
        coach('acct-3', 'admin+coachtest@example.com', null),
      ],
    }) as never;
    render(<PeopleConsolePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Athlete' }));

    const picker = await screen.findByLabelText(/^Coach$/);
    const labels = Array.from((picker as HTMLSelectElement).options).map((option) => option.textContent);
    expect(labels).toEqual(['Choose a coach...', 'Pat Lee (1 of 2)', 'Pat Lee (2 of 2)', 'Gym office']);
  });
});

describe('D24: a guardian link that ended at 18', () => {
  test('keeps the row and says the link ended; a live link still says Sees', async () => {
    global.fetch = fetchMock({
      members: [guardianMember()],
      guardianLinks: [
        { account_id: 'dana@example.com', parent_id: 'par-1', athlete_id: 'ath-1', athlete_full_name: 'Alex Johnson', relationship_to_athlete: 'mother', link_ended: true },
        { account_id: 'dana@example.com', parent_id: 'par-1', athlete_id: 'ath-2', athlete_full_name: 'Sam Rivera', relationship_to_athlete: 'mother', link_ended: false },
      ],
      roster: ROSTER,
    }) as never;

    render(<PeopleConsolePage />);

    const ended = (await screen.findByText('Alex Johnson')).parentElement as HTMLElement;
    expect(ended.textContent).toMatch(/^Link ended at 18:\s*Alex Johnson\s*\(mother\)/);
    const live = screen.getByText('Sam Rivera').parentElement as HTMLElement;
    expect(live.textContent).toMatch(/^Sees\s*Sam Rivera/);
  });

  // ADMINRECS-1, 32B-F3: no Remove on an ended link (the server refuses it for
  // a guardian whose only child it is); a live link keeps its Remove.
  test('an ended link offers no Remove; a live link still does', async () => {
    global.fetch = fetchMock({
      members: [guardianMember()],
      guardianLinks: [
        { account_id: 'dana@example.com', parent_id: 'par-1', athlete_id: 'ath-1', athlete_full_name: 'Alex Johnson', relationship_to_athlete: 'mother', link_ended: true },
        { account_id: 'dana@example.com', parent_id: 'par-1', athlete_id: 'ath-2', athlete_full_name: 'Sam Rivera', relationship_to_athlete: 'mother', link_ended: false },
      ],
      roster: ROSTER,
    }) as never;

    render(<PeopleConsolePage />);

    const ended = (await screen.findByText('Alex Johnson')).closest('li') as HTMLElement;
    expect(within(ended).queryByRole('button', { name: 'Remove' })).toBeNull();
    const live = screen.getByText('Sam Rivera').closest('li') as HTMLElement;
    expect(within(live).getByRole('button', { name: 'Remove' })).toBeTruthy();
  });
});
