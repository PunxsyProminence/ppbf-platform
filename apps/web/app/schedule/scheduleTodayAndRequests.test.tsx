/**
 * @jest-environment jsdom
 */

// SCHED-1 PR b.
// 20A-F3: a schedule page left open past midnight (gym time) moves to the new
// day. Its moving clock carries the day, and the class the page picked itself
// follows it. That happens on the tick, on a return to the page (the clock
// only, no extra read: Overwatch GO, Q1 = A) and on a read. A class the family
// chose stays.
// 20A-F4: a refused withdraw re-reads, so the stale Pending row and its button go.
// 20A-F1: an approved request names the coach by the display name the server
// sent (OD-2026-10-06-025 ruling 2), and nothing on screen is an id or email.
//
// Pinned on the rendered DOM (jsdom). How it reads on a tablet has not been
// checked (NOT VERIFIED).

import '@testing-library/jest-dom';

import { StrictMode, type ReactNode } from 'react';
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

const MINUTE = 60_000;
// 23:58 on 13 October in the gym's time (America/New_York, EDT = UTC-4).
const BEFORE_MIDNIGHT = Date.parse('2026-10-14T03:58:00.000Z');
// 00:01 on 14 October, gym time.
const AFTER_MIDNIGHT = Date.parse('2026-10-14T04:01:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function klass(id: string, title: string, start: string, minutes = 60) {
  const startMs = Date.parse(start);
  return {
    class_id: id,
    title,
    start_at: iso(startMs),
    end_at: iso(startMs + minutes * MINUTE),
    location: 'Main Floor',
    capacity: 20,
    status: 'open',
    registered_count: 1,
    created_at: '2026-10-01T12:00:00.000Z',
  };
}

const CLASSES = [
  // 13 October, 22:00-00:30 gym time: last night's class.
  klass('class-night', 'Late Pads', '2026-10-14T02:00:00.000Z', 150),
  // 14 October, 10:00 gym time: today's class once midnight passes.
  klass('class-morning', 'Morning Fundamentals', '2026-10-14T14:00:00.000Z'),
  // 16 October: a later class the family may pick themselves.
  klass('class-friday', 'Friday Sparring', '2026-10-16T22:00:00.000Z'),
];

function registration(id: string, classId: string) {
  return {
    registration_id: id,
    class_id: classId,
    athlete_id: 'athlete-1',
    requested_by_role: 'athlete',
    parent_reviewed: false,
    status: 'registered',
    can_cancel: false,
    created_at: '2026-10-10T12:00:00.000Z',
  };
}

const REGISTRATIONS = [
  registration('reg-night', 'class-night'),
  registration('reg-morning', 'class-morning'),
  registration('reg-friday', 'class-friday'),
];

type CoachingRow = Record<string, unknown>;

function coaching(status: string, extra: CoachingRow = {}): CoachingRow {
  return {
    request_id: 'req-1',
    athlete_id: 'athlete-1',
    requested_by_role: 'athlete',
    preferred_at: '2026-12-20T15:00:00.000Z',
    goals: 'Footwork drills',
    status,
    can_withdraw: status === 'pending',
    assigned_coach_name: null,
    created_at: '2026-10-10T12:00:00.000Z',
    ...extra,
  };
}

let clock = BEFORE_MIDNIGHT;
let gets = 0;
let posts: unknown[] = [];
let requests: CoachingRow[] = [];
// What the next GET returns for the coaching requests, once a POST has been answered.
let requestsAfterPost: CoachingRow[] | null = null;
let postAnswer: { status: number; body: unknown } = { status: 200, body: { ok: true } };

