/**
 * @jest-environment jsdom
 */

/**
 * CAPS-2 (9A-F2, 14F-F5): a person's sessions past the newest 200 can be read
 * and corrected from the correction desk.
 *
 * The cases are about the ways that goes wrong: an older session that vanishes
 * the moment it is opened, a list that is replaced by a read that does not hold
 * the rows already shown, a late answer under the wrong person, and a lost
 * reply reported as "not saved".
 */

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import AdminFloorHoursPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

const originalFetch = global.fetch;

function totalsRow(person: string) {
  return {
    person_account_id: person, athlete_id: null, activity_domain: 'boxing', period_year: 2026, period_quarter: 3,
    hours: '5.5', recorded_minutes: '360', adjustment_minutes: '0', sessions_recorded: '4',
    first_recorded: '2026-07-01', last_recorded: '2026-08-01',
  };
}

function session(id: string, day: string, effective = 60, person = 'coach-1') {
  return {
    activity_id: id, person_account_id: person, activity_domain: 'boxing', activity_type: 'session',
    occurred_on: day, recorded_minutes: 60, adjustment_minutes: effective - 60, effective_minutes: effective,
  };
}

const FIRST = [session('act-a', '2026-08-04'), session('act-b', '2026-08-03')];
const OLDER = [session('act-c', '2026-08-02'), session('act-d', '2026-08-01')];
const FIRST_NEXT = { occurred_on: '2026-08-03', activity_id: 'act-b' };

function json(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response> | undefined;

function install(handler: Handler, people = ['coach-1']): jest.Mock {
  const mock = jest.fn(async (rawUrl: string, init?: RequestInit) => {
    const url = new URL(String(rawUrl), 'http://localhost');
    if (!url.pathname.includes('/api/pilot/admin/floor-hours')) {
      throw new Error(`Unexpected fetch: ${rawUrl}`);
    }
    const custom = handler(url, init);
    if (custom) return custom;
    if (init?.method === 'POST') throw new Error('test bug: no POST handler');
    if (url.searchParams.has('person_account_id')) {
      return json(200, {
        floor_hours: people.map(totalsRow),
        activities: { rows: FIRST, total: 4, limit: 2, next: FIRST_NEXT },
        adjustments: url.searchParams.has('activity_id') ? [] : null,
      });
    }
    return json(200, { floor_hours: people.map(totalsRow), activities: null, adjustments: null });
  });
  global.fetch = mock as never;
  return mock;
}

async function renderPage(handler: Handler, people?: string[]): Promise<jest.Mock> {
  const mock = install(handler, people);
  await act(async () => {
    render(<AdminFloorHoursPage />);
  });
  return mock;
}

async function openSessions(index = 0) {
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /Open the sessions behind/ })[index]);
  });
}

