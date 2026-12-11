/**
 * @jest-environment jsdom
 */

// SCHED-1 PR c (22B-F1, Overwatch GO on #2597: Q1 = A, Q2 = A). The admin's
// approve form books a private session: a start that defaults to the family's
// preferred time (on the gym's clock), a length that defaults to 60 minutes
// and a location that has no default and is required. The route's half is
// pinned in app/api/pilot/scheduler/coachingRequestApproveBooks.test.ts.

import '@testing-library/jest-dom';

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { readonly href: string; readonly children: ReactNode }) => <a href={href}>{children}</a>,
}));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
}));

import SchedulerPage from './page';

const MEMBERS = [
  { account_id: 'acct-jane', login_email: 'jane.doe@gym.example', role: 'coach', active_flag: true, membership_active: true },
];

// 15:00Z on 1 Jan 2099 is 10:00 am at the gym (EST); 22:00Z on 1 Jul 2099 is
// 6:00 pm (EDT).
const WINTER = { request_id: 'req-winter', athlete_id: 'athlete-1', preferred_at: '2099-01-01T15:00:00.000Z', goals: 'Footwork', status: 'pending', created_at: '2026-10-01T00:00:00.000Z' };
const SUMMER = { request_id: 'req-summer', athlete_id: 'athlete-1', preferred_at: '2099-07-01T22:00:00.000Z', goals: 'Defence', status: 'pending', created_at: '2026-10-01T00:00:00.000Z' };

type PostAnswer = { ok: boolean; body: Record<string, unknown> };

