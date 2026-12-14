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
    /** How the POST is answered when not ok: dropped, or a status. */
    postFails?: 'drop' | number;
    /** The open list once a POST has been sent. */
    flagsAfterPost?: unknown[];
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
        if (options.postFails === 'drop') throw new TypeError('Failed to fetch');
        if (typeof options.postFails === 'number') {
          return { ok: false, status: options.postFails, json: async () => ({ error: 'Internal server error' }) } as Response;
        }
        return {
          ok: options.postOk ?? true,
          status: options.postOk === false ? 403 : 201,
          json: async () => (options.postOk === false ? { error: 'Forbidden: not this gym' } : { flag: {} }),
        } as Response;
      }
      const posted = options.calls.some((c) => c.method === 'POST');
      const shown = posted && options.flagsAfterPost ? options.flagsAfterPost : options.flags ?? [];
      return { ok: true, status: 200, json: async () => ({ flags: shown }) } as Response;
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
    // aria-disabled, not disabled: the pressed button keeps focus.
    expect(screen.getByRole('button', { name: 'Saving…' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Saving…' }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(screen.getByLabelText('What was unsafe')).toBeTruthy();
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
    expect(within(alert).getByText('Forbidden: not this gym. No flag was raised.')).toBeTruthy();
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

describe('SAFEQUEUE-1 b: raising a flag when the answer is not known', () => {
  type Call = { url: string; method: string; body?: unknown };
  const before = flag({ flag_id: 'f-other', athlete_id: 'ath-7', flag_code: 'unsafe_behavior.partner_role_broken' });
  const raised = flag({ flag_id: 'f-new', athlete_id: 'ath-7', flag_code: 'unsafe_behavior.contact_above_level' });

  function fetchFor(options: { postFails: 'drop' | number; flagsAfterPost?: unknown[]; reloadFails?: boolean; calls: Call[] }) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      options.calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/api/pilot/athletes/list')) {
        return { ok: true, status: 200, json: async () => ({ items: [{ athlete_id: 'ath-7', full_name: 'Test Athlete' }] }) } as Response;
      }
      if (method === 'POST') {
        if (options.postFails === 'drop') throw new TypeError('Failed to fetch');
        return {
          ok: false,
          status: options.postFails,
          json: async () => ({ error: options.postFails === 400 ? 'Unsupported flag_code' : 'Internal server error' }),
        } as Response;
      }
      const posted = options.calls.some((c) => c.method === 'POST');
      if (posted && options.reloadFails) return { ok: false, status: 503, json: async () => ({}) } as Response;
      return { ok: true, status: 200, json: async () => ({ flags: posted && options.flagsAfterPost ? options.flagsAfterPost : [before] }) } as Response;
    }) as unknown as typeof fetch;
  }

  async function raise(detail = 'Hit hard in a light round.') {
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Raise an unsafe-behaviour flag…' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-7' } });
      fireEvent.change(screen.getByLabelText('What was unsafe'), { target: { value: 'unsafe_behavior.contact_above_level' } });
      fireEvent.change(screen.getByLabelText('What happened (optional)'), { target: { value: detail } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Raise flag' }));
    });
  }

  test('a dropped answer is not known: the list is read again and what was typed stays', async () => {
    const calls: Call[] = [];
    global.fetch = fetchFor({ postFails: 'drop', calls });
    await raise();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('It is not known whether this flag was raised.');
    expect(alert.textContent).toContain('shows no new flag of this kind for this athlete');
    expect(alert.textContent).not.toContain('No flag was raised');
    expect(calls.filter((c) => c.method === 'GET' && c.url.endsWith('/api/pilot/safety-flags'))).toHaveLength(2);
    expect((screen.getByLabelText('What happened (optional)') as HTMLTextAreaElement).value).toBe('Hit hard in a light round.');
    expect((screen.getByLabelText('What was unsafe') as HTMLSelectElement).value).toBe('unsafe_behavior.contact_above_level');
  });

  test('a 5xx is not known either, and a flag of the same kind for the same athlete that is new is named', async () => {
    const calls: Call[] = [];
    global.fetch = fetchFor({ postFails: 500, flagsAfterPost: [before, raised], calls });
    await raise();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('It is not known whether this flag was raised.');
    expect(alert.textContent).toContain('now shows a flag of this kind for this athlete that was not on this page when you pressed');
    expect(alert.textContent).not.toContain('No flag was raised');
  });

  test('a flag of the same kind that was already there before the press is not called new', async () => {
    const calls: Call[] = [];
    const already = flag({ flag_id: 'f-already', athlete_id: 'ath-7', flag_code: 'unsafe_behavior.contact_above_level' });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.endsWith('/api/pilot/athletes/list')) {
        return { ok: true, status: 200, json: async () => ({ items: [{ athlete_id: 'ath-7', full_name: 'Test Athlete' }] }) } as Response;
      }
      if (init?.method === 'POST') throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, json: async () => ({ flags: [already] }) } as Response;
    }) as unknown as typeof fetch;
    await raise();
    expect(screen.getByRole('alert').textContent).toContain('shows no new flag of this kind for this athlete');
  });

  test('when the list cannot be read again, it says so and still does not say nothing was raised', async () => {
    const calls: Call[] = [];
    global.fetch = fetchFor({ postFails: 'drop', reloadFails: true, calls });
    await raise();
    const text = screen.getAllByRole('alert').map((node) => node.textContent).join(' ');
    expect(text).toContain('It is not known whether this flag was raised. The open list could not be read again.');
    expect(text).not.toContain('No flag was raised');
  });

  test('only a 4xx says no flag was raised', async () => {
    const calls: Call[] = [];
    global.fetch = fetchFor({ postFails: 400, calls });
    await raise();
    expect(screen.getByRole('alert').textContent).toContain('Unsupported flag_code. No flag was raised.');
    // A refusal is an answer: the list is not read again for it.
    expect(calls.filter((c) => c.method === 'GET' && c.url.endsWith('/api/pilot/safety-flags'))).toHaveLength(1);
  });

  test('what was typed cannot change while it is sent, so no words are lost when it lands', async () => {
    const calls: Call[] = [];
    let release: () => void = () => {};
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.endsWith('/api/pilot/athletes/list')) {
        return { ok: true, status: 200, json: async () => ({ items: [{ athlete_id: 'ath-7', full_name: 'Test Athlete' }] }) } as Response;
      }
      if (init?.method === 'POST') {
        await new Promise<void>((resolve) => { release = resolve; });
        return { ok: true, status: 201, json: async () => ({ flag: {} }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ flags: [] }) } as Response;
    }) as unknown as typeof fetch;
    await raise('Pushed off the beam.');
    const detail = screen.getByLabelText('What happened (optional)') as HTMLTextAreaElement;
    expect(detail.readOnly).toBe(true);
    await act(async () => {
      fireEvent.change(detail, { target: { value: 'Pushed off the beam. Landed on a wrist.' } });
      fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'blocking_display' } });
    });
    expect(detail.value).toBe('Pushed off the beam.');
    expect((screen.getByLabelText('Severity') as HTMLSelectElement).value).toBe('advisory');
    await act(async () => {
      release();
    });
  });

  test('when the list was never read before the press, no flag is called new', async () => {
    const calls: Call[] = [];
    const already = flag({ flag_id: 'f-already', athlete_id: 'ath-7', flag_code: 'unsafe_behavior.contact_above_level' });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.endsWith('/api/pilot/athletes/list')) {
        return { ok: true, status: 200, json: async () => ({ items: [{ athlete_id: 'ath-7', full_name: 'Test Athlete' }] }) } as Response;
      }
      if (init?.method === 'POST') throw new TypeError('Failed to fetch');
      // The first read of the list fails; the one after the press works.
      const reads = calls.filter((c) => c.method === 'GET' && c.url.endsWith('/api/pilot/safety-flags')).length;
      if (reads === 1) return { ok: false, status: 503, json: async () => ({}) } as Response;
      return { ok: true, status: 200, json: async () => ({ flags: [already] }) } as Response;
    }) as unknown as typeof fetch;
    await raise();
    const text = screen.getAllByRole('alert').map((node) => node.textContent).join(' ');
    expect(text).toContain('It is not known whether this flag was raised. The open list now shows a flag of this kind for this athlete; it may be this one.');
    expect(text).not.toContain('was not on this page when you pressed');
  });

  test('two presses in the same moment send one flag', async () => {
    const calls: Call[] = [];
    global.fetch = fetchFor({ postFails: 'drop', calls });
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Raise an unsafe-behaviour flag…' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-7' } });
      fireEvent.change(screen.getByLabelText('What was unsafe'), { target: { value: 'unsafe_behavior.contact_above_level' } });
    });
    await act(async () => {
      const button = screen.getByRole('button', { name: 'Raise flag' });
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});

