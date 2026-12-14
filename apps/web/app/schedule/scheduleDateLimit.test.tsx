/**
 * @jest-environment jsdom
 */

// SCHEDWIN-1 (App Overwatch GO on #2770): /schedule reads the last 14 gym days and on at once,
// and the whole history when "Show older classes" is pressed. A limited list never says "none"
// about days it did not read, the records section stays for an adult whose records may be older,
// an approved request whose session is older says where its booked time is, and once the older
// classes were asked for, every later read of the visit asks for all of them.

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { readonly href: string; readonly children: ReactNode }) => <a href={href}>{children}</a>,
}));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
}));

import SchedulerPage from './page';

// 17:00Z on 14 Dec 2026 is noon at the gym (EST). Fourteen gym days back is 30 November.
const NOW = Date.parse('2026-12-14T17:00:00.000Z');
const LIMIT_DAY = '2026-11-30';
const LIMIT_WORDS = 'November 30, 2026';

const OLD_CLASS = {
  class_id: 'class-old', title: 'Old Youth Boxing', start_at: '2026-10-01T22:00:00.000Z', end_at: '2026-10-01T23:00:00.000Z',
  location: 'Main Floor', capacity: 16, coach_account_id: 'acct-coach', status: 'open', registered_count: 1, coaching_request_id: null,
};
const OLD_PRIVATE = {
  ...OLD_CLASS, class_id: 'class-old-private', title: 'Private session', capacity: 1, registered_count: 1, coaching_request_id: 'req-1',
  start_at: '2026-10-05T21:00:00.000Z', end_at: '2026-10-05T22:00:00.000Z',
};
const RECENT_CLASS = {
  ...OLD_CLASS, class_id: 'class-recent', title: 'Recent Youth Boxing', start_at: '2026-12-10T22:00:00.000Z', end_at: '2026-12-10T23:00:00.000Z',
};
// Preferred 10:00 AM on 3 Oct; booked by the office for 5:00 PM on 5 Oct.
const APPROVED = {
  request_id: 'req-1', athlete_id: 'athlete-1', preferred_at: '2026-10-03T14:00:00.000Z', goals: 'Footwork',
  status: 'approved', assigned_coach_name: 'Coach Jane', created_at: '2026-09-28T00:00:00.000Z',
};

type Role = 'coach' | 'athlete';
type Answer = { classes: unknown[]; coaching_requests?: unknown[]; viewer_is_adult?: boolean } | 'fails';

