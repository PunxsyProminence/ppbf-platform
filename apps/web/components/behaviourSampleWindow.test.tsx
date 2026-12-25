/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

import BehaviourSampleWindow, { ColleagueBehaviourWindows } from './BehaviourSampleWindow';

// The coach's sampled-window screen for gym tablets (PATTERN-1f). The routes decide who may do
// what (behaviour-windows route suites and behaviourSampleWindows.pg.test.ts); this suite asserts
// what the screen sends and shows: one athlete, one window, the coach's own taps only, and nothing
// it does not know.

const KEYS = '/api/pilot/coach/behaviour-keys';
const WINDOWS = '/api/pilot/coach/behaviour-windows';
const WINDOW = `${WINDOWS}/win-1`;
const NAMES = [
  { behaviour_key: 'k_drop', label: 'Drops the lead hand after the jab', status: 'active' },
  { behaviour_key: 'k_old', label: 'An old name', status: 'retired' },
];
const OPEN_ROW = {
  window_id: 'win-1', athlete_id: 'ath-1', behaviour_key: 'k_drop', run_id: 'run 1', context_kind: 'context',
  context_id: 'session', task_constraint: 'controlled', chances: 10, closed_at: null,
};
const SHOWN = /^Shown for Ada Reyes, chance/;
const NOT_SHOWN = /^Not shown for Ada Reyes, chance/;

function respond(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

interface Call { url: string; method: string; body: Record<string, unknown> | null }
let calls: Call[];

/** Answers by method and path; a handler returning undefined is a route this test does not expect. */
function serve(handler: (call: Call) => Response | Promise<Response> | undefined) {
  calls = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    const answer = await handler(call);
    if (!answer) throw new Error(`unexpected ${call.method} ${call.url}`);
    return answer;
  }) as unknown as typeof fetch;
}

const lists = (open: unknown[] = []) => (call: Call) => {
  if (call.method === 'GET' && call.url === KEYS) return respond({ ok: true, keys: NAMES, skillCodes: [] });
  if (call.method === 'GET' && call.url === `${WINDOWS}?open=gym`) return respond({ ok: true, windows: open });
  return undefined;
};

/** A window read: the row, where the count stands, and this coach's own taps. */
const windowRead = (currentChance: number, myTaps: unknown[] = [], row: Record<string, unknown> = OPEN_ROW) =>
  respond({ ok: true, window: row, currentChance, myTaps });

/** Taps and changes echo what was sent; a close answers the closed row. */
const patchEcho = (call: Call) => (call.body?.action === 'close'
  ? respond({ ok: true, window: { ...OPEN_ROW, closed_at: '2026-11-22T20:00:00Z' } })
  : respond({ ok: true, tap: { chance: call.body?.chance ?? 1, polarity: call.body?.polarity } }));

async function press(name: string | RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

async function showOpened() {
  await act(async () => {
    render(<BehaviourSampleWindow runId="run 1" athleteId="ath-1" athleteName="Ada Reyes" />);
  });
  await press(/Watch a behaviour/);
}

const reopen = async () => {
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  await press(/Join:/);
};

afterEach(() => {
  jest.restoreAllMocks();
});

test('reads nothing until the coach opens it, then offers the active names, the contexts and the task, ten chances unless set', async () => {
  serve(lists());
  await act(async () => {
    render(<BehaviourSampleWindow runId="run 1" athleteId="ath-1" athleteName="Ada Reyes" />);
  });
  expect(calls).toEqual([]);
  expect(screen.getByRole('button', { name: 'Watch a behaviour for Ada Reyes' })).toHaveAttribute('aria-expanded', 'false');
  await press(/Watch a behaviour/);
  const name = screen.getByLabelText('Behaviour') as HTMLSelectElement;
  expect(Array.from(name.options).map((option) => option.textContent)).toEqual(['Drops the lead hand after the jab']);
  expect((screen.getByLabelText('What they are doing') as HTMLSelectElement).value).toBe('session');
  expect((screen.getByLabelText('Task') as HTMLSelectElement).value).toBe('controlled');
  expect((screen.getByLabelText('Chances') as HTMLInputElement).value).toBe('10');
});

test('opens a window for this athlete in this run, as asked, then shows chance 1 of its chances and no change to make', async () => {
  serve((call) => lists()(call) ?? (call.method === 'POST' && call.url === WINDOWS
    ? respond({ ok: true, window: { ...OPEN_ROW, task_constraint: 'live', chances: 6 } }, 201)
    : call.method === 'GET' && call.url === WINDOW ? windowRead(1, [], { ...OPEN_ROW, task_constraint: 'live', chances: 6 }) : undefined));
  await showOpened();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'live' } });
    fireEvent.change(screen.getByLabelText('What they are doing'), { target: { value: 'technical_sparring' } });
    fireEvent.change(screen.getByLabelText('Chances'), { target: { value: '6' } });
  });
  await press('Open the window');
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
    athleteId: 'ath-1', behaviourKey: 'k_drop', sessionRunId: 'run 1', attemptContext: 'technical_sparring',
    taskConstraint: 'live', chances: 6,
  });
  expect(screen.getByText('Chance 1 of 6')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: SHOWN })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: NOT_SHOWN })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Change last tap/ })).toBeNull();
});

