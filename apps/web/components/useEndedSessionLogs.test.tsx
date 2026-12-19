/**
 * @jest-environment jsdom
 */

// NUTRI-1 PR 5b (docs/current/NUTRI1_PR5B_PLAN.md, App Overwatch's GO on #2853): the page-level owner of the
// athlete's after-training notes, and the card that shows them. Pinned, with the real hook and the real card (only
// fetch and the clock are replaced):
// - nothing answered = nothing sent; any answer = ONE post with exactly the four keys (blank as null, trimmed);
// - the first send happens once per entry, whatever the card does: a remount, StrictMode, a parent re-render;
// - failure words by status: only a 4xx is "did not save"; a 5xx, a lost reply or an unusable answer is "not known
//   whether", with Try again and "Leave without sending"; 401 and 404 are not retryable;
// - Try again is one at a time and sends the EDITED words; a remount of an open card sends nothing old;
// - "Saved." closes by itself once, and a remount neither restarts nor doubles the timer;
// - an answer for a cleared entry is dropped and never recreates it or shows words;
// - memory only: no storage, no console output, nothing in the URL or the history state; ending the role session
//   clears the cards.

import React, { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import AfterTrainingLog from './AfterTrainingLog';
import { clearRoleSession, createPersistentRoleSession } from './roleSession';
import { SAVED_CARD_MS, useEndedSessionLogs } from './useEndedSessionLogs';

type Answer = { status: number; body?: unknown } | 'throw';
let answers: Answer[];
let posts: Array<Record<string, unknown>>;
let holdFirst: Promise<void> | null;

const WORDS = { quality: 4, firstSlip: '  guard dropped late  ', nextTime: 'keep the left hand up' };

const handleRef: { current: ReturnType<typeof useEndedSessionLogs> | null } = { current: null };
const handle = new Proxy({} as ReturnType<typeof useEndedSessionLogs>, {
  get: (_target, key) => (handleRef.current as unknown as Record<string | symbol, unknown>)[key],
});

function Probe({ showCards = true }: { readonly showCards?: boolean }) {
  const logs = useEndedSessionLogs();
  React.useEffect(() => { handleRef.current = logs; });
  return (
    <div>
      {showCards
        ? logs.entries.map((entry) => (
          <AfterTrainingLog key={entry.sessionId} entry={entry} onEdit={logs.edit} onSend={logs.send} onClose={logs.close} />
        ))
        : null}
    </div>
  );
}

function Parent({ strict = false }: { readonly strict?: boolean }) {
  const [shown, setShown] = useState(true);
  const [, setTick] = useState(0);
  const inner = (
    <>
      <button type="button" onClick={() => setShown((value) => !value)}>toggle cards</button>
      <button type="button" onClick={() => setTick((value) => value + 1)}>rerender</button>
      <Probe showCards={shown} />
    </>
  );
  return strict ? <StrictMode>{inner}</StrictMode> : inner;
}

beforeEach(() => {
  jest.useFakeTimers();
  answers = [];
  posts = [];
  holdFirst = null;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  createPersistentRoleSession('athlete');
  global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    if (holdFirst && posts.length === 1) await holdFirst;
    const next = answers.shift() ?? { status: 200, body: { log: { session_id: String(posts[posts.length - 1]?.session_id) } } };
    if (next === 'throw') throw new TypeError('Failed to fetch');
    return { ok: next.status < 400, status: next.status, json: async () => next.body ?? {} } as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  clearRoleSession();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}
async function mountWith(words: Partial<typeof WORDS> | null, strict = false) {
  await act(async () => { render(<Parent strict={strict} />); });
  if (words) {
    await act(async () => { handle.handOver('s-1', { quality: null, firstSlip: '', nextTime: '', ...words }); });
    await settle();
  }
}
const line = () => document.querySelector('[data-after-training-line]')?.textContent ?? '';

describe('what is sent', () => {
  it('sends nothing when nothing was answered', async () => {
    await mountWith({});
    expect(posts).toHaveLength(0);
    expect(document.querySelector('[data-after-training-log]')).toBeNull();
  });

  it('sends exactly one post with the four keys, blank as null and text trimmed, and says Saved.', async () => {
    await mountWith(WORDS);
    expect(posts).toEqual([{ session_id: 's-1', session_quality: 4, first_technical_failure: 'guard dropped late', next_training_adjustment: 'keep the left hand up' }]);
    expect(screen.getByRole('status').textContent).toBe('Saved.');
  });

  it('sends blank texts as null and an unanswered tap as null', async () => {
    await mountWith({ firstSlip: '   ', nextTime: 'only this' });
    expect(posts[0]).toEqual({ session_id: 's-1', session_quality: null, first_technical_failure: null, next_training_adjustment: 'only this' });
  });

  it('starts the first send once, whatever the view does: StrictMode, a re-render, a remount of the card', async () => {
    holdFirst = new Promise<void>(() => {}); // the first send stays out
    await mountWith(WORDS, true);
    expect(posts).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'rerender' }));
    fireEvent.click(screen.getByRole('button', { name: 'toggle cards' }));
    fireEvent.click(screen.getByRole('button', { name: 'toggle cards' }));
    await settle();
    expect(posts).toHaveLength(1);
    // the same session handed over again (a double call) does not start a second send
    await act(async () => { handle.handOver('s-1', WORDS); });
    expect(posts).toHaveLength(1);
  });
});

