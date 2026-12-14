/**
 * @jest-environment jsdom
 */

// SCHED-2 (App Overwatch GO on #2700): private sessions on the Schedule.
// - 31B-F1: the staff "Who is here" picker never opens on a private session; it stays in the list,
//   and with nothing chosen no register can be saved.
// - 31B-F2: staff read the athlete's name with the time; a family's Approved line reads the booked
//   time; a family reads its own private session as the stored title, with no name added.
// - 31B-F5: an answer to Approve & Assign that did not come back reads the schedule again.
// The server half (nothing new reaches another family or the public wall) is pinned in
// src/server/pilot/schedulerCancelClass.pg.test.ts (SCHED-2 31B-F2 case).

import '@testing-library/jest-dom';

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { readonly href: string; readonly children: ReactNode }) => <a href={href}>{children}</a>,
}));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
}));

import SchedulerPage from './page';

// The gym keeps America/New_York time: 21:55Z on 21 Oct 2026 is 5:55 PM there (EDT).
const NOW = Date.parse('2026-10-21T21:55:00.000Z');

const PRIVATE_5PM = {
  class_id: 'class-private', title: 'Private session', start_at: '2026-10-21T21:00:00.000Z', end_at: '2026-10-21T22:00:00.000Z',
  location: 'Ring 2', capacity: 1, coach_account_id: 'acct-jane', status: 'full', registered_count: 1, coaching_request_id: 'req-1',
};
const YOUTH_6PM = {
  class_id: 'class-6pm', title: 'Youth Boxing', start_at: '2026-10-21T22:00:00.000Z', end_at: '2026-10-21T23:00:00.000Z',
  location: 'Main Floor', capacity: 16, coach_account_id: 'acct-jane', status: 'open', registered_count: 0, coaching_request_id: null,
};
// Asked for 10:00 AM (14:00Z); booked by the office for 5:00 PM.
const APPROVED = {
  request_id: 'req-1', athlete_id: 'athlete-1', preferred_at: '2026-10-21T14:00:00.000Z', goals: 'Footwork',
  status: 'approved', assigned_coach_account_id: 'acct-jane', assigned_coach_name: 'Coach Jane', created_at: '2026-10-01T00:00:00.000Z',
};
const PENDING = { ...APPROVED, status: 'pending', assigned_coach_account_id: null, assigned_coach_name: null };

const MEMBERS = [
  { account_id: 'acct-jane', login_email: 'jane.doe@gym.example', role: 'coach', active_flag: true, membership_active: true },
];

type Role = 'organization_admin' | 'coach' | 'parent';
type SchedulerState = { classes: unknown[]; coaching_requests: unknown[] } | 'fails';
// What the POST does: answer with this body, answer with a page that is not the app's (a gateway),
// or never answer (the browser's own network failure).
type PostAnswer = { kind: 'json'; ok: boolean; body: Record<string, unknown> } | { kind: 'gateway' } | { kind: 'lost' };

function installFetchMock(role: Role, states: SchedulerState[], answer: PostAnswer = { kind: 'json', ok: true, body: { ok: true } }) {
  let reads = 0;
  const fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (payload: unknown, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(payload) } as Response);
    if (url.endsWith('/api/pilot/auth/session')) return json({ authenticated: true, role, athlete_id: null });
    if (url.endsWith('/api/pilot/athletes/list')) return json({ items: [{ athlete_id: 'athlete-1', full_name: 'My Athlete' }] });
    if (url.endsWith('/api/pilot/admin/staff')) return json({ ok: true, members: MEMBERS });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') {
      if (answer.kind === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (answer.kind === 'gateway') return Promise.resolve({ ok: false, json: () => Promise.reject(new SyntaxError('not json')) } as unknown as Response);
      return json(answer.body, answer.ok);
    }
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      const state = states[Math.min(reads, states.length - 1)];
      reads += 1;
      if (state === 'fails') return json({ error: 'The schedule could not be loaded just now.' }, false);
      return json({ ok: true, role, registrations: [], attendance: [], ...state });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, reads: () => reads };
}

