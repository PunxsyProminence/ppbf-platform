/**
 * @jest-environment jsdom
 */

// Edit a class on /schedule (CLASSEDIT-1 PR b, 12B-F11). Edit class shows where
// edit_class would take it (the Cancel Class rule, Q1; a private session is the
// office's alone, Q2 = A). The form opens on the class as read, sends what it
// opened on, reopens on the server's values when someone else changed the class
// first, keeps the form on a refusal, and after a lost answer reads the schedule
// again and says what the class shows, never "saved" or "not saved". A family's
// booking line shows the class's time as read now.
//
// Pinned on the rendered DOM (jsdom). How it looks on a phone has not been
// checked; that needs a signed-in view on staging.

import '@testing-library/jest-dom';

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { formatGymStamp, formatGymTimeOfDay, parseInstantAsGymTime } from '@/src/lib/gymTime';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { readonly href: string; readonly children: ReactNode }) => <a href={href}>{children}</a>,
}));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
}));

import SchedulerPage from './page';

const HOUR = 3600 * 1000;
// Times as a real read gives them: Postgres text (start_at::text), not ISO.
const pgText = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '+00');
const START = pgText(Date.now() + 48 * HOUR);
const END = pgText(Date.now() + 49 * HOUR);

type Row = Record<string, unknown> & { class_id: string; title: string };

function classRow(id: string, title: string, extra: Record<string, unknown> = {}): Row {
  return {
    class_id: id,
    title,
    start_at: START,
    end_at: END,
    location: 'Main Floor',
    capacity: 16,
    coach_account_id: 'account-coach',
    status: 'open',
    registered_count: 0,
    can_cancel: true,
    ...extra,
  };
}

type PostAnswer = { status: number; body: unknown } | 'lost' | 'gateway';

