/**
 * @jest-environment jsdom
 */

// Coach doctrine page (lane DOC-1, PR DOC-1b). What these pin: entries render
// grouped by area with who wrote and last changed them; add, edit and retire
// send what the route expects; retire asks first; an empty doctrine says so; a
// failed read admits entries may exist; an area no longer on the list stays
// visible as stored; "Safety" is a label, never the medical-stop mark.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import CoachDoctrinePage from './page';

// The gate is a pass-through here, but it records the roles the page asks it
// to admit, so a widened gate cannot pass unseen (reviewer finding on #2488).
const mockGateRoles: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: React.ReactNode; allowedRoles: string[] }) => {
    mockGateRoles.push(allowedRoles);
    return <>{children}</>;
  },
}));
jest.mock('@/components/BackHome', () => ({ __esModule: true, default: () => null }));

const ENTRY = {
  entry_id: 'entry-1', title: 'Hands up', body: 'Always, every round.', area: 'boxing', active: true,
  created_at: '2026-12-01T15:00:00Z', created_by_name: 'Coach A',
  updated_at: '2026-12-02T15:00:00Z', updated_by_name: 'Gym office',
};
const SAFETY = { ...ENTRY, entry_id: 'entry-2', title: 'Stop on any injury', body: 'Any injury ends the drill.', area: 'safety', updated_at: null, updated_by_name: null };

interface Call { url: string; method: string; body: Record<string, unknown> | null }

function mockFetch(items: unknown[], ok = true) {
  const calls: Call[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    return { ok, status: ok ? 200 : 500, json: async () => (ok ? { items, item: items[0] } : { error: 'Server error' }) } as Response;
  }) as unknown as typeof fetch;
  return calls;
}

async function renderPage() {
  await act(async () => {
    render(<CoachDoctrinePage />);
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('the page admits exactly the roles the route admits: coach and admin (organization_admin is admin to the gate)', async () => {
  mockFetch([]);
  await renderPage();
  expect(mockGateRoles.length).toBeGreaterThan(0);
  for (const roles of mockGateRoles) expect([...roles].sort()).toEqual(['admin', 'coach']);
});

test('entries render grouped by area with who wrote and who last changed them', async () => {
  mockFetch([ENTRY, SAFETY]);
  await renderPage();

  expect(screen.getByRole('heading', { name: 'Boxing' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Safety' })).toBeTruthy();
  expect(screen.getByText('Always, every round.')).toBeTruthy();
  expect(screen.getAllByText(/Written by Coach A/)).toHaveLength(2);
  expect(screen.getByText(/Last changed by Gym office/)).toBeTruthy();
  // "Safety" is an area label: nothing on the page carries the medical-stop mark.
  expect(document.querySelector('[class*="locked"]')).toBeNull();
});

test('adding an entry posts its title, text and area, then reloads', async () => {
  const calls = mockFetch([]);
  await renderPage();

  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Breathe out on every punch' } });
  fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Every one.' } });
  fireEvent.change(screen.getByLabelText('Area'), { target: { value: 'conditioning' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  });

  const post = calls.find((c) => c.method === 'POST');
  expect(post?.body).toEqual({ title: 'Breathe out on every punch', body: 'Every one.', area: 'conditioning' });
  await waitFor(() => expect(screen.getByText('Entry added.')).toBeTruthy());
  expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
});

test('editing sends the whole entry with its id; no area is sent as none', async () => {
  const calls = mockFetch([ENTRY]);
  await renderPage();

  fireEvent.click(screen.getByRole('button', { name: 'Edit "Hands up"' }));
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Hands up');
  fireEvent.change(screen.getByLabelText('Area'), { target: { value: '' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  });

  expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
    action: 'edit', entry_id: 'entry-1', title: 'Hands up', body: 'Always, every round.', area: null,
  });
});

test('retire asks first, and sends nothing if the coach says no', async () => {
  const calls = mockFetch([ENTRY]);
  await renderPage();

  const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Retire "Hands up"' }));
  });
  expect(calls.some((c) => c.method === 'PATCH')).toBe(false);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Retire "Hands up"' }));
  });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ action: 'retire', entry_id: 'entry-1' });
});

test('showing retired entries asks the server for them', async () => {
  const calls = mockFetch([]);
  await renderPage();
  await act(async () => {
    fireEvent.click(screen.getByLabelText('Show retired entries'));
  });
  expect(calls.some((c) => c.url.endsWith('?include_retired=true'))).toBe(true);
});

