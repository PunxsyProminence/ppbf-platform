/**
 * @jest-environment jsdom
 */

// Lane OFF, OFF-3 (OVERWATCH GO Q2 A on #2395): a coach or organization admin
// sets their own labelling PIN on Teach Shadow, over the unchanged
// GET/PUT /api/pilot/teach-shadow/labeller-pin.
//
// The PIN is never shown back, logged or put in a URL: it is typed into a
// password box, sent only in the PUT's JSON body, and the box is emptied the
// moment the save is sent, whatever the answer. The words say only what is
// true now: no line says anything takes the PIN.

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import LabellingPinPanel from './LabellingPinPanel';
import { usePilotSession } from './usePilotSession';

jest.mock('./usePilotSession', () => ({
  ...jest.requireActual('./usePilotSession'),
  usePilotSession: jest.fn(),
}));

const mockSession = usePilotSession as jest.Mock;
const originalFetch = global.fetch;

const PIN_URL = '/api/pilot/teach-shadow/labeller-pin';

type Call = { url: string; init?: RequestInit };

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

function session(role: string | null, loading = false) {
  mockSession.mockReturnValue({ role, loading, authProvider: 'microsoft', accountId: 'acct-1', organizationId: 'org-1' });
}

/** GET answers `status`; PUT answers `save` (default ok). Records every call. */
function mountPanel(
  status: () => Response = () => jsonResponse({ has_pin: false, display_name: null, set_at: null }),
  save: (body: Record<string, unknown>) => Response = () => jsonResponse({ ok: true }),
) {
  const calls: Call[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (!url.endsWith(PIN_URL)) throw new Error(`Unexpected fetch: ${url}`);
    if ((init?.method ?? 'GET') === 'PUT') return save(JSON.parse(String(init?.body ?? '{}')));
    return status();
  }) as unknown as typeof fetch;
  const view = render(<LabellingPinPanel />);
  return { calls, view };
}

function puts(calls: Call[]) {
  return calls.filter((call) => call.init?.method === 'PUT');
}

function fill(name: string, pin: string) {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('PIN'), { target: { value: pin } });
}

beforeEach(() => session('coach'));

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

describe('who sees it', () => {
  test.each(['coach', 'organization_admin', 'admin'])('a %s session sees the panel', async (role) => {
    session(role);
    mountPanel();
    expect(await screen.findByRole('heading', { name: 'Your Labelling PIN' })).toBeInTheDocument();
  });

  test.each(['platform_owner', 'athlete', 'parent', 'staff', null])('a %s session sees nothing and asks nothing', (role) => {
    session(role);
    const { calls, view } = mountPanel();
    expect(view.container).toBeEmptyDOMElement();
    expect(calls).toHaveLength(0);
  });

  test('nothing is drawn or asked while the session is still loading', () => {
    session('coach', true);
    const { calls, view } = mountPanel();
    expect(view.container).toBeEmptyDOMElement();
    expect(calls).toHaveLength(0);
  });
});

describe('what it says', () => {
  test('not set', async () => {
    mountPanel();
    expect(await screen.findByText('Not set.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save My PIN' })).toBeInTheDocument();
  });

  test('set: the name and the day, and never a PIN or hash', async () => {
    mountPanel(() => jsonResponse({ has_pin: true, display_name: 'Coach R', set_at: '2026-11-30T15:00:00.000Z' }));
    expect(await screen.findByText('Set, under the name Coach R, on November 30, 2026.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace My PIN' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Coach R');
    expect(screen.getByLabelText('PIN')).toHaveValue('');
  });

  test('a failed read says so and claims neither', async () => {
    mountPanel(() => jsonResponse({ error: 'nope' }, false, 500));
    expect(await screen.findByText('Could not read whether you have a labelling PIN.')).toBeInTheDocument();
    expect(screen.queryByText('Not set.')).toBeNull();
    expect(screen.queryByText(/^Set, under the name/)).toBeNull();
  });

  test('it says what the PIN is, that nobody sees it and who can clear it; nothing about what takes it', async () => {
    mountPanel();
    await screen.findByText('Not set.');
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/Four digits under a name you choose\. It is not how you sign in\./);
    expect(text).toMatch(/Once saved, nobody can see it, you included\./);
    expect(text).toMatch(/An organization admin of this gym can clear it; you then set a new one here\./);
    expect(text).not.toMatch(/station|tablet|coming soon|hand-?over/i);
  });
});