/** The limited answer and the whole one, as the server would give them; `whole` may fail. */
function installFetch(role: Role, limited: Answer, whole: Answer) {
  const fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (payload: unknown, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(payload) } as Response);
    if (url.endsWith('/api/pilot/auth/session')) {
      return json({ authenticated: true, role, athlete_id: role === 'athlete' ? 'athlete-1' : null });
    }
    if (url.endsWith('/api/pilot/athletes/list')) return json({ items: [{ athlete_id: 'athlete-1', full_name: 'My Athlete' }] });
    if (url.endsWith('/api/pilot/athletes/get')) return json({ found: true, athlete: { full_name: 'My Athlete' } });
    if (url.endsWith('/api/pilot/admin/staff')) return json({ ok: true, members: [] });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler') && init?.method !== 'POST') {
      const answer = url.includes('?from=') ? limited : whole;
      if (answer === 'fails') return json({ error: 'The schedule could not be loaded just now.' }, false);
      return json({ ok: true, role, registrations: [], attendance: [], coaching_requests: [], ...answer });
    }
    return json({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

/** The query of every schedule read, in order: '' for the whole history. */
function scheduleReads(fetchMock: jest.Mock): string[] {
  return fetchMock.mock.calls
    .filter(([url, init]) => String(url).split('?')[0].endsWith('/api/pilot/scheduler') && (init as RequestInit | undefined)?.method !== 'POST')
    .map(([url]) => String(url).split('?')[1] ?? '');
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, advanceTimers: true });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('the first read asks for the last 14 gym days, says so, and "Show older classes" reads the whole history', async () => {
  const fetchMock = installFetch('coach', { classes: [RECENT_CLASS] }, { classes: [OLD_CLASS, RECENT_CLASS] });
  render(<SchedulerPage />);

  expect(await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`)).toBeInTheDocument();
  expect(scheduleReads(fetchMock)).toEqual([`from=${LIMIT_DAY}`]);
  expect(screen.queryByText(/Old Youth Boxing/)).not.toBeInTheDocument();

  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[0]);

  expect((await screen.findAllByText(/Old Youth Boxing/)).length).toBeGreaterThan(0);
  expect(scheduleReads(fetchMock)).toEqual([`from=${LIMIT_DAY}`, '']);
  expect(screen.queryByText(/from November 30, 2026 on/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show older classes' })).not.toBeInTheDocument();

  // Every later read of the visit asks for the whole history: here, coming back to the page.
  await act(async () => {
    jest.advanceTimersByTime(5_000);
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(scheduleReads(fetchMock).length).toBe(3));
  expect(scheduleReads(fetchMock)[2]).toBe('');
  expect(screen.getAllByText(/Old Youth Boxing/).length).toBeGreaterThan(0);
});

test('a limited read with no classes says so for its own days, never "No classes scheduled yet."', async () => {
  installFetch('coach', { classes: [] }, { classes: [OLD_CLASS] });
  render(<SchedulerPage />);

  expect(await screen.findByText(`No classes from ${LIMIT_WORDS} on.`)).toBeInTheDocument();
  expect(screen.queryByText('No classes scheduled yet.')).not.toBeInTheDocument();
  expect(screen.getByText(`No registration or attendance records from ${LIMIT_WORDS} on.`)).toBeInTheDocument();
  expect(screen.queryByText('No registration or attendance records visible for your role.')).not.toBeInTheDocument();
});

test('an older read that does not land keeps the limited list and says the older classes did not load', async () => {
  const fetchMock = installFetch('coach', { classes: [RECENT_CLASS] }, 'fails');
  render(<SchedulerPage />);
  await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`);

  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[0]);

  expect((await screen.findAllByText('The older classes could not be loaded just now.')).length).toBeGreaterThan(0);
  expect(screen.getByText(`Showing classes from ${LIMIT_WORDS} on.`)).toBeInTheDocument();
  expect(screen.getAllByText(/Recent Youth Boxing/).length).toBeGreaterThan(0);
  expect(screen.queryByText('No classes scheduled yet.')).not.toBeInTheDocument();
  expect(scheduleReads(fetchMock)).toEqual([`from=${LIMIT_DAY}`, '']);
});

test('an adult with no recent records still sees the records section, its dates and the way to the older ones', async () => {
  const fetchMock = installFetch('athlete', { classes: [RECENT_CLASS], viewer_is_adult: true }, { classes: [OLD_CLASS, RECENT_CLASS], viewer_is_adult: true });
  render(<SchedulerPage />);

  expect(await screen.findByText(`No registration or attendance records from ${LIMIT_WORDS} on.`)).toBeInTheDocument();
  expect(screen.getByText(`Showing records from ${LIMIT_WORDS} on.`)).toBeInTheDocument();
  // An athlete gets the button too, under the classes and under the records.
  expect(screen.getAllByRole('button', { name: 'Show older classes' })).toHaveLength(2);

  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[1]);
  await waitFor(() => expect(scheduleReads(fetchMock)).toEqual([`from=${LIMIT_DAY}`, '']));
});

test('an approved request whose session is older says where its booked time is, then "Booked" once the older classes are read', async () => {
  installFetch(
    'coach',
    { classes: [RECENT_CLASS], coaching_requests: [APPROVED] },
    { classes: [OLD_PRIVATE, RECENT_CLASS], coaching_requests: [APPROVED] },
  );
  render(<SchedulerPage />);

  expect(
    await screen.findByText(new RegExp(`Preferred: .*10:00 AM\\. A booked time before ${LIMIT_WORDS}, if it has one, shows with the older classes\\.`)),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Booked: /)).not.toBeInTheDocument();

  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[0]);

  expect(await screen.findByText(/Booked: .*5:00 PM/)).toBeInTheDocument();
  expect(screen.queryByText(/A booked time before/)).not.toBeInTheDocument();
});

