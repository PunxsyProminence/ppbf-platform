/**
 * @jest-environment jsdom
 */

// SCHED-1 PR a. 22A-F1: the family cancels its own class registration before
// the class starts (Overwatch Q1 = A). The server says which rows a reader may
// cancel (can_cancel); the page offers the button on those, takes two presses,
// drops it at the class's start on its moving clock, and re-reads after a
// refusal. 20A-F2: Register leaves a class that ends while the page is open.
//
// Pinned on the rendered DOM (jsdom). How it reads on a tablet has not been
// checked (NOT VERIFIED).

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

const NOON = Date.parse('2026-10-14T16:00:00.000Z');
const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

function klass(id: string, title: string, startMs: number, endMs: number) {
  return {
    class_id: id,
    title,
    start_at: iso(startMs),
    end_at: iso(endMs),
    location: 'Main Floor',
    capacity: 20,
    status: 'open',
    registered_count: 1,
    created_at: iso(NOON - 1000 * MINUTE),
  };
}

function registration(id: string, classId: string, status: string, canCancel: boolean) {
  return {
    registration_id: id,
    class_id: classId,
    athlete_id: 'athlete-1',
    requested_by_role: 'athlete',
    parent_reviewed: false,
    status,
    can_cancel: canCancel,
    created_at: iso(NOON - 100 * MINUTE),
  };
}

const CLASSES = [
  // Starts in 20 minutes: cancellable until then.
  klass('class-later', 'Evening Fundamentals', NOON + 20 * MINUTE, NOON + 80 * MINUTE),
  klass('class-other', 'Saturday Sparring', NOON + 3000 * MINUTE, NOON + 3060 * MINUTE),
  // Running now, ends in 30 minutes; the athlete is not on it.
  klass('class-running', 'Lunch Pads', NOON - 30 * MINUTE, NOON + 30 * MINUTE),
];

let clock = NOON;
let posts: unknown[] = [];
let gets = 0;
let postAnswer: { status: number; body: unknown } = { status: 200, body: { ok: true, registration_id: 'reg-later', status: 'cancelled' } };

