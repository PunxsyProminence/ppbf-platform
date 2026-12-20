/**
 * @jest-environment jsdom
 */

/*
 * The athlete's own Locker choices, from their page (lane FLOORCARD, FC-2c;
 * plan section 7, "FC-2c changes"; App Overwatch comment 7896013464 on PR
 * 2408). What is worth a test:
 *   1. each change is one PATCH of one field to /api/pilot/earned/choices,
 *      naming no athlete, and shows at once;
 *   2. "Saved" is a status; "Could not save" is an alert, and a failed change
 *      goes back to where it was;
 *   3. changes are sent one at a time, in the order they were made;
 *   4. the goals to pin are the signed-in athlete's own, read from the goals
 *      route they already read.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import AthleteEarnedPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const EARNED = {
  ok: true,
  athlete_id: 'ath-own',
  session_seals: [
    { sessions: 13, earned_on: '2026-11-20', out: true },
    { sessions: 5, earned_on: '2026-10-02', out: true },
  ],
  milestones: [],
  recognitions: [],
  recognitions_capped: false,
  goals_reached: [],
  one_percent_club: [],
  finish: 'plank',
  finishes_unlocked: ['plank', 'canvas', 'hide'],
  finish_waiting: false,
  pinned_goal: null,
};

const GOALS = {
  ok: true,
  items: [
    { goal_id: 'g-2', title: 'Run a mile without stopping', reached_at: null },
    { goal_id: 'g-1', title: 'Skip rope for five minutes', reached_at: '2026-11-25T18:00:00.000Z' },
  ],
};

function json(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

interface Pending {
  readonly body: unknown;
  readonly answer: (status: number) => void;
}

let fetchMock: jest.Mock;
let writes: Pending[];

function stub() {
  writes = [];
  fetchMock = jest.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/api/pilot/auth/session')) return Promise.resolve(json(200, { authenticated: true, athlete_id: 'ath-own' }));
    if (url.includes('/api/pilot/earned/athlete')) return Promise.resolve(json(200, EARNED));
    if (url.includes('/api/pilot/goals/personal')) return Promise.resolve(json(200, GOALS));
    if (url.endsWith('/api/pilot/earned/choices')) {
      return new Promise<Response>((resolve) => {
        writes.push({ body: JSON.parse(String(init?.body)), answer: (status) => resolve(json(status, { ok: status === 200 })) });
      });
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

async function renderPage() {
  await act(async () => {
    render(<AthleteEarnedPage />);
  });
}

function writeCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/pilot/earned/choices'));
}

function sealSwitch(words: string): HTMLInputElement {
  return screen.getByRole('switch', { name: new RegExp(`${words}.*Out on your Locker`) }) as HTMLInputElement;
}

async function answer(index: number, status: number) {
  await act(async () => {
    writes[index].answer(status);
  });
}

beforeEach(() => stub());

describe('the athlete\'s Locker choices', () => {
  test('a switch is one PATCH of one item, naming no athlete; it shows at once, and "Saved" is a status', async () => {
    await renderPage();
    await act(async () => {
      fireEvent.click(sealSwitch('5 sessions logged'));
    });
    expect(sealSwitch('5 sessions logged').checked).toBe(false);

    const [[url, init]] = writeCalls();
    expect(url).toMatch(/\/api\/pilot\/earned\/choices$/);
    expect(init).toMatchObject({ method: 'PATCH', credentials: 'include' });
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(writes[0].body).toEqual({ item: { kind: 'session_seal', key: '5', out: false } });
    expect(JSON.stringify(writes[0].body)).not.toContain('ath-own');

    await answer(0, 200);
    expect(screen.getByRole('status').textContent).toBe('Saved');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a change that fails goes back to where it was and says so, as an alert', async () => {
    await renderPage();
    await act(async () => {
      fireEvent.click(sealSwitch('5 sessions logged'));
    });
    await answer(0, 500);
    expect(sealSwitch('5 sessions logged').checked).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('Could not save. It is back as it was.');
    expect(screen.queryByText('Saved')).toBeNull();
  });

  test('changes are sent one at a time, in the order they were made', async () => {
    await renderPage();
    await act(async () => {
      fireEvent.click(sealSwitch('5 sessions logged'));
      fireEvent.click(sealSwitch('13 sessions logged'));
      fireEvent.click(screen.getByRole('radio', { name: 'Hide' }));
    });
    // The second waits for the first to be answered.
    expect(writes.map((write) => write.body)).toEqual([{ item: { kind: 'session_seal', key: '5', out: false } }]);
    expect(screen.queryByText('Saved')).toBeNull();

    await answer(0, 200);
    expect(writes.map((write) => write.body)).toEqual([
      { item: { kind: 'session_seal', key: '5', out: false } },
      { item: { kind: 'session_seal', key: '13', out: false } },
    ]);
    // Not saved until the last one is.
    expect(screen.queryByText('Saved')).toBeNull();
    await answer(1, 200);
    expect(writes.map((write) => write.body)[2]).toEqual({ finish: 'hide' });
    await answer(2, 200);
    expect(screen.getByRole('status').textContent).toBe('Saved');
  });

  test('one failure among several puts back only its own change', async () => {
    await renderPage();
    await act(async () => {
      fireEvent.click(sealSwitch('5 sessions logged'));
      fireEvent.click(sealSwitch('13 sessions logged'));
    });
    await answer(0, 500);
    await answer(1, 200);
    expect(sealSwitch('5 sessions logged').checked).toBe(true);
    expect(sealSwitch('13 sessions logged').checked).toBe(false);
    expect(screen.getByRole('alert').textContent).toBe('Could not save. It is back as it was.');
  });

  test('the finish: picked at once; a failure puts the one before back', async () => {
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Canvas' }));
    });
    expect(writes[0].body).toEqual({ finish: 'canvas' });
    expect(screen.getByText('Locker finish: Canvas')).toBeTruthy();
    await answer(0, 404);
    expect((screen.getByRole('radio', { name: 'Plank' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Locker finish: Plank')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  test('the pin: the signed-in athlete\'s own goals, reached or not; pinning and unpinning', async () => {
    await renderPage();
    const goalReads = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/pilot/goals/personal'));
    expect(goalReads).toEqual([expect.stringMatching(/\/api\/pilot\/goals\/personal\?athlete_id=ath-own$/)]);

    const pin = screen.getByRole('combobox', { name: 'Pinned goal' });
    await act(async () => {
      fireEvent.change(pin, { target: { value: 'g-2' } });
    });
    expect(writes[0].body).toEqual({ pinned_goal_id: 'g-2' });
    expect(screen.getByText('Working toward: Run a mile without stopping')).toBeTruthy();
    await answer(0, 200);

    await act(async () => {
      fireEvent.change(pin, { target: { value: '' } });
    });
    expect(writes[1].body).toEqual({ pinned_goal_id: null });
    expect(document.body.textContent).not.toContain('Working toward');
    await answer(1, 500);
    expect(screen.getByText('Working toward: Run a mile without stopping')).toBeTruthy();
  });

  test('goals that cannot be read leave the pin out rather than claim there are none', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.endsWith('/api/pilot/auth/session')) return Promise.resolve(json(200, { authenticated: true, athlete_id: 'ath-own' }));
      if (url.includes('/api/pilot/earned/athlete')) return Promise.resolve(json(200, EARNED));
      return Promise.resolve(json(500, { ok: false }));
    });
    await renderPage();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.body.textContent).not.toContain('No goal in your own words to pin yet.');
    expect(screen.getAllByRole('switch')).toHaveLength(2);
  });
});