function installFetchMock(options: {
  role: 'coach' | 'athlete' | 'organization_admin' | 'admin';
  classes: () => Row[];
  registrations?: unknown[];
  post?: (body: Record<string, unknown>) => PostAnswer;
  readFails?: () => boolean;
  members?: unknown[];
}): jest.Mock {
  const fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (payload: unknown, status = 200) =>
      Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(payload) } as Response);

    if (url.endsWith('/api/pilot/auth/session')) {
      return json({ authenticated: true, role: options.role, athlete_id: options.role === 'athlete' ? 'athlete-1' : null });
    }
    if (url.endsWith('/api/pilot/athletes/list')) {
      return json({ items: [{ athlete_id: 'athlete-1', full_name: 'My Athlete' }] });
    }
    if (url.endsWith('/api/pilot/admin/staff')) {
      return json({
        ok: true,
        members: options.members ?? [
          { account_id: 'account-coach', staff_display_name: 'Coach One', role: 'coach' },
          { account_id: 'account-coach-2', staff_display_name: 'Coach Two', role: 'coach' },
        ],
      });
    }
    if (url.split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') {
      const answer = options.post?.(JSON.parse(String(init.body)) as Record<string, unknown>) ?? { status: 200, body: { ok: true, changed: true, moved_up: 0 } };
      if (answer === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (answer === 'gateway') {
        return Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new SyntaxError('Unexpected token <')) } as unknown as Response);
      }
      return json(answer.body, answer.status);
    }
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      if (options.readFails?.()) return Promise.reject(new TypeError('Failed to fetch'));
      return json({ ok: true, role: options.role, classes: options.classes(), registrations: options.registrations ?? [], coaching_requests: [], attendance: [] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function posts(fetchMock: jest.Mock): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([url, init]) => String(url).split('?')[0].endsWith('/api/pilot/scheduler') && (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

function rowFor(title: string): HTMLElement {
  // A private session's title carries the athlete and time for staff ("Private Session: ..., 8:00 PM").
  const rows = screen
    .getAllByText((content) => content === title || content.startsWith(`${title}:`))
    .map((element) => element.closest('div.mat-leather--raised'))
    .filter((row): row is HTMLElement => row instanceof HTMLElement);
  if (rows.length !== 1) throw new Error(`${rows.length} rows for ${title}`);
  return rows[0];
}

async function renderPage() {
  render(<SchedulerPage />);
  await screen.findByText('Class Schedule');
}

function openEdit(title: string): HTMLElement {
  fireEvent.click(within(rowFor(title)).getByRole('button', { name: /^Edit class/ }));
  return screen.getByRole('form', { name: 'Edit class' });
}

async function save(form: HTMLElement) {
  await act(async () => {
    fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
  });
}

const OPENED = {
  title: 'Boxing Basics',
  start_at: START,
  end_at: END,
  location: 'Main Floor',
  capacity: 16,
  coach_account_id: 'account-coach',
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Edit class (CLASSEDIT-1 PR b)', () => {
  test('opens on the class as read and sends the changed values with what it opened on; untouched times go as stored', async () => {
    const fetchMock = installFetchMock({ role: 'coach', classes: () => [classRow('c1', 'Boxing Basics')] });
    await renderPage();

    const form = openEdit('Boxing Basics');
    expect(within(form).getByLabelText('Class title')).toHaveValue('Boxing Basics');
    expect(within(form).getByLabelText('Location')).toHaveValue('Main Floor');
    expect(within(form).getByLabelText('Places in the class')).toHaveValue(16);
    expect((within(form).getByLabelText('Class starts') as HTMLInputElement).value).not.toBe('');
    // A coach does not pick the coach (create's rule: only the office does).
    expect(within(form).queryByLabelText('Class coach')).not.toBeInTheDocument();
    expect(within(form).getByText('Registrations and attendance stay with the class. Nobody is sent a message about the change.')).toBeInTheDocument();

    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    fireEvent.change(within(form).getByLabelText('Places in the class'), { target: { value: '20' } });
    await save(form);

    expect(posts(fetchMock)).toEqual([{
      action: 'edit_class',
      class_id: 'c1',
      title: 'Boxing Basics II',
      start_at: START,
      end_at: END,
      location: 'Main Floor',
      capacity: 20,
      coach_account_id: 'account-coach',
      opened: OPENED,
    }]);
    expect(await screen.findByText('Class changed.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Edit class' })).not.toBeInTheDocument();
  });

  test('a typed time is sent as typed, on the gym clock', async () => {
    const fetchMock = installFetchMock({ role: 'coach', classes: () => [classRow('c1', 'Boxing Basics')] });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class starts'), { target: { value: '2030-01-05T18:00' } });
    await save(form);
    expect(posts(fetchMock)[0]).toMatchObject({ start_at: '2030-01-05T18:00', end_at: END });
  });

  test.each([
    [1, 'Class changed. 1 athlete moved up from the waitlist.'],
    [3, 'Class changed. 3 athletes moved up from the waitlist.'],
  ])('says how many moved up from the waitlist (%i)', async (movedUp, words) => {
    installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', 'Boxing Basics')],
      post: () => ({ status: 200, body: { ok: true, class_id: 'c1', changed: true, moved_up: movedUp } }),
    });
    await renderPage();
    await save(openEdit('Boxing Basics'));
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  test('nothing changed reads so', async () => {
    installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', 'Boxing Basics')],
      post: () => ({ status: 200, body: { ok: true, class_id: 'c1', changed: false, moved_up: 0 } }),
    });
    await renderPage();
    await save(openEdit('Boxing Basics'));
    expect(await screen.findByText('Nothing was changed: the class already shows these values.')).toBeInTheDocument();
  });

  test('changed by someone else: the server sentence shows and the form reopens on the class as it is now', async () => {
    const now = { ...OPENED, title: 'Renamed Elsewhere', location: 'Back Room', capacity: 12 };
    const fetchMock = installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', 'Boxing Basics')],
      post: () => ({ status: 409, body: { error: 'This class was changed by someone else. Here it is now.', code: 'CLASS_CHANGED', class_id: 'c1', current: now } }),
    });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'My Title' } });
    await save(form);

    expect(await screen.findByText('This class was changed by someone else. Here it is now.')).toBeInTheDocument();
    const reopened = screen.getByRole('form', { name: 'Edit class' });
    expect(within(reopened).getByLabelText('Class title')).toHaveValue('Renamed Elsewhere');
    expect(within(reopened).getByLabelText('Location')).toHaveValue('Back Room');
    expect(within(reopened).getByLabelText('Places in the class')).toHaveValue(12);

    // The next press is made on the class as it is now.
    await save(reopened);
    expect(posts(fetchMock)[1]).toMatchObject({ title: 'Renamed Elsewhere', opened: now });
  });

  test('a refusal shows the server reason and keeps the form as typed', async () => {
    installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', 'Boxing Basics')],
      post: () => ({ status: 409, body: { error: 'Places cannot go below the 9 athletes already in.', code: 'CLASS_CAPACITY_BELOW_REGISTERED' } }),
    });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Places in the class'), { target: { value: '4' } });
    await save(form);

    expect(await screen.findByText('Places cannot go below the 9 athletes already in.')).toBeInTheDocument();
    expect(within(screen.getByRole('form', { name: 'Edit class' })).getByLabelText('Places in the class')).toHaveValue(4);
    expect(screen.queryByText(/Class changed/)).not.toBeInTheDocument();
  });

  test('a lost answer is not called saved or not saved; the schedule is read again and the line says the class shows the change', async () => {
    let title = 'Boxing Basics';
    installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', title)],
      post: (body) => {
        title = String(body.title); // the server saved it, but the answer never came back
        return 'lost';
      },
    });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    await save(form);

    expect(await screen.findByText('The schedule was read again: the class shows your change.')).toBeInTheDocument();
    expect(screen.queryByText(/^Class changed/)).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Edit class' })).not.toBeInTheDocument();
  });

  test('a lost answer where the read shows the class unchanged says so and keeps the form', async () => {
    installFetchMock({ role: 'coach', classes: () => [classRow('c1', 'Boxing Basics')], post: () => 'lost' });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    await save(form);

    expect(await screen.findByText('The class does not show your change yet. It may still be saving. Read the schedule again before you save again.')).toBeInTheDocument();
    expect(within(screen.getByRole('form', { name: 'Edit class' })).getByLabelText('Class title')).toHaveValue('Boxing Basics II');
  });

  test.each([
    ['the app\'s own 500 (an error string, but no word on the commit)', { status: 500, body: { error: 'Internal server error' } } as PostAnswer],
    ['a gateway page that is not JSON', 'gateway' as PostAnswer],
  ])('%s is a lost answer, not a refusal: not known, read again, say what the class shows', async (_name, answer) => {
    installFetchMock({ role: 'coach', classes: () => [classRow('c1', 'Boxing Basics')], post: () => answer });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    await save(form);

    expect(await screen.findByText('The class does not show your change yet. It may still be saving. Read the schedule again before you save again.')).toBeInTheDocument();
    expect(screen.queryByText('Internal server error')).not.toBeInTheDocument();
  });

  test('a lost answer whose read fails too says it is not known and to check the class', async () => {
    let posted = false;
    installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', 'Boxing Basics')],
      post: () => {
        posted = true;
        return 'lost';
      },
      readFails: () => posted,
    });
    await renderPage();
    await save(openEdit('Boxing Basics'));

    expect(await screen.findByText('Not known whether the change was saved: the schedule could not be read again. Check the class before trying again.')).toBeInTheDocument();
    expect(screen.queryByText(/shows your change|does not show your change/)).not.toBeInTheDocument();
  });

  test('a booking line follows the class: after a moved start, it shows the new time', async () => {
    const moved = parseInstantAsGymTime('2030-01-05T18:00');
    if (!moved) throw new Error('gym time did not parse');
    let start = START;
    installFetchMock({
      role: 'organization_admin',
      classes: () => [classRow('c1', 'Boxing Basics', { start_at: start })],
      registrations: [{ registration_id: 'r1', class_id: 'c1', athlete_id: 'athlete-1', requested_by_role: 'athlete', parent_reviewed: true, status: 'registered', created_at: '2026-10-01T00:00:00.000Z' }],
      post: () => {
        start = moved.toISOString();
        return { status: 200, body: { ok: true, class_id: 'c1', changed: true, moved_up: 0 } };
      },
    });
    await renderPage();
    expect(await screen.findByText(`Class time: ${formatGymStamp(START)} - ${formatGymTimeOfDay(END)}`)).toBeInTheDocument();

    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class starts'), { target: { value: '2030-01-05T18:00' } });
    await save(form);

    expect(await screen.findByText(`Class time: ${formatGymStamp(moved)} - ${formatGymTimeOfDay(END)}`)).toBeInTheDocument();
    expect(screen.queryByText(`Class time: ${formatGymStamp(START)} - ${formatGymTimeOfDay(END)}`)).not.toBeInTheDocument();
  });

  test('the office is not offered Edit class on a class that has ended, even with can_cancel', async () => {
    const weekAgo = Date.now() - 7 * 24 * HOUR;
    installFetchMock({
      role: 'organization_admin',
      classes: () => [
        classRow('c1', 'Still To Come'),
        classRow('c3', 'Last Week', { start_at: pgText(weekAgo), end_at: pgText(weekAgo + HOUR), can_cancel: true }),
      ],
    });
    await renderPage();
    expect(within(rowFor('Still To Come')).getByRole('button', { name: /^Edit class/ })).toBeInTheDocument();
    expect(within(rowFor('Last Week')).queryByRole('button', { name: /^Edit class/ })).not.toBeInTheDocument();
  });

  test('36-F5: a lost reply, then a second press on the same form, says the class already shows the values, not "changed by someone else"', async () => {
    // A fake server that answers as edit_class does after 36-F5: a class already holding every value
    // sent is unchanged; any other stale form is CLASS_CHANGED.
    let stored = { ...OPENED };
    let readFails = false;
    let presses = 0;
    const fetchMock = installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', stored.title, { location: stored.location })],
      readFails: () => readFails,
      post: (body) => {
        presses += 1;
        const sent = { ...OPENED, title: String(body.title), location: String(body.location) };
        if (presses === 1) {
          stored = sent; // saved, but the answer and the read after it are both lost
          readFails = true;
          return 'lost';
        }
        readFails = false;
        const holds = stored.title === sent.title && stored.location === sent.location;
        return holds
          ? { status: 200, body: { ok: true, class_id: 'c1', changed: false, status: 'open', moved_up: 0 } }
          : { status: 409, body: { error: 'This class was changed by someone else. Here it is now.', code: 'CLASS_CHANGED', class_id: 'c1', current: stored } };
      },
    });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    await save(form);
    expect(await screen.findByText('Not known whether the change was saved: the schedule could not be read again. Check the class before trying again.')).toBeInTheDocument();

    // The form is still open as typed; the person presses Save again.
    await save(screen.getByRole('form', { name: 'Edit class' }));
    expect(posts(fetchMock)[1]).toMatchObject({ title: 'Boxing Basics II', opened: OPENED });
    expect(await screen.findByText('Nothing was changed: the class already shows these values.')).toBeInTheDocument();
    expect(screen.queryByText('This class was changed by someone else. Here it is now.')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Edit class' })).not.toBeInTheDocument();
  });

  test('36-F4: a time already passed is refused with the server words, and the form stays as typed', async () => {
    installFetchMock({
      role: 'organization_admin',
      classes: () => [classRow('c1', 'Boxing Basics')],
      post: () => ({ status: 400, body: { error: 'That time has already passed. Pick a later one.' } }),
    });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class starts'), { target: { value: '2020-01-05T18:00' } });
    await save(form);
    expect(await screen.findByText('That time has already passed. Pick a later one.')).toBeInTheDocument();
    expect(within(screen.getByRole('form', { name: 'Edit class' })).getByLabelText('Class starts')).toHaveValue('2020-01-05T18:00');
  });

  test('the office picks the coach; a private session shows only start, end and place', async () => {
    const fetchMock = installFetchMock({
      role: 'organization_admin',
      classes: () => [
        classRow('c1', 'Boxing Basics'),
        classRow('p1', 'Private Session', { coaching_request_id: 'req-1', capacity: 1 }),
      ],
    });
    await renderPage();

    const form = openEdit('Boxing Basics');
    await within(form).findByRole('option', { name: 'Coach Two' });
    fireEvent.change(within(form).getByLabelText('Class coach'), { target: { value: 'account-coach-2' } });
    await save(form);
    expect(posts(fetchMock)[0]).toMatchObject({ coach_account_id: 'account-coach-2', opened: { coach_account_id: 'account-coach' } });

    const privateForm = openEdit('Private Session');
    expect(within(privateForm).queryByLabelText('Class title')).not.toBeInTheDocument();
    expect(within(privateForm).queryByLabelText('Places in the class')).not.toBeInTheDocument();
    expect(within(privateForm).queryByLabelText('Class coach')).not.toBeInTheDocument();
    expect(within(privateForm).getByLabelText('Class starts')).toBeInTheDocument();
    expect(within(privateForm).getByLabelText('Location')).toBeInTheDocument();
  });

  test('Edit class is not offered where edit_class would refuse: not allowed, cancelled, ended, a coach on a private session, a family', async () => {
    installFetchMock({
      role: 'coach',
      classes: () => [
        classRow('c1', 'Theirs', { can_cancel: false }),
        classRow('c2', 'Called Off', { status: 'cancelled', can_cancel: false }),
        classRow('c3', 'Last Week', { start_at: new Date(Date.now() - 7 * 24 * HOUR).toISOString(), end_at: new Date(Date.now() - 7 * 24 * HOUR + HOUR).toISOString() }),
        classRow('p1', 'Private Session', { coaching_request_id: 'req-1', capacity: 1 }),
      ],
    });
    await renderPage();
    for (const title of ['Theirs', 'Called Off', 'Last Week', 'Private Session']) {
      expect(within(rowFor(title)).queryByRole('button', { name: /Edit class/ })).not.toBeInTheDocument();
    }
  });

  test('a family sees no Edit class, and its booking line shows the class time as read now', async () => {
    installFetchMock({
      role: 'athlete',
      classes: () => [classRow('c1', 'Boxing Basics', { can_cancel: false })],
      registrations: [{ registration_id: 'r1', class_id: 'c1', athlete_id: 'athlete-1', requested_by_role: 'athlete', parent_reviewed: true, status: 'registered', created_at: '2026-10-01T00:00:00.000Z' }],
    });
    await renderPage();
    expect(screen.queryByRole('button', { name: /Edit class/ })).not.toBeInTheDocument();
    expect(await screen.findByText(`Class time: ${formatGymStamp(START)} - ${formatGymTimeOfDay(END)}`)).toBeInTheDocument();
  });
});

