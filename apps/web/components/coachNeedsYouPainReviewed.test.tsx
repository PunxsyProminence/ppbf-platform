/**
 * @jest-environment jsdom
 */

/**
 * RESTRICT-1 (REVIEW-3P 20B-F3): a pain report a coach has marked reviewed
 * (DR-25, OD-2026-11-23-002) is not waiting on anyone. It leaves the Needs You
 * count and the pager; the Pain reports panel still lists it, marked reviewed.
 * The harness is coachWorkspaceFloorFocus.test.tsx's, cut to what this needs.
 */

import { act, render, screen, within } from '@testing-library/react';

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
  escalationsGet?: Route;
  attendanceToday?: Route;
  cards?: Route;
  escalationsPost?: (body: { action?: string; escalation_id?: string }) => Response;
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
    if (url.includes('/api/pilot/coach/shared-session-notes')) return jsonResponse({ ok: true, sharedNotes: [], truncated: false });
    if (url.includes('/api/pilot/coach/barrier-reports')) {
      return routes.barrierReports ? routes.barrierReports() : jsonResponse({ ok: true, barrierReports: [], truncated: false });
    }
    if (url.includes('/api/pilot/coach/cards')) return routes.cards ? routes.cards() : jsonResponse({ items: [], workouts: [] });
    if (url.includes('/api/pilot/escalations')) {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string; escalation_id?: string };
        if (routes.escalationsPost) return routes.escalationsPost(body);
        throw new Error('Unexpected escalation write');
      }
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
const countOf = (key: string) =>
  document.querySelector(`[data-needs-count="${key}"] [data-needs-count-value]`)?.textContent;

function painReport(id: string, reviewed: { at: string; byName: string | null } | null): Record<string, unknown> {
  return {
    nearMissId: id, athleteId: 'ath_1', athleteName: 'Jordan P.', severity: 'moderate', painScore: 5,
    location: 'Left shoulder', painType: null, observedAt: null, recordedAt: '2026-08-14T18:00:00.000Z',
    reporter: 'athlete', note: null, reviewed,
  };
}

const roster = () => jsonResponse({ items: [{ athlete_id: 'ath_1', full_name: 'Jordan P.' }] });

afterEach(() => {
  jest.restoreAllMocks();
});

test('a reviewed pain report leaves the Needs You count and the pager; an unreviewed one stays', async () => {
  await renderWorkspace({
    athletesList: roster,
    painReports: () => jsonResponse({
      ok: true,
      windowDays: 14,
      truncated: false,
      painReports: [
        painReport('nm_open', null),
        painReport('nm_reviewed', { at: '2026-08-15T12:00:00.000Z', byName: 'Coach Test' }),
      ],
    }),
  });

  expect(countOf('pain')).toBe('1');
  expect(needs().getByText('Needs you now · 1 of 1')).toBeTruthy();
  expect(needs().getByText('Pain report')).toBeTruthy();
  // The panel below still lists both reports; the reviewed one says so.
  expect(screen.getAllByText(/Reviewed/).length).toBeGreaterThan(0);
});

test('every pain report reviewed: the count is 0 and the pager has none of them', async () => {
  await renderWorkspace({
    athletesList: roster,
    painReports: () => jsonResponse({
      ok: true,
      windowDays: 14,
      truncated: false,
      painReports: [painReport('nm_reviewed', { at: '2026-08-15T12:00:00.000Z', byName: null })],
    }),
  });

  expect(countOf('pain')).toBe('0');
  expect(screen.queryByText(/^Needs you now · \d+ of \d+$/)).toBeNull();
});

test('no review on any report: every one counts, as before', async () => {
  await renderWorkspace({
    athletesList: roster,
    painReports: () => jsonResponse({
      ok: true,
      windowDays: 14,
      truncated: false,
      painReports: [painReport('nm_1', null), painReport('nm_2', null)],
    }),
  });

  expect(countOf('pain')).toBe('2');
  expect(needs().getByText('Needs you now · 1 of 2')).toBeTruthy();
});

test('a list cut short with every row read reviewed is not checked, never 0: rows past the cut were never read', async () => {
  await renderWorkspace({
    athletesList: roster,
    painReports: () => jsonResponse({
      ok: true,
      windowDays: 14,
      truncated: true,
      painReports: [painReport('nm_reviewed', { at: '2026-08-15T12:00:00.000Z', byName: 'Coach Test' })],
    }),
  });

  expect(countOf('pain')).toBe('?');
  expect(needs().getByText(/Every pain report read is reviewed, but more matched than were read/)).toBeTruthy();
  expect(screen.queryByText('Nothing needs you right now')).toBeNull();
});

test('a list cut short with a report still waiting counts it as a floor', async () => {
  await renderWorkspace({
    athletesList: roster,
    painReports: () => jsonResponse({
      ok: true,
      windowDays: 14,
      truncated: true,
      painReports: [painReport('nm_open', null), painReport('nm_reviewed', { at: '2026-08-15T12:00:00.000Z', byName: null })],
    }),
  });

  expect(countOf('pain')).toBe('1+');
});