describe('failure words and retries', () => {
  it.each([
    ['a 500', { status: 500 }],
    ['a 503', { status: 503 }],
    ['a lost reply', 'throw' as const],
  ])('%s: not known whether it saved; the words stay; Try again and Leave without sending are offered', async (_label, answer) => {
    answers = [answer as Answer];
    await mountWith(WORDS);
    expect(line()).toContain('It is not known whether these notes saved');
    expect(line()).toContain('Your training is logged. If you leave this page these notes are gone.');
    expect(line()).not.toMatch(/did not save/i);
    expect((screen.getByLabelText(/slipped first/) as HTMLTextAreaElement).value).toBe(WORDS.firstSlip);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Leave without sending \(it is not known whether they saved\)/ })).toBeTruthy();
  });

  it.each([
    ['200 with an HTML page (a captive portal)', { status: 200, body: undefined, html: true }],
    ['200 with {}', { status: 200, body: {} }],
    ['200 with another session\'s log', { status: 200, body: { log: { session_id: 'someone-else' } } }],
    ['408', { status: 408, body: { error: 'timeout' } }],
  ])('%s is not a save: not known whether, the words stay, Try again is offered', async (_label, answer) => {
    if ((answer as { html?: boolean }).html) {
      (global.fetch as jest.Mock).mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
        posts.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } } as unknown as Response;
      });
    } else {
      answers = [answer as Answer];
    }
    await mountWith(WORDS);
    expect(line()).toContain('It is not known whether these notes saved');
    expect(screen.queryByText('Saved.')).toBeNull();
    expect((screen.getByLabelText(/slipped first/) as HTMLTextAreaElement).value).toBe(WORDS.firstSlip);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    await act(async () => { jest.advanceTimersByTime(SAVED_CARD_MS * 2); });
    expect(document.querySelector('[data-after-training-log]')).not.toBeNull();
  });

  it.each([425, 429])('a %i was not processed: "did not save" and Try again is offered', async (status) => {
    answers = [{ status, body: { error: 'Slow down.' } }];
    await mountWith(WORDS);
    expect(line()).toContain('These notes did not save');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a 400 is the only "did not save", with the route\'s own words, and can be sent again', async () => {
    answers = [{ status: 400, body: { error: 'first_technical_failure must be 300 characters or fewer.' } }];
    await mountWith(WORDS);
    expect(line()).toContain('These notes did not save: first_technical_failure must be 300 characters or fewer.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it.each([[404, 'No such session.'], [401, 'sign-in']])('a %i is not retryable: the words show once with Close', async (status, text) => {
    answers = [{ status, body: { error: 'No such session.' } }];
    await mountWith(WORDS);
    expect(line()).toContain(text);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect((screen.getByLabelText(/slipped first/) as HTMLTextAreaElement).disabled).toBe(true);
  });

  it('Try again sends the EDITED words once; the boxes and buttons are disabled while it is out; a double press is one send', async () => {
    answers = [{ status: 500 }];
    await mountWith(WORDS);
    fireEvent.change(screen.getByLabelText(/slipped first/), { target: { value: 'edited words' } });
    holdFirst = null;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    (global.fetch as jest.Mock).mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
      posts.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      await held;
      return { ok: true, status: 200, json: async () => ({ log: { session_id: 's-1' } }) } as Response;
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      handle.send('s-1');
    });
    expect(posts).toHaveLength(2);
    expect(posts[1].first_technical_failure).toBe('edited words');
    expect((screen.getByLabelText(/slipped first/) as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await act(async () => { release(); });
    await settle();
    expect(screen.getByRole('status').textContent).toBe('Saved.');
  });

  it('an edited retry followed by a remount of the card sends nothing old', async () => {
    answers = [{ status: 500 }, { status: 500 }];
    await mountWith(WORDS);
    fireEvent.change(screen.getByLabelText(/slipped first/), { target: { value: 'edited words' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    await settle();
    expect(posts).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'toggle cards' }));
    fireEvent.click(screen.getByRole('button', { name: 'toggle cards' }));
    await settle();
    expect(posts).toHaveLength(2);
    expect((screen.getByLabelText(/slipped first/) as HTMLTextAreaElement).value).toBe('edited words');
  });

  it('a second ended session adds a second card and loses nothing', async () => {
    answers = [{ status: 500 }];
    await mountWith(WORDS);
    await act(async () => { handle.handOver('s-2', { quality: 2, firstSlip: '', nextTime: 'second' }); });
    await settle();
    expect(document.querySelectorAll('[data-after-training-log]')).toHaveLength(2);
    expect((screen.getAllByLabelText(/slipped first/)[0] as HTMLTextAreaElement).value).toBe(WORDS.firstSlip);
  });
});