describe('the PIN box', () => {
  test('is a password box for four digits, marked as a new password so no sign-in password fills it', async () => {
    mountPanel();
    await screen.findByText('Not set.');
    const box = screen.getByLabelText('PIN');
    expect(box).toHaveAttribute('type', 'password');
    expect(box).toHaveAttribute('inputMode', 'numeric');
    expect(box).toHaveAttribute('autoComplete', 'new-password');
    expect(box).toHaveAttribute('maxLength', '4');
  });

  test('the form posts and no field has a name, so it can never put the PIN in an address', async () => {
    mountPanel();
    await screen.findByText('Not set.');
    const form = screen.getByLabelText('PIN').closest('form');
    expect(form).toHaveAttribute('method', 'post');
    expect(form?.querySelectorAll('[name]')).toHaveLength(0);
  });

  test('what is typed never reaches the page’s HTML', async () => {
    const { view } = mountPanel();
    await screen.findByText('Not set.');
    fill('Coach R', '0427');

    expect(screen.getByLabelText('PIN')).toHaveValue('0427');
    expect(screen.getByLabelText('PIN')).not.toHaveAttribute('value');
    expect(view.container.innerHTML).not.toContain('0427');
  });
});

describe('saving', () => {
  test('Save is off until the first read is back, so a late read cannot stand over a save', async () => {
    let answer: (response: Response) => void = () => {};
    mountPanel(() => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response);

    expect(await screen.findByText('Checking…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save My PIN' })).toBeDisabled();

    answer(jsonResponse({ has_pin: true, display_name: 'Coach R', set_at: '2026-11-30T15:00:00.000Z' }));

    expect(await screen.findByRole('button', { name: 'Replace My PIN' })).toBeEnabled();
  });

  test('after a failed read, Save is on', async () => {
    mountPanel(() => jsonResponse({ error: 'nope' }, false, 500));
    await screen.findByText('Could not read whether you have a labelling PIN.');
    expect(screen.getByRole('button', { name: 'Save My PIN' })).toBeEnabled();
  });

  test('sends the name and PIN once, in a PUT body only, then reads the status again', async () => {
    let saved = false;
    const { calls } = mountPanel(
      () => jsonResponse(saved
        ? { has_pin: true, display_name: 'Coach R', set_at: '2026-12-01T15:00:00.000Z' }
        : { has_pin: false, display_name: null, set_at: null }),
      () => { saved = true; return jsonResponse({ ok: true }); },
    );
    await screen.findByText('Not set.');
    fill('  Coach R ', '0427');

    fireEvent.click(screen.getByRole('button', { name: 'Save My PIN' }));

    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    const put = puts(calls)[0];
    expect(put.url).toBe(PIN_URL);
    expect(put.url).not.toContain('0427');
    expect(JSON.parse(String(put.init?.body))).toEqual({ display_name: 'Coach R', pin: '0427' });
    expect(await screen.findByRole('status')).toHaveTextContent('Your labelling PIN is saved.');
    expect(await screen.findByText('Set, under the name Coach R, on December 1, 2026.')).toBeInTheDocument();
    expect(calls.filter((call) => (call.init?.method ?? 'GET') === 'GET')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Replace My PIN' })).toBeEnabled();
  });

  test('replacing says replaced', async () => {
    mountPanel(() => jsonResponse({ has_pin: true, display_name: 'Coach R', set_at: '2026-11-30T15:00:00.000Z' }));
    await screen.findByText(/^Set, under the name/);
    fill('Coach R', '9911');

    fireEvent.click(screen.getByRole('button', { name: 'Replace My PIN' }));

    expect(await screen.findByText('Your labelling PIN is replaced.')).toBeInTheDocument();
  });

  test('the PIN box is empty once the save is sent, before any answer', async () => {
    let answer: (response: Response) => void = () => {};
    mountPanel(undefined, () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response);
    await screen.findByText('Not set.');
    fill('Coach R', '0427');

    fireEvent.click(screen.getByRole('button', { name: 'Save My PIN' }));

    await waitFor(() => expect(screen.getByLabelText('PIN')).toHaveValue(''));
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    answer(jsonResponse({ ok: true }));
    expect(await screen.findByText('Your labelling PIN is saved.')).toBeInTheDocument();
  });

  test('a refusal shows the server’s words, empties the box, and never shows the PIN', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mountPanel(undefined, () => jsonResponse(
      { error: 'Another labeller in this gym already uses that name. Add an initial or surname' }, false, 409,
    ));
    await screen.findByText('Not set.');
    fill('Coach R', '0427');

    fireEvent.click(screen.getByRole('button', { name: 'Save My PIN' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Another labeller in this gym already uses that name');
    expect(screen.getByLabelText('PIN')).toHaveValue('');
    expect(screen.getByLabelText('Name')).toHaveValue('Coach R');
    expect(document.body.textContent).not.toContain('0427');
    for (const spy of [error, log, warn]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain('0427');
    }
    expect(window.location.href).not.toContain('0427');
    expect(screen.getByRole('button', { name: 'Save My PIN' })).toBeEnabled();
  });

  test('a save that never reaches the server says so, and Save comes back', async () => {
    mountPanel(undefined, () => { throw new Error('network down'); });
    await screen.findByText('Not set.');
    fill('Coach R', '0427');

    fireEvent.click(screen.getByRole('button', { name: 'Save My PIN' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save your labelling PIN.');
    expect(screen.getByRole('status')).toHaveTextContent('');
    expect(screen.getByLabelText('PIN')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Save My PIN' })).toBeEnabled();
  });

  test('a save after a refusal clears the refusal, and a refusal after a save clears the notice', async () => {
    let refuse = true;
    mountPanel(undefined, () => (refuse ? jsonResponse({ error: 'Name taken' }, false, 409) : jsonResponse({ ok: true })));
    await screen.findByText('Not set.');

    fill('Coach R', '0427');
    fireEvent.click(screen.getByRole('button', { name: 'Save My PIN' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Name taken');

    refuse = false;
    fill('Coach R', '0427');
    fireEvent.click(screen.getByRole('button', { name: 'Save My PIN' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Your labelling PIN is saved.'));
    expect(screen.queryByRole('alert')).toBeNull();

    refuse = true;
    fill('Coach R', '0427');
    fireEvent.click(screen.getByRole('button', { name: 'Save My PIN' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Name taken');
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  test.each([
    { name: 'Coach R', pin: '042', said: 'The labelling PIN must be exactly 4 digits.' },
    { name: 'Coach R', pin: '04a7', said: 'The labelling PIN must be exactly 4 digits.' },
    { name: 'Coach R', pin: '04271', said: 'The labelling PIN must be exactly 4 digits.' },
    { name: 'C'.repeat(41), pin: '0427', said: 'Enter a name, up to 40 characters.' },
    { name: '   ', pin: '0427', said: 'Enter a name, up to 40 characters.' },
  ])('$said: nothing is sent and the box is emptied', async ({ name, pin, said }) => {
    const { calls } = mountPanel();
    await screen.findByText('Not set.');
    fill(name, pin);

    fireEvent.click(screen.getByRole('button', { name: 'Save My PIN' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(said);
    expect(puts(calls)).toHaveLength(0);
    expect(screen.getByLabelText('PIN')).toHaveValue('');
  });

  test('the name box holds at most 40 characters', async () => {
    mountPanel();
    await screen.findByText('Not set.');
    expect(screen.getByLabelText('Name')).toHaveAttribute('maxLength', '40');
  });
});