function install() {
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) } as Response);
    if (url.endsWith('/api/pilot/auth/session')) return json({ authenticated: true, role: 'athlete', athlete_id: 'athlete-1' });
    if (url.endsWith('/api/pilot/athletes/get')) return json({ found: true, athlete: { full_name: 'Sam Lee' } });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (requestsAfterPost) requests = requestsAfterPost;
        return json(postAnswer.body, postAnswer.status);
      }
      gets += 1;
      return json({
        ok: true,
        role: 'athlete',
        athlete_id: 'athlete-1',
        classes: CLASSES,
        registrations: REGISTRATIONS,
        coaching_requests: requests,
        attendance: [],
      });
    }
    if (url.includes('/api/pilot/')) return json({ ok: true, items: [] });
    throw new Error(`Unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
}

async function renderPage(strict = false) {
  await act(async () => {
    render(strict ? <StrictMode><SchedulerPage /></StrictMode> : <SchedulerPage />);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText('Coaching Requests')).toBeInTheDocument();
}

const selectedClass = () => (screen.getByRole('combobox', { name: 'Class' }) as HTMLSelectElement).value;

function requestRow(): HTMLElement {
  const row = screen.getByText('Footwork drills').closest('.input');
  if (!row) throw new Error('no coaching request row');
  return row as HTMLElement;
}

const withdrawButton = () =>
  [...requestRow().querySelectorAll('button')].find((b) => /withdraw/i.test(b.textContent ?? '')) ?? null;

beforeEach(() => {
  clock = BEFORE_MIDNIGHT;
  gets = 0;
  posts = [];
  requests = [];
  requestsAfterPost = null;
  postAnswer = { status: 200, body: { ok: true } };
  jest.useFakeTimers({ doNotFake: ['Date'] });
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  install();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('20A-F3: a page left open past midnight moves to the new day', () => {
  test("on the clock's tick: the page's own pick moves to today's class, with no extra read", async () => {
    await renderPage();
    expect(selectedClass()).toBe('class-night');
    expect(screen.getByRole('button', { name: "I'm here" })).toBeInTheDocument();

    clock = AFTER_MIDNIGHT;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });

    expect(selectedClass()).toBe('class-morning');
    expect(screen.getByRole('button', { name: "I'm here" })).toBeInTheDocument();
    expect(gets).toBe(1);
  });

  test('on a return to the page: the clock moves at once, and the family page reads nothing more (Q1 = A)', async () => {
    await renderPage();
    expect(selectedClass()).toBe('class-night');

    // Back after midnight, before the next tick is due.
    clock = AFTER_MIDNIGHT;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(selectedClass()).toBe('class-morning');
    expect(gets).toBe(1);
  });

  test('on a read: the re-read after an action moves the day without waiting for the tick', async () => {
    requests = [coaching('pending')];
    requestsAfterPost = [coaching('withdrawn')];
    await renderPage();
    expect(selectedClass()).toBe('class-night');

    clock = AFTER_MIDNIGHT;
    fireEvent.click(withdrawButton()!);
    await act(async () => {
      fireEvent.click(withdrawButton()!);
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(posts).toEqual([{ action: 'withdraw_coaching_request', request_id: 'req-1' }]);
    expect(gets).toBe(2);
    expect(selectedClass()).toBe('class-morning');
  });

  // React runs state updaters and mount effects twice in StrictMode (development
  // builds); the page's own pick must not depend on running once (review of PR b).
  test('in StrictMode: the tick and a read both move the page-picked class to the new day', async () => {
    requests = [coaching('pending')];
    requestsAfterPost = [coaching('withdrawn')];
    await renderPage(true);
    expect(selectedClass()).toBe('class-night');

    clock = AFTER_MIDNIGHT;
    fireEvent.click(withdrawButton()!);
    await act(async () => {
      fireEvent.click(withdrawButton()!);
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(selectedClass()).toBe('class-morning');

    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });
    expect(selectedClass()).toBe('class-morning');
  });

  test('a class the family picks again by hand after midnight stays picked (review of PR b)', async () => {
    await renderPage(true);
    const picker = () => screen.getByRole('combobox', { name: 'Class' });
    fireEvent.change(picker(), { target: { value: 'class-friday' } });

    clock = AFTER_MIDNIGHT;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });
    // Back to last night's class, chosen by hand this time.
    fireEvent.change(picker(), { target: { value: 'class-night' } });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(selectedClass()).toBe('class-night');
  });

  test('a class the family chose themselves stays chosen across midnight', async () => {
    await renderPage();
    fireEvent.change(screen.getByRole('combobox', { name: 'Class' }), { target: { value: 'class-friday' } });
    expect(selectedClass()).toBe('class-friday');

    clock = AFTER_MIDNIGHT;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(selectedClass()).toBe('class-friday');
  });
});

describe('20A-F4: a refused withdraw re-reads', () => {
  test("the server's words stay, and the row then shows what is true now: Approved, no Withdraw", async () => {
    requests = [coaching('pending')];
    requestsAfterPost = [coaching('approved', { can_withdraw: false, assigned_coach_name: 'Coach Dana' })];
    postAnswer = { status: 409, body: { ok: false, error: 'Unsupported: coaching request was already resolved' } };
    await renderPage();
    expect(requestRow()).toHaveTextContent('Status: Waiting for an answer');

    fireEvent.click(withdrawButton()!);
    await act(async () => {
      fireEvent.click(withdrawButton()!);
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText('Unsupported: coaching request was already resolved')).toBeInTheDocument();
    expect(gets).toBe(2);
    expect(requestRow()).toHaveTextContent('Status: Approved');
    expect(withdrawButton()).toBeNull();
  });
});

describe('20A-F1: the family sees which coach took the request', () => {
  test('an approved request names the coach by the display name the server sent; no id or email is on screen', async () => {
    requests = [coaching('approved', { can_withdraw: false, assigned_coach_name: 'Coach Dana' })];
    await renderPage();

    expect(requestRow()).toHaveTextContent('Status: Approved | Coach Dana');
    expect(document.body.textContent).not.toContain('@');
  });

  test('an approved request whose coach name could not be read says so, rather than naming nobody', async () => {
    requests = [coaching('approved', { can_withdraw: false, assigned_coach_name: null })];
    await renderPage();

    expect(requestRow()).toHaveTextContent('Status: Approved | coach name not available');
  });

  test('the page names a coach only on an approved request, even if a name came with another', async () => {
    requests = [coaching('pending', { assigned_coach_name: 'Coach Dana' })];
    await renderPage();

    expect(requestRow()).not.toHaveTextContent('Coach');
  });
});