/* CLASSEDIT-1 PR d: the class edit and create follow-ups (App Overwatch on #2756). */
describe('Edit class follow-ups (PR d)', () => {
  test('item 2: the fields lock while a save is out, and after a refusal they open with what was typed', async () => {
    const base = installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', 'Boxing Basics')],
      post: () => ({ status: 400, body: { error: 'That time has already passed. Pick a later one.' } }),
    });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') await held;
      return base(input, init);
    }) as unknown as typeof fetch;
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    act(() => {
      fireEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    });

    for (const label of ['Class title', 'Class starts', 'Class ends', 'Location', 'Places in the class']) {
      expect(within(form).getByLabelText(label)).toBeDisabled();
    }
    await act(async () => {
      release();
    });
    expect(await screen.findByText('That time has already passed. Pick a later one.')).toBeInTheDocument();
    const after = screen.getByRole('form', { name: 'Edit class' });
    expect(within(after).getByLabelText('Class title')).toBeEnabled();
    expect(within(after).getByLabelText('Class title')).toHaveValue('Boxing Basics II');
  });

  test('item 4: an empty places box is sent as empty, not 0, and the server words show', async () => {
    const fetchMock = installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', 'Boxing Basics')],
      post: () => ({ status: 400, body: { error: 'Places must be a whole number from 1 to 200.' } }),
    });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Places in the class'), { target: { value: '' } });
    await save(form);
    expect(posts(fetchMock)[0].capacity).toBeNull();
    expect(await screen.findByText('Places must be a whole number from 1 to 200.')).toBeInTheDocument();
  });

  test('item 4: on Create class an emptied places box stays empty and is sent as empty, not as 16', async () => {
    const fetchMock = installFetchMock({
      role: 'coach',
      classes: () => [],
      post: () => ({ status: 400, body: { error: 'Places must be a whole number from 1 to 200.' } }),
    });
    await renderPage();
    const places = document.getElementById('new-class-places') as HTMLInputElement;
    fireEvent.change(places, { target: { value: '' } });
    expect(places.value).toBe('');
    fireEvent.change(screen.getByLabelText('Class title'), { target: { value: 'Evening boxing' } });
    fireEvent.change(screen.getByLabelText('Class starts'), { target: { value: '2030-01-05T18:00' } });
    fireEvent.change(screen.getByLabelText('Class ends'), { target: { value: '2030-01-05T19:00' } });
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Main Floor' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Schedule Class' }));
    });
    const created = posts(fetchMock).filter((body) => body.action === 'create_class');
    expect(created).toHaveLength(1);
    expect(created[0].capacity).toBeNull();
    expect(await screen.findByText('Places must be a whole number from 1 to 200.')).toBeInTheDocument();
  });

  test('item 5: with an edit half typed, Edit class on another class keeps the first and says so', async () => {
    installFetchMock({ role: 'coach', classes: () => [classRow('c1', 'Boxing Basics'), classRow('c2', 'Footwork')] });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Location'), { target: { value: 'Ring Two' } });

    fireEvent.click(within(rowFor('Footwork')).getByRole('button', { name: /^Edit class/ }));
    expect(screen.getByText('Save or close the class you are editing first.')).toBeInTheDocument();
    const forms = screen.getAllByRole('form', { name: 'Edit class' });
    expect(forms).toHaveLength(1);
    expect(within(rowFor('Boxing Basics')).getByRole('form', { name: 'Edit class' })).toBe(forms[0]);
    expect(within(forms[0]).getByLabelText('Location')).toHaveValue('Ring Two');
  });

  test('item 5: with nothing typed, Edit class on another class opens it as before', async () => {
    installFetchMock({ role: 'coach', classes: () => [classRow('c1', 'Boxing Basics'), classRow('c2', 'Footwork', { location: 'Back Room' })] });
    await renderPage();
    openEdit('Boxing Basics');
    const second = openEdit('Footwork');
    expect(screen.getAllByRole('form', { name: 'Edit class' })).toHaveLength(1);
    expect(within(second).getByLabelText('Location')).toHaveValue('Back Room');
    expect(screen.queryByText('Save or close the class you are editing first.')).not.toBeInTheDocument();
  });

  test('item 6: after a lost reply the class may still be saving; a button reads the schedule again and says what it shows', async () => {
    let title = 'Boxing Basics';
    let saved = '';
    installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', title)],
      post: (body) => {
        saved = String(body.title); // still being saved when the screen reads
        return 'lost';
      },
    });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    await save(form);

    expect(await screen.findByText('The class does not show your change yet. It may still be saving. Read the schedule again before you save again.')).toBeInTheDocument();
    const again = within(screen.getByRole('form', { name: 'Edit class' })).getByRole('button', { name: 'Read the schedule again' });

    title = saved; // the save has now landed
    await act(async () => {
      fireEvent.click(again);
    });
    expect(await screen.findByText('The schedule was read again: the class shows your change.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Edit class' })).not.toBeInTheDocument();
  });

  test('item 6 (reviewer A): typing after the lost reply is kept when the read shows the earlier change', async () => {
    let title = 'Boxing Basics';
    let saved = '';
    installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', title)],
      post: (body) => {
        saved = String(body.title);
        return 'lost';
      },
    });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    await save(form);
    await screen.findByText('The class does not show your change yet. It may still be saving. Read the schedule again before you save again.');

    const open = screen.getByRole('form', { name: 'Edit class' });
    fireEvent.change(within(open).getByLabelText('Places in the class'), { target: { value: '20' } });
    title = saved;
    await act(async () => {
      fireEvent.click(within(open).getByRole('button', { name: 'Read the schedule again' }));
    });
    expect(await screen.findByText('The schedule was read again: the class shows your earlier change. What you typed since is still in the form.')).toBeInTheDocument();
    expect(within(screen.getByRole('form', { name: 'Edit class' })).getByLabelText('Places in the class')).toHaveValue(20);
  });

  test('item 6: the read-again button goes when the form is closed', async () => {
    installFetchMock({ role: 'coach', classes: () => [classRow('c1', 'Boxing Basics')], post: () => 'lost' });
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    await save(form);
    await screen.findByRole('button', { name: 'Read the schedule again' });
    fireEvent.click(screen.getByRole('button', { name: 'Close without saving' }));
    const reopened = openEdit('Boxing Basics');
    expect(within(reopened).queryByRole('button', { name: 'Read the schedule again' })).not.toBeInTheDocument();
  });
});