test('a refused open gives the server\'s reason and reads nothing; an open with no answer is not known and the list is read again', async () => {
  let posts = 0;
  serve((call) => {
    if (call.method === 'POST') {
      posts += 1;
      return posts === 1 ? respond({ ok: false, error: 'That athlete is not marked present in that session run.' }, 400) : respond({}, 500);
    }
    return lists()(call);
  });
  await showOpened();
  const listReads = () => calls.filter((call) => call.url === KEYS).length;
  await press('Open the window');
  expect(screen.getByRole('status')).toHaveTextContent('Not opened: That athlete is not marked present in that session run.');
  expect(listReads()).toBe(1);
  await press('Open the window');
  expect(screen.getByRole('status')).toHaveTextContent('It is not known whether the window was opened (500); reading the list again.');
  expect(listReads()).toBe(2);
});

test('a tap goes to the chance on screen, the count moves on, and change last tap flips the coach\'s own last tap', async () => {
  serve((call) => (call.url === WINDOW ? (call.method === 'GET' ? windowRead(1) : patchEcho(call)) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join: Drops the lead hand after the jab \(Controlled, Session, 10 chances\)/);
  expect(screen.getByText('Chance 1 of 10')).toBeInTheDocument();
  await press(SHOWN);
  expect(calls.at(-1)?.body).toEqual({ action: 'tap', chance: 1, polarity: 'occurrence' });
  expect(screen.getByRole('status')).toHaveTextContent('Saved: chance 1, Shown.');
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
  expect(screen.getByText('You: 1 shown of 1 tapped')).toBeInTheDocument();
  await press(/Change last tap \(chance \d+\) to Not shown/);
  expect(calls.at(-1)?.body).toEqual({ action: 'change_last', polarity: 'counterexample' });
  expect(screen.getByText('You: 0 shown of 1 tapped')).toBeInTheDocument();
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
});

test('while a tap is saving, both tap buttons are held and say so', async () => {
  let release: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') return windowRead(1);
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: SHOWN }));
  });
  expect(screen.getByRole('button', { name: SHOWN })).toBeDisabled();
  expect(screen.getByRole('button', { name: NOT_SHOWN })).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByRole('status')).toHaveTextContent('Saving…');
  await act(async () => {
    release(respond({ ok: true, tap: { chance: 1, polarity: 'occurrence' } }));
  });
  expect(screen.getByRole('button', { name: SHOWN })).toBeEnabled();
});

