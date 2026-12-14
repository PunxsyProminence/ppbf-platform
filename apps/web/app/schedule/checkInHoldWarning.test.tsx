/**
 * @jest-environment jsdom
 */

// OD-2026-10-06-024 ruling 1, "Warn only, both places": an active training hold
// does not stop an attendance check-in, and the staff member who just marked the
// athlete is told, beside the register's Save button. The scheduler route
// sends `hold_warning` to a coach or organization admin only; this proves the
// screen half -- the check-in's success still shows, the hold facts appear in
// the document next to it, and an answer without a hold adds nothing.
//
// Pinned on the rendered DOM (jsdom): the words are in the document. How they
// look has not been checked; that needs a signed-in view on staging.

import '@testing-library/jest-dom';

import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { readonly href: string; readonly children: ReactNode }) => <a href={href}>{children}</a>,
}));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
}));

import SchedulerPage from './page';

const classes = [
  {
    class_id: 'class-1',
    title: 'Morning Fundamentals',
    start_at: '2026-08-03T13:00:00.000Z',
    end_at: '2026-08-03T14:00:00.000Z',
    location: 'Main Floor',
    capacity: 16,
    coach_account_id: 'account-coach',
    status: 'open',
    registered_count: 2,
  },
];

const athletes = [
  { athlete_id: 'athlete-1', full_name: 'First Athlete' },
  { athlete_id: 'athlete-2', full_name: 'Second Athlete' },
];

const HOLD_WARNING = {
  hold_id: 'hold-1',
  scope: 'all_training',
  reason_category: 'administrative',
  athlete_explanation: 'Training is paused while we sort out paperwork.',
  lift_condition_text: 'Bring the signed waiver.',
  expires_at: null,
};

function jsonResponse(payload: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(payload) } as Response);
}

function installFetchMock(checkInAnswer: Record<string, unknown>): jest.Mock {
  const fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);

    if (url.endsWith('/api/pilot/auth/session')) {
      return jsonResponse({ authenticated: true, role: 'coach', athlete_id: null });
    }
    if (url.endsWith('/api/pilot/athletes/list')) {
      return jsonResponse({ items: athletes });
    }
    if (url.split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { action?: string };
      if (body.action === 'attendance_checkin') {
        return jsonResponse({ ok: true, class_id: 'class-1', athlete_id: 'athlete-1', ...checkInAnswer });
      }
      throw new Error(`Unexpected POST action: ${body.action}`);
    }
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      return jsonResponse({ ok: true, role: 'coach', classes, registrations: [], coaching_requests: [], attendance: [] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });

  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function checkIn(): Promise<void> {
  render(<SchedulerPage />);
  await screen.findByText('Class Schedule');
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
  await screen.findByText('Attendance saved.');
}