/* OVERWATCH on #2761 (04:24Z): after a lost reply that landed, the next Save is made on the class
   as it now is. The form is re-based (opened, and the opened times) and keeps what was typed. */
describe('the next Save after a lost reply that landed (OVERWATCH on #2761)', () => {
  type Stored = { title: string; start_at: string; end_at: string; location: string; capacity: number; coach_account_id: string };

  /* A server that stores what is saved and refuses a stale `opened` as edit_class does. The first
     press is saved but its answer lost; whether the read after it sees the save is up to the test. */
  function storingServer(options: { landBeforeRead: boolean; meddle?: (stored: Stored) => Stored }) {
    let stored: Stored = { ...OPENED };
    let pending: Stored | null = null;
    let presses = 0;
    const land = () => {
      if (pending) stored = pending;
      pending = null;
    };
    const asRow = (value: string) => {
      const at = parseInstantAsGymTime(value);
      return at ? pgText(at.getTime()) : value;
    };
    const fetchMock = installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', stored.title, { ...stored })],
      post: (body) => {
        presses += 1;
        const sent: Stored = {
          title: String(body.title),
          start_at: asRow(String(body.start_at)),
          end_at: asRow(String(body.end_at)),
          location: String(body.location),
          capacity: Number(body.capacity),
          coach_account_id: String(body.coach_account_id),
        };
        if (presses === 1) {
          pending = sent;
          if (options.landBeforeRead) land();
          return 'lost';
        }
        land();
        if (options.meddle) stored = options.meddle(stored);
        const opened = body.opened as Stored;
        const same = (a: string, b: string) => parseInstantAsGymTime(a)?.getTime() === parseInstantAsGymTime(b)?.getTime();
        const stale = opened.title !== stored.title || opened.location !== stored.location || opened.capacity !== stored.capacity
          || !same(opened.start_at, stored.start_at) || !same(opened.end_at, stored.end_at);
        if (stale) {
          return { status: 409, body: { error: 'This class was changed by someone else. Here it is now.', code: 'CLASS_CHANGED', class_id: 'c1', current: stored } };
        }
        stored = sent;
        return { status: 200, body: { ok: true, class_id: 'c1', changed: true, moved_up: 0 } };
      },
    });
    return { fetchMock, land: () => land(), stored: () => stored };
  }

  const YET = 'The class does not show your change yet. It may still be saving. Read the schedule again before you save again.';

  async function firstSaveLost(changes: Record<string, string>) {
    await renderPage();
    const form = openEdit('Boxing Basics');
    for (const [label, value] of Object.entries(changes)) fireEvent.change(within(form).getByLabelText(label), { target: { value } });
    await save(form);
    await screen.findByText(YET);
    const open = screen.getByRole('form', { name: 'Edit class' });
    fireEvent.change(within(open).getByLabelText('Places in the class'), { target: { value: '20' } });
    return open;
  }

  test('after "Read the schedule again" shows the earlier change, the next Save sends the new title as opened and the 20 is saved', async () => {
    const server = storingServer({ landBeforeRead: false });
    const open = await firstSaveLost({ 'Class title': 'Boxing Basics II' });
    server.land();
    await act(async () => {
      fireEvent.click(within(open).getByRole('button', { name: 'Read the schedule again' }));
    });
    await screen.findByText('The schedule was read again: the class shows your earlier change. What you typed since is still in the form.');

    await save(screen.getByRole('form', { name: 'Edit class' }));
    const second = posts(server.fetchMock)[1];
    expect(second).toMatchObject({ title: 'Boxing Basics II', capacity: 20, opened: expect.objectContaining({ title: 'Boxing Basics II', capacity: 16 }) });
    expect(await screen.findByText('Class changed.')).toBeInTheDocument();
    expect(server.stored()).toMatchObject({ title: 'Boxing Basics II', capacity: 20 });
    expect(screen.queryByText('This class was changed by someone else. Here it is now.')).not.toBeInTheDocument();
  });

  test('without the read: Save after the "yet" line answers CLASS_CHANGED with the first change; the form keeps the 20 and the next Save sends the new opened', async () => {
    const server = storingServer({ landBeforeRead: false });
    const open = await firstSaveLost({ 'Class title': 'Boxing Basics II' });
    await save(open); // the first save lands now; this press sent the old opened

    expect(await screen.findByText('The class shows your earlier change. What you typed since is still in the form. Save again.')).toBeInTheDocument();
    expect(screen.queryByText('This class was changed by someone else. Here it is now.')).not.toBeInTheDocument();
    const kept = screen.getByRole('form', { name: 'Edit class' });
    expect(within(kept).getByLabelText('Places in the class')).toHaveValue(20);
    expect(within(kept).getByLabelText('Class title')).toHaveValue('Boxing Basics II');

    await save(kept);
    expect(posts(server.fetchMock)[2]).toMatchObject({ capacity: 20, opened: expect.objectContaining({ title: 'Boxing Basics II' }) });
    expect(await screen.findByText('Class changed.')).toBeInTheDocument();
    expect(server.stored()).toMatchObject({ title: 'Boxing Basics II', capacity: 20 });
  });

  test('control: CLASS_CHANGED with a value never sent is someone else\'s; the form is swapped for the class as it is now', async () => {
    storingServer({ landBeforeRead: false, meddle: (stored) => ({ ...stored, location: 'Back Room' }) });
    const open = await firstSaveLost({ 'Class title': 'Boxing Basics II' });
    await save(open);

    expect(await screen.findByText('This class was changed by someone else. Here it is now.')).toBeInTheDocument();
    expect(screen.queryByText(/What you typed since is still in the form/)).not.toBeInTheDocument();
    const swapped = screen.getByRole('form', { name: 'Edit class' });
    expect(within(swapped).getByLabelText('Location')).toHaveValue('Back Room');
    expect(within(swapped).getByLabelText('Places in the class')).toHaveValue(16);
  });

  test('a start the first save changed is sent as stored on the next one, not as a new change', async () => {
    const server = storingServer({ landBeforeRead: false });
    const open = await firstSaveLost({ 'Class starts': '2030-01-05T18:00', 'Class ends': '2030-01-05T19:00' });
    await save(open);
    await screen.findByText('The class shows your earlier change. What you typed since is still in the form. Save again.');

    await save(screen.getByRole('form', { name: 'Edit class' }));
    const next = posts(server.fetchMock)[2];
    const moved = parseInstantAsGymTime('2030-01-05T18:00')?.getTime();
    // Sent as the stored value (what the form now counts as opened), not as the typed text.
    expect(next.start_at).toBe((next.opened as Record<string, unknown>).start_at);
    expect(next.start_at).not.toBe('2030-01-05T18:00');
    expect(parseInstantAsGymTime(String(next.start_at))?.getTime()).toBe(moved);
    expect(next.capacity).toBe(20);
    expect(await screen.findByText('Class changed.')).toBeInTheDocument();
  });
});