test('a coach joining or coming back starts at the chance the count stands at, not after their own last (7084899452 point 2)', async () => {
  let mine: unknown[] = [];
  let current = 4;
  serve((call) => {
    if (call.url === WINDOW) return call.method === 'GET' ? windowRead(current, mine) : patchEcho(call);
    return lists([OPEN_ROW, { ...OPEN_ROW, window_id: 'win-9', athlete_id: 'ath-2' }])(call);
  });
  await showOpened();
  // Only this athlete's open window is offered.
  expect(screen.getAllByRole('button', { name: /^Join:/ })).toHaveLength(1);
  await press(/Join:/);
  expect(screen.getByText('Chance 4 of 10')).toBeInTheDocument();
  expect(screen.getByText('You: no taps yet')).toBeInTheDocument();

  // Back after tapping 1 and 2 while another coach went on to 7: the count, not their own next.
  mine = [{ chance: 1, polarity: 'occurrence' }, { chance: 2, polarity: 'counterexample' }];
  current = 8;
  await reopen();
  expect(screen.getByText('Chance 8 of 10')).toBeInTheDocument();
  expect(screen.getByText('You: 1 shown of 2 tapped')).toBeInTheDocument();
  await press(SHOWN);
  expect(calls.at(-1)?.body).toEqual({ action: 'tap', chance: 8, polarity: 'occurrence' });

  // Back when the count is past the last chance: the window is full, whatever this coach tapped.
  current = 11;
  await reopen();
  expect(screen.getByText('No chances left: the window is full.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: SHOWN })).toBeNull();
});

test('the last chance takes a tap, and then the window is full', async () => {
  serve((call) => (call.url === WINDOW ? (call.method === 'GET' ? windowRead(10) : patchEcho(call)) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  expect(screen.getByText('Chance 10 of 10')).toBeInTheDocument();
  await press(NOT_SHOWN);
  expect(calls.at(-1)?.body).toEqual({ action: 'tap', chance: 10, polarity: 'counterexample' });
  expect(screen.getByText('No chances left: the window is full.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: NOT_SHOWN })).toBeNull();
  expect(screen.getByRole('button', { name: 'Close the window' })).toBeInTheDocument();
});

test('closing asks first, says it is for every coach, then sends close; a closed window takes no tap and no change', async () => {
  serve((call) => (call.url === WINDOW ? (call.method === 'GET' ? windowRead(3) : patchEcho(call)) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  await press(SHOWN);
  await press('Close the window');
  expect(calls.at(-1)?.body).toEqual({ action: 'tap', chance: 3, polarity: 'occurrence' });
  expect(screen.getByText('Closing ends this window for every coach, and it cannot be opened again.')).toBeInTheDocument();
  await press('Keep it open');
  expect(screen.getByRole('button', { name: SHOWN })).toBeInTheDocument();
  await press('Close the window');
  await press('Yes, close it');
  expect(calls.at(-1)?.body).toEqual({ action: 'close' });
  expect(screen.getByText('This window is closed.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: SHOWN })).toBeNull();
  expect(screen.queryByRole('button', { name: /Change last tap/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Close the window' })).toBeNull();
});

test('a refused tap says the server\'s reason and reads the window again; a lost answer says it is not known and forgets the last tap', async () => {
  let patches = 0;
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') return windowRead(1);
    if (call.method === 'PATCH') {
      patches += 1;
      if (patches === 1) return patchEcho(call);
      if (patches === 2) return respond({ ok: false, error: 'That window is closed.' }, 400);
      throw new Error('network');
    }
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  const reads = () => calls.filter((call) => call.method === 'GET' && call.url === WINDOW).length;
  await press(SHOWN);
  expect(screen.getByRole('button', { name: /Change last tap/ })).toBeInTheDocument();
  await press(NOT_SHOWN);
  expect(screen.getByRole('status')).toHaveTextContent('Not saved: That window is closed.');
  expect(reads()).toBe(2);
  // Refused: nothing was saved, so the coach's last tap is still the one shown.
  expect(screen.getByRole('button', { name: /Change last tap/ })).toBeInTheDocument();
  await press(SHOWN);
  expect(screen.getByRole('status')).toHaveTextContent('It is not known whether the tap was saved; reading the window again.');
  expect(reads()).toBe(3);
  // Not known: which tap is the coach's last is not known either, so there is nothing to change.
  expect(screen.queryByRole('button', { name: /Change last tap/ })).toBeNull();
});

test('a coming-back coach does not keep another window\'s last tap', async () => {
  serve((call) => (call.url === WINDOW ? (call.method === 'GET' ? windowRead(1) : patchEcho(call)) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  await press(SHOWN);
  expect(screen.getByRole('button', { name: /Change last tap/ })).toBeInTheDocument();
  await reopen();
  expect(screen.queryByRole('button', { name: /Change last tap/ })).toBeNull();
});

test('an answer that lands after the coach hid the screen does not open it again', async () => {
  let release: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') return windowRead(1);
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: SHOWN }));
  });
  await press(/^Hide/);
  await act(async () => {
    release(respond({}, 500));
  });
  expect(screen.getByRole('button', { name: 'Watch a behaviour for Ada Reyes' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText(/Chance/)).toBeNull();
});

test('a list or a window it could not read says so, never "none", and Read again reads that same thing', async () => {
  serve((call) => (call.url === KEYS ? respond({ ok: false }, 500) : lists()(call)));
  await showOpened();
  expect(screen.getByText('The behaviour names or the open windows could not be read just now.')).toBeInTheDocument();
  expect(screen.queryByLabelText('Behaviour')).toBeNull();
  serve((call) => (call.url === KEYS ? respond({ ok: true, keys: [NAMES[1]] }) : lists([OPEN_ROW])(call)));
  await press('Read again');
  expect(screen.getByText('This gym has no active behaviour name yet, so a window cannot be opened.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Open the window' })).toBeNull();

  // A window answer without the count is not a window it can show.
  serve((call) => (call.url === WINDOW ? respond({ ok: true, window: OPEN_ROW, myTaps: [] }) : lists([OPEN_ROW])(call)));
  await press(/Join:/);
  expect(screen.getByText('This window could not be read just now.')).toBeInTheDocument();
  serve((call) => (call.url === WINDOW ? windowRead(2) : undefined));
  await press('Read again');
  expect(calls.map((call) => call.url)).toEqual([WINDOW]);
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
});

test('the screen shows only the coach\'s own count: no tier, label, bar or other coach\'s taps (Q2 A, Q6, LL-Q2)', async () => {
  serve((call) => (call.url === WINDOW ? windowRead(6, [{ chance: 5, polarity: 'occurrence' }]) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('meter')).toBeNull();
  expect(document.body.textContent).not.toMatch(/tier|emerging|established|pattern|bar\b/i);
  expect(screen.getByText('You: 1 shown of 1 tapped')).toBeInTheDocument();
});

test('the gym-floor sizes that apply: every button takes the sheet\'s tap floor, the fields the kiosk input, the two tap buttons twice --tap and 160px wide inline', async () => {
  serve((call) => (call.url === WINDOW ? windowRead(1) : lists([OPEN_ROW])(call)));
  await showOpened();
  for (const button of screen.getAllByRole('button')) expect(button).toHaveClass('btn', 'btn--tap');
  for (const field of [...screen.getAllByRole('combobox'), screen.getByRole('spinbutton')]) expect(field).toHaveClass('input--kiosk');
  await press(/Join:/);
  expect(screen.getByRole('button', { name: /^Skip this chance/ })).toHaveClass('btn', 'btn--tap');
  for (const name of [SHOWN, NOT_SHOWN]) {
    const button = screen.getByRole('button', { name });
    // Inline, because a utility class cannot beat .btn's own min-height.
    expect(button.style.minHeight).toBe('calc(var(--tap) * 2)');
    expect(button.style.minWidth).toBe('160px');
  }
});

test('mid-window, a re-read after an error keeps the coach\'s place, moved past a tap of theirs it finds saved; it does not jump to the count', async () => {
  let patches = 0;
  let mine: unknown[] = [];
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') return windowRead(patches === 0 ? 1 : 7, mine);
    if (call.method === 'PATCH') {
      patches += 1;
      if (patches === 1) {
        mine = [{ chance: 1, polarity: 'occurrence' }];
        return patchEcho(call);
      }
      if (patches === 2) return respond({ ok: false, error: 'That window is closed.' }, 409);
      // Saved, but the answer is lost: the re-read finds chance 2 among this coach's taps.
      mine = [{ chance: 1, polarity: 'occurrence' }, { chance: 2, polarity: 'counterexample' }];
      throw new Error('network');
    }
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  await press(SHOWN);
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
  // Refused, and the count has moved on to 7: this coach stays at their own place.
  await press(NOT_SHOWN);
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
  // Lost: the read shows chance 2 saved, so the coach moves on to 3 rather than tapping 2 again.
  await press(NOT_SHOWN);
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
});

test('a tap answered with a server error forgets the last tap, as a lost one does', async () => {
  let patches = 0;
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') return windowRead(1);
    if (call.method === 'PATCH') {
      patches += 1;
      return patches === 1 ? patchEcho(call) : respond({}, 500);
    }
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  await press(SHOWN);
  expect(screen.getByRole('button', { name: /Change last tap/ })).toBeInTheDocument();
  await press(SHOWN);
  expect(screen.getByRole('status')).toHaveTextContent('It is not known whether the tap was saved (500); reading the window again.');
  expect(screen.queryByRole('button', { name: /Change last tap/ })).toBeNull();
});

test('opening a new window forgets the last tap made in another', async () => {
  serve((call) => {
    if (call.url === WINDOW) return call.method === 'GET' ? windowRead(1) : patchEcho(call);
    if (call.url === `${WINDOWS}/win-2`) return windowRead(1, [], { ...OPEN_ROW, window_id: 'win-2' });
    if (call.method === 'POST') return respond({ ok: true, window: { ...OPEN_ROW, window_id: 'win-2' } }, 201);
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  await press(SHOWN);
  expect(screen.getByRole('button', { name: /Change last tap/ })).toBeInTheDocument();
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  await press('Open the window');
  expect(screen.getByText('Chance 1 of 10')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Change last tap/ })).toBeNull();
});

test('a list read that lands after the coach hid the screen does not open it again', async () => {
  let release: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.url === KEYS) return new Promise<Response>((resolve) => { release = resolve; });
    return lists()(call);
  });
  await act(async () => {
    render(<BehaviourSampleWindow runId="run 1" athleteId="ath-1" athleteName="Ada Reyes" />);
  });
  await press(/Watch a behaviour/);
  await press(/^Hide/);
  await act(async () => {
    release(respond({ ok: true, keys: NAMES }));
  });
  expect(screen.getByRole('button', { name: 'Watch a behaviour for Ada Reyes' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByLabelText('Behaviour')).toBeNull();
});

// PATTERN-2b: "Skip this chance" (Jason 2026-11-22, "yes add it"; Overwatch 7088785576 on #2082).
const SKIP = /^Skip this chance/;

test('skip this chance moves the coach\'s own count on one and saves nothing; the next tap goes to the chance after', async () => {
  serve((call) => (call.url === WINDOW ? (call.method === 'GET' ? windowRead(3) : patchEcho(call)) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  expect(screen.getByRole('button', { name: SKIP })).toHaveAccessibleName('Skip this chance (chance 3, nothing saved)');
  const before = calls.length;
  await press(SKIP);
  expect(calls.length).toBe(before);
  expect(screen.getByRole('status')).toHaveTextContent('Skipped chance 3: nothing saved for it. A skip is kept on this screen only.');
  expect(screen.getByText('Chance 4 of 10')).toBeInTheDocument();
  expect(screen.getByText('You: no taps yet')).toBeInTheDocument();
  await press(SHOWN);
  expect(calls.at(-1)?.body).toEqual({ action: 'tap', chance: 4, polarity: 'occurrence' });
  expect(screen.getByText('Chance 5 of 10')).toBeInTheDocument();
  expect(screen.getByText('You: 1 shown of 1 tapped')).toBeInTheDocument();
});

test('change last tap after a skip still flips the coach\'s last tap, not the skipped chance', async () => {
  serve((call) => (call.url === WINDOW ? (call.method === 'GET' ? windowRead(1) : patchEcho(call)) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  await press(SHOWN);
  await press(SKIP);
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
  // The chance is on the button itself, so after a skip the coach sees which tap it changes.
  expect(screen.getByRole('button', { name: /Change last tap/ })).toHaveTextContent('Change last tap (chance 1) to Not shown');
  await press(/Change last tap \(chance \d+\) to Not shown/);
  expect(calls.at(-1)?.body).toEqual({ action: 'change_last', polarity: 'counterexample' });
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
});

test('skipping the last chance leaves the window full, with no tap and no skip to make', async () => {
  serve((call) => (call.url === WINDOW ? windowRead(10) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  await press(SKIP);
  expect(screen.getByText('No chances left: the window is full.')).toBeInTheDocument();
  for (const name of [SHOWN, NOT_SHOWN, SKIP]) expect(screen.queryByRole('button', { name })).toBeNull();
});

test('while a tap is saving, skip is held too, so the count cannot move under the tap', async () => {
  let release: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') return windowRead(1);
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: SHOWN }));
  });
  expect(screen.getByRole('button', { name: SKIP })).toBeDisabled();
  await act(async () => {
    release(respond({ ok: true, tap: { chance: 1, polarity: 'occurrence' } }));
  });
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: SKIP })).toBeEnabled();
});

test('a re-read after a refused tap keeps the place a skip moved to', async () => {
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') return windowRead(1);
    if (call.method === 'PATCH') return respond({ ok: false, error: 'That window is closed.' }, 400);
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  await press(SKIP);
  await press(SKIP);
  await press(SHOWN);
  expect(calls.at(-1)?.url).toBe(WINDOW);
  expect(calls.at(-2)?.body).toEqual({ action: 'tap', chance: 3, polarity: 'occurrence' });
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
});

// Overwatch 7091097843 (B1): an open can answer a window another coach opened first (PATTERN-2a).
test('an open answered with a window already under way reads it, and starts where the count stands with the coach\'s own taps', async () => {
  serve((call) => {
    if (call.method === 'POST' && call.url === WINDOWS) return respond({ ok: true, window: OPEN_ROW }, 201);
    if (call.url === WINDOW) return call.method === 'GET' ? windowRead(6, [{ chance: 2, polarity: 'occurrence' }]) : patchEcho(call);
    return lists()(call);
  });
  await showOpened();
  await press('Open the window');
  expect(calls.filter((call) => call.method === 'GET' && call.url === WINDOW)).toHaveLength(1);
  expect(screen.getByText('Chance 6 of 10')).toBeInTheDocument();
  expect(screen.getByText('You: 1 shown of 1 tapped')).toBeInTheDocument();
  await press(NOT_SHOWN);
  expect(calls.at(-1)?.body).toEqual({ action: 'tap', chance: 6, polarity: 'counterexample' });
});

// Codex P1 on #2120 (4660882829).
test('after a tap with no known answer, the tap and skip buttons stay held until the re-read lands', async () => {
  let release: (response: Response) => void = () => undefined;
  let reads = 0;
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') {
      reads += 1;
      return reads === 1 ? windowRead(1) : new Promise<Response>((resolve) => { release = resolve; });
    }
    if (call.method === 'PATCH') return respond({}, 502);
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  await press(SHOWN);
  expect(screen.getByRole('status')).toHaveTextContent('It is not known whether the tap was saved (502); reading the window again.');
  for (const name of [SHOWN, NOT_SHOWN, SKIP]) expect(screen.getByRole('button', { name })).toBeDisabled();
  // The tap did commit: the re-read shows it, and the coach moves on past it.
  await act(async () => {
    release(windowRead(2, [{ chance: 1, polarity: 'occurrence' }]));
  });
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
  for (const name of [SHOWN, NOT_SHOWN, SKIP]) expect(screen.getByRole('button', { name })).toBeEnabled();
});

// Codex P2 on #2120 (4660882836).
test('of two Join taps made before either read lands, the later one wins, whichever answer comes last', async () => {
  const SECOND = { ...OPEN_ROW, window_id: 'win-3', behaviour_key: 'k_old' };
  const held: Record<string, (response: Response) => void> = {};
  serve((call) => {
    if (call.method === 'GET' && (call.url === WINDOW || call.url === `${WINDOWS}/win-3`)) {
      return new Promise<Response>((resolve) => { held[call.url] = resolve; });
    }
    return lists([OPEN_ROW, SECOND])(call);
  });
  await showOpened();
  await press(/Join: Drops the lead hand/);
  await press(/Join: An old name/);
  await act(async () => {
    held[`${WINDOWS}/win-3`](windowRead(1, [], SECOND));
  });
  await act(async () => {
    held[WINDOW](windowRead(1));
  });
  expect(screen.getByText(/^An old name: Ada Reyes/)).toBeInTheDocument();
  expect(screen.queryByText(/^Drops the lead hand after the jab: Ada Reyes/)).toBeNull();
});

// Review of 2b: an open made while a Join read is in flight is the latest choice.
test('an open made while a Join read is still out wins over that read, whichever lands last', async () => {
  let releaseJoin: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.method === 'GET' && call.url === WINDOW) return new Promise<Response>((resolve) => { releaseJoin = resolve; });
    if (call.method === 'POST' && call.url === WINDOWS) return respond({ ok: true, window: { ...OPEN_ROW, window_id: 'win-2', behaviour_key: 'k_old' } }, 201);
    if (call.url === `${WINDOWS}/win-2`) return windowRead(1, [], { ...OPEN_ROW, window_id: 'win-2', behaviour_key: 'k_old' });
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  await press('Open the window');
  expect(screen.getByText(/^An old name: Ada Reyes/)).toBeInTheDocument();
  await act(async () => {
    releaseJoin(windowRead(4));
  });
  expect(screen.getByText(/^An old name: Ada Reyes/)).toBeInTheDocument();
  expect(screen.queryByText('Chance 4 of 10')).toBeNull();
});

// Review of 2b: a tap's answer that lands after the coach hid the panel says nothing on the new one.
test('a tap answered after the coach hid and reopened the screen leaves no word on the new panel', async () => {
  let release: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.url === WINDOW && call.method === 'GET') return windowRead(1);
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    return lists([OPEN_ROW])(call);
  });
  await showOpened();
  await press(/Join:/);
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: SHOWN }));
  });
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  await act(async () => {
    release(respond({ ok: true, tap: { chance: 1, polarity: 'occurrence' } }));
  });
  expect(screen.getByRole('status')).not.toHaveTextContent('Saved');
  expect(screen.queryByRole('button', { name: /Change last tap/ })).toBeNull();
});