function install(registrations: ReturnType<typeof registration>[]) {
  posts = [];
  gets = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) } as Response);
    if (url.endsWith('/api/pilot/auth/session')) return json({ authenticated: true, role: 'athlete', athlete_id: 'athlete-1' });
    if (url.endsWith('/api/pilot/athletes/get')) return json({ found: true, athlete: { full_name: 'Sam Lee' } });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return json(postAnswer.body, postAnswer.status);
      }
      gets += 1;
      return json({ ok: true, role: 'athlete', athlete_id: 'athlete-1', classes: CLASSES, registrations, coaching_requests: [], attendance: [] });
    }
    if (url.includes('/api/pilot/')) return json({ ok: true, items: [] });
    throw new Error(`Unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
}

async function renderPage() {
  await act(async () => {
    render(<SchedulerPage />);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText('Coaching Requests')).toBeInTheDocument();
}

/** The page's clock moves on (its 15-second tick). */
async function moveClockTo(ms: number) {
  clock = ms;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(15_000);
  });
}

function recordRow(line: string): HTMLElement {
  const row = screen.getByText(line).closest('.input');
  if (!row) throw new Error(`no record row for ${line}`);
  return row as HTMLElement;
}

function classRow(title: string): HTMLElement {
  for (const element of screen.getAllByText(title)) {
    const row = element.closest('.mat-leather--raised');
    if (row) return row as HTMLElement;
  }
  throw new Error(`no class row for ${title}`);
}

const cancelButton = (line: string) =>
  [...recordRow(line).querySelectorAll('button')].find((b) => /cancel/i.test(b.textContent ?? '')) ?? null;

beforeEach(() => {
  clock = NOON;
  postAnswer = { status: 200, body: { ok: true, registration_id: 'reg-later', status: 'cancelled' } };
  jest.useFakeTimers({ doNotFake: ['Date'] });
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('the athlete cancels their own booking with two presses, and the list is read again', async () => {
  install([registration('reg-later', 'class-later', 'registered', true)]);
  await renderPage();
  const line = 'Sam Lee is registered for Evening Fundamentals';
  expect(cancelButton(line)).toHaveTextContent('Cancel registration');

  await act(async () => {
    fireEvent.click(cancelButton(line) as HTMLButtonElement);
  });
  expect(posts).toEqual([]);
  expect(cancelButton(line)).toHaveTextContent('Press again to cancel');

  const readsBefore = gets;
  await act(async () => {
    fireEvent.click(cancelButton(line) as HTMLButtonElement);
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(posts).toEqual([{ action: 'cancel_registration', registration_id: 'reg-later' }]);
  expect(screen.getByText('Registration cancelled.')).toBeInTheDocument();
  expect(gets).toBeGreaterThan(readsBefore);
});

test('no button where the server says no, or on a registration already cancelled', async () => {
  install([
    registration('reg-later', 'class-later', 'registered', false),
    registration('reg-gone', 'class-other', 'cancelled', true),
  ]);
  await renderPage();

  expect(cancelButton('Sam Lee is registered for Evening Fundamentals')).toBeNull();
  expect(cancelButton('Registration cancelled: Sam Lee, Saturday Sparring')).toBeNull();
});

test('the button leaves once the class starts, on a page left open', async () => {
  install([registration('reg-later', 'class-later', 'registered', true)]);
  await renderPage();
  const line = 'Sam Lee is registered for Evening Fundamentals';
  expect(cancelButton(line)).not.toBeNull();

  await moveClockTo(NOON + 21 * MINUTE);

  expect(cancelButton(line)).toBeNull();
});

test('a refused cancel shows the server words and reads the list again', async () => {
  install([registration('reg-later', 'class-later', 'registered', true)]);
  postAnswer = { status: 409, body: { error: 'This class has already started.' } };
  await renderPage();
  const line = 'Sam Lee is registered for Evening Fundamentals';

  const readsBefore = gets;
  await act(async () => {
    fireEvent.click(cancelButton(line) as HTMLButtonElement);
  });
  await act(async () => {
    fireEvent.click(cancelButton(line) as HTMLButtonElement);
    await jest.advanceTimersByTimeAsync(0);
  });

  expect(screen.getByText('This class has already started.')).toBeInTheDocument();
  expect(gets).toBeGreaterThan(readsBefore);
});

test('Register leaves a class that ends while the page is open (20A-F2)', async () => {
  install([registration('reg-later', 'class-later', 'registered', true)]);
  await renderPage();
  const register = () => [...classRow('Lunch Pads').querySelectorAll('button')].find((b) => /^Register/.test(b.textContent ?? '')) ?? null;
  expect(register()).not.toBeNull();

  await moveClockTo(NOON + 31 * MINUTE);

  expect(register()).toBeNull();
});

test('a cancelled booking offers no parent review: there is nothing left to review (review of PR a)', async () => {
  install([
    registration('reg-gone', 'class-other', 'cancelled', false),
    registration('reg-later', 'class-later', 'registered', true),
  ]);
  // A guardian reads it: only a parent or the office is offered the review.
  const athleteFetch = global.fetch as jest.Mock;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ authenticated: true, role: 'parent', athlete_id: null }) } as Response);
    }
    if (url.endsWith('/api/pilot/athletes/list')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [{ athlete_id: 'athlete-1', full_name: 'Sam Lee' }] }) } as Response);
    }
    return athleteFetch(input, init);
  }) as unknown as typeof fetch;
  await renderPage();

  const review = (line: string) =>
    [...recordRow(line).querySelectorAll('button')].find((b) => /Mark Parent Reviewed/.test(b.textContent ?? '')) ?? null;
  expect(review('Registration cancelled: Sam Lee, Saturday Sparring')).toBeNull();
  expect(review('Sam Lee is registered for Evening Fundamentals')).not.toBeNull();
});