function posts(fetchMock: jest.Mock): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([url, init]) => String(url).split('?')[0].endsWith('/api/pilot/scheduler') && (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

const card = (title: string | RegExp) => {
  const found = screen.getAllByText(title).map((node) => node.closest('div[class*="mat-leather--raised"]')).find(Boolean);
  if (!found) throw new Error(`no class card for ${String(title)}`);
  return found as HTMLElement;
};

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, advanceTimers: true });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('31B-F1: the staff picker does not open on a private session', () => {
  test.each([['organization_admin' as const], ['coach' as const]])('as %s at 5:55, the 6 PM class, with the private session still listed', async (role) => {
    installFetchMock(role, [{ classes: [PRIVATE_5PM, YOUTH_6PM], coaching_requests: [APPROVED] }]);
    render(<SchedulerPage />);
    const picker = (await screen.findByLabelText('Class')) as HTMLSelectElement;
    expect(picker.value).toBe('class-6pm');
    expect(within(picker).getByRole('option', { name: /^Private session: My Athlete, 5:00 PM/ })).toBeInTheDocument();
  });

  test('with only a private session, nothing is chosen and no register can be saved', async () => {
    const { fetchMock } = installFetchMock('organization_admin', [{ classes: [PRIVATE_5PM], coaching_requests: [APPROVED] }]);
    render(<SchedulerPage />);
    const picker = (await screen.findByLabelText('Class')) as HTMLSelectElement;
    expect(picker.value).toBe('');
    expect(within(picker).getByRole('option', { name: 'Choose a class' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Athlete to mark')).not.toBeInTheDocument();
    expect(posts(fetchMock)).toEqual([]);
    // The coach can still choose it by hand.
    fireEvent.change(picker, { target: { value: 'class-private' } });
    expect(picker.value).toBe('class-private');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});

describe('32C-F1: a day with only private sessions', () => {
  // An earlier day's group class and a later one: neither is today's.
  const YESTERDAY_6PM = { ...YOUTH_6PM, class_id: 'class-yesterday', start_at: '2026-10-20T22:00:00.000Z', end_at: '2026-10-20T23:00:00.000Z' };
  const TOMORROW_6PM = { ...YOUTH_6PM, class_id: 'class-tomorrow', start_at: '2026-10-22T22:00:00.000Z', end_at: '2026-10-22T23:00:00.000Z' };

  test.each([['organization_admin' as const], ['coach' as const]])('as %s, nothing is chosen, the picker asks, and no Save shows', async (role) => {
    const { fetchMock } = installFetchMock(role, [{ classes: [YESTERDAY_6PM, PRIVATE_5PM, TOMORROW_6PM], coaching_requests: [APPROVED] }]);
    render(<SchedulerPage />);
    const picker = (await screen.findByLabelText('Class')) as HTMLSelectElement;
    expect(picker.value).toBe('');
    expect(within(picker).getByRole('option', { name: 'Choose a class' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(posts(fetchMock)).toEqual([]);
    // Every class stays offered.
    expect(Array.from(picker.options).map((option) => option.value)).toEqual(['', 'class-yesterday', 'class-private', 'class-tomorrow']);
  });
});

describe('31B-F2: whose private session it is, and when', () => {
  test('staff read the athlete name with the time in the class box, and the booked time on the request', async () => {
    installFetchMock('organization_admin', [{ classes: [PRIVATE_5PM, YOUTH_6PM], coaching_requests: [APPROVED] }]);
    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    await screen.findAllByText('Youth Boxing');
    expect(card('Private session: My Athlete, 5:00 PM')).toBeInTheDocument();
    expect(screen.getByText(/Booked: .*5:00 PM/)).toBeInTheDocument();
    expect(screen.queryByText(/Preferred: /)).not.toBeInTheDocument();
  });

  test('a name not in the athlete list is never shown as an id', async () => {
    installFetchMock('organization_admin', [{ classes: [PRIVATE_5PM], coaching_requests: [{ ...APPROVED, athlete_id: 'athlete-unknown' }] }]);
    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    await screen.findAllByText('Private session: athlete name not available, 5:00 PM');
    const box = card('Private session: athlete name not available, 5:00 PM');
    expect(box.textContent).not.toContain('athlete-unknown');
    const picker = screen.getByLabelText('Class') as HTMLSelectElement;
    expect(picker.textContent).not.toContain('athlete-unknown');
  });

  test('a family reads its own private session by the stored title, with no name, and its Approved line reads the booked time', async () => {
    installFetchMock('parent', [{ classes: [PRIVATE_5PM, YOUTH_6PM], coaching_requests: [APPROVED] }]);
    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    await screen.findAllByText('Youth Boxing');
    const privateCard = card('Private session');
    expect(within(privateCard).getByText('Private session')).toBeInTheDocument();
    expect(screen.queryByText(/^Private session:/)).not.toBeInTheDocument();
    expect(screen.getByText(/Booked: .*5:00 PM/)).toBeInTheDocument();
    expect(screen.queryByText(/Preferred: .*10:00 AM/)).not.toBeInTheDocument();
  });

  test('a request not yet approved keeps its preferred time (the control)', async () => {
    installFetchMock('parent', [{ classes: [YOUTH_6PM], coaching_requests: [PENDING] }]);
    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    expect(await screen.findByText(/Preferred: .*10:00 AM/)).toBeInTheDocument();
    expect(screen.queryByText(/Booked: /)).not.toBeInTheDocument();
  });
});

describe('31B-F5: an answer to Approve & Assign that did not come back reads the schedule again', () => {
  async function approve(answer: PostAnswer, after: SchedulerState = { classes: [{ ...PRIVATE_5PM }, YOUTH_6PM], coaching_requests: [APPROVED] }) {
    const mock = installFetchMock('organization_admin', [
      { classes: [YOUTH_6PM], coaching_requests: [PENDING] },
      // What the schedule holds afterwards: by default, the approval landed.
      after,
    ], answer);
    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    const coach = await screen.findByLabelText(/Coach to assign/);
    await screen.findAllByRole('option', { name: 'Coach Jane Doe' });
    fireEvent.change(coach, { target: { value: 'acct-jane' } });
    fireEvent.change(screen.getByLabelText('Location', { selector: '#approve-location-req-1' }), { target: { value: 'Ring 2' } });
    const readsBefore = mock.reads();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Approve & Assign' }));
    });
    return { ...mock, readsBefore };
  }

  test.each([
    ['the request never answered', { kind: 'lost' } as PostAnswer],
    ['a gateway page answered', { kind: 'gateway' } as PostAnswer],
  ])('%s: the page reads it again, shows the session booked, and drops the "did not go through" line', async (_label, answer) => {
    const { fetchMock, reads, readsBefore } = await approve(answer);
    expect(posts(fetchMock)).toHaveLength(1);
    expect(await screen.findByText(/Booked: .*5:00 PM/)).toBeInTheDocument();
    expect(reads()).toBe(readsBefore + 1);
    // Round 32, 31B-F5 what remains: the red line no longer stands beside a request that reads Booked.
    expect(screen.queryByText('That did not go through. Check the schedule before trying again.')).not.toBeInTheDocument();
  });

  test('when the schedule read again still shows the request pending, the words stay (the control)', async () => {
    const { reads, readsBefore } = await approve({ kind: 'lost' }, { classes: [YOUTH_6PM], coaching_requests: [PENDING] });
    expect(reads()).toBe(readsBefore + 1);
    expect(screen.getByText('That did not go through. Check the schedule before trying again.')).toBeInTheDocument();
    expect(screen.getByText(/Preferred: .*10:00 AM/)).toBeInTheDocument();
  });

  test('when that read fails too, the page keeps what it showed and the words stay', async () => {
    const { reads, readsBefore } = await approve({ kind: 'lost' }, 'fails');
    expect(reads()).toBe(readsBefore + 1);
    expect(screen.getByText('That did not go through. Check the schedule before trying again.')).toBeInTheDocument();
    expect(screen.queryByText('The schedule could not be loaded just now.')).not.toBeInTheDocument();
    expect(screen.queryByText('Coaching requests could not be loaded just now.')).not.toBeInTheDocument();
    expect(screen.getByText(/Preferred: .*10:00 AM/)).toBeInTheDocument();
    expect(screen.getAllByText('Youth Boxing').length).toBeGreaterThan(0);
  });

  test('a refusal in the app\'s own words is an answer: no extra read (the control)', async () => {
    const { reads, readsBefore } = await approve({ kind: 'json', ok: false, body: { error: 'That start time has already passed. Choose a later time.' } });
    expect(await screen.findByText('That start time has already passed. Choose a later time.')).toBeInTheDocument();
    expect(reads()).toBe(readsBefore);
  });
});
