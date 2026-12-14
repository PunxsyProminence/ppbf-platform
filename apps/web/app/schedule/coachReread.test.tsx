/**
 * @jest-environment jsdom
 */

// REREAD-2 (walk 20b G2): a coach's open /schedule shows an athlete's registration without a
// reload, by reading again when the screen comes back into view. Coach, admin and organization
// admin only; an athlete's or a parent's page makes no extra read. Return only, no timer.

import type { ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { readonly href: string; readonly children: ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
}));

import SchedulerPage from './page';

const klass = (registered_count: number) => ({
  class_id: 'class-1',
  title: 'Morning Fundamentals',
  start_at: '2026-08-03T13:00:00.000Z',
  end_at: '2026-08-03T14:00:00.000Z',
  location: 'Main Floor',
  capacity: 16,
  coach_account_id: 'account-coach',
  status: 'open',
  registered_count,
});

let schedulerReads: number;
let registeredCount: number;
let registrations: unknown[];

function serve(role: string) {
  schedulerReads = 0;
  registeredCount = 0;
  registrations = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const ok = (payload: unknown) => ({ ok: true, json: async () => payload }) as Response;
    if (url.endsWith('/api/pilot/auth/session')) return ok({ authenticated: true, role, athlete_id: role === 'athlete' ? 'ath-1' : null });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      schedulerReads += 1;
      return ok({ ok: true, role, classes: [klass(registeredCount)], registrations, coaching_requests: [], attendance: [] });
    }
    if (url.endsWith('/api/pilot/athletes/list')) return ok({ items: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes' }] });
    if (url.endsWith('/api/pilot/athletes/get')) return ok({ found: true, athlete: { full_name: 'Ada Reyes' } });
    if (url.endsWith('/api/pilot/admin/staff')) return ok({ members: [] });
    throw new Error(`Unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
}

async function comeBack() {
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function open(role: string) {
  serve(role);
  await act(async () => {
    render(<SchedulerPage />);
  });
  await screen.findByText('Class Schedule');
  await act(async () => {
    jest.advanceTimersByTime(3000);
  });
}

test.each(['coach', 'admin', 'organization_admin'])('a %s who comes back sees the new seat count with no reload', async (role) => {
  await open(role);
  expect(schedulerReads).toBe(1);
  expect(screen.getAllByText(/Seats: 0\/16/).length).toBeGreaterThan(0);

  registeredCount = 1;
  await comeBack();

  expect(schedulerReads).toBe(2);
  expect(screen.getAllByText(/Seats: 1\/16/).length).toBeGreaterThan(0);
});

test('a coach\'s page reads on return only: no timer', async () => {
  await open('coach');
  await act(async () => {
    jest.advanceTimersByTime(10 * 60_000);
  });
  expect(schedulerReads).toBe(1);
});

test('no second read right after the first load', async () => {
  serve('coach');
  await act(async () => {
    render(<SchedulerPage />);
  });
  await screen.findByText('Class Schedule');
  expect(schedulerReads).toBe(1);
});

test.each(['athlete', 'parent'])('a %s makes no extra read on return', async (role) => {
  await open(role);
  const before = schedulerReads;
  await comeBack();
  expect(schedulerReads).toBe(before);
});

test('a read on return that fails leaves the loaded schedule as it is, with no error shown', async () => {
  await open('coach');
  const working = global.fetch as jest.Mock;
  global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
  await comeBack();
  expect(screen.getAllByText(/Seats: 0\/16/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/could not be loaded just now/)).toBeNull();
  expect(screen.queryByText(/could not be reached/)).toBeNull();
  global.fetch = working;
});

test('the role arriving while the page\'s own load is still running starts no second read, even on a slow connection', async () => {
  serve('coach');
  const fast = global.fetch as jest.Mock;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).split('?')[0].endsWith('/api/pilot/scheduler')) await gate;
    return fast(input, init);
  }) as unknown as typeof fetch;
  await act(async () => {
    render(<SchedulerPage />);
  });
  await act(async () => {
    jest.advanceTimersByTime(10_000);
  });
  expect(schedulerReads).toBe(0);
  await act(async () => {
    release();
  });
  await screen.findByText('Class Schedule');
  expect(schedulerReads).toBe(1);
});
