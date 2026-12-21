/**
 * @jest-environment jsdom
 */

/*
 * The athlete's own Locker choices, from their page (lane FLOORCARD, FC-2c;
 * plan section 7, "FC-2c changes"; App Overwatch comment 7896013464 on PR
 * 2408). What is worth a test:
 *   1. each change is one PATCH of one field to /api/pilot/earned/choices,
 *      naming no athlete, and shows at once;
 *   2. "Saved" is a status; "Could not save" is an alert naming the setting,
 *      both always there; a failed change goes back to what the server holds,
 *      even when other changes to the same setting were made after it;
 *   3. changes are sent one at a time, in the order they were made, and a
 *      read on return never undoes one;
 *   4. the goals to pin are the signed-in athlete's own, read from the goals
 *      route they already read, and never another athlete's.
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
// Who the session names, what the earned read answers, and the goals read: a test may change or hold each.
let signedIn: string;
let earnedRead: (athleteId: string) => Promise<Response>;
let goalsRead: (athleteId: string) => Promise<Response>;

function stub() {
  writes = [];
  signedIn = 'ath-own';
  earnedRead = () => Promise.resolve(json(200, EARNED));
  goalsRead = () => Promise.resolve(json(200, GOALS));
  fetchMock = jest.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/api/pilot/auth/session')) return Promise.resolve(json(200, { authenticated: true, athlete_id: signedIn }));
    if (url.includes('/api/pilot/earned/athlete')) return earnedRead(new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '');
    if (url.includes('/api/pilot/goals/personal')) return goalsRead(new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '');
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

const ITEM_FAILED = 'Could not save what is out on your Locker, so it is back to what was saved.';

let rereadTick = 0;
/** The athlete comes back to the screen: past the read hook's one-second gap, visible, event fired. */
async function comeBack() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  rereadTick += 1;
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000 * rereadTick);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** A response held until the test lets it go. */
function held(): { readonly response: Promise<Response>; readonly release: (status: number, body: unknown) => void } {
  let release: (status: number, body: unknown) => void = () => undefined;
  const response = new Promise<Response>((resolve) => {
    release = (status, body) => resolve(json(status, body));
  });
  return { response, release };
}