describe('SAFEQUEUE-1: who a flag is about, and one draft per flag', () => {
  type Reply = { ok: boolean; status: number; body?: unknown } | 'drop';
  function scripted(gets: Reply[], patches: Reply[], sent: unknown[] = []) {
    return jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const queue = init?.method === 'PATCH' ? patches : gets;
      if (init?.method === 'PATCH') sent.push(JSON.parse(String(init.body)));
      const reply = queue.length > 1 ? queue.shift()! : queue[0];
      if (reply === 'drop') throw new TypeError('Failed to fetch');
      return { ok: reply.ok, status: reply.status, json: async () => reply.body } as Response;
    }) as unknown as typeof fetch;
  }
  const list = (...rows: unknown[]): Reply => ({ ok: true, status: 200, body: { flags: rows } });
  const flagA = flag({ flag_id: 'flag-a', flag_code: 'code_a', subject_label: 'About Rosa Delgado' });
  const flagB = flag({ flag_id: 'flag-b', flag_code: 'code_b', subject_label: 'About Marcus Webb' });

  async function openAndType(code: string, note: string) {
    const card = screen.getByText(code).closest('li') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Resolve…' }));
    });
    const fresh = screen.getByText(code).closest('li') as HTMLElement;
    await act(async () => {
      fireEvent.change(within(fresh).getByLabelText('Note (required)'), { target: { value: note } });
    });
    return fresh;
  }

  test('the card names the subject in words and never prints an id', async () => {
    global.fetch = scripted([list(flagA, flag({ flag_id: 'flag-p', athlete_id: null, flag_code: 'code_p', subject_label: 'About a parent with no name on record' }))], []);
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    expect(screen.getByText('About Rosa Delgado')).toBeTruthy();
    expect(screen.getByText('About a parent with no name on record')).toBeTruthy();
    expect(screen.queryByText(/Athlete ID/)).toBeNull();
    expect(screen.queryByText(/ath-1/)).toBeNull();
  });

  test("A's refused save leaves B's draft alone and shows the refusal on A", async () => {
    global.fetch = scripted([list(flagA, flagB)], [{ ok: false, status: 400, body: { error: 'Refused for A' } }]);
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const cardA = await openAndType('code_a', 'Note for A, long enough.');
    await openAndType('code_b', 'Note for B, long enough.');
    await act(async () => {
      fireEvent.click(within(cardA).getByRole('button', { name: 'Resolve flag' }));
    });
    const a = screen.getByText('code_a').closest('li') as HTMLElement;
    const b = screen.getByText('code_b').closest('li') as HTMLElement;
    expect(within(a).getByText('Refused for A')).toBeTruthy();
    expect(within(b).queryByText('Refused for A')).toBeNull();
    expect((within(a).getByLabelText('Note (required)') as HTMLTextAreaElement).value).toBe('Note for A, long enough.');
    expect((within(b).getByLabelText('Note (required)') as HTMLTextAreaElement).value).toBe('Note for B, long enough.');
  });

  test("A's save that lands removes only A, even when B's draft is open", async () => {
    global.fetch = scripted([list(flagA, flagB), list(flagB)], [{ ok: true, status: 200, body: { flag: {} } }]);
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const cardA = await openAndType('code_a', 'Note for A, long enough.');
    await openAndType('code_b', 'Note for B, long enough.');
    await act(async () => {
      fireEvent.click(within(cardA).getByRole('button', { name: 'Resolve flag' }));
    });
    expect(screen.queryByText('code_a')).toBeNull();
    const b = screen.getByText('code_b').closest('li') as HTMLElement;
    expect((within(b).getByLabelText('Note (required)') as HTMLTextAreaElement).value).toBe('Note for B, long enough.');
    expect(screen.getByText(/About Rosa Delgado\) was resolved/)).toBeTruthy();
  });

  test('after a resolve that landed, a failed re-read does not put the flag back', async () => {
    global.fetch = scripted([list(flagA), { ok: false, status: 500, body: {} }], [{ ok: true, status: 200, body: { flag: {} } }]);
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const cardA = await openAndType('code_a', 'Note for A, long enough.');
    await act(async () => {
      fireEvent.click(within(cardA).getByRole('button', { name: 'Resolve flag' }));
    });
    expect(screen.queryByText('code_a')).toBeNull();
    expect(screen.getByText(/The flag was resolved, but the open-flag list could not be loaded again/)).toBeTruthy();
  });

  test('a 409 because someone else resolved it keeps the typed note on screen until put away', async () => {
    global.fetch = scripted(
      [list(flagA), list()],
      [{ ok: false, status: 409, body: { error: 'not open', code: 'SAFETY_FLAG_NOT_FOUND_OR_NOT_OPEN' } }],
    );
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const cardA = await openAndType('code_a', 'Words the coach typed.');
    await act(async () => {
      fireEvent.click(within(cardA).getByRole('button', { name: 'Resolve flag' }));
    });
    expect(screen.queryByText('code_a', { selector: 'span' })).toBeNull();
    expect(screen.getByText(/About Rosa Delgado\) is no longer open/)).toBeTruthy();
    expect(screen.getByText(/Your note was not sent/)).toBeTruthy();
    expect(screen.getByText('Words the coach typed.')).toBeTruthy();
    // The pressed button has gone with its card: focus goes to the line that says why, not to the top.
    expect(document.activeElement?.textContent).toBe('A flag you were resolving is no longer open. Your note is kept below.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Put away' }));
    });
    expect(screen.queryByText('Words the coach typed.')).toBeNull();
  });

  test('a lost answer is not known: the list is read again and the note is kept', async () => {
    global.fetch = scripted([list(flagA), list(flagA)], ['drop']);
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const cardA = await openAndType('code_a', 'Note for A, long enough.');
    await act(async () => {
      fireEvent.click(within(cardA).getByRole('button', { name: 'Resolve flag' }));
    });
    const a = screen.getByText('code_a').closest('li') as HTMLElement;
    expect(within(a).getByText(/Not known whether this was saved\. The list read since still shows this flag open/)).toBeTruthy();
    expect((within(a).getByLabelText('Note (required)') as HTMLTextAreaElement).value).toBe('Note for A, long enough.');
  });

  test('the Resolve button is never disabled, so focus stays on it while it saves, and a second press sends nothing', async () => {
    const sent: unknown[] = [];
    global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        sent.push(init.body);
        return new Promise<Response>(() => {});
      }
      return { ok: true, status: 200, json: async () => ({ flags: [flagA] }) } as Response;
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const cardA = await openAndType('code_a', 'Note for A, long enough.');
    const button = within(cardA).getByRole('button', { name: 'Resolve flag' }) as HTMLButtonElement;
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    const saving = within(screen.getByText('code_a').closest('li') as HTMLElement).getByRole('button', { name: 'Saving…' }) as HTMLButtonElement;
    expect(saving.disabled).toBe(false);
    expect(saving.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(saving);
    await act(async () => {
      fireEvent.click(saving);
    });
    expect(sent).toHaveLength(1);
  });

  test('a refusal on a flag that is still listed shows the server words, not "no longer open"', async () => {
    const own = flag({ flag_id: 'flag-own', athlete_id: null, flag_code: 'code_own', subject_label: 'About Jordan Lee' });
    global.fetch = scripted(
      [list(own), list(own)],
      [{ ok: false, status: 404, body: { error: 'That safety flag does not exist.', code: 'SAFETY_FLAG_NOT_FOUND' } }],
    );
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const card = await openAndType('code_own', 'A note long enough.');
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Resolve flag' }));
    });
    const after = screen.getByText('code_own').closest('li') as HTMLElement;
    expect(within(after).getByText('That safety flag does not exist.')).toBeTruthy();
    expect(screen.queryByText(/no longer open/)).toBeNull();
    expect((within(after).getByLabelText('Note (required)') as HTMLTextAreaElement).value).toBe('A note long enough.');
  });

  test('words typed while a resolve is on its way are kept, saying the note as sent was saved', async () => {
    let land: (value: Response) => void = () => {};
    global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') return new Promise<Response>((resolve) => { land = resolve; });
      return { ok: true, status: 200, json: async () => ({ flags: [flagA] }) } as Response;
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    const cardA = await openAndType('code_a', 'Note as sent.');
    await act(async () => {
      fireEvent.click(within(cardA).getByRole('button', { name: 'Resolve flag' }));
    });
    const saving = screen.getByText('code_a').closest('li') as HTMLElement;
    await act(async () => {
      fireEvent.change(within(saving).getByLabelText('Note (required)'), { target: { value: 'Note as sent. And more words.' } });
    });
    await act(async () => {
      land({ ok: true, status: 200, json: async () => ({ flag: {} }) } as Response);
    });
    expect(screen.getByText(/was resolved with the note as you sent it\. These words were not sent:/)).toBeTruthy();
    expect(screen.getByText('Note as sent. And more words.')).toBeTruthy();
  });

  test('a 2xx read without its list is a failed read, not an empty one', async () => {
    global.fetch = scripted([{ ok: true, status: 200, body: {} }], []);
    await act(async () => {
      render(<SafetyFlagsBoardPage />);
    });
    expect(screen.queryByText('No open safety flags')).toBeNull();
    expect(screen.getByText(/Flags may exist that are not shown here/)).toBeTruthy();
  });
});
