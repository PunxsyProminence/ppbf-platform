/**
 * @jest-environment jsdom
 */

// ADULTCOACH-1, 16B-F2: an adult's own registration never reads "Parent
// reviewed: No", and the adult's own Schedule has no "Parent Review and
// Records" box. A minor, and a missing answer, keep both. The server decides
// who is an adult (the scheduler read's parent_review_applies and
// viewer_is_adult); the page only follows it.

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

const OWN_ID = 'ath-own-001';
const CLASS = {
  class_id: 'class-1', title: 'Boxing', start_at: '2026-10-20T21:00:00.000Z',
  end_at: '2026-10-20T22:00:00.000Z', capacity: 12, status: 'scheduled',
};

function install(role: 'athlete' | 'parent', extra: Record<string, unknown>, registrations: Record<string, unknown>[]) {
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    const json = (payload: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(payload) } as Response);
    if (url.endsWith('/api/pilot/auth/session')) return json({ authenticated: true, role, athlete_id: role === 'athlete' ? OWN_ID : null });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      return json({ ok: true, role, classes: [CLASS], registrations, coaching_requests: [], attendance: [], ...extra });
    }
    return json({ ok: true, items: [] });
  }) as unknown as typeof fetch;
}

const reg = (extra: Record<string, unknown> = {}) => ({
  registration_id: 'reg-1', class_id: 'class-1', athlete_id: OWN_ID, status: 'registered', parent_reviewed: false, ...extra,
});

async function renderPage() {
  await act(async () => {
    render(<SchedulerPage />);
  });
  await screen.findByText('Coaching Requests');
}

afterEach(() => jest.restoreAllMocks());

test('an adult athlete with a registration: no parent-review line, no "Parent Review and Records" title', async () => {
  install('athlete', { viewer_is_adult: true }, [reg({ parent_review_applies: false })]);
  await renderPage();
  expect(screen.queryByText(/Parent reviewed/)).toBeNull();
  expect(screen.queryByText('Parent Review and Records')).toBeNull();
  expect(screen.getByText('Registrations and attendance')).toBeInTheDocument();
});

test('an adult athlete with no records: the box is not shown at all', async () => {
  install('athlete', { viewer_is_adult: true }, []);
  await renderPage();
  expect(screen.queryByText(/No registration or attendance records visible/)).toBeNull();
  expect(screen.queryByText('Parent Review and Records')).toBeNull();
});

test('a minor athlete keeps the box and the line', async () => {
  install('athlete', { viewer_is_adult: false }, [reg({ parent_review_applies: true })]);
  await renderPage();
  expect(screen.getByText('Parent Review and Records')).toBeInTheDocument();
  expect(screen.getByText('Parent reviewed: No')).toBeInTheDocument();
});

test('an answer without the new fields (unknown) keeps the box and the line', async () => {
  install('athlete', {}, [reg()]);
  await renderPage();
  expect(screen.getByText('Parent Review and Records')).toBeInTheDocument();
  expect(screen.getByText('Parent reviewed: No')).toBeInTheDocument();
});

test("a parent: the button shows for a minor's registration and not for an adult's", async () => {
  install('parent', {}, [
    reg({ registration_id: 'reg-minor', parent_review_applies: true }),
    reg({ registration_id: 'reg-adult', athlete_id: 'adult-002', parent_review_applies: false }),
  ]);
  await renderPage();
  expect(screen.getAllByRole('button', { name: 'Mark Parent Reviewed' })).toHaveLength(1);
  expect(screen.getAllByText(/Parent reviewed:/)).toHaveLength(1);
});