beforeEach(() => stub());
afterAll(() => jest.restoreAllMocks());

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
    expect(screen.getByRole('alert').textContent).toBe('');
  });

  test('a change that fails goes back to where it was and says so, as an alert', async () => {
    await renderPage();
    await act(async () => {
      fireEvent.click(sealSwitch('5 sessions logged'));
    });
    await answer(0, 500);
    expect(sealSwitch('5 sessions logged').checked).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(ITEM_FAILED);
    expect(screen.getByRole('status').textContent).toBe('');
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
    expect(screen.getByRole('alert').textContent).toBe(ITEM_FAILED);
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
    expect(screen.getByRole('alert').textContent).toBe('Could not save the Locker finish, so it is back to what was saved.');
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

describe('what the two reviews of FC-2c found', () => {
  const flip = async (words: string) => {
    await act(async () => {
      fireEvent.click(sealSwitch(words));
    });
  };

  test('the same switch changed three times, the first failing: it shows what the server holds', async () => {
    await renderPage();
    await flip('5 sessions logged'); // in the bag
    await flip('5 sessions logged'); // out
    await flip('5 sessions logged'); // in the bag
    expect(sealSwitch('5 sessions logged').checked).toBe(false);
    await answer(0, 500);
    await answer(1, 200);
    await answer(2, 200);
    expect(writes.map((write) => write.body)).toEqual([false, true, false].map((out) => ({ item: { kind: 'session_seal', key: '5', out } })));
    expect(sealSwitch('5 sessions logged').checked).toBe(false);
    expect(screen.getByRole('alert').textContent).toBe(ITEM_FAILED);
  });

  test('the same switch changed twice, both failing: it is out again, as the server holds it', async () => {
    await renderPage();
    await flip('5 sessions logged');
    await flip('5 sessions logged');
    await answer(0, 500);
    await answer(1, 503);
    expect(sealSwitch('5 sessions logged').checked).toBe(true);
  });

  test('two finishes in a row, the first failing and the second saved: the second shows', async () => {
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Canvas' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Hide' }));
    });
    await answer(0, 500);
    await answer(1, 200);
    expect(screen.getByText('Locker finish: Hide')).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Hide' }) as HTMLInputElement).checked).toBe(true);
  });

  test('a read on return while a change waits keeps the change, and it stays once saved', async () => {
    await renderPage();
    await flip('5 sessions logged');
    await comeBack(); // the read still says out
    expect(sealSwitch('5 sessions logged').checked).toBe(false);
    await answer(0, 200);
    expect(sealSwitch('5 sessions logged').checked).toBe(false);
    expect(screen.getByRole('status').textContent).toBe('Saved');
  });

  test('a read begun before a change was saved, landing after, does not undo it', async () => {
    await renderPage();
    await flip('5 sessions logged');
    const late = held();
    earnedRead = () => late.response;
    await comeBack();
    await answer(0, 200);
    await act(async () => {
      late.release(200, EARNED); // read before the save: still out
    });
    expect(sealSwitch('5 sessions logged').checked).toBe(false);
  });

  test('a later save says "Saved" after an earlier failure, and a new change clears both lines', async () => {
    await renderPage();
    await flip('5 sessions logged');
    await answer(0, 500);
    expect(screen.getByRole('alert').textContent).toBe(ITEM_FAILED);
    await flip('13 sessions logged');
    expect(screen.getByRole('alert').textContent).toBe('');
    await answer(1, 200);
    expect(screen.getByRole('status').textContent).toBe('Saved');
    expect(screen.getByRole('alert').textContent).toBe('');
    await flip('13 sessions logged');
    expect(screen.getByRole('status').textContent).toBe('');
    // Both lines sit together, kept in view while the card scrolls.
    expect(screen.getByRole('status').parentElement).toBe(screen.getByRole('alert').parentElement);
    expect(screen.getByRole('status').parentElement?.className).toContain('sticky');
  });

  test('the alert names each setting that could not be saved', async () => {
    await renderPage();
    await flip('5 sessions logged');
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Canvas' }));
      fireEvent.change(screen.getByRole('combobox', { name: 'Pinned goal' }), { target: { value: 'g-2' } });
    });
    await answer(0, 500);
    await answer(1, 500);
    await answer(2, 500);
    expect(Array.from(screen.getByRole('alert').children).map((line) => line.textContent)).toEqual([
      ITEM_FAILED,
      'Could not save the Locker finish, so it is back to what was saved.',
      'Could not save the pinned goal, so it is back to what was saved.',
    ]);
  });

  test('a waiting finish: choosing the finish shown ends the wait; a failure brings the wait back', async () => {
    earnedRead = () => Promise.resolve(json(200, { ...EARNED, finish: 'plank', finish_waiting: true }));
    await renderPage();
    expect(screen.getByText('Comes back if the award it needs is restored.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Plank' }));
    });
    expect(writes[0].body).toEqual({ finish: 'plank' });
    expect(screen.queryByText('Comes back if the award it needs is restored.')).toBeNull();
    await answer(0, 500);
    expect(screen.getByText('Comes back if the award it needs is restored.')).toBeTruthy();
  });

  test('pinning a reached goal reads "Pinned goal", not "Working toward"; the goals are read with the session', async () => {
    await renderPage();
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/pilot/goals/personal')) ?? [];
    expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: 'Pinned goal' }), { target: { value: 'g-1' } });
    });
    expect(screen.getByText('Pinned goal: Skip rope for five minutes')).toBeTruthy();
  });

  test('the goals are read again on return', async () => {
    await renderPage();
    goalsRead = () => Promise.resolve(json(200, { ok: true, items: [...GOALS.items, { goal_id: 'g-3', title: 'Hold a plank for a minute', reached_at: null }] }));
    await comeBack();
    const pin = screen.getByRole('combobox', { name: 'Pinned goal' }) as HTMLSelectElement;
    expect(Array.from(pin.options).map((option) => option.value)).toContain('g-3');
  });

  test('another athlete signed in on this screen: never the last athlete\'s goals, nor their waiting changes', async () => {
    const own = held();
    goalsRead = (athleteId) => (athleteId === 'ath-own' ? own.response : Promise.resolve(json(200, {
      ok: true, items: [{ goal_id: 'g-9', title: 'Learn a cartwheel', reached_at: null }],
    })));
    await renderPage();
    await flip('5 sessions logged');
    await flip('13 sessions logged');

    signedIn = 'ath-other';
    earnedRead = () => Promise.resolve(json(200, { ...EARNED, athlete_id: 'ath-other' }));
    await comeBack();
    // The first athlete's goals answer late, after the other athlete's: they never show.
    await act(async () => {
      own.release(200, GOALS);
    });
    const pin = screen.getByRole('combobox', { name: 'Pinned goal' }) as HTMLSelectElement;
    expect(Array.from(pin.options).map((option) => option.textContent)).toEqual(['No pinned goal', 'Learn a cartwheel']);
    // The other athlete's Locker shows as read, and the first athlete's queued change is not sent.
    expect(sealSwitch('5 sessions logged').checked).toBe(true);
    await answer(0, 200);
    expect(writes).toHaveLength(1);
    expect(sealSwitch('13 sessions logged').checked).toBe(true);
  });
});

test('while another athlete\'s goals are still being read, or cannot be read, the last athlete\'s are never offered', async () => {
  await renderPage();
  expect(screen.getByRole('combobox', { name: 'Pinned goal' })).toBeTruthy();
  const other = held();
  goalsRead = () => other.response;
  signedIn = 'ath-other';
  earnedRead = () => Promise.resolve(json(200, { ...EARNED, athlete_id: 'ath-other' }));
  await comeBack();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(document.body.textContent).not.toContain('Run a mile without stopping');
  await act(async () => {
    other.release(500, { ok: false });
  });
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(document.body.textContent).not.toContain('Skip rope for five minutes');
});