async function showOlder() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
  });
}

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('Show older', () => {
  test('reads the next page by the last row\'s date and id, adds it under the rows shown, and keeps every row once', async () => {
    const mock = await renderPage((url) => {
      if (url.searchParams.get('before_activity_id') === 'act-b') {
        // The server may send a row the page already shows (a session moved);
        // it is shown once.
        return json(200, {
          floor_hours: [], adjustments: null,
          activities: { rows: [FIRST[1], ...OLDER], total: 4, limit: 2, next: null },
        });
      }
      return undefined;
    });
    await openSessions();
    await screen.findByText(/Showing 2 of 4 sessions/);

    await showOlder();

    await waitFor(() => expect(screen.getAllByRole('button', { name: /Correct the session on/ })).toHaveLength(4));
    const call = mock.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost')).find((u) => u.searchParams.has('before_occurred_on'))!;
    expect(call.searchParams.get('before_occurred_on')).toBe('2026-08-03');
    expect(call.searchParams.get('before_activity_id')).toBe('act-b');
    expect(call.searchParams.get('person_account_id')).toBe('coach-1');
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(screen.queryByText(/Showing \d+ of/)).toBeNull();
    expect(screen.queryByText(/cannot be corrected from this screen/)).toBeNull();
  });

  test('a failed older read keeps what is shown and says so; trying again works', async () => {
    let fail = true;
    await renderPage((url) => {
      if (url.searchParams.has('before_activity_id') && !url.searchParams.has('activity_id')) {
        if (fail) return json(500, {});
        return json(200, { floor_hours: [], adjustments: null, activities: { rows: OLDER, total: 4, limit: 2, next: null } });
      }
      return undefined;
    });
    await openSessions();
    await screen.findByText(/Showing 2 of 4 sessions/);

    await showOlder();

    expect(await screen.findByText(/Older sessions could not be read/)).not.toBeNull();
    expect(screen.getAllByRole('button', { name: /Correct the session on/ })).toHaveLength(2);
    expect(screen.getByText(/Showing 2 of 4 sessions/)).not.toBeNull();

    fail = false;
    await showOlder();
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Correct the session on/ })).toHaveLength(4));
    expect(screen.queryByText(/Older sessions could not be read/)).toBeNull();
  });

  test('a late older answer for the person before is dropped, under the person open now', async () => {
    let release: (value: Response) => void = () => undefined;
    const late = new Promise<Response>((resolve) => { release = resolve; });
    await renderPage((url) => {
      const person = url.searchParams.get('person_account_id');
      if (person === 'coach-1' && url.searchParams.has('before_activity_id')) return late;
      if (person === 'coach-2') {
        return json(200, {
          floor_hours: [], adjustments: null,
          activities: { rows: [session('act-z', '2026-06-01', 60, 'coach-2')], total: 1, limit: 2, next: null },
        });
      }
      return undefined;
    }, ['coach-1', 'coach-2']);
    await openSessions(0);
    await screen.findByText(/Showing 2 of 4 sessions/);
    await showOlder(); // out, not answered

    await openSessions(1);
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Correct the session on/ })).toHaveLength(1));
    await act(async () => {
      release(json(200, { floor_hours: [], adjustments: null, activities: { rows: OLDER, total: 4, limit: 2, next: null } }));
    });

    expect(screen.getAllByRole('button', { name: /Correct the session on/ })).toHaveLength(1);
  });

  test('everything loaded but the total is higher: one line says so and how to see it', async () => {
    await renderPage((url) => {
      if (url.searchParams.has('person_account_id')) {
        return json(200, {
          floor_hours: [totalsRow('coach-1')], adjustments: null,
          activities: { rows: FIRST, total: 3, limit: 200, next: null },
        });
      }
      return undefined;
    });
    await openSessions();

    expect(await screen.findByText(/The total is 3, and 2 are listed here: a session may have been added/)).not.toBeNull();
    // One line, not two: the "Showing N of M" line belongs to a list that has older pages.
    expect(screen.queryByText(/Showing \d+ of/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Read the list again' })).not.toBeNull();
  });
});

