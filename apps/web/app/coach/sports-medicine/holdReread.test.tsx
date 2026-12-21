/**
 * @jest-environment jsdom
 */

/*
 * HOLDREAD-1 (6A-F1; plan docs/current/HOLDREAD1_PLAN.md, #2849; App Overwatch's GO with conditions): the medical
 * hold board re-reads the holds of the athletes on screen when the coach comes back to it. What is pinned, with the
 * real page and the real useRereadOnReturn (only fetch, the clock and the document's visibility are replaced):
 * - a hold placed or lifted elsewhere shows after a return; EVERY shown row is read again, however recently it was tried (no floor);
 * - a failed re-read of a HELD row keeps the hold and says the re-check failed; a failed re-read of a NO-HOLD row
 *   becomes "could not be read", never "no hold"; a refusal (403) is treated like any failure;
 * - every shown row per return, in batches of HOLD_REREAD_BATCH, oldest attempt first, three at a time; the queue stops when the page goes hidden;
 * - a return during the first load is kept as ONE pending return; a pageshow from the page cache is a return; a refused read (401/403) ends the session on the board;
 * - a row waiting in the queue says "Not rechecked yet."; a hold a return finds is announced as an alert; the age mark is outside every live region;
 * - nothing is read while hidden, on typing in the Find box, on the page's own row updates, or on a timer;
 * - rows older than two minutes say "as of" without any event (a display-only tick that makes ZERO requests and
 *   stops while hidden);
 * - an answer that began before a write started and lands after it is dropped (a re-read must not undo it);
 * - a row with an open place form IS re-read, and typed-but-unsent words are kept when a hold appears.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import SportsMedicinePage from './page';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { HOLD_REREAD_BATCH } from '@/components/holdReread';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

const T0 = new Date('2026-12-10T17:00:00Z');

function holdFor(athleteId: string, text = 'Sitting out this week.') {
  return { hold_id: `hold-${athleteId}`, athlete_id: athleteId, status: 'active', scope: 'all_training', athlete_explanation: text, lift_condition_text: 'A check-in.' };
}

type HoldAnswer = { status: number; hold: ReturnType<typeof holdFor> | null } | 'throw';
let roster: Array<{ athlete_id: string; full_name: string }>;
let holds: Map<string, HoldAnswer>;
let holdCalls: string[];
let inFlight: number;
let maxInFlight: number;
let gates: Map<string, Promise<void>>;
let rosterGate: Promise<void> | null;

function names(count: number) {
  return Array.from({ length: count }, (_, i) => ({ athlete_id: `a${String(i + 1).padStart(2, '0')}`, full_name: `Athlete ${String(i + 1).padStart(2, '0')}` }));
}
function setVisibility(state: 'visible' | 'hidden') {

  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}
const ok = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  jest.setSystemTime(T0);
  setVisibility('visible');
  createPersistentRoleSession('coach');
  roster = names(2);
  holds = new Map();
  holdCalls = [];
  inFlight = 0;
  maxInFlight = 0;
  gates = new Map();
  rosterGate = null;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/athletes/list')) {
      if (rosterGate) await rosterGate;
      return ok({ items: roster });
    }
    if (url.includes('/shadow/medical-status')) {
      const id = new URL(url, 'http://x').searchParams.get('athleteId') ?? '';
      return ok({ ok: true, status: { status_id: `s-${id}`, athlete_id: id, status: 'cleared', effective_at: '2026-08-01T10:00:00.000Z' }, effectiveStatus: 'cleared' });
    }
    if (url.includes('/training-holds') && (init?.method ?? 'GET') === 'GET') {
      const id = new URL(url, 'http://x').searchParams.get('athlete_id') ?? '';
      holdCalls.push(id);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        const gate = gates.get(id);
        if (gate) { gates.delete(id); await gate; }
        const answer = holds.get(id) ?? { status: 200, hold: null };
        if (answer === 'throw') throw new TypeError('Failed to fetch');
        if (answer.status >= 400) return ok({ error: 'no' }, answer.status);
        return ok({ ok: true, holds: answer.hold ? [answer.hold] : [] });
      } finally {
        inFlight -= 1;
      }
    }
    return ok({ ok: true });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  clearRoleSession();
  jest.useRealTimers();
  setVisibility('visible');
});

async function open() {
  await act(async () => { render(<SportsMedicinePage />); });
  await act(async () => { jest.advanceTimersByTime(10); });
}
async function comeBack(afterMs = 61_000, event: 'visibilitychange' | 'focus' = 'visibilitychange') {
  await act(async () => {
    jest.advanceTimersByTime(afterMs);
    if (event === 'focus') window.dispatchEvent(new Event('focus'));
    else document.dispatchEvent(new Event('visibilitychange'));
  });
  await act(async () => { jest.advanceTimersByTime(5); });
}
const text = () => document.body.textContent ?? '';

describe('what a return shows', () => {
  it('shows a hold another coach placed, and drops one another coach lifted', async () => {
    holds.set('a02', { status: 200, hold: holdFor('a02', 'Lifted elsewhere soon.') });
    await open();
    expect(text()).toContain('Lifted elsewhere soon.');
    holds.set('a01', { status: 200, hold: holdFor('a01', 'Placed elsewhere today.') });
    holds.set('a02', { status: 200, hold: null });
    await comeBack();
    expect(text()).toContain('Placed elsewhere today.');
    expect(text()).not.toContain('Lifted elsewhere soon.');
  });

  it('reads every shown row again on every return, however recently it was tried (no per-row floor)', async () => {
    await open();
    const first = holdCalls.length;
    expect(first).toBe(2);
    await comeBack(5_000);
    expect(holdCalls.length).toBe(first + 2);
    await comeBack(2_000);
    expect(holdCalls.length).toBe(first + 4);
  });

  it('a row that fails every time is tried on every return, and says so each time', async () => {
    holds.set('a01', 'throw');
    await open();
    holdCalls = [];
    await comeBack(5_000);
    await comeBack(5_000);
    expect(holdCalls.filter((id) => id === 'a01')).toHaveLength(2);
    expect(text()).toContain('Training hold could not be read just now');
  });

  it('is one pass for visibilitychange and focus on one return', async () => {
    await open();
    const first = holdCalls.length;
    await comeBack(61_000, 'visibilitychange');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => { jest.advanceTimersByTime(5); });
    expect(holdCalls.length).toBe(first + 2);
  });
});

describe('a failed re-read never makes a row look clear', () => {
  it.each([['a network failure', 'throw' as const], ['a 500', { status: 500, hold: null }], ['a 404', { status: 404, hold: null }]])(
    'a held row keeps its hold and says the re-check failed (%s)',
    async (_label, failure) => {
      holds.set('a01', { status: 200, hold: holdFor('a01', 'Still held, last known.') });
      await open();
      holds.set('a01', failure);
      await comeBack();
      expect(text()).toContain('Still held, last known.');
      expect(text()).toMatch(/Last checked .*; the re-check failed/);
      expect(screen.getAllByRole('button', { name: 'Check again' }).length).toBeGreaterThan(0);
    },
  );

  it.each([['a network failure', 'throw' as const], ['a 500', { status: 500, hold: null }]])(
    'a row that showed no hold becomes "could not be read", never "no hold" (%s)',
    async (_label, failure) => {
      await open();
      expect(document.querySelector('[data-hold-age="a01"]')).toBeNull();
      holds.set('a01', failure);
      await comeBack();
      expect(text()).toContain('Training hold could not be read just now');
      expect(text()).not.toMatch(/No hold, last verified/);
      expect(document.querySelector('#hold-unread-a01')?.getAttribute('role')).toBe('status');
    },
  );

  it('one failure does not change another row, and a row that failed reads again on the next return', async () => {
    holds.set('a02', { status: 200, hold: holdFor('a02', 'Another athlete held.') });
    await open();
    holds.set('a01', 'throw');
    await comeBack();
    expect(text()).toContain('Another athlete held.');
    holds.set('a01', { status: 200, hold: holdFor('a01', 'Readable again now.') });
    await comeBack();
    expect(text()).toContain('Readable again now.');
    expect(text()).not.toContain('Training hold could not be read just now');
  });
});

describe('how many, and when', () => {
  it('reads EVERY shown row on a return, in batches of the batch size, three at a time', async () => {
    roster = names(HOLD_REREAD_BATCH * 2 + 5);
    await open();
    expect(holdCalls.length).toBe(HOLD_REREAD_BATCH * 2 + 5); // the first read on open reads everyone
    holdCalls = [];
    maxInFlight = 0;
    await comeBack();
    await act(async () => { jest.advanceTimersByTime(50); });
    expect(holdCalls.length).toBe(HOLD_REREAD_BATCH * 2 + 5);
    expect(new Set(holdCalls).size).toBe(HOLD_REREAD_BATCH * 2 + 5);
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(text()).not.toMatch(/re-checked each time you come back/);
  });

  it('the queue stops between requests when the page goes hidden, and the rows it did not reach stop saying "Not rechecked yet"', async () => {
    roster = names(8);
    await open();
    holdCalls = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    for (const id of ['a01', 'a02', 'a03']) gates.set(id, gate);
    await comeBack();
    expect(holdCalls).toEqual(['a01', 'a02', 'a03']); // three at a time; the rest wait
    setVisibility('hidden');
    await act(async () => { release(); });
    await act(async () => { jest.advanceTimersByTime(50); });
    expect(holdCalls).toEqual(['a01', 'a02', 'a03']); // nothing new started while hidden
    expect(document.querySelector('[data-hold-queued]')).toBeNull();
  });

  it('reads nothing while hidden, nothing on a timer, nothing on typing in the Find box or on its own updates', async () => {
    await open();
    holdCalls = [];
    setVisibility('hidden');
    await comeBack(120_000);
    await comeBack(120_000, 'focus');
    expect(holdCalls).toEqual([]);
    setVisibility('visible');
    await act(async () => { jest.advanceTimersByTime(60 * 60_000); });
    expect(holdCalls).toEqual([]);
    fireEvent.change(screen.getByLabelText('Find an athlete'), { target: { value: 'Athlete 0' } });
    fireEvent.change(screen.getByLabelText('Find an athlete'), { target: { value: 'Athlete 01' } });
    await act(async () => { jest.advanceTimersByTime(5); });
    expect(holdCalls).toEqual([]);
  });

  it('re-reads only the rows shown by the Find box', async () => {
    roster = names(4);
    await open();
    holdCalls = [];
    fireEvent.change(screen.getByLabelText('Find an athlete'), { target: { value: 'Athlete 03' } });
    await comeBack();
    expect(holdCalls).toEqual(['a03']);
  });
});

describe('every row says how old it is, with no event at all', () => {
  it('after three idle minutes a row says "last verified", and the tick made zero requests', async () => {
    await open();
    expect(document.querySelector('[data-hold-age="a01"]')).toBeNull();
    holdCalls = [];
    const calls = (global.fetch as unknown as jest.Mock).mock.calls.length;
    await act(async () => { jest.advanceTimersByTime(3 * 60_000); });
    expect(document.querySelector('[data-hold-age="a01"]')?.textContent).toMatch(/No hold, last verified/);
    expect((global.fetch as unknown as jest.Mock).mock.calls.length).toBe(calls);
    expect(holdCalls).toEqual([]);
  });

  it('a row hidden by the Find box still shows its age when the box is cleared', async () => {
    roster = names(3);
    await open();
    fireEvent.change(screen.getByLabelText('Find an athlete'), { target: { value: 'Athlete 01' } });
    await comeBack(5 * 60_000);
    fireEvent.change(screen.getByLabelText('Find an athlete'), { target: { value: '' } });
    expect(document.querySelector('[data-hold-age="a02"]')?.textContent).toMatch(/No hold, last verified/);
    expect(document.querySelector('[data-hold-age="a03"]')?.textContent).toMatch(/No hold, last verified/);
  });

  it('the tick does nothing while the document is hidden', async () => {
    await open();
    setVisibility('hidden');
    await act(async () => { jest.advanceTimersByTime(3 * 60_000); });
    expect(document.querySelector('[data-hold-age="a01"]')).toBeNull();
    // Visible again, with no event: the next tick draws the mark (a visibilitychange would also start a re-read).
    setVisibility('visible');
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(document.querySelector('[data-hold-age="a01"]')).not.toBeNull();
  });
});

describe('races and the form', () => {
  it('drops an answer that began before a write started and lands after it', async () => {
    holds.set('a01', 'throw'); // the first read failed: the row says "could not be read", with Check again
    await open();
    expect(text()).toContain('Training hold could not be read just now');
    // The return's re-read is held (it will answer "no hold", from before the write) ...
    let release: () => void = () => {};
    gates.set('a01', new Promise<void>((resolve) => { release = resolve; }));
    holds.set('a01', { status: 200, hold: null });
    await comeBack();
    // ... the coach presses Check again, which reads and finds a hold (the write-start bump and busy) ...
    holds.set('a01', { status: 200, hold: holdFor('a01', 'Found by Check again.') });
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Check again' })[0]); });
    await act(async () => { jest.advanceTimersByTime(5); });
    expect(text()).toContain('Found by Check again.');
    // ... and only then the held re-read answers with its old snapshot.
    holds.set('a01', { status: 200, hold: null });
    await act(async () => { release(); });
    await act(async () => { jest.advanceTimersByTime(5); });
    expect(text()).toContain('Found by Check again.');
  });

  it('re-reads a row whose place form is open, and keeps typed-but-unsent words when a hold appears', async () => {
    await open();
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Place a training hold' })[0]); });
    const box = document.getElementById('hold-explanation-a01') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Words typed but not sent.' } });
    holds.set('a01', { status: 200, hold: holdFor('a01', 'Someone else placed this.') });
    await comeBack();
    expect(holdCalls.filter((id) => id === 'a01').length).toBe(2);
    expect(text()).toContain('Someone else placed this.');
    expect(document.getElementById('hold-explanation-a01')).toBeNull();
    // It is lifted later: the form offers the kept words again.
    holds.set('a01', { status: 200, hold: null });
    await comeBack();
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Place a training hold' })[0]); });
    expect((document.getElementById('hold-explanation-a01') as HTMLTextAreaElement).value).toBe('Words typed but not sent.');
  });
});

describe('the age mark is outside every live region', () => {
  it('the mark that appears on the clock tick is not role=status, not aria-live, and not inside either', async () => {
    await open();
    await act(async () => { jest.advanceTimersByTime(3 * 60_000); });
    const mark = document.querySelector('[data-hold-age="a01"]');
    expect(mark).not.toBeNull();
    expect(mark?.getAttribute('role')).toBeNull();
    expect(mark?.getAttribute('aria-live')).toBeNull();
    expect(mark?.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
  });
});

describe('a return during the first load, and a restore from the page cache', () => {
  it('a return that comes while the board is still loading is kept as ONE pending return and runs when the load ends', async () => {
    let release!: () => void;
    rosterGate = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => { render(<SportsMedicinePage />); });
    await comeBack(2_000);
    await comeBack(2_000); // a second return while still loading is the same pending return
    expect(holdCalls).toEqual([]);
    await act(async () => { release(); });
    await act(async () => { jest.advanceTimersByTime(50); });
    // The load read each athlete once, and the pending return read each once more: two reads each, not three.
    expect(holdCalls.filter((id) => id === 'a01')).toHaveLength(2);
    expect(holdCalls.filter((id) => id === 'a02')).toHaveLength(2);
  });

  it('with no return during the load, nothing is read twice on open', async () => {
    await open();
    expect(holdCalls).toEqual(['a01', 'a02']);
  });

  const pageShow = (persisted: boolean) => {
    const event = new Event('pageshow');
    Object.defineProperty(event, 'persisted', { value: persisted });
    return event;
  };

  it('a pageshow that is a restore from the page cache (persisted) is a return', async () => {
    await open();
    holdCalls = [];
    await act(async () => { window.dispatchEvent(pageShow(true)); });
    await act(async () => { jest.advanceTimersByTime(5); });
    expect(holdCalls.sort()).toEqual(['a01', 'a02']);
  });

  it('a pageshow of an ordinary load (not persisted) reads nothing', async () => {
    await open();
    holdCalls = [];
    await act(async () => { window.dispatchEvent(pageShow(false)); });
    await act(async () => { jest.advanceTimersByTime(5); });
    expect(holdCalls).toEqual([]);
  });
});

describe('rows waiting in the queue, and a hold a return finds', () => {
  it('a row not yet re-checked says "Not rechecked yet." until its read lands, and the words are not a live region', async () => {
    roster = names(5);
    await open();
    holdCalls = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    for (const id of ['a01', 'a02', 'a03']) gates.set(id, gate);
    await comeBack();
    expect(document.querySelector('[data-hold-queued="a04"]')?.textContent).toContain('Not rechecked yet.');
    expect(document.querySelector('[data-hold-queued="a05"]')?.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    await act(async () => { release(); });
    await act(async () => { jest.advanceTimersByTime(50); });
    expect(document.querySelector('[data-hold-queued]')).toBeNull();
  });

  it('a hold a return finds that was not shown is announced as an alert, once; a hold already shown is not', async () => {
    holds.set('a02', { status: 200, hold: holdFor('a02', 'Already held.') });
    await open();
    holds.set('a01', { status: 200, hold: holdFor('a01', 'Placed elsewhere today.') });
    await comeBack();
    const alert = document.querySelector('[data-new-hold-alert-for="a01"]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('A hold was found for Athlete 01.');
    expect(document.querySelector('[data-new-hold-alert]')?.textContent).not.toContain('Athlete 02');
    // The next return starts clean: the hold is shown now, so nothing new is found.
    await comeBack();
    expect(document.querySelector('[data-new-hold-alert]')).toBeNull();
  });
});

describe('a refused read ends the session on the board', () => {
  it.each([401, 403])('a %s on a re-read clears the hold and the clearance from the screen and says to sign in again (an alert), not the last-known hold', async (status) => {
    holds.set('a01', { status: 200, hold: holdFor('a01', 'Still held, last known.') });
    await open();
    expect(text()).toContain('Still held, last known.');
    holds.set('a01', { status, hold: null });
    await comeBack();
    expect(text()).not.toContain('Still held, last known.');
    const banner = document.querySelector('[data-session-ended]');
    expect(banner?.getAttribute('role')).toBe('alert');
    expect(banner?.textContent).toContain('Your session has ended. Sign in again to see holds.');
    expect(banner?.querySelector('a')?.getAttribute('href')).toBe('/login');
    expect(text()).not.toMatch(/Last checked .*; the re-check failed/);
  });

  it('an answer that was already in flight when the session ended does not repaint a hold under the banner', async () => {
    roster = names(3);
    await open();
    let release!: () => void;
    gates.set('a02', new Promise<void>((resolve) => { release = resolve; }));
    holds.set('a01', { status: 401, hold: null });
    holds.set('a02', { status: 200, hold: holdFor('a02', 'Late answer that must not show.') });
    await comeBack();
    // a01's 401 ended the session while a02's read is still waiting; now a02's 200 lands.
    expect(document.querySelector('[data-session-ended]')).not.toBeNull();
    await act(async () => { release(); });
    await act(async () => { jest.advanceTimersByTime(50); });
    expect(text()).not.toContain('Late answer that must not show.');
    expect(document.querySelector('[data-session-ended]')).not.toBeNull();
  });

  it('a 401 from a read whose pass was replaced still ends the session (a 401 is about the session, not the row)', async () => {
    await open();
    let release!: () => void;
    gates.set('a01', new Promise<void>((resolve) => { release = resolve; }));
    await comeBack(); // pass 1: a01's read waits on the gate
    await comeBack(); // pass 2 replaces pass 1; a01 is read again at once and says "no hold"
    expect(document.querySelector('[data-session-ended]')).toBeNull();
    holds.set('a01', { status: 401, hold: null });
    await act(async () => { release(); });
    await act(async () => { jest.advanceTimersByTime(50); });
    expect(document.querySelector('[data-session-ended]')?.getAttribute('role')).toBe('alert');
  });

  it('after the session ended no further re-read is sent', async () => {
    holds.set('a01', { status: 401, hold: null });
    await open();
    holdCalls = [];
    await comeBack();
    await comeBack();
    // The first return after open read each row once and ended the session on a01; later returns read nothing.
    const afterFirst = holdCalls.length;
    holdCalls = [];
    await comeBack();
    expect(holdCalls).toEqual([]);
    expect(afterFirst).toBeLessThanOrEqual(2);
  });
});