// Overwatch 7093381575: "Undo skip", one chance back, offered only while no save has been made since the skip.
const UNDO = /^Undo skip/;

test('undo skip moves the coach back one chance per skip, sends nothing, and goes once nothing is left to undo', async () => {
  serve((call) => (call.url === WINDOW ? windowRead(3) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  expect(screen.queryByRole('button', { name: UNDO })).toBeNull();
  await press(SKIP);
  await press(SKIP);
  expect(screen.getByText('Chance 5 of 10')).toBeInTheDocument();
  const undo = screen.getByRole('button', { name: UNDO });
  expect(undo).toHaveAccessibleName('Undo skip (back to chance 4)');
  expect(undo).toHaveClass('btn', 'btn--tap');
  const before = calls.length;
  await press(UNDO);
  expect(calls.length).toBe(before);
  expect(screen.getByRole('status')).toHaveTextContent('Back to chance 4: the skip is undone.');
  expect(screen.getByText('Chance 4 of 10')).toBeInTheDocument();
  await press(UNDO);
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: UNDO })).toBeNull();
});

test('a save after a skip ends the undo: the skip is no longer offered back', async () => {
  serve((call) => (call.url === WINDOW ? (call.method === 'GET' ? windowRead(1) : patchEcho(call)) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  await press(SKIP);
  expect(screen.getByRole('button', { name: UNDO })).toBeInTheDocument();
  await press(SHOWN);
  expect(calls.at(-1)?.body).toEqual({ action: 'tap', chance: 2, polarity: 'occurrence' });
  expect(screen.queryByRole('button', { name: UNDO })).toBeNull();
});

test('a stray skip of the last chance can be undone from the full window', async () => {
  serve((call) => (call.url === WINDOW ? windowRead(10) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  await press(SKIP);
  expect(screen.getByText('No chances left: the window is full.')).toBeInTheDocument();
  await press(UNDO);
  expect(screen.getByText('Chance 10 of 10')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: SHOWN })).toBeEnabled();
});

test('undo skip is not offered again after the coach hides and reopens the window', async () => {
  serve((call) => (call.url === WINDOW ? windowRead(3) : lists([OPEN_ROW])(call)));
  await showOpened();
  await press(/Join:/);
  await press(SKIP);
  await reopen();
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: UNDO })).toBeNull();
});