function installFetchMock(requests: unknown[], answer: PostAnswer = { ok: true, body: { ok: true } }): jest.Mock {
  const fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (payload: unknown, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(payload) } as Response);

    if (url.endsWith('/api/pilot/auth/session')) return json({ authenticated: true, role: 'organization_admin', athlete_id: null });
    if (url.endsWith('/api/pilot/athletes/list')) return json({ items: [{ athlete_id: 'athlete-1', full_name: 'My Athlete' }] });
    if (url.endsWith('/api/pilot/admin/staff')) return json({ ok: true, members: MEMBERS });
    if (url.endsWith('/api/pilot/scheduler') && init?.method === 'POST') return json(answer.body, answer.ok);
    if (url.endsWith('/api/pilot/scheduler')) {
      return json({ ok: true, role: 'organization_admin', classes: [], registrations: [], coaching_requests: requests, attendance: [] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function posts(fetchMock: jest.Mock): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([url, init]) => String(url).endsWith('/api/pilot/scheduler') && (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

const field = (label: string, requestId: string) => screen.getByLabelText(label, { selector: `#approve-${label === 'Session starts' ? 'start' : label === 'Length (minutes)' ? 'length' : 'location'}-${requestId}` });

async function renderWith(requests: unknown[], answer?: PostAnswer) {
  const fetchMock = installFetchMock(requests, answer);
  render(<SchedulerPage />);
  await screen.findByText('Class Schedule');
  const picker = await screen.findByLabelText(/Coach to assign/);
  // Wait for the coach list, then choose the coach.
  await screen.findAllByRole('option', { name: 'Coach Jane Doe' });
  fireEvent.change(picker, { target: { value: 'acct-jane' } });
  return fetchMock;
}

const pressApprove = () => act(async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Approve & Assign' }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the approve form books a session (SCHED-1 22B-F1)', () => {
  test('the start defaults to the preferred time on the gym clock, the length to 60, and the location is empty', async () => {
    installFetchMock([WINTER, SUMMER]);
    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    await screen.findAllByLabelText(/Coach to assign/);

    expect(field('Session starts', 'req-winter')).toHaveValue('2099-01-01T10:00');
    expect(field('Session starts', 'req-summer')).toHaveValue('2099-07-01T18:00');
    expect(field('Length (minutes)', 'req-winter')).toHaveValue(60);
    expect(field('Location', 'req-winter')).toHaveValue('');
  });

  test('approve sends the start, the length and the location the admin gives', async () => {
    const fetchMock = await renderWith([WINTER]);

    fireEvent.change(field('Session starts', 'req-winter'), { target: { value: '2099-01-02T17:30' } });
    fireEvent.change(field('Length (minutes)', 'req-winter'), { target: { value: '90' } });
    fireEvent.change(field('Location', 'req-winter'), { target: { value: '  Ring 2 ' } });
    await pressApprove();

    expect(posts(fetchMock)).toEqual([{
      action: 'review_coaching_request',
      request_id: 'req-winter',
      decision: 'approve',
      assigned_coach_account_id: 'acct-jane',
      start_at: '2099-01-02T17:30',
      length_minutes: 90,
      location: 'Ring 2',
    }]);
    expect(await screen.findByText('Coaching request approved. The session is on the schedule.')).toBeInTheDocument();
  });

  test('with no location the form asks for one and sends nothing', async () => {
    const fetchMock = await renderWith([WINTER]);

    await pressApprove();

    expect(await screen.findByText('Enter where the session is first.')).toBeInTheDocument();
    expect(posts(fetchMock)).toEqual([]);
  });

  test.each([['0'], [''], ['1.5'], ['abc'], ['481']])('a length of "%s" is refused on the form and nothing is sent', async (length) => {
    const fetchMock = await renderWith([WINTER]);

    fireEvent.change(field('Location', 'req-winter'), { target: { value: 'Ring 2' } });
    fireEvent.change(field('Length (minutes)', 'req-winter'), { target: { value: length } });
    await pressApprove();

    expect(await screen.findByText('Enter the session length in whole minutes, up to 480.')).toBeInTheDocument();
    expect(posts(fetchMock)).toEqual([]);
  });

  test('with the start cleared the form asks for one and sends nothing', async () => {
    const fetchMock = await renderWith([WINTER]);

    fireEvent.change(field('Location', 'req-winter'), { target: { value: 'Ring 2' } });
    fireEvent.change(field('Session starts', 'req-winter'), { target: { value: '' } });
    await pressApprove();

    expect(await screen.findByText('Enter when the session starts first.')).toBeInTheDocument();
    expect(posts(fetchMock)).toEqual([]);
  });

  test("a hold's refusal shows the hold's words (Q2 = A)", async () => {
    await renderWith([WINTER], {
      ok: false,
      body: {
        error: 'Training hold: registration is paused for this athlete',
        athlete_explanation: 'Rest until the doctor says yes.',
        lift_condition: 'A note from the doctor.',
      },
    });

    fireEvent.change(field('Location', 'req-winter'), { target: { value: 'Ring 2' } });
    await pressApprove();

    expect(await screen.findByText('Training hold: registration is paused for this athlete')).toBeInTheDocument();
    expect(screen.getByText('Why: Rest until the doctor says yes.')).toBeInTheDocument();
    expect(screen.getByText(/To lift it: A note from the doctor\./)).toBeInTheDocument();
  });

  test('two pending requests keep their own fields', async () => {
    const fetchMock = installFetchMock([WINTER, SUMMER]);
    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    await screen.findAllByRole('option', { name: 'Coach Jane Doe' });

    fireEvent.change(field('Location', 'req-winter'), { target: { value: 'Ring 2' } });
    expect(field('Location', 'req-summer')).toHaveValue('');
    const [, summerPicker] = screen.getAllByLabelText(/Coach to assign/);
    fireEvent.change(summerPicker, { target: { value: 'acct-jane' } });
    fireEvent.change(field('Location', 'req-summer'), { target: { value: 'Mat room' } });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Approve & Assign' })[1]);
    });

    expect(posts(fetchMock)).toEqual([expect.objectContaining({
      request_id: 'req-summer', start_at: '2099-07-01T18:00', length_minutes: 60, location: 'Mat room',
    })]);
  });
});