test('a failed older read does not call the lists on screen out of date: they are as current as before', async () => {
  installFetch('coach', { classes: [RECENT_CLASS] }, 'fails');
  render(<SchedulerPage />);
  await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`);

  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[0]);

  expect((await screen.findAllByText('The older classes could not be loaded just now.')).length).toBe(2);
  // Read out once, not twice.
  expect(screen.getAllByRole('status').filter((node) => node.textContent === 'The older classes could not be loaded just now.')).toHaveLength(1);
  expect(screen.queryByText('The schedule could not be read again, so these records may be out of date.')).not.toBeInTheDocument();
});

test('a parent with a limited list gets the way to the older classes too', async () => {
  const fetchMock = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    const json = (payload: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(payload) } as Response);
    if (url.endsWith('/api/pilot/auth/session')) return json({ authenticated: true, role: 'parent', athlete_id: null });
    if (url.endsWith('/api/pilot/athletes/list')) return json({ items: [{ athlete_id: 'athlete-1', full_name: 'My Athlete' }] });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      return json({ ok: true, role: 'parent', registrations: [], attendance: [], coaching_requests: [], classes: url.includes('?from=') ? [RECENT_CLASS] : [OLD_CLASS, RECENT_CLASS] });
    }
    return json({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<SchedulerPage />);

  expect(await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[0]);
  expect((await screen.findAllByText(/Old Youth Boxing/)).length).toBeGreaterThan(0);
});

test('a limited answer that lands after the older classes were asked for does not take them away', async () => {
  let limitedReads = 0;
  let releaseLate: (response: Response) => void = () => {};
  const json = (payload: unknown) => ({ ok: true, json: () => Promise.resolve(payload) } as Response);
  const limited = json({ ok: true, role: 'coach', registrations: [], attendance: [], coaching_requests: [], classes: [RECENT_CLASS] });
  const fetchMock = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) return Promise.resolve(json({ authenticated: true, role: 'coach', athlete_id: null }));
    if (url.endsWith('/api/pilot/athletes/list')) return Promise.resolve(json({ items: [] }));
    if (url.endsWith('/api/pilot/admin/staff')) return Promise.resolve(json({ ok: true, members: [] }));
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      if (!url.includes('?from=')) {
        return Promise.resolve(json({ ok: true, role: 'coach', registrations: [], attendance: [], coaching_requests: [], classes: [OLD_CLASS, RECENT_CLASS] }));
      }
      limitedReads += 1;
      // The second limited read (on return to the page) is slow.
      return limitedReads === 1 ? Promise.resolve(limited) : new Promise<Response>((resolve) => { releaseLate = resolve; });
    }
    return Promise.resolve(json({}));
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<SchedulerPage />);
  await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`);

  // A read on return starts and does not answer yet; then the older classes are asked for.
  await act(async () => {
    jest.advanceTimersByTime(5_000);
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(limitedReads).toBe(2));
  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[0]);
  expect((await screen.findAllByText(/Old Youth Boxing/)).length).toBeGreaterThan(0);

  await act(async () => {
    releaseLate(limited);
  });
  expect(screen.getAllByText(/Old Youth Boxing/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/from November 30, 2026 on/)).not.toBeInTheDocument();
  expect(screen.queryByText('The schedule could not be read again, so these records may be out of date.')).not.toBeInTheDocument();
});