describe('the saved card, the timer and cleared entries', () => {
  it('closes itself once after Saved., and a remount neither restarts nor doubles the timer', async () => {
    await mountWith(WORDS);
    expect(document.querySelector('[data-after-training-log]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'toggle cards' }));
    fireEvent.click(screen.getByRole('button', { name: 'toggle cards' }));
    await act(async () => { jest.advanceTimersByTime(SAVED_CARD_MS - 100); });
    expect(document.querySelector('[data-after-training-log]')).not.toBeNull();
    await act(async () => { jest.advanceTimersByTime(200); });
    expect(document.querySelector('[data-after-training-log]')).toBeNull();
    expect(handle.entries).toHaveLength(0);
  });

  it('an answer that lands after the role session ended is dropped: no entry, no words', async () => {
    let release: () => void = () => {};
    holdFirst = new Promise<void>((resolve) => { release = resolve; });
    await mountWith(WORDS);
    expect(document.querySelector('[data-after-training-log]')).not.toBeNull();
    await act(async () => { clearRoleSession(); });
    expect(document.querySelector('[data-after-training-log]')).toBeNull();
    await act(async () => { release(); });
    await settle();
    expect(document.querySelector('[data-after-training-log]')).toBeNull();
    expect(document.body.textContent).not.toContain('guard dropped late');
    expect(handle.entries).toHaveLength(0);
  });

  it('ending the role session clears an open card whose words are only in memory', async () => {
    answers = [{ status: 500 }];
    await mountWith(WORDS);
    expect(document.body.textContent).toContain('It is not known whether these notes saved');
    await act(async () => { clearRoleSession(); });
    expect(document.querySelector('[data-after-training-log]')).toBeNull();
    expect(document.body.innerHTML).not.toContain('guard dropped late');
  });

  it('Leave without sending closes the card and sends nothing', async () => {
    answers = [{ status: 500 }];
    await mountWith(WORDS);
    fireEvent.click(screen.getByRole('button', { name: /Leave without sending/ }));
    expect(document.querySelector('[data-after-training-log]')).toBeNull();
    expect(posts).toHaveLength(1);
  });
});

describe('memory only, and nothing judges', () => {
  it('writes the words to no storage, no URL, no history state and no console', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => jest.spyOn(console, method).mockImplementation(() => undefined));
    const setItem = jest.spyOn(Storage.prototype, 'setItem');
    answers = [{ status: 500 }];
    await mountWith(WORDS);
    fireEvent.change(screen.getByLabelText(/slipped first/), { target: { value: 'edited words' } });
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(window.location.href).not.toMatch(/guard|edited|left/);
    expect(JSON.stringify(window.history.state)).not.toMatch(/guard|edited|left/);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    expect(document.cookie).not.toMatch(/guard|edited|left/);
  });

  it('shows no score, band, colour or good/bad word for an answer', async () => {
    answers = [{ status: 500 }];
    await mountWith(WORDS);
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/score|average|target|too low|too high|good job|\bbad\b|warning/i);
    expect(document.querySelectorAll('[style*="color"]')).toHaveLength(0);
    expect(document.body.innerHTML).not.toMatch(/class="[^"]*(restricted|danger|warn)/i);
  });
});
