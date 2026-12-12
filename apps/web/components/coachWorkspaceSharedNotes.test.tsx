/**
 * @jest-environment jsdom
 */

/**
 * COACHNEED-1 PR a (23B-F4): a session note an athlete shared with their coach
 * today is a needs-you item on the coach home. Before this the coach found it
 * only by opening that athlete. The strip gets a count, the pager an item,
 * and a failed read is "?" and a failed feed, never "none".
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import CoachWorkspace from './CoachWorkspace';

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

type Route = () => Response;

interface Routes {
  athletesList?: Route;
  readinessBoard?: Route;
  painReports?: Route;
  barrierReports?: Route;
  sharedNotes?: Route;
  escalationsGet?: Route;
  attendanceToday?: Route;
  cards?: Route;
}

/* Every default is a HEALTHY read that found nothing, the same defaults the
   workspace honesty suite uses, so a failure rendered here is a real signal. */
function installFetch(routes: Routes = {}): jest.Mock {
  const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, account_id: 'acct_coach_1' });
    if (url.includes('/api/pilot/athletes/list')) return routes.athletesList ? routes.athletesList() : jsonResponse({ items: [] });
    if (url.includes('/api/pilot/session-scripts/runs')) return jsonResponse({ run: null });
    if (url.includes('/api/pilot/scheduler')) return jsonResponse({ ok: true, classes: [] });
    if (url.includes('/api/pilot/coach/credentials')) return jsonResponse({ ok: true, items: [] });
    if (url.includes('/api/pilot/coach/attendance-today')) {
      if (routes.attendanceToday) return routes.attendanceToday();
      return jsonResponse({ ok: true, day: '2026-08-28', covered: ['ath_1'], marks: [] });
    }
    if (url.includes('/api/pilot/coach/development')) return jsonResponse({ ok: true, goals: [], activities: [] });
    if (url.includes('/api/pilot/coach/readiness-board')) {
      return routes.readinessBoard ? routes.readinessBoard() : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/sessions/list')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/floor-plans')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/shadow/review-projection')) return jsonResponse({ queue: [] });
    if (url.includes('/api/pilot/shadow/observation-projection')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/coach-reviews/list')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/announcements/get')) return jsonResponse({ ok: true, announcements: [] });
    if (url.includes('/api/pilot/coach/pain-reports')) {
      return routes.painReports
        ? routes.painReports()
        : jsonResponse({ ok: true, painReports: [], windowDays: 14, truncated: false });
    }
    if (url.includes('/api/pilot/coach/shared-session-notes')) {
      return routes.sharedNotes ? routes.sharedNotes() : jsonResponse({ ok: true, sharedNotes: [], truncated: false });
    }
    if (url.includes('/api/pilot/coach/barrier-reports')) {
      return routes.barrierReports ? routes.barrierReports() : jsonResponse({ ok: true, barrierReports: [], truncated: false });
    }
    if (url.includes('/api/pilot/coach/cards')) return routes.cards ? routes.cards() : jsonResponse({ items: [], workouts: [] });
    if (url.includes('/api/pilot/escalations')) {
      if (init?.method === 'POST') throw new Error('Unexpected escalation write');
      return routes.escalationsGet ? routes.escalationsGet() : jsonResponse({ ok: true, escalations: [] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function renderWorkspace(routes: Routes = {}): Promise<jest.Mock> {
  const fetchMock = installFetch(routes);
  await act(async () => {
    render(<CoachWorkspace />);
  });
  return fetchMock;
}

const needs = () => within(screen.getByRole('region', { name: /^Needs you now/ }));
const countValue = (key: string) =>
  document.querySelector(`[data-needs-count="${key}"] [data-needs-count-value]`)?.textContent;
const countText = (key: string) => document.querySelector(`[data-needs-count="${key}"]`)?.textContent ?? '';

function sharedNote(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    athlete_id: 'ath_1',
    athlete_name: 'Jordan P.',
    note: 'My left wrist is sore from yesterday.\nI can still hit pads.',
    session_started_at: '2026-12-11T21:05:00.000Z',
    ...overrides,
  };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('COACHNEED-1 PR a: shared session notes in Needs you now', () => {
  test('a shared note is counted and is an item in the pager, with its words and no writer named', async () => {
    const fetchMock = await renderWorkspace({
      sharedNotes: () => jsonResponse({ ok: true, truncated: false, sharedNotes: [sharedNote()] }),
    });

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/pilot/coach/shared-session-notes'))).toBe(true);
    expect(countValue('session-notes')).toBe('1');
    expect(countText('session-notes')).toContain('Shared session notes');
    expect(countText('session-notes')).toContain('waiting');

    expect(needs().getByText('Needs you now · 1 of 1')).toBeTruthy();
    expect(needs().getByText('Shared session note')).toBeTruthy();
    expect(needs().getByRole('heading', { name: 'Jordan P.' })).toBeTruthy();
    expect(needs().getByText(/^Session started /)).toBeTruthy();
    expect(needs().queryByRole('heading', { name: 'Nothing needs you right now' })).toBeNull();

    fireEvent.click(needs().getByRole('button', { name: 'Open' }));
    const body = needs().getByText(/My left wrist is sore from yesterday\./);
    expect(body.textContent).toBe('My left wrist is sore from yesterday.\nI can still hit pads.');
    expect(body.className).toContain('whitespace-pre-wrap');
    expect(needs().getByText(/does not record who wrote or last edited this text/)).toBeTruthy();
    expect(needs().getByText(/It leaves this list if it is withdrawn, if a later session that day replaces it, or when the gym day ends\./)).toBeTruthy();
    // Not a safety item: no acknowledge, no restricted mark on its count.
    expect(needs().queryByRole('button', { name: 'Acknowledge' })).toBeNull();
    expect(document.querySelector('[data-needs-count="session-notes"]')?.textContent).not.toContain('▲');
  });

  test.each([
    ['a failed read', () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 })],
    ['a refused read', () => jsonResponse({ error: 'forbidden' }, { ok: false, status: 403 })],
    ['a body without the list', () => jsonResponse({ ok: true })],
    ['a row it cannot draw', () => jsonResponse({ ok: true, sharedNotes: [{ athlete_id: 'ath_1', note: null }] })],
  ])('%s is "?" and a failed feed, never "none"', async (_name, sharedNotes) => {
    await renderWorkspace({ sharedNotes });

    expect(countValue('session-notes')).toBe('?');
    expect(countText('session-notes')).toContain('not checked');
    expect(needs().queryByRole('heading', { name: 'Nothing needs you right now' })).toBeNull();
    expect(needs().getByRole('heading', { name: 'Could not be read' })).toBeTruthy();
    expect(document.querySelector('[data-focus-kind="feed"]')?.textContent).toContain('Shared session notes');
    expect(needs().getByText(/Do not read this as "nobody shared a note"/)).toBeTruthy();
  });

  test('Try again reads it again, and a good answer replaces the failure', async () => {
    let fail = true;
    await renderWorkspace({
      sharedNotes: () => (fail
        ? jsonResponse({ error: 'boom' }, { ok: false, status: 500 })
        : jsonResponse({ ok: true, truncated: false, sharedNotes: [sharedNote()] })),
    });
    expect(countValue('session-notes')).toBe('?');

    fail = false;
    await act(async () => {
      fireEvent.click(needs().getByRole('button', { name: 'Try again' }));
    });
    expect(countValue('session-notes')).toBe('1');
    expect(needs().getByRole('heading', { name: 'Jordan P.' })).toBeTruthy();
  });

  test('none shared today is 0 and the all-clear names shared notes', async () => {
    await renderWorkspace();
    expect(countValue('session-notes')).toBe('0');
    expect(countText('session-notes')).toContain('none');
    expect(needs().getByRole('heading', { name: 'Nothing needs you right now' })).toBeTruthy();
    expect(needs().getByText(/session note shared today/)).toBeTruthy();
  });

  test('more notes than were listed is a floor, and says so', async () => {
    await renderWorkspace({
      sharedNotes: () => jsonResponse({ ok: true, truncated: true, sharedNotes: [sharedNote()] }),
    });
    expect(countValue('session-notes')).toBe('1+');
    expect(needs().getByText(/More shared session notes exist than are listed/)).toBeTruthy();
  });
});

describe('COACHNEED-1 PR a: the shared notes are read again while the home is open (review finding)', () => {
  let clock = 1_000_000;
  beforeEach(() => {
    clock = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
  });

  async function comeBack() {
    clock += 5000;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }

  test('a note shared after the home opened shows on return, and a withdrawn one leaves', async () => {
    let rows: Array<Record<string, unknown>> = [];
    const fetchMock = await renderWorkspace({
      sharedNotes: () => jsonResponse({ ok: true, truncated: false, sharedNotes: rows }),
    });
    const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/coach/shared-session-notes')).length;
    expect(reads()).toBe(1);
    expect(countValue('session-notes')).toBe('0');

    rows = [sharedNote()];
    await comeBack();
    expect(reads()).toBe(2);
    expect(countValue('session-notes')).toBe('1');
    expect(needs().getByRole('heading', { name: 'Jordan P.' })).toBeTruthy();

    rows = [];
    await comeBack();
    expect(countValue('session-notes')).toBe('0');
    expect(needs().queryByRole('heading', { name: 'Jordan P.' })).toBeNull();
  });

  test('a background read that fails says so; it does not keep showing the old list as current', async () => {
    let fail = false;
    await renderWorkspace({
      sharedNotes: () => (fail
        ? jsonResponse({ error: 'boom' }, { ok: false, status: 500 })
        : jsonResponse({ ok: true, truncated: false, sharedNotes: [sharedNote()] })),
    });
    expect(countValue('session-notes')).toBe('1');

    fail = true;
    await comeBack();
    expect(countValue('session-notes')).toBe('?');
  });
});
