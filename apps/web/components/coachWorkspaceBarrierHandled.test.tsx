/**
 * @jest-environment jsdom
 */

/**
 * COACHNEED-1 PR c (23B-F5): a family barrier report can be marked handled, and then it leaves the
 * Needs you now count and pager but stays listed in the Family Barrier Reports panel, with who
 * handled it (staff name, never an account id) and a Take back. The page shows what the server
 * stored: after a write it reads the list again.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { armOnly, pressArmed } from '@/src/testing/pressArmed';

import CoachWorkspace from './CoachWorkspace';
import { COACH_TILES_REFRESH_MS } from './CoachLiveTiles';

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

describe('COACHNEED-1 PR c: handled barrier reports', () => {
  test('a handled report leaves the count and the pager, and stays in the panel with who handled it', async () => {
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley'), barrier(DONE_ID, 'Casey', JORDAN)] }),
    });

    expect(countValue('barrier')).toBe('1');
    expect(needs().getByText('Needs you now · 1 of 1')).toBeTruthy();
    expect(needs().getByRole('heading', { name: 'Riley' })).toBeTruthy();
    expect(needs().queryByRole('heading', { name: 'Casey' })).toBeNull();

    // Both stay listed below.
    expect(panel().getByText('Riley')).toBeTruthy();
    expect(panel().getByText('Casey')).toBeTruthy();
    const handledLine = document.querySelector(`[data-barrier-handled="${DONE_ID}"]`)?.textContent ?? '';
    expect(handledLine).toMatch(/^Handled by Jordan · /);
    expect(panel().getByRole('button', { name: /^Take back/ })).toBeTruthy();
    expect(panel().getAllByRole('button', { name: 'Mark handled' })).toHaveLength(1);
  });

  test('Mark handled asks twice, sends the report id, then reads the list again and the count drops', async () => {
    let handled = false;
    const posted: Array<{ note_id?: string; handled?: boolean }> = [];
    const fetchMock = await renderWorkspace({
      barrierReports: () => jsonResponse({
        ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley', handled ? JORDAN : null)],
      }),
      barrierPost: (body) => {
        posted.push(body);
        handled = true;
        return jsonResponse({ ok: true, outcome: 'marked' });
      },
    });
    expect(countValue('barrier')).toBe('1');
    const reads = () => fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/api/pilot/coach/barrier-reports')
      && (init as RequestInit | undefined)?.method !== 'POST').length;
    const before = reads();

    // Two presses, each its own event (the armed second press, UXB-01).
    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    await act(async () => {});

    expect(posted).toEqual([{ note_id: OPEN_ID, handled: true }]);
    expect(reads()).toBe(before + 1);
    expect(countValue('barrier')).toBe('0');
    expect(document.querySelector(`[data-barrier-handled="${OPEN_ID}"]`)?.textContent).toMatch(/^Handled by Jordan/);
  });

  test('one press of Mark handled only arms it: nothing is sent', async () => {
    const posted: unknown[] = [];
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] }),
      barrierPost: (body) => {
        posted.push(body);
        return jsonResponse({ ok: true, outcome: 'marked' });
      },
    });
    armOnly(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    expect(posted).toEqual([]);
    expect(countValue('barrier')).toBe('1');
  });

  test('Take back sends handled false and the report counts again', async () => {
    let handled = true;
    const posted: Array<{ note_id?: string; handled?: boolean }> = [];
    await renderWorkspace({
      barrierReports: () => jsonResponse({
        ok: true, truncated: false, barrierReports: [barrier(DONE_ID, 'Casey', handled ? JORDAN : null)],
      }),
      barrierPost: (body) => {
        posted.push(body);
        handled = false;
        return jsonResponse({ ok: true, outcome: 'taken_back' });
      },
    });
    expect(countValue('barrier')).toBe('0');
    await act(async () => {
      fireEvent.click(panel().getByRole('button', { name: /^Take back/ }));
    });
    await act(async () => {});
    expect(posted).toEqual([{ note_id: DONE_ID, handled: false }]);
    expect(countValue('barrier')).toBe('1');
    expect(panel().getByRole('button', { name: 'Mark handled' })).toBeTruthy();
  });

  test('a refused write says so beside the report and changes nothing on screen', async () => {
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] }),
      barrierPost: () => jsonResponse({ error: 'Report not found.' }, { ok: false, status: 404 }),
    });
    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    await act(async () => {});
    expect(panel().getByRole('alert').textContent).toBeTruthy();
    expect(countValue('barrier')).toBe('1');
    expect(document.querySelector(`[data-barrier-handled="${OPEN_ID}"]`)).toBeNull();
  });

  test('a marker who cannot be named is "a coach" or "the gym office", never an id', async () => {
    await renderWorkspace({
      barrierReports: () => jsonResponse({
        ok: true, truncated: false, barrierReports: [
          barrier(OPEN_ID, 'Riley', { by_name: null, by_role: 'coach', at: '2026-12-11T15:00:00.000Z' }),
          barrier(DONE_ID, 'Casey', { by_name: null, by_role: 'office', at: '2026-12-11T15:00:00.000Z' }),
        ],
      }),
    });
    expect(document.querySelector(`[data-barrier-handled="${OPEN_ID}"]`)?.textContent).toMatch(/^Handled by a coach · /);
    expect(document.querySelector(`[data-barrier-handled="${DONE_ID}"]`)?.textContent).toMatch(/^Handled by the gym office · /);
  });

  test('a cut-off list is a floor only when every listed report is open', async () => {
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: true, barrierReports: [barrier(OPEN_ID, 'Riley'), barrier(DONE_ID, 'Casey')] }),
    });
    expect(countValue('barrier')).toBe('2+');
  });

  test('with one handled report on a cut-off page every open one is listed, so the count is exact', async () => {
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: true, barrierReports: [barrier(OPEN_ID, 'Riley'), barrier(DONE_ID, 'Casey', JORDAN)] }),
    });
    expect(countValue('barrier')).toBe('1');
  });

  test('the all-clear names open barrier reports: a handled one is not "none reported"', async () => {
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(DONE_ID, 'Casey', JORDAN)] }),
    });
    expect(needs().getByRole('heading', { name: 'Nothing needs you right now' })).toBeTruthy();
    expect(needs().getByText(/open family barrier report/)).toBeTruthy();
  });

  test('a failed write\'s line goes when a fresh read lands (review of #2677)', async () => {
    let handled = false;
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley', handled ? JORDAN : null)] }),
      barrierPost: () => jsonResponse({ error: 'boom' }, { ok: false, status: 409 }),
    });
    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    await act(async () => {});
    expect(panel().getByRole('alert')).toBeTruthy();

    // Another coach marks it meanwhile; Refresh shows that, and the old failure line is gone.
    handled = true;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh family barrier reports' }));
    });
    await act(async () => {});
    expect(document.querySelector(`[data-barrier-handled="${OPEN_ID}"]`)?.textContent).toMatch(/^Handled by Jordan/);
    expect(panel().queryByRole('alert')).toBeNull();
  });

  test('an older read that lands last does not undo a newer one (review of #2677)', async () => {
    let handled = false;
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley', handled ? JORDAN : null)] }),
    });
    expect(countValue('barrier')).toBe('1');

    // From here: the mark's POST and the first barrier read after it are held, so the order they
    // land in can be set. The read a Refresh sends while the POST is out was taken before the
    // mark, so it says "open".
    const fetchMock = global.fetch as jest.Mock;
    const previous = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    let releasePost: () => void = () => {};
    let releaseStale: () => void = () => {};
    let staleHeld = false;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/coach/barrier-reports') && init?.method === 'POST') {
        await new Promise<void>((resolve) => { releasePost = resolve; });
        handled = true;
        return jsonResponse({ ok: true, outcome: 'marked' });
      }
      if (url.includes('/api/pilot/coach/barrier-reports') && !staleHeld) {
        staleHeld = true;
        const stale = jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] });
        await new Promise<void>((resolve) => { releaseStale = resolve; });
        return stale;
      }
      return previous(input, init);
    });

    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    // Refresh while the mark is out: its read is the stale one, and it is held.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh family barrier reports' }));
    });
    // The mark lands, and its own re-read (the newer one) answers "handled".
    await act(async () => { releasePost(); });
    await act(async () => {});
    await act(async () => {});
    // Then the older read lands last.
    await act(async () => { releaseStale(); });
    await act(async () => {});

    expect(countValue('barrier')).toBe('0');
    expect(document.querySelector(`[data-barrier-handled="${OPEN_ID}"]`)?.textContent).toMatch(/^Handled by Jordan/);
  });
});


describe('COACHHOME-1 PR a (31B-F6, 31B-F8): a lost reply is not "not done", and the count reads on the timer', () => {
  const barrierReads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/api/pilot/coach/barrier-reports')
    && (init as RequestInit | undefined)?.method !== 'POST').length;

  test('31B-F6: a lost reply to Mark handled says it is not known, reads the list again and shows what was stored', async () => {
    let handled = false;
    const fetchMock = await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley', handled ? JORDAN : null)] }),
      barrierPost: () => {
        handled = true; // stored, but the reply never came back
        throw new TypeError('network lost');
      },
    });
    const before = barrierReads(fetchMock);
    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    await act(async () => {});
    expect(barrierReads(fetchMock)).toBe(before + 1);
    // 34C-F2: the list was read and shows the answer, so the "not known" line is gone (it stood here before).
    expect(panel().queryByRole('alert')).toBeNull();
    expect(countValue('barrier')).toBe('0');
    expect(document.querySelector(`[data-barrier-handled="${OPEN_ID}"]`)?.textContent).toMatch(/^Handled by Jordan/);
  });

  test('31B-F6: a lost reply to Take back says it is not known and reads the list again', async () => {
    const fetchMock = await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(DONE_ID, 'Casey', JORDAN)] }),
      barrierPost: () => { throw new TypeError('network lost'); },
    });
    const before = barrierReads(fetchMock);
    await act(async () => {
      fireEvent.click(panel().getByRole('button', { name: /^Take back/ }));
    });
    await act(async () => {});
    expect(barrierReads(fetchMock)).toBe(before + 1);
    expect(panel().queryByRole('alert')).toBeNull();
  });

  test('31B-F6: a 2xx whose body cannot be read is also "not known"; a readable refusal keeps its words', async () => {
    await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] }),
      barrierPost: () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } } as unknown as Response),
    });
    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    await act(async () => {});
    expect(panel().queryByRole('alert')).toBeNull();
  });

  test('34C-F1: a server error after Mark handled is not "not marked": it says not known and reads the list again', async () => {
    let handled = false;
    const fetchMock = await renderWorkspace({
      barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley', handled ? JORDAN : null)] }),
      barrierPost: () => {
        handled = true; // stored, then the server failed before it answered
        return jsonResponse({ ok: false, error: 'Internal error' }, { ok: false, status: 500 });
      },
    });
    const before = barrierReads(fetchMock);
    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    await act(async () => {});
    expect(barrierReads(fetchMock)).toBe(before + 1);
    expect(document.body.textContent).not.toMatch(/was not marked handled/i);
    expect(document.querySelector(`[data-barrier-handled="${OPEN_ID}"]`)?.textContent).toMatch(/^Handled by Jordan/);
  });

  test('34C-F1: a server error shows "not known" when the read that follows also fails; a refusal keeps its own words', async () => {
    let failReads = false;
    await renderWorkspace({
      barrierReports: () => (failReads
        ? jsonResponse({ error: 'down' }, { ok: false, status: 503 })
        : jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] })),
      barrierPost: () => { failReads = true; return jsonResponse({ ok: false, error: 'Internal error' }, { ok: false, status: 502 }); },
    });
    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    await act(async () => {});
    expect(panel().getByRole('alert').textContent).toMatch(/^Not known whether it was marked handled\. Check the list before trying again\.$/);
  });

  test('31B-F6: when the read after a lost reply fails too, the "not known" line still shows', async () => {
    let failReads = false;
    await renderWorkspace({
      barrierReports: () => (failReads
        ? jsonResponse({ error: 'down' }, { ok: false, status: 503 })
        : jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley')] })),
      barrierPost: () => { failReads = true; throw new TypeError('network lost'); },
    });
    pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
    await act(async () => {});
    await act(async () => {});
    // 32B-F5: the list that was read stays, with when it was read; the "not known" line is on its row.
    expect(screen.getByTestId('barrier-reports-stale')).toBeTruthy();
    expect(panel().getByRole('alert').textContent).toMatch(/^Not known whether it was marked handled\. Check the list before trying again\.$/);
  });

  describe('on the timer', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    test('31B-F8: a report another coach handled leaves the count after one interval, with no Refresh', async () => {
      let handled = false;
      const fetchMock = await renderWorkspace({
        barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley', handled ? JORDAN : null)] }),
      });
      expect(countValue('barrier')).toBe('1');
      const before = barrierReads(fetchMock);
      handled = true;
      await act(async () => { jest.advanceTimersByTime(COACH_TILES_REFRESH_MS + 50); });
      await act(async () => {});
      expect(barrierReads(fetchMock)).toBeGreaterThan(before);
      expect(countValue('barrier')).toBe('0');
      expect(document.querySelector(`[data-barrier-handled="${OPEN_ID}"]`)?.textContent).toMatch(/^Handled by Jordan/);
    });

    test('condition 1: the timed read does not clear a refusal before the coach has read it (a "not known" line goes once the list is read, 34C-F2)', async () => {
      const fetchMock = await renderWorkspace({
        barrierReports: () => jsonResponse({ ok: true, truncated: false, barrierReports: [barrier(OPEN_ID, 'Riley'), barrier(DONE_ID, 'Casey', JORDAN)] }),
        barrierPost: (body) => (body.note_id === OPEN_ID
          ? jsonResponse({ error: 'Report not found.' }, { ok: false, status: 404 })
          : (() => { throw new TypeError('network lost'); })()),
      });
      pressArmed(panel().getByRole('button', { name: 'Mark handled' }));
      await act(async () => {});
      await act(async () => {});
      await act(async () => {
        fireEvent.click(panel().getByRole('button', { name: /^Take back/ }));
      });
      await act(async () => {});
      // The lost reply's own re-read already answered its "not known" line; the refusal stays.
      expect(panel().getAllByRole('alert')).toHaveLength(1);

      const before = barrierReads(fetchMock);
      await act(async () => { jest.advanceTimersByTime(COACH_TILES_REFRESH_MS + 50); });
      await act(async () => {});
      expect(barrierReads(fetchMock)).toBeGreaterThan(before);
      const lines = panel().getAllByRole('alert').map((node) => node.textContent ?? '');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/not found/i);
    });
  });
});