/* OVERWATCH on #2761 (04:31Z): two lost replies in a row, as a Wi-Fi drop gives. Every send whose
   outcome is not known is kept, so the first, landed, is still known as the coach's own. */
describe('two lost replies in a row (OVERWATCH on #2761)', () => {
  type Stored = { title: string; start_at: string; end_at: string; location: string; capacity: number; coach_account_id: string };

  function droppingServer() {
    let stored: Stored = { ...OPENED };
    let down = false;
    let presses = 0;
    const fetchMock = installFetchMock({
      role: 'coach',
      classes: () => [classRow('c1', stored.title, { ...stored })],
      readFails: () => down,
      post: (body) => {
        presses += 1;
        if (presses === 1) {
          // Saved; then the connection drops before the reply.
          stored = { ...stored, title: String(body.title), capacity: Number(body.capacity) };
          down = true;
          return 'lost';
        }
        if (down) return 'lost'; // nothing arrives
        const opened = body.opened as Stored;
        if (opened.title !== stored.title || opened.capacity !== stored.capacity || opened.location !== stored.location) {
          return { status: 409, body: { error: 'This class was changed by someone else. Here it is now.', code: 'CLASS_CHANGED', class_id: 'c1', current: stored } };
        }
        stored = { ...stored, title: String(body.title), capacity: Number(body.capacity), location: String(body.location) };
        return { status: 200, body: { ok: true, class_id: 'c1', changed: true, moved_up: 0 } };
      },
    });
    return { fetchMock, stored: () => stored, back: () => { down = false; } };
  }

  const READ_FAILED = 'Not known whether the change was saved: the schedule could not be read again. Check the class before trying again.';

  async function twoLostSaves() {
    await renderPage();
    const form = openEdit('Boxing Basics');
    fireEvent.change(within(form).getByLabelText('Class title'), { target: { value: 'Boxing Basics II' } });
    await save(form); // 1: saved, reply lost, read fails
    await screen.findByText(READ_FAILED);
    const open = screen.getByRole('form', { name: 'Edit class' });
    fireEvent.change(within(open).getByLabelText('Places in the class'), { target: { value: '20' } });
    await save(screen.getByRole('form', { name: 'Edit class' })); // 2: nothing arrives, read fails
    await screen.findByText(READ_FAILED);
  }

  test('steps 1-3: Save once the connection is back answers CLASS_CHANGED with the first change; the form keeps the 20, and the next Save stores title and 20', async () => {
    const server = droppingServer();
    await twoLostSaves();
    server.back();
    await save(screen.getByRole('form', { name: 'Edit class' })); // 3

    expect(await screen.findByText('The class shows your earlier change. What you typed since is still in the form. Save again.')).toBeInTheDocument();
    expect(screen.queryByText('This class was changed by someone else. Here it is now.')).not.toBeInTheDocument();
    const kept = screen.getByRole('form', { name: 'Edit class' });
    expect(within(kept).getByLabelText('Places in the class')).toHaveValue(20);

    await save(kept);
    expect(await screen.findByText('Class changed.')).toBeInTheDocument();
    expect(server.stored()).toMatchObject({ title: 'Boxing Basics II', capacity: 20 });
  });

  test('the same with "Read the schedule again" between 2 and 3: the read shows the first change, the form is kept, and Save stores title and 20', async () => {
    const server = droppingServer();
    await twoLostSaves();
    server.back();
    await act(async () => {
      fireEvent.click(within(screen.getByRole('form', { name: 'Edit class' })).getByRole('button', { name: 'Read the schedule again' }));
    });
    expect(await screen.findByText('The schedule was read again: the class shows your earlier change. What you typed since is still in the form.')).toBeInTheDocument();
    const kept = screen.getByRole('form', { name: 'Edit class' });
    expect(within(kept).getByLabelText('Places in the class')).toHaveValue(20);

    await save(kept); // 3
    expect(await screen.findByText('Class changed.')).toBeInTheDocument();
    expect(screen.queryByText('This class was changed by someone else. Here it is now.')).not.toBeInTheDocument();
    expect(server.stored()).toMatchObject({ title: 'Boxing Basics II', capacity: 20 });
  });
});


