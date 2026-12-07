/**
 * @jest-environment jsdom
 */

// The safety-flags board (register module 170): the first consumer of the
// open-flag queue. What these pin: worst-first ordering with severity
// counts; a resolution never leaves without a note; the client never offers
// 'bypassed' on an external-rule flag (mirroring the server's refusal); a
// failed read admits flags may exist; an empty healthy read says a flag
// would appear here.

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { usePilotSession } from '@/components/usePilotSession';
import { clearRoleSession, createPersistentRoleSession, mapPilotRoleToClubRole } from '@/components/roleSession';
import SafetyFlagsBoardPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: jest.fn(),
}));

const mockUsePilotSession = usePilotSession as jest.Mock;

function sessionAs(role: string | null) {
  // The back link reads the cached role session, as the header does.
  const clubRole = mapPilotRoleToClubRole(role);
  if (clubRole) createPersistentRoleSession(clubRole); else clearRoleSession();
  mockUsePilotSession.mockReturnValue({
    role,
    organizationId: 'org-punxsy',
    authProvider: 'ppbf_local',
    accountId: role ? `${role}-1` : null,
    mustChangePin: false,
    loading: false,
  });
}

beforeEach(() => {
  sessionAs('organization_admin');
});

function flag(overrides: Record<string, unknown> = {}) {
  return {
    flag_id: 'flag-1',
    athlete_id: 'ath-1',
    flag_class: 'system_guidance',
    flag_code: 'overtraining_pattern',
    severity: 'attention',
    triggered_by: 'human_entry',
    trigger_detail: 'Three RED readiness days in a row.',
    evidence_basis: '',
    created_at: '2026-08-15T12:00:00.000Z',
    ...overrides,
  };
}

function mockFetch(options: {
  flags?: unknown[];
  ok?: boolean;
  capture?: { patches: unknown[] };
}) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      options.capture?.patches.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ flag: {} }) } as Response;
    }
    return {
      ok: options.ok ?? true,
      status: options.ok === false ? 500 : 200,
      json: async () => ({ flags: options.flags ?? [] }),
    } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('open flags render worst first with severity counts', async () => {
  global.fetch = mockFetch({
    flags: [
      flag({ flag_id: 'f-adv', severity: 'advisory', flag_code: 'minor_note' }),
      flag({ flag_id: 'f-block', severity: 'blocking_display', flag_code: 'no_contact_hold' }),
    ],
  });

  await act(async () => {
    render(<SafetyFlagsBoardPage />);
  });

  const codes = screen.getAllByText(/no_contact_hold|minor_note/).map((el) => el.textContent);
  expect(codes[0]).toBe('no_contact_hold');
  // Dated as a person writes it, in the gym's day.
  expect(screen.getAllByText(/raised Aug 15, 2026/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/raised 2026-08-15/)).toBeNull();
  // 'blocking' appears both as the count tile's label and the card badge.
  expect(screen.getAllByText('blocking').length).toBeGreaterThan(0);
});

/* Overwatch Q5, applying OW25-48 A (lane U1, SC2-3): a blocking flag keeps the
   medical-stop mark only for a clinician's stop. */
test('a blocking clinician stop keeps the mark; any other blocking flag is restricted', async () => {
  global.fetch = mockFetch({
    flags: [
      flag({ flag_id: 'f-rtp', severity: 'blocking_display', flag_code: 'rtp_not_cleared' }),
      flag({ flag_id: 'f-hold', severity: 'blocking_display', flag_code: 'no_contact_hold' }),
    ],
  });

  await act(async () => {
    render(<SafetyFlagsBoardPage />);
  });

  const cardOf = (code: string) => screen.getByText(code).closest('li') as HTMLElement;
  const stop = cardOf('rtp_not_cleared').querySelector('.badge') as HTMLElement;
  expect(stop.className).toContain('badge--locked');
  expect(stop.textContent).toContain('✕');
  const other = cardOf('no_contact_hold').querySelector('.badge') as HTMLElement;
  expect(other.className).toContain('badge--restricted');
  expect(other.className).not.toContain('badge--locked');
  expect(other.textContent).toContain('▲');
  expect(other.textContent).toContain('blocking');
});

