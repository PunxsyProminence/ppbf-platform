/**
 * @jest-environment jsdom
 */

/**
 * 32B-F5: one failed background read must not replace a good list of family barrier reports with an
 * error line. The list stays and says when it was last read; a first read that fails still says it
 * could not be read.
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
  barrierPost?: (body: { note_id?: string; handled?: boolean }) => Response;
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
    if (url.includes('/api/pilot/coach/barrier-reports') && init?.method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { note_id?: string; handled?: boolean };
      if (routes.barrierPost) return routes.barrierPost(body);
      throw new Error('Unexpected barrier write');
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
const panel = () => within(document.getElementById('coach-barrier-reports') as HTMLElement);
const countValue = (key: string) =>
  document.querySelector(`[data-needs-count="${key}"] [data-needs-count-value]`)?.textContent;

const OPEN_ID = '11111111-1111-4111-8111-111111111111';
const DONE_ID = '22222222-2222-4222-8222-222222222222';

function barrier(noteId: string, name: string, handled: unknown = null): Record<string, unknown> {
  return {
    note_id: noteId,
    athlete_id: `ath-${name}`,
    athlete_name: name,
    reporter_role: 'parent',
    note_type: 'transportation_barrier',
    note_text: `${name}: no ride on Tuesdays.`,
    created_at: '2026-12-10T18:00:00.000Z',
    athlete_is_adult: false,
    handled,
  };
}

const JORDAN = { by_name: 'Jordan', by_role: 'coach', at: '2026-12-11T15:00:00.000Z' };

afterEach(() => {
  jest.restoreAllMocks();
});

const refresh = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Refresh family barrier reports' }));
  });
  await act(async () => {});
};

describe('32B-F5: a failed read keeps the family barrier reports', () => {
  test('a later failed read keeps the list and says when it was last read', async () => {
    let fail = false;
    await renderWorkspace({
      barrierReports: () => (fail
        ? jsonResponse({ error: 'down' }, { ok: false, status: 500 })
        : jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] })),
    });
    expect(panel().getByText('Riley')).toBeTruthy();
    expect(screen.queryByTestId('barrier-reports-stale')).toBeNull();

    fail = true;
    await refresh();

    expect(panel().getByText('Riley')).toBeTruthy();
    expect(screen.getByTestId('barrier-reports-stale').textContent).toMatch(/could not be read again.*as last read on /);
    expect(panel().queryByText(/Reports may exist that are not shown here/)).toBeNull();
    // 36-F1: the kept open report still counts, but the strip no longer calls the read "checked".
    expect(countValue('barrier')).toBe('1+');
  });

  test('36-F1, 36-F3: a good read with nothing open, then a failed one, is never "Nothing needs you right now"; a good read clears it', async () => {
    let fail = false;
    await renderWorkspace({
      barrierReports: () => (fail
        ? jsonResponse({ error: 'down' }, { ok: false, status: 500 })
        : jsonResponse({ ok: true, truncated: false, barrierReports: [] })),
    });
    expect(needs().getByText('Nothing needs you right now')).toBeTruthy();

    fail = true;
    await refresh();
    expect(needs().queryByText('Nothing needs you right now')).toBeNull();
    expect(needs().queryByText('No report needs you right now')).toBeNull();
    expect(needs().getByText(/Family barrier reports could not be read again\. Last read at /)).toBeTruthy();
    expect(countValue('barrier')).toBe('?');

    // 36-F3: the panel does not say no family has reported either; it says what the last read found.
    expect(panel().queryByText(/No guardian on your roster has reported a barrier/)).toBeNull();
    expect(panel().getByText('There were no reports when the list was last read.')).toBeTruthy();
    expect(screen.getByTestId('barrier-reports-stale')).toBeTruthy();

    fail = false;
    await refresh();
    // After a good read the sentence is as it was.
    expect(panel().getByText(/No guardian on your roster has reported a barrier to training\./)).toBeTruthy();
    expect(panel().queryByText('There were no reports when the list was last read.')).toBeNull();
    expect(needs().getByText('Nothing needs you right now')).toBeTruthy();
    expect(needs().queryByText(/could not be read again/)).toBeNull();
    expect(countValue('barrier')).toBe('0');
  });

  test('a read that works again drops the line', async () => {
    let fail = false;
    await renderWorkspace({
      barrierReports: () => (fail
        ? jsonResponse({ error: 'down' }, { ok: false, status: 500 })
        : jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] })),
    });
    fail = true;
    await refresh();
    expect(screen.getByTestId('barrier-reports-stale')).toBeTruthy();
    fail = false;
    await refresh();
    expect(screen.queryByTestId('barrier-reports-stale')).toBeNull();
  });

  test('a first read that fails still says it could not be read, with no list', async () => {
    await renderWorkspace({ barrierReports: () => jsonResponse({ error: 'down' }, { ok: false, status: 500 }) });
    expect(panel().getByText('Unable to load family barrier reports')).toBeTruthy();
    expect(panel().getByText(/Do not read this as/)).toBeTruthy();
    expect(screen.queryByTestId('barrier-reports-stale')).toBeNull();
  });

  test('a refused read (403) does not keep the list', async () => {
    let status = 200;
    await renderWorkspace({
      barrierReports: () => (status === 200
        ? jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] })
        : jsonResponse({ error: 'no' }, { ok: false, status })),
    });
    expect(panel().getByText('Riley')).toBeTruthy();
    status = 403;
    await refresh();
    expect(panel().queryByText('Riley')).toBeNull();
    expect(screen.queryByTestId('barrier-reports-stale')).toBeNull();
    expect(panel().getByText('Unable to load family barrier reports')).toBeTruthy();
  });
});
