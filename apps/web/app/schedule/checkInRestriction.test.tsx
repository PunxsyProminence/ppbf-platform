/**
 * @jest-environment jsdom
 */

// RESTRICT-1 (REVIEW-3P 18B-F1; Overwatch GO on #2691): a USA Boxing medical
// restriction in force at class check-in is named beside the Save button, with
// the Restricted mark, the way a hold is ("Warn only, both places"). The
// scheduler route sends `restriction_note` to staff only. Pinned on the
// rendered DOM (jsdom); the harness is checkInHoldWarning.test.tsx's.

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

const IN_FORCE = { on_file: true, minimum_end_date: '2026-12-20', release_needed: true };

describe('attendance check-in on a restricted athlete', () => {
  // The staff register opens only on a class of the gym's day (SCHED-2 32C-F1), so the clock is
  // pinned to the fixture class's day, while it runs.
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.parse('2026-08-03T13:30:00.000Z'), advanceTimers: true });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('the check-in still succeeds, and the restriction is named beside the button with the Restricted mark', async () => {
    installFetchMock({ restriction_note: IN_FORCE });

    await checkIn();

    const button = screen.getByRole('button', { name: 'Save' });
    const notice = await screen.findByTestId('check-in-restriction');
    expect(button.closest('article')).toContainElement(notice);
    expect(notice).toHaveTextContent('USA Boxing medical restriction on file');
    expect(notice).toHaveTextContent('No sparring until Dec 20, 2026 has passed and a physician’s release is on file. The check-in was NOT blocked.');
    expect(notice.querySelector('[data-testid="restricted-mark"]')).not.toBeNull();
    expect(notice.innerHTML).not.toMatch(/--locked|✕/);
    expect(button).toBeEnabled();
  });

  test('a release on file: the line drops the release clause', async () => {
    installFetchMock({ restriction_note: { ...IN_FORCE, release_needed: false } });
    await checkIn();
    expect(await screen.findByTestId('check-in-restriction')).toHaveTextContent('No sparring until Dec 20, 2026 has passed. The check-in was NOT blocked.');
  });

  test('beyond reach: on file, and the dates are not shown', async () => {
    installFetchMock({ restriction_note: { on_file: true, details_withheld: true } });
    await checkIn();
    const notice = await screen.findByTestId('check-in-restriction');
    expect(notice).toHaveTextContent('The end date and release are not shown to you here.');
    expect(notice).not.toHaveTextContent(/2026/);
  });

  test('a read that failed, or an answer this screen cannot read, is unknown, never "none"', async () => {
    installFetchMock({ restriction_note: 'unreadable' });
    await checkIn();
    expect(await screen.findByTestId('check-in-restriction-unread')).toHaveTextContent('whether a USA Boxing medical restriction is in force is UNKNOWN');
    expect(screen.queryByTestId('check-in-restriction')).toBeNull();
  });

  test('a malformed note is drawn as not read', async () => {
    installFetchMock({ restriction_note: { on_file: true, minimum_end_date: 'soon' } });
    await checkIn();
    expect(await screen.findByTestId('check-in-restriction-unread')).toBeInTheDocument();
  });

  test('none in force: nothing about a restriction', async () => {
    installFetchMock({});
    await checkIn();
    expect(screen.queryByText(/medical restriction/i)).toBeNull();
  });

  test('the line does not stand over a different athlete once the coach picks one', async () => {
    installFetchMock({ restriction_note: IN_FORCE });
    await checkIn();
    await screen.findByTestId('check-in-restriction');
    const picker = screen.getByRole('button', { name: 'Save' }).closest('article')!.querySelectorAll('select')[1];
    fireEvent.change(picker, { target: { value: 'athlete-2' } });
    await waitFor(() => expect(screen.queryByTestId('check-in-restriction')).toBeNull());
  });
});