describe('the Edit class coach list reads no two options the same', () => {
  const member = (account_id: string, extra: Record<string, unknown> = {}) => ({
    account_id, role: 'coach', staff_display_name: null, active_flag: true, membership_active: true, ...extra,
  });

  const optionsFor = async (members: unknown[]) => {
    installFetchMock({ role: 'organization_admin', members, classes: () => [classRow('c1', 'Boxing Basics')] });
    await renderPage();
    const picker = await within(openEdit('Boxing Basics')).findByLabelText('Class coach');
    await within(picker).findAllByRole('option', { name: /Dave|Your coach/ });
    return within(picker).getAllByRole('option').map((option) => option.textContent);
  };

  test("an inactive class coach and an active one whose logins differ only by a +tag are numbered", async () => {
    expect(await optionsFor([
      member('account-coach', { login_email: 'dave@gym.example', active_flag: false, created_at: '2026-01-15T17:00:00.000Z' }),
      member('account-coach-2', { login_email: 'dave+test@gym.example', created_at: '2026-03-02T17:00:00.000Z' }),
    ])).toEqual(['Coach Dave (1 of 2, added Jan 15, 2026)', 'Coach Dave (2 of 2, added Mar 2, 2026)']);
  });

  test('a class coach who has left the gym is not named by the typed name', async () => {
    expect(await optionsFor([
      member('account-coach', { login_email: 'dave@gym.example', staff_display_name: 'Typed Old', membership_active: false }),
      member('account-coach-2', { login_email: 'pat@gym.example' }),
    ])).toEqual(['Coach Dave', 'Coach Pat']);
  });

  test('a stored address or account id is never an option label', async () => {
    const labels = await optionsFor([
      member('account-coach', { login_email: 'dave@gym.example', staff_display_name: 'someone@gym.example' }),
      member('account-coach-2', { staff_display_name: 'account-coach-2' }),
    ]);
    expect(labels).toEqual(['Coach Dave', 'Your coach']);
  });
});