describe('an older session can be opened and corrected, and stays on screen', () => {
  async function toOlder(handler: Handler) {
    const mock = await renderPage((url, init) => {
      if (url.searchParams.has('before_activity_id') && !url.searchParams.has('activity_id')) {
        return json(200, { floor_hours: [], adjustments: null, activities: { rows: OLDER, total: 4, limit: 2, next: null } });
      }
      return handler(url, init);
    });
    await openSessions();
    await screen.findByText(/Showing 2 of 4 sessions/);
    await showOlder();
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Correct the session on/ })).toHaveLength(4));
    return mock;
  }

  async function openSecondPageSession() {
    // The fourth row: the oldest, reached with "Show older".
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Correct the session on/ })[3]);
    });
  }

  test('opening it reads once from the row just above it, keeps the whole list, and shows its trail', async () => {
    let release: (value: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    const mock = await toOlder((url) => (url.searchParams.get('activity_id') === 'act-d' ? held : undefined));

    await openSecondPageSession();

    // While it reads: the list stays on screen, the trail area says it is reading.
    expect(screen.getAllByRole('button', { name: /Correct the session on/ }).length + screen.getAllByText(/min recorded/).length).toBeGreaterThanOrEqual(4);
    expect(screen.getAllByText(/min recorded/)).toHaveLength(4);
    expect(screen.getByText(/Reading the corrections already filed/)).not.toBeNull();
    const call = mock.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost')).find((u) => u.searchParams.get('activity_id') === 'act-d')!;
    expect(call.searchParams.get('before_occurred_on')).toBe('2026-08-02');
    expect(call.searchParams.get('before_activity_id')).toBe('act-c');

    await act(async () => {
      release(json(200, {
        floor_hours: [],
        activities: { rows: [session('act-d', '2026-08-01', 45)], total: 4, limit: 2, next: null },
        adjustments: [{
          adjustment_id: 'adj-9', activity_id: 'act-d', delta_minutes: -15, reason: 'An earlier fix for this one',
          adjusted_by_account_id: 'admin-1', adjusted_by_role: 'organization_admin', adjusted_at: '2026-08-02T10:00:00.000Z',
        }],
      }));
    });

    expect(await screen.findByText(/An earlier fix for this one/)).not.toBeNull();
    expect(screen.getAllByText(/min recorded/)).toHaveLength(4); // none added, none dropped
    expect(screen.getByText(/45 min counted/)).not.toBeNull();
  });

  test('a correction on it leaves every row shown, with the session\'s new minutes', async () => {
    await toOlder((url, init) => {
      if (init?.method === 'POST') {
        return json(201, { adjustment: {
          adjustment_id: 'adj-1', activity_id: 'act-d', delta_minutes: -10, reason: 'Timer was left running',
          adjusted_by_account_id: 'admin-1', adjusted_by_role: 'organization_admin', adjusted_at: '2026-08-28T23:00:00.000Z',
        } });
      }
      if (url.searchParams.get('activity_id') === 'act-d') {
        return json(200, {
          floor_hours: [], adjustments: [],
          activities: { rows: [session('act-d', '2026-08-01', url.searchParams.get('x') ? 60 : 50)], total: 4, limit: 2, next: null },
        });
      }
      return undefined;
    });
    await openSecondPageSession();
    await screen.findByText(/No corrections filed against this session yet/);
    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-10' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), { target: { value: 'Timer was left running' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    expect(await screen.findByText(/Correction recorded/)).not.toBeNull();
    expect(screen.getAllByText(/min recorded/)).toHaveLength(4);
    expect(screen.getByText(/50 min counted/)).not.toBeNull();
  });

  test('a failed trail read on opening says so with Try again, never an empty trail; the list stays', async () => {
    let fail = true;
    await toOlder((url) => {
      if (url.searchParams.get('activity_id') === 'act-d') {
        if (fail) return json(500, {});
        return json(200, {
          floor_hours: [], adjustments: [],
          activities: { rows: [session('act-d', '2026-08-01')], total: 4, limit: 2, next: null },
        });
      }
      return undefined;
    });
    await openSecondPageSession();

    expect(await screen.findByText('The corrections already filed could not be read.')).not.toBeNull();
    expect(screen.queryByText(/No corrections filed against this session yet/)).toBeNull();
    expect(screen.getAllByText(/min recorded/)).toHaveLength(4);

    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(await screen.findByText(/No corrections filed against this session yet/)).not.toBeNull();
  });

  test('a correction that is recorded but whose session cannot be read again says exactly that', async () => {
    let reads = 0;
    await toOlder((url, init) => {
      if (init?.method === 'POST') {
        return json(201, { adjustment: {
          adjustment_id: 'adj-1', activity_id: 'act-d', delta_minutes: -10, reason: 'Timer was left running',
          adjusted_by_account_id: 'admin-1', adjusted_by_role: 'organization_admin', adjusted_at: '2026-08-28T23:00:00.000Z',
        } });
      }
      if (url.searchParams.get('activity_id') === 'act-d') {
        reads += 1;
        if (reads > 1) return json(500, {});
        return json(200, {
          floor_hours: [], adjustments: [],
          activities: { rows: [session('act-d', '2026-08-01')], total: 4, limit: 2, next: null },
        });
      }
      return undefined;
    });
    await openSecondPageSession();
    await screen.findByText(/No corrections filed against this session yet/);
    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-10' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), { target: { value: 'Timer was left running' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    expect(await screen.findByText(/The correction is recorded, and this session.s minutes could not be read again/)).not.toBeNull();
    expect(screen.getAllByText(/min recorded/)).toHaveLength(4);
  });
});

describe('a filing whose result is not known', () => {
  async function file(handler: Handler) {
    const mock = await renderPage((url, init) => {
      if (url.searchParams.get('activity_id') === 'act-a' && init?.method !== 'POST') {
        return json(200, {
          floor_hours: [], adjustments: [{
            adjustment_id: 'adj-saved', activity_id: 'act-a', delta_minutes: -10, reason: 'Filed a moment ago',
            adjusted_by_account_id: 'admin-1', adjusted_by_role: 'organization_admin', adjusted_at: '2026-08-28T23:00:00.000Z',
          }],
          activities: { rows: [session('act-a', '2026-08-04', 50)], total: 4, limit: 2, next: FIRST_NEXT },
        });
      }
      return handler(url, init);
    });
    await openSessions();
    await screen.findByText(/Showing 2 of 4 sessions/);
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Correct the session on/ })[0]);
    });
    await screen.findByText(/Filed a moment ago/);
    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-10' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), { target: { value: 'Timer was left running' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });
    return mock;
  }

  test('a 5xx says it is not known, keeps what was typed, and reads the trail again', async () => {
    await file((_url, init) => (init?.method === 'POST' ? json(503, {}) : undefined));

    expect(await screen.findByText('It is not known whether the correction was recorded. Look at the corrections already filed below before filing it again.')).not.toBeNull();
    expect((screen.getByLabelText('Minutes to add or subtract') as HTMLInputElement).value).toBe('-10');
    expect((screen.getByLabelText('Why this correction is being made') as HTMLInputElement).value).toBe('Timer was left running');
    expect(await screen.findByText(/Filed a moment ago/)).not.toBeNull();
    expect(screen.queryByText(/not recorded|nothing was recorded/)).toBeNull();
  });

  test('a dropped reply says the same', async () => {
    await file((_url, init) => {
      if (init?.method === 'POST') throw new Error('offline');
      return undefined;
    });

    expect(await screen.findByText(/It is not known whether the correction was recorded/)).not.toBeNull();
    expect((screen.getByLabelText('Why this correction is being made') as HTMLInputElement).value).toBe('Timer was left running');
  });

  test('a 4xx stays a refusal', async () => {
    await file((_url, init) => (init?.method === 'POST' ? json(400, { error: 'ACTIVITY_ADJUSTMENT_REASON_TOO_SHORT' }) : undefined));

    expect(await screen.findByText('ACTIVITY_ADJUSTMENT_REASON_TOO_SHORT')).not.toBeNull();
    expect(screen.queryByText(/It is not known whether/)).toBeNull();
  });
});