test('when "Show older classes" fails, a limited answer that lands after it goes up: it holds the class just saved', async () => {
  const NEW_CLASS = { ...RECENT_CLASS, class_id: 'class-new', title: 'Evening boxing', start_at: '2026-12-20T23:00:00.000Z', end_at: '2026-12-21T00:30:00.000Z' };
  let limitedReads = 0;
  let releaseReread: (response: Response) => void = () => {};
  const json = (payload: unknown, ok = true) => ({ ok, json: () => Promise.resolve(payload) } as Response);
  const answer = (classes: unknown[]) => json({ ok: true, role: 'coach', registrations: [], attendance: [], coaching_requests: [], classes });
  const fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) return Promise.resolve(json({ authenticated: true, role: 'coach', athlete_id: null }));
    if (url.endsWith('/api/pilot/athletes/list')) return Promise.resolve(json({ items: [] }));
    if (url.endsWith('/api/pilot/admin/staff')) return Promise.resolve(json({ ok: true, members: [] }));
    if (url.split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') return Promise.resolve(json({ ok: true, class_ids: ['class-new'] }));
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      if (!url.includes('?from=')) return Promise.resolve(json({ error: 'The schedule could not be loaded just now.' }, false));
      limitedReads += 1;
      // The re-read after the save is held open.
      return limitedReads === 1 ? Promise.resolve(answer([RECENT_CLASS])) : new Promise<Response>((resolve) => { releaseReread = resolve; });
    }
    return Promise.resolve(json({}));
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<SchedulerPage />);
  await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`);

  fireEvent.change(screen.getByPlaceholderText('Class title'), { target: { value: 'Evening boxing' } });
  fireEvent.change(screen.getByLabelText('Class starts'), { target: { value: '2026-12-20T18:00' } });
  fireEvent.change(screen.getByLabelText('Class ends'), { target: { value: '2026-12-20T19:30' } });
  fireEvent.change(screen.getByPlaceholderText('Location'), { target: { value: 'Main Floor' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Schedule Class' }));
  });
  await waitFor(() => expect(limitedReads).toBe(2));

  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[0]);
  expect((await screen.findAllByText('The older classes could not be loaded just now.')).length).toBeGreaterThan(0);

  await act(async () => {
    releaseReread(answer([RECENT_CLASS, NEW_CLASS]));
  });
  expect((await screen.findAllByText(/Evening boxing/)).length).toBeGreaterThan(0);
  expect(screen.getByText(`Showing classes from ${LIMIT_WORDS} on.`)).toBeInTheDocument();
  expect(screen.queryByText('The schedule could not be read again, so these records may be out of date.')).not.toBeInTheDocument();
});

test('focus goes to "Past and cancelled" when the older classes land, or to the records heading from its own button', async () => {
  installFetch('coach', { classes: [RECENT_CLASS] }, { classes: [OLD_CLASS, RECENT_CLASS] });
  const { unmount } = render(<SchedulerPage />);
  await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`);
  const classesButton = screen.getAllByRole('button', { name: 'Show older classes' })[0];
  classesButton.focus();
  fireEvent.click(classesButton);
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Past and cancelled' })).toHaveFocus());
  unmount();

  installFetch('coach', { classes: [RECENT_CLASS] }, { classes: [OLD_CLASS, RECENT_CLASS] });
  render(<SchedulerPage />);
  await screen.findByText(`Showing records from ${LIMIT_WORDS} on.`);
  const recordsButton = screen.getAllByRole('button', { name: 'Show older classes' })[1];
  recordsButton.focus();
  fireEvent.click(recordsButton);
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Registrations and attendance' })).toHaveFocus());
});

/** Install a fetch whose whole-history read is held until released. */
function installHeldOlderRead() {
  let releaseOlder: (response: Response) => void = () => {};
  const json = (payload: unknown) => ({ ok: true, json: () => Promise.resolve(payload) } as Response);
  const answer = (classes: unknown[]) => json({ ok: true, role: 'coach', registrations: [], attendance: [], coaching_requests: [], classes });
  const fetchMock = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) return Promise.resolve(json({ authenticated: true, role: 'coach', athlete_id: null }));
    if (url.endsWith('/api/pilot/athletes/list')) return Promise.resolve(json({ items: [] }));
    if (url.endsWith('/api/pilot/admin/staff')) return Promise.resolve(json({ ok: true, members: [] }));
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      if (url.includes('?from=')) return Promise.resolve(answer([RECENT_CLASS]));
      return new Promise<Response>((resolve) => { releaseOlder = resolve; });
    }
    return Promise.resolve(json({}));
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, release: () => releaseOlder(answer([OLD_CLASS, RECENT_CLASS])) };
}

test('while the older classes are read both buttons stay focusable (aria-disabled, not disabled), and a second press sends nothing', async () => {
  const { fetchMock } = installHeldOlderRead();
  render(<SchedulerPage />);
  await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`);

  const pressed = screen.getAllByRole('button', { name: 'Show older classes' })[0];
  pressed.focus();
  fireEvent.click(pressed);

  const buttons = await screen.findAllByRole('button', { name: 'Loading older classes…' });
  expect(buttons).toHaveLength(2);
  for (const button of buttons) {
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
  }
  expect(buttons[0]).toHaveFocus();

  fireEvent.click(buttons[0]);
  fireEvent.click(buttons[1]);
  await act(async () => {});
  expect(scheduleReads(fetchMock)).toEqual([`from=${LIMIT_DAY}`, '']);
});

test('the older classes landing do not take focus from someone typing in the class form', async () => {
  const { release } = installHeldOlderRead();
  render(<SchedulerPage />);
  await screen.findByText(`Showing classes from ${LIMIT_WORDS} on.`);

  fireEvent.click(screen.getAllByRole('button', { name: 'Show older classes' })[0]);
  await screen.findAllByRole('button', { name: 'Loading older classes…' });
  const title = screen.getByPlaceholderText('Class title');
  title.focus();

  await act(async () => {
    release();
  });
  expect((await screen.findAllByText(/Old Youth Boxing/)).length).toBeGreaterThan(0);
  expect(screen.getByRole('heading', { name: 'Past and cancelled' })).toBeInTheDocument();
  expect(title).toHaveFocus();
});