describe('attendance check-in on a held athlete', () => {
  // The staff register opens only on a class of the gym's day (SCHED-2 32C-F1), so the clock is
  // pinned to the fixture class's day, while it runs.
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.parse('2026-08-03T13:30:00.000Z'), advanceTimers: true });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('the check-in still succeeds and the hold facts appear beside the button', async () => {
    installFetchMock({ hold_warning: HOLD_WARNING });

    await checkIn();

    const button = screen.getByRole('button', { name: 'Save' });
    const card = button.closest('article') as HTMLElement;
    const notice = (await screen.findAllByRole('status')).find((el) => el.textContent?.includes('Active Training Hold'));
    expect(notice).toBeDefined();
    // Beside the action it belongs to, not in a banner somewhere else.
    expect(card).toContainElement(notice as HTMLElement);
    expect(notice).toHaveTextContent('Training Hold on ALL TRAINING for this athlete (paperwork or admin).');
    expect(notice).toHaveTextContent('The check-in was NOT blocked.');
    expect(notice).toHaveTextContent('Training is paused while we sort out paperwork.');
    expect(notice).toHaveTextContent('To lift it: Bring the signed waiver.');
    // Nothing disabled and nothing to confirm.
    expect(button).toBeEnabled();
    expect(screen.queryByText(/are you sure/i)).toBeNull();
  });

  test('a hold written without a lift condition says so rather than inventing one', async () => {
    installFetchMock({ hold_warning: { ...HOLD_WARNING, lift_condition_text: '' } });

    await checkIn();

    const notice = (await screen.findAllByRole('status')).find((el) => el.textContent?.includes('Active Training Hold'));
    expect(notice).toHaveTextContent('To lift it: not written down — ask whoever placed the hold.');
  });

  test('no hold: the check-in shows its success and nothing about a hold', async () => {
    installFetchMock({});

    await checkIn();

    expect(screen.queryByText(/training hold/i)).toBeNull();
    expect(screen.queryByText(/NOT blocked/)).toBeNull();
  });

  test('a hold that could not be read is said to be unknown, never "no hold"', async () => {
    installFetchMock({ hold_warning: 'unreadable' });

    await checkIn();

    await waitFor(() => expect(screen.getByText(/Training hold: could not be read/)).toBeInTheDocument());
    expect(screen.getByText(/The check-in was saved/)).toBeInTheDocument();
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });

  test('a hold_warning this screen cannot read is never drawn as a hold, and never as "no hold"', async () => {
    installFetchMock({ hold_warning: { scope: 'made_up', reason_category: 'x', athlete_explanation: 'y' } });

    await checkIn();

    expect(screen.getByText(/Training hold: could not be read/)).toBeInTheDocument();
    expect(screen.queryByText('Active Training Hold')).toBeNull();
  });

  test('the warning does not stand over a different athlete once the coach picks one', async () => {
    installFetchMock({ hold_warning: HOLD_WARNING });

    await checkIn();
    expect(await screen.findByText('Active Training Hold')).toBeInTheDocument();

    const picker = screen.getByRole('button', { name: 'Save' }).closest('article')!.querySelectorAll('select')[1];
    fireEvent.change(picker, { target: { value: 'athlete-2' } });

    await waitFor(() => expect(screen.queryByText('Active Training Hold')).toBeNull());
  });

  test('a late answer for athlete A is never drawn under athlete B, who was picked while it was in flight', async () => {
    const fetchMock = installFetchMock({});
    let releasePost: (response: Response) => void = () => undefined;
    const answered = new Promise<Response>((resolve) => {
      releasePost = resolve;
    });
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') return answered;
      return original(input, init);
    });

    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    const button = await screen.findByRole('button', { name: 'Save' });
    fireEvent.click(button); // athlete-1 is selected; the POST is now in flight

    const picker = button.closest('article')!.querySelectorAll('select')[1];
    fireEvent.change(picker, { target: { value: 'athlete-2' } });
    releasePost(await jsonResponse({ ok: true, class_id: 'class-1', athlete_id: 'athlete-1', hold_warning: HOLD_WARNING }));
    await waitFor(() => expect(button).toBeEnabled());

    // A's hold is not on B's screen...
    expect(screen.queryByText('Active Training Hold')).toBeNull();

    // ...and comes back with A.
    fireEvent.change(picker, { target: { value: 'athlete-1' } });
    expect(await screen.findByText('Active Training Hold')).toBeInTheDocument();
  });

  test('the warning does not outlive the next action', async () => {
    const fetchMock = installFetchMock({ hold_warning: HOLD_WARNING });

    await checkIn();
    expect(await screen.findByText('Active Training Hold')).toBeInTheDocument();

    // The next check-in is for an athlete who is not held.
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, role: 'coach', athlete_id: null });
      if (url.endsWith('/api/pilot/athletes/list')) return jsonResponse({ items: athletes });
      if (url.split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') {
        return jsonResponse({ ok: true, class_id: 'class-1', athlete_id: 'athlete-1' });
      }
      return jsonResponse({ ok: true, role: 'coach', classes, registrations: [], coaching_requests: [], attendance: [] });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByText('Active Training Hold')).toBeNull());
  });
});