test('a resolution never leaves without a note', async () => {
  const capture = { patches: [] as unknown[] };
  global.fetch = mockFetch({ flags: [flag()], capture });

  await act(async () => {
    render(<SafetyFlagsBoardPage />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resolve…' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resolve flag' }));
  });

  expect(capture.patches).toHaveLength(0);
  expect(screen.getByText(/A note is required on every resolution/)).toBeTruthy();

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Note (required)'), { target: { value: 'Spoke with the athlete; plan adjusted.' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resolve flag' }));
  });

  expect(capture.patches).toEqual([{
    flag_id: 'flag-1',
    status: 'acknowledged',
    resolution: 'acted_on',
    coach_note: 'Spoke with the athlete; plan adjusted.',
  }]);
});

test("the client never offers 'bypassed' on an external-rule flag", async () => {
  global.fetch = mockFetch({ flags: [flag({ flag_class: 'external_rule' })] });

  await act(async () => {
    render(<SafetyFlagsBoardPage />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resolve…' }));
  });

  const options = Array.from((screen.getByLabelText('Outcome') as HTMLSelectElement).options).map((o) => o.value);
  expect(options).toEqual(['acknowledged', 'upheld', 'withdrawn']);
});

test('a failed read admits flags may exist, never rendering as clear', async () => {
  global.fetch = mockFetch({ ok: false });

  await act(async () => {
    render(<SafetyFlagsBoardPage />);
  });

  expect(screen.getByText(/Flags may exist that are not shown here/)).toBeTruthy();
  expect(screen.queryByText('No open safety flags')).toBeNull();
});

test('an empty healthy read says a flag would appear here', async () => {
  global.fetch = mockFetch({ flags: [] });

  await act(async () => {
    render(<SafetyFlagsBoardPage />);
  });

  expect(screen.getByText('No open safety flags')).toBeTruthy();
  expect(screen.getByText(/A raised flag would appear here/)).toBeTruthy();
});


test('a failed read is not stamped as a medical emergency', async () => {
  global.fetch = mockFetch({ ok: false });

  await act(async () => {
    render(<SafetyFlagsBoardPage />);
  });

  // Room DNA: --locked red is what this room says when a clinician or a
  // safeguarding decision has stopped something. A read that failed is a
  // network fact. Law 3 keeps the glyph and the uppercase label doing the
  // work colour must never do alone.
  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('alert--warning');
  expect(alert.className).not.toContain('alert--critical');
  expect(within(alert).getByText('Attention')).toBeTruthy();
});


describe('lane N4-02: the copy matches what the queue does', () => {
  test('the header says the queue is what you can see, and the note is a record, not training', async () => {
    global.fetch = mockFetch({ flags: [] });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    expect(screen.getByText(/Every open flag you can see, worst first\./)).toBeTruthy();
    expect(screen.getByText(/that note records whether the flag was real/)).toBeTruthy();
    expect(screen.queryByText(/in the organization/)).toBeNull();
    expect(screen.queryByText(/how the system learns/)).toBeNull();
  });

  test.each([
    // Lane U2: one role-aware back link, to the reader's own home.
    ['organization_admin', 'Back to Gym Office', '/admin/people'],
    ['admin', 'Back to Gym Office', '/admin/people'],
    ['coach', 'Back to Coach Workspace', '/coach/environment/intake-router'],
  ])('a %s is sent back to a page that admits them', async (role, label, href) => {
    sessionAs(role);
    global.fetch = mockFetch({ flags: [] });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(href);
  });

  test('a coach is never pointed at /admin, which refuses coaches', async () => {
    sessionAs('coach');
    global.fetch = mockFetch({ flags: [] });
    let container: HTMLElement | undefined;
    await act(async () => {
      ({ container } = render(<SafetyFlagsBoardPage />));
    });
    const hrefs = [...(container as HTMLElement).querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).not.toContain('/admin');
  });
});

// Lane AS-10, AS10-5 (app scrub OFF-11): Safety Flags leads back to Safety
// Review, which admits an admin only.
describe('Safety Review link (lane AS-10)', () => {
  test('an admin is offered Safety Review', async () => {
    global.fetch = mockFetch({ flags: [] });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    expect(screen.getByRole('link', { name: 'Safety Review' }).getAttribute('href')).toBe('/admin/safety-review');
  });

  test('a coach is not', async () => {
    sessionAs('coach');
    global.fetch = mockFetch({ flags: [] });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    expect(screen.queryByRole('link', { name: 'Safety Review' })).toBeNull();
  });
});

// Lane SAFE-1 (CAP-K-007; Overwatch GO and answer A on #2481): a coach or
// admin raising a flag picks a listed unsafe-behaviour type, and the type
// shows on this queue. The roster is the existing read, fetched only when the
// form opens.
describe('unsafe-behaviour flags (lane SAFE-1)', () => {
  type Call = { url: string; method: string; body?: unknown };

  function raiseFetch(options: {
    flags?: unknown[];
    rosterOk?: boolean;
    postOk?: boolean;
    postGate?: Promise<void>;
    reloadOk?: boolean;
    calls: Call[];
  }) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      options.calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const flagReads = options.calls.filter((c) => c.method === 'GET' && c.url.endsWith('/api/pilot/safety-flags')).length;
      if (method === 'GET' && url.endsWith('/api/pilot/safety-flags') && flagReads > 1 && options.reloadOk === false) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      if (url.endsWith('/api/pilot/athletes/list')) {
        return {
          ok: options.rosterOk ?? true,
          status: options.rosterOk === false ? 500 : 200,
          json: async () => ({ items: [{ athlete_id: 'ath-7', full_name: 'Test Athlete' }] }),
        } as Response;
      }
      if (method === 'POST') {
        if (options.postGate) await options.postGate;
        return {
          ok: options.postOk ?? true,
          status: options.postOk === false ? 403 : 201,
          json: async () => (options.postOk === false ? { error: 'Forbidden: not this gym' } : { flag: {} }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ flags: options.flags ?? [] }) } as Response;
    }) as unknown as typeof fetch;
  }

  async function openForm() {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Raise an unsafe-behaviour flag…' }));
    });
  }

  test('a listed type shows its label on the queue; any other code shows as before', async () => {
    global.fetch = mockFetch({
      flags: [
        flag({ flag_id: 'f-ub', flag_code: 'unsafe_behavior.uncontrolled_punching' }),
        flag({ flag_id: 'f-free', flag_code: 'overtraining_pattern' }),
      ],
    });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    expect(screen.getByText('Unsafe behaviour: Punches not controlled / emotion took over')).toBeTruthy();
    expect(screen.queryByText('unsafe_behavior.uncontrolled_punching')).toBeNull();
    expect(screen.getByText('overtraining_pattern')).toBeTruthy();
  });

  test('the roster is not read until the form is opened', async () => {
    const calls: Call[] = [];
    global.fetch = raiseFetch({ calls });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    expect(calls.map((c) => c.url).filter((u) => u.includes('/athletes/list'))).toHaveLength(0);
    await openForm();
    expect(calls.map((c) => c.url).filter((u) => u.includes('/athletes/list'))).toHaveLength(1);
  });

  async function fillForm(code = 'unsafe_behavior.contact_above_level') {
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-7' } });
      fireEvent.change(screen.getByLabelText('What was unsafe'), { target: { value: code } });
    });
  }

  test('a blocking unsafe-behaviour flag is restricted, never the medical-stop mark', async () => {
    global.fetch = mockFetch({
      flags: [flag({ flag_id: 'f-ub', severity: 'blocking_display', flag_code: 'unsafe_behavior.contact_above_level' })],
    });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const badge = screen.getByText('Unsafe behaviour: Contact above the level set').closest('li')!.querySelector('.badge') as HTMLElement;
    expect(badge.className).toContain('badge--restricted');
    expect(badge.className).not.toContain('badge--locked');
    expect(badge.textContent).toContain('▲');
  });

  test('the form posts the typed flag to the existing route', async () => {
    const calls: Call[] = [];
    global.fetch = raiseFetch({ calls });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    await openForm();

    const types = Array.from((screen.getByLabelText('What was unsafe') as HTMLSelectElement).options).map((o) => o.value);
    expect(types).toEqual([
      '',
      'unsafe_behavior.contact_above_level',
      'unsafe_behavior.uncontrolled_punching',
      'unsafe_behavior.partner_role_broken',
      'unsafe_behavior.ignored_coach_command',
    ]);

    const severities = Array.from((screen.getByLabelText('Severity') as HTMLSelectElement).options).map((o) => o.value);
    expect(severities).toEqual(['advisory', 'attention', 'blocking_display']);

    const raise = screen.getByRole('button', { name: 'Raise flag' }) as HTMLButtonElement;
    expect(raise.disabled).toBe(true);

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-7' } });
      fireEvent.change(screen.getByLabelText('What was unsafe'), { target: { value: 'unsafe_behavior.contact_above_level' } });
      fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'attention' } });
      fireEvent.change(screen.getByLabelText('What happened (optional)'), { target: { value: ' Hit hard in a light round. ' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Raise flag' }));
    });

    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toMatch(/\/api\/pilot\/safety-flags$/);
    // No triggered_by: the route always records human_entry itself.
    expect(posts[0].body).toEqual({
      athlete_id: 'ath-7',
      flag_class: 'system_guidance',
      flag_code: 'unsafe_behavior.contact_above_level',
      severity: 'attention',
      trigger_detail: 'Hit hard in a light round.',
    });
    // The form closes and the queue is read again.
    expect(screen.queryByLabelText('What was unsafe')).toBeNull();
    expect(calls.filter((c) => c.method === 'GET' && c.url.endsWith('/api/pilot/safety-flags'))).toHaveLength(2);
  });

  test('while saving, neither Raise nor Cancel can be pressed', async () => {
    const calls: Call[] = [];
    let release: () => void = () => {};
    const postGate = new Promise<void>((resolve) => { release = resolve; });
    global.fetch = raiseFetch({ calls, postGate });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    await openForm();
    await fillForm();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Raise flag' }));
    });
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Saving…' }));
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    await act(async () => {
      release();
      await postGate;
    });
  });

  test('a raised flag whose queue reload fails says it was raised', async () => {
    const calls: Call[] = [];
    global.fetch = raiseFetch({ calls, reloadOk: false });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    await openForm();
    await fillForm();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Raise flag' }));
    });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('The flag was raised, but the open-flag list could not be loaded again.');
    expect(alert.textContent).toContain('Flags may exist that are not shown here.');
  });

  test("the server's refusal stays on screen and the form stays open", async () => {
    const calls: Call[] = [];
    global.fetch = raiseFetch({ calls, postOk: false });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    await openForm();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-7' } });
      fireEvent.change(screen.getByLabelText('What was unsafe'), { target: { value: 'unsafe_behavior.partner_role_broken' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Raise flag' }));
    });
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Forbidden: not this gym')).toBeTruthy();
    expect(alert.className).toContain('alert--warning');
    expect(screen.getByLabelText('What was unsafe')).toBeTruthy();
  });

  test('a failed roster read says no flag was raised and offers no athlete', async () => {
    const calls: Call[] = [];
    global.fetch = raiseFetch({ calls, rosterOk: false });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    await openForm();
    expect(screen.getByText('Could not get the athlete list, so a flag cannot be raised here right now.')).toBeTruthy();
    expect(screen.getByText('Athlete list unavailable')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Raise flag' }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });
});