// SHADOW-JOIN-1 (audit SIA-18): a second coach joins a colleague's window from the list, with no session of their own.
const COLLEAGUES = { ...OPEN_ROW, run_id: undefined, athlete_name: 'Ada Reyes' };

async function showColleagues() {
  await act(async () => {
    render(<ColleagueBehaviourWindows />);
  });
}

test('the gym list reads nothing until asked, then lists each athlete once, and a colleague\'s window is joined and tapped with no session of the coach\'s own', async () => {
  const rows = [COLLEAGUES, { ...COLLEAGUES, window_id: 'win-3', behaviour_key: 'k_old' }];
  // A gym with a skill to add a name under, so the add-a-name form would show if it were offered.
  serve((call) => (call.url === KEYS ? respond({ ok: true, keys: NAMES, skillCodes: ['SK-JAB-01'] })
    : call.url === WINDOW ? (call.method === 'GET' ? windowRead(3) : patchEcho(call)) : lists(rows)(call)));
  await showColleagues();
  expect(calls).toHaveLength(0);
  await press('Show open windows');
  expect(screen.getAllByRole('button', { name: 'Join on Ada Reyes' })).toHaveLength(1);
  await press('Join on Ada Reyes');
  // Join only: nothing to open or name here.
  expect(screen.queryByRole('button', { name: 'Open the window' })).toBeNull();
  expect(screen.queryByLabelText('Behaviour')).toBeNull();
  expect(screen.queryByRole('button', { name: /add/i })).toBeNull();
  // The athlete's name stays in view once opened.
  expect(screen.getByRole('button', { name: 'Hide Ada Reyes' })).toHaveTextContent('Hide Ada Reyes');
  expect(screen.getAllByRole('button', { name: /^Join:/ })).toHaveLength(2);
  await press(/Join: Drops the lead hand/);
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
  // The coach who opened it, or one running the session, closes it.
  expect(screen.queryByRole('button', { name: 'Close the window' })).toBeNull();
  await press(SHOWN);
  expect(calls.at(-1)).toEqual({ url: WINDOW, method: 'PATCH', body: { action: 'tap', chance: 3, polarity: 'occurrence' } });
  // No session was started, nobody was marked, and no window was opened.
  expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
});