describe('an earlier read of the same session never puts an old trail over a newer one', () => {
  const SAVED = {
    adjustment_id: 'adj-saved', activity_id: 'act-a', delta_minutes: -10, reason: 'Filed before the first read came back',
    adjusted_by_account_id: 'admin-1', adjusted_by_role: 'organization_admin', adjusted_at: '2026-08-28T23:00:00.000Z',
  };

  /** Read 1 of act-a is held; every later read answers with the saved correction (50 minutes counted). */
  async function withFirstReadHeld(post: () => Response) {
    let release: (value: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    let sessionReads = 0;
    await renderPage((url, init) => {
      if (init?.method === 'POST') return post();
      if (url.searchParams.get('activity_id') === 'act-a') {
        sessionReads += 1;
        if (sessionReads === 1) return held;
        return json(200, {
          floor_hours: [], adjustments: [SAVED],
          activities: { rows: [session('act-a', '2026-08-04', 50)], total: 4, limit: 2, next: FIRST_NEXT },
        });
      }
      return undefined;
    });
    await openSessions();
    await screen.findByText(/Showing 2 of 4 sessions/);
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Correct the session on/ })[0] );
    });
    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-10' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), { target: { value: 'Timer was left running' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });
    return {
      releaseFirst: async () => {
        await act(async () => {
          release(json(200, {
            floor_hours: [], adjustments: [],
            activities: { rows: [session('act-a', '2026-08-04', 60)], total: 4, limit: 2, next: FIRST_NEXT },
          }));
        });
      },
    };
  }

  test('after a 503, the saved correction stays on screen when the first read answers last with an empty trail', async () => {
    const { releaseFirst } = await withFirstReadHeld(() => json(503, {}));
    expect(await screen.findByText(/Filed before the first read came back/)).not.toBeNull();

    await releaseFirst();

    expect(screen.getByText(/Filed before the first read came back/)).not.toBeNull();
    expect(screen.queryByText(/No corrections filed against this session yet/)).toBeNull();
    expect(screen.getByText(/50 min counted/)).not.toBeNull();
  });

  test('after a 201, the new minutes and trail stay when the first read answers last', async () => {
    const { releaseFirst } = await withFirstReadHeld(() => json(201, { adjustment: SAVED }));
    expect(await screen.findByText(/Correction recorded/)).not.toBeNull();
    expect(await screen.findByText(/50 min counted/)).not.toBeNull();

    await releaseFirst();

    expect(screen.getByText(/50 min counted/)).not.toBeNull();
    expect(screen.getByText(/Filed before the first read came back/)).not.toBeNull();
    expect(screen.queryByText(/could not be read again/)).toBeNull();
  });

  test('a first read that fails after a newer one landed does not replace the newer answer with an error', async () => {
    let release: (value: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    let reads = 0;
    await renderPage((url) => {
      if (url.searchParams.get('activity_id') === 'act-a') {
        reads += 1;
        if (reads === 1) return held;
        return json(200, {
          floor_hours: [], adjustments: [SAVED],
          activities: { rows: [session('act-a', '2026-08-04', 50)], total: 4, limit: 2, next: FIRST_NEXT },
        });
      }
      return undefined;
    });
    await openSessions();
    await screen.findByText(/Showing 2 of 4 sessions/);
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Correct the session on/ })[0]);
    });
    // Close and open the same session again: a new number, the first read is out of date.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Correct the session on/ })[0]);
    });
    expect(await screen.findByText(/Filed before the first read came back/)).not.toBeNull();

    await act(async () => {
      release(json(500, {}));
    });

    expect(screen.getByText(/Filed before the first read came back/)).not.toBeNull();
    expect(screen.queryByText('The corrections already filed could not be read.')).toBeNull();
  });
});
