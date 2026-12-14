/**
 * @jest-environment jsdom
 */

// LISTWORDS-1 D12 (an AI decision under Jason's 2026-12-11 words): the class
// row on /schedule says which session plan the class runs, when the server
// sent a name (staff only), and says nothing when it did not.

import '@testing-library/jest-dom';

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

function klass(id: string, title: string, plan_name?: string | null) {
  return {
    class_id: id,
    title,
    start_at: '2099-01-05T15:00:00.000Z',
    end_at: '2099-01-05T16:00:00.000Z',
    location: 'Main Floor',
    capacity: 20,
    status: 'open',
    registered_count: 0,
    created_at: 'now',
    updated_at: 'now',
    coach_account_id: 'acct-coach-1',
    ...(plan_name === undefined ? {} : { plan_name }),
  };
}

function install(role: string, classes: unknown[]) {
  const respond = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) return respond({ authenticated: true, role, athlete_id: role === 'athlete' ? 'ath-test-1' : null });
    if (url.endsWith('/api/pilot/athletes/list')) return respond({ items: [] });
    if (url.endsWith('/api/pilot/athletes/get')) return respond({ found: false });
    if (url.endsWith('/api/pilot/admin/staff')) return respond({ members: [] });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) return respond({ ok: true, role, classes, registrations: [], coaching_requests: [], attendance: [] });
    return respond({});
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
  window.sessionStorage.clear();
});

test('a class row names its plan when the server sent one, and shows no plan line when it did not', async () => {
  install('coach', [klass('c-1', 'Fundamentals', 'Friday sparring'), klass('c-2', 'Open gym', null), klass('c-3', 'Conditioning')]);

  await act(async () => {
    render(<SchedulerPage />);
  });

  expect(await screen.findByText('Plan: Friday sparring')).toBeInTheDocument();
  expect(screen.getAllByText(/^Plan: /)).toHaveLength(1);
});

test('a family reader whose payload carries no plan_name sees no plan line', async () => {
  install('parent', [klass('c-1', 'Fundamentals')]);

  await act(async () => {
    render(<SchedulerPage />);
  });

  expect(await screen.findByText('Fundamentals')).toBeInTheDocument();
  expect(screen.queryByText(/^Plan: /)).toBeNull();
});