test('the gym list with nothing open says so for when it was read; a read that fails is never "none"', async () => {
  let status = 500;
  serve((call) => (call.url === `${WINDOWS}?open=gym` ? respond({ ok: status === 200, windows: [] }, status) : undefined));
  await showColleagues();
  await press('Show open windows');
  expect(screen.getByRole('status')).toHaveTextContent('The open windows could not be read just now.');
  expect(screen.queryByText('No window was open when this was read.')).toBeNull();
  status = 200;
  await press('Read the open windows again');
  expect(screen.getByRole('status')).toHaveTextContent('No window was open when this was read.');
});

test('reading the gym list again keeps a window being worked on screen, while the read is out and after it', async () => {
  let release: (response: Response) => void = () => undefined;
  let reads = 0;
  serve((call) => {
    if (call.url === WINDOW) return windowRead(2);
    if (call.url === `${WINDOWS}?open=gym`) {
      reads += 1;
      // The block's first read, then the panel's, then the block's second, held.
      if (reads === 3) return new Promise<Response>((resolve) => { release = resolve; });
    }
    return lists([COLLEAGUES])(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  await press(/Join:/);
  await press('Read the open windows again');
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
  await act(async () => {
    release(respond({ ok: true, windows: [COLLEAGUES] }));
  });
  expect(screen.getByText('Chance 2 of 10')).toBeInTheDocument();
});

test('a gym read that fails keeps the window being worked and its skip; one that succeeds without the athlete takes them off', async () => {
  let gym: () => Response = () => respond({ ok: true, windows: [COLLEAGUES] });
  serve((call) => {
    if (call.url === WINDOW) return windowRead(2);
    if (call.url === `${WINDOWS}?open=gym`) return gym();
    return lists()(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  await press(/Join:/);
  await press(/^Skip this chance/);
  gym = () => respond({ ok: false }, 500);
  await press('Read the open windows again');
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
  gym = () => respond({ ok: true, windows: [COLLEAGUES] });
  await press('Read the open windows again');
  expect(screen.getByText('Chance 3 of 10')).toBeInTheDocument();
  gym = () => respond({ ok: true, windows: [] });
  await press('Read the open windows again');
  expect(screen.queryByRole('button', { name: /Ada Reyes/ })).toBeNull();
  expect(screen.queryByText('Chance 3 of 10')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('No window was open when this was read.');
});

const BEN = { ...COLLEAGUES, window_id: 'win-2', athlete_id: 'ath-2', athlete_name: 'Ben Ito' };
const noNames = () => expect(screen.queryByText(/Ada Reyes|Ben Ito/)).toBeNull();

test('a panel\'s own read that no longer has its athlete takes that name and panel off, and no other', async () => {
  let gym = [COLLEAGUES, BEN];
  serve((call) => lists(gym)(call));
  await showColleagues();
  await press('Show open windows');
  gym = [BEN];
  await press('Join on Ada Reyes');
  expect(screen.queryByText(/Ada Reyes/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Join on Ben Ito' })).toBeInTheDocument();
});

test('a block read asked before a panel\'s newer one cannot put a name back', async () => {
  let release: (response: Response) => void = () => undefined;
  let hold = false;
  let gym = [COLLEAGUES, BEN];
  serve((call) => {
    if (hold && call.url === `${WINDOWS}?open=gym`) {
      hold = false;
      return new Promise<Response>((resolve) => { release = resolve; });
    }
    return lists(gym)(call);
  });
  await showColleagues();
  await press('Show open windows');
  hold = true;
  await press('Read the open windows again');
  gym = [BEN];
  await press('Join on Ada Reyes');
  await act(async () => {
    release(respond({ ok: true, windows: [COLLEAGUES, BEN] }));
  });
  expect(screen.queryByText(/Ada Reyes/)).toBeNull();
});

test.each(['window read', 'tap'])('a %s answered not found takes that athlete off and reads the list again', async (where) => {
  let gym = [COLLEAGUES, BEN];
  serve((call) => {
    if (call.url === WINDOW) {
      if (where === 'tap' && call.method === 'GET') return windowRead(2);
      gym = [BEN];
      return respond({ error: 'Not found' }, 404);
    }
    return lists(gym)(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  await press(/Join:/);
  if (where === 'tap') await press(SHOWN);
  expect(screen.queryByText(/Ada Reyes/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Join on Ben Ito' })).toBeInTheDocument();
  expect(calls.at(-1)?.url).toBe(`${WINDOWS}?open=gym`);
  if (where === 'tap') expect(screen.getByText('Not saved: Not found That athlete is no longer listed.')).toBeInTheDocument();
});

test.each([401, 403])('a %i to one of a panel\'s two reads takes every name off though the other rejects or never answers', async (status) => {
  let panel = false;
  let other: () => Promise<Response> = () => Promise.reject(new Error('offline'));
  serve((call) => {
    if (panel && call.url === KEYS) return respond({ ok: false }, status);
    if (panel && call.url === `${WINDOWS}?open=gym`) return other();
    return lists([COLLEAGUES, BEN])(call);
  });
  await showColleagues();
  for (const [answer, button] of [[other, 'Show open windows'], [() => new Promise<Response>(() => undefined), 'Show open windows']] as const) {
    other = answer;
    panel = false;
    await press(button);
    panel = true;
    await press('Join on Ada Reyes');
    noNames();
  }
});

test('a panel\'s older answer that says no window is open does not show once a newer block read has the athlete', async () => {
  let release: (response: Response) => void = () => undefined;
  let hold = false;
  serve((call) => {
    if (hold && call.url === `${WINDOWS}?open=gym`) {
      hold = false;
      return new Promise<Response>((resolve) => { release = resolve; });
    }
    return lists([COLLEAGUES, BEN])(call);
  });
  await showColleagues();
  await press('Show open windows');
  hold = true;
  await press('Join on Ada Reyes');
  await press('Read the open windows again');
  await act(async () => {
    release(respond({ ok: true, windows: [BEN] }));
  });
  expect(screen.queryByText('No window is open on Ada Reyes now.')).toBeNull();
  expect(screen.getByRole('button', { name: /^Join:/ })).toBeInTheDocument();
});

test.each(['the tap first', 'the other request first'])('a refused tap keeps its own line when another request is refused too, %s', async (order) => {
  let release: (response: Response) => void = () => undefined;
  let releaseOther: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    if (call.url === WINDOW) return windowRead(2);
    if (call.url === `${WINDOWS}/win-2`) return new Promise<Response>((resolve) => { releaseOther = resolve; });
    return lists([COLLEAGUES, BEN])(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  await press(/Join:/);
  await press(SHOWN);
  await press('Join on Ben Ito');
  await press(/Drops the lead hand.*/);
  const tapRefused = () => act(async () => release(respond({ ok: false }, 401)));
  const otherRefused = () => act(async () => releaseOther(respond({ ok: false }, 403)));
  if (order === 'the tap first') {
    await tapRefused();
    await otherRefused();
  } else {
    await otherRefused();
    await tapRefused();
  }
  noNames();
  expect(screen.getByText('This screen is signed out or not allowed, so the names were taken off.')).toBeInTheDocument();
  expect(screen.getByText('Not saved: this screen is signed out or not allowed. That athlete is no longer listed.')).toBeInTheDocument();
});

test('a tap answered not found after the names are off reads nothing by itself', async () => {
  let release: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    if (call.url === WINDOW) return windowRead(2);
    if (call.url === `${WINDOWS}/win-2`) return respond({ ok: false }, 403);
    return lists([COLLEAGUES, BEN])(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  await press(/Join:/);
  await press(SHOWN);
  await press('Join on Ben Ito');
  await press(/Drops the lead hand.*/);
  const before = calls.length;
  await act(async () => {
    release(respond({ error: 'Not found' }, 404));
  });
  expect(calls).toHaveLength(before);
  expect(screen.getByText('This screen is signed out or not allowed, so the names were taken off.')).toBeInTheDocument();
});

test('a tap answered not found after the block\'s own read is refused reads nothing by itself', async () => {
  let release: (response: Response) => void = () => undefined;
  let refuse = false;
  serve((call) => {
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    if (call.url === WINDOW) return windowRead(2);
    if (refuse && call.url === `${WINDOWS}?open=gym`) return respond({ ok: false }, 403);
    return lists([COLLEAGUES])(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  await press(/Join:/);
  await press(SHOWN);
  refuse = true;
  await press('Read the open windows again');
  const before = calls.length;
  refuse = false;
  await act(async () => {
    release(respond({ error: 'Not found' }, 404));
  });
  expect(calls).toHaveLength(before);
  noNames();
});

test('a tap still out when another panel is refused still says it was not saved, with no name', async () => {
  let release: (response: Response) => void = () => undefined;
  serve((call) => {
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    if (call.url === WINDOW) return windowRead(2);
    if (call.url === `${WINDOWS}/win-2`) return respond({ ok: false }, 403);
    return lists([COLLEAGUES, BEN])(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  await press(/Join:/);
  await press(SHOWN);
  await press('Join on Ben Ito');
  await press(/Drops the lead hand.*/);
  noNames();
  await act(async () => {
    release(respond({ error: 'That window is closed.' }, 400));
  });
  expect(screen.getByText('Not saved: That window is closed. That athlete is no longer listed.')).toBeInTheDocument();
  noNames();
});

describe.each([401, 403])('a panel refused with %i takes every name off the screen', (status) => {
  const refusedNames = async () => {
    noNames();
  };
  const serveRefusing = (refuse: (call: { url: string; method: string }) => boolean) => serve((call) => {
    if (refuse(call)) return respond({ ok: false }, status);
    if (call.url === WINDOW) return windowRead(2);
    return lists([COLLEAGUES, BEN])(call);
  });

  test('on the panel\'s list read', async () => {
    let panel = false;
    serveRefusing((call) => panel && call.url === `${WINDOWS}?open=gym`);
    await showColleagues();
    await press('Show open windows');
    panel = true;
    await press('Join on Ada Reyes');
    await refusedNames();
    expect(screen.getByText('This screen is signed out or not allowed, so the names were taken off.')).toBeInTheDocument();
  });

  test('on the window read', async () => {
    serveRefusing((call) => call.url === WINDOW);
    await showColleagues();
    await press('Show open windows');
    await press('Join on Ada Reyes');
    await press(/Join:/);
    await refusedNames();
  });

  test('on a tap, saying it was not saved', async () => {
    serveRefusing((call) => call.method === 'PATCH');
    await showColleagues();
    await press('Show open windows');
    await press('Join on Ada Reyes');
    await press(/Join:/);
    await press(SHOWN);
    await refusedNames();
    expect(screen.getByText('This screen is signed out or not allowed, so the names were taken off.')).toBeInTheDocument();
    expect(screen.getByText('Not saved: this screen is signed out or not allowed. That athlete is no longer listed.')).toBeInTheDocument();
  });
});

test.each([
  ['refused', () => respond({ error: 'That window is closed.' }, 400), 'Not saved: That window is closed.'],
  ['unanswered', () => respond({ error: 'no' }, 500), 'It is not known whether the tap was saved.'],
])('a tap %s after a re-read took its athlete off still says so, without the name', async (_how, answer, words) => {
  let release: (response: Response) => void = () => undefined;
  let gym = [COLLEAGUES];
  serve((call) => {
    if (call.method === 'PATCH') return new Promise<Response>((resolve) => { release = resolve; });
    if (call.url === WINDOW) return windowRead(2);
    return lists(gym)(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  await press(/Join:/);
  await press(SHOWN);
  gym = [];
  await press('Read the open windows again');
  await act(async () => {
    release(answer());
  });
  expect(screen.getByText(`${words} That athlete is no longer listed.`)).toBeInTheDocument();
  expect(screen.queryByText(/Ada Reyes/)).toBeNull();
});

test('a gym read still out when a panel is refused does not put the names back', async () => {
  let release: (response: Response) => void = () => undefined;
  let hold = false;
  serve((call) => {
    if (call.url === WINDOW) return respond({ ok: false }, 401);
    if (hold && call.url === `${WINDOWS}?open=gym`) {
      hold = false;
      return new Promise<Response>((resolve) => { release = resolve; });
    }
    return lists([COLLEAGUES])(call);
  });
  await showColleagues();
  await press('Show open windows');
  await press('Join on Ada Reyes');
  hold = true;
  await press('Read the open windows again');
  await press(/Join:/);
  await act(async () => {
    release(respond({ ok: true, windows: [COLLEAGUES] }));
  });
  expect(screen.queryByRole('button', { name: /Ada Reyes/ })).toBeNull();
});

test.each([401, 403])('a gym read refused with %i takes the names off the screen', async (status) => {
  let gym: () => Response = () => respond({ ok: true, windows: [COLLEAGUES] });
  serve((call) => (call.url === `${WINDOWS}?open=gym` ? gym() : undefined));
  await showColleagues();
  await press('Show open windows');
  expect(screen.getByRole('button', { name: 'Join on Ada Reyes' })).toBeInTheDocument();
  gym = () => respond({ ok: false }, status);
  await press('Read the open windows again');
  expect(screen.queryByRole('button', { name: /Ada Reyes/ })).toBeNull();
});