test('an empty doctrine says nobody has written it down; a failed read says entries may exist', async () => {
  mockFetch([]);
  await renderPage();
  // Without retired entries, empty does not mean none was ever written.
  expect(screen.getByText('No entries in use')).toBeTruthy();
  expect(screen.queryByText('No entries yet')).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByLabelText('Show retired entries'));
  });
  expect(screen.getByText('No entries yet')).toBeTruthy();
  cleanup();

  mockFetch([], false);
  await renderPage();
  expect(screen.getByText(/Entries may exist that are not shown here/)).toBeTruthy();
  expect(screen.queryByText('No entries yet')).toBeNull();
  expect(screen.queryByText('No entries in use')).toBeNull();
});

test('an area no longer on the list stays visible, as stored, and is kept in view when edited', async () => {
  mockFetch([{ ...ENTRY, area: 'nutrition' }]);
  await renderPage();
  expect(screen.getByRole('heading', { name: 'nutrition' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Edit "Hands up"' }));
  const select = screen.getByLabelText('Area') as HTMLSelectElement;
  expect(select.value).toBe('nutrition');
});

// Reviewer findings on #2488 (second reviewer).

type Handler = (call: Call) => { status: number; payload: unknown };
function mockFetchWith(handler: Handler) {
  const calls: Call[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const { status, payload } = handler(call);
    return { ok: status < 400, status, json: async () => payload } as Response;
  }) as unknown as typeof fetch;
  return calls;
}
const OTHER = { ...ENTRY, entry_id: 'entry-3', title: 'Bow in', body: 'At the start of every class.', area: 'conduct' };

test('retiring another entry keeps the draft being written', async () => {
  mockFetchWith(() => ({ status: 200, payload: { items: [ENTRY, OTHER], item: OTHER } }));
  await renderPage();
  fireEvent.click(screen.getByRole('button', { name: 'Edit "Hands up"' }));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Hands up, always' } });
  jest.spyOn(window, 'confirm').mockReturnValue(true);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Retire "Bow in"' }));
  });
  expect(screen.getByText('Entry retired.')).toBeTruthy();
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Hands up, always');
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
});

test('an edit of an entry retired elsewhere ends edit mode, keeps the text, says so, and reloads', async () => {
  const calls = mockFetchWith((call) => (call.method === 'PATCH'
    ? { status: 404, payload: { error: 'Not found' } }
    : { status: 200, payload: { items: [ENTRY] } }));
  await renderPage();
  fireEvent.click(screen.getByRole('button', { name: 'Edit "Hands up"' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  });
  expect(screen.getByText('That entry was retired elsewhere. Your text is kept in the form.')).toBeTruthy();
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Hands up');
  expect(screen.getByRole('button', { name: 'Add entry' })).toBeTruthy();
  expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
});

test('a failed write reloads the list, so an entry saved before the error shows and is not added twice', async () => {
  let saved = false;
  mockFetchWith((call) => {
    if (call.method === 'POST') { saved = true; return { status: 500, payload: { error: 'Internal server error' } }; }
    return { status: 200, payload: { items: saved ? [ENTRY] : [] } };
  });
  await renderPage();
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Hands up' } });
  fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Always.' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  });
  expect(screen.getByText('Internal server error')).toBeTruthy();
  expect(screen.getByText('Always, every round.')).toBeTruthy();
});

test('a load that works clears the warning a failed load left', async () => {
  let fail = true;
  mockFetchWith(() => (fail
    ? { status: 500, payload: { error: 'Internal server error' } }
    : { status: 200, payload: { items: [ENTRY] } }));
  await renderPage();
  expect(screen.getByText(/Entries may exist that are not shown here/)).toBeTruthy();
  fail = false;
  await act(async () => {
    fireEvent.click(screen.getByLabelText('Show retired entries'));
  });
  expect(screen.getByText('Always, every round.')).toBeTruthy();
  expect(screen.queryByText(/Entries may exist/)).toBeNull();
});

test('an older load that lands last never replaces a newer one', async () => {
  let release: (() => void) | undefined;
  let first = true;
  global.fetch = jest.fn(async () => {
    if (first) {
      first = false;
      await new Promise<void>((resolve) => { release = resolve; });
      return { ok: true, status: 200, json: async () => ({ items: [] }) } as Response;
    }
    return { ok: true, status: 200, json: async () => ({ items: [ENTRY], item: ENTRY }) } as Response;
  }) as unknown as typeof fetch;
  await renderPage();
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Hands up' } });
  fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Always.' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  });
  expect(screen.getByText('Always, every round.')).toBeTruthy();
  await act(async () => { release?.(); });
  expect(screen.getByText('Always, every round.')).toBeTruthy();
});
