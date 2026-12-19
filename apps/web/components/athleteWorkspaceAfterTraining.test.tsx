/**
 * @jest-environment jsdom
 */

// NUTRI-1 PR 5b (docs/current/NUTRI1_PR5B_PLAN.md; App Overwatch's GO on #2853): the after-training questions on the
// real check-out. The hook and the card are pinned in useEndedSessionLogs.test.tsx; this pins the HAND-OVER:
// - nothing answered sends no log; answers go in ONE post to the athlete's own route AFTER the check-out saved,
//   never inside the check-out's body;
// - a failed check-out sends nothing and keeps the answers on screen;
// - a failed log (5xx) never changes what the check-out said, and says it is not known whether the notes saved;
// - a failed re-read after a saved check-out (the awaits in the same try as "That did not take") still sends them;
// - the answers are the ones captured at the press; the inputs are disabled while checking out;
// - a tab switch keeps an open card and its words.

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import AthleteWorkspace from './AthleteWorkspace';
import { clearRoleSession, createPersistentRoleSession } from './roleSession';

jest.setTimeout(30000);

const DAY_ONE = new Date('2026-12-10T17:00:00.000Z');
const json = (body: unknown, ok = true, status = ok ? 200 : 500): Response => ({ ok, status, json: async () => body }) as unknown as Response;

async function flush() {
  await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
}

let sessions: Array<Record<string, unknown>>;
let calls: Array<{ url: string; body: Record<string, unknown> }>;
let updateAnswer: () => Response;
let logAnswer: () => Response | Promise<Response>;
let listThrowsAfterUpdate: boolean;
let mediaConsentAdult: boolean | 'unread';
let updated: boolean;

const openRow = () => ({
  session_id: 's1', athlete_id: 'ath_test', date: '2026-12-10', created_at: '2026-12-10T16:00:00.000Z',
  rpe: null, notes: 'stored note', completed_flag: false,
});
const QUALITY = (n: number, label: string) => `How did your technique hold up? ${n}, ${label}`;
const logPosts = () => calls.filter((call) => call.url.includes('/api/pilot/athlete/session-log'));
const updatePosts = () => calls.filter((call) => call.url.includes('/api/pilot/sessions/update'));

beforeEach(() => {
  jest.useFakeTimers({ now: DAY_ONE });
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  window.sessionStorage.clear();
  createPersistentRoleSession('athlete');
  sessions = [openRow()];
  calls = [];
  updated = false;
  listThrowsAfterUpdate = false;
  mediaConsentAdult = 'unread';
  updateAnswer = () => json({ ok: true });
  logAnswer = () => json({ log: { session_id: 's1' } });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ url, body });
    if (url.includes('/api/pilot/sessions/update')) {
      const answer = updateAnswer();
      if (answer.ok) {
        updated = true;
        sessions = [{ ...openRow(), completed_flag: true, checked_out_at: '2026-12-10T17:00:00.000Z' }];
      }
      return answer;
    }
    if (url.includes('/api/pilot/athlete/session-log')) return logAnswer();
    if (url.includes('/api/pilot/athlete/media-consent')) return mediaConsentAdult === 'unread' ? json({ error: 'x' }, false, 500) : json({ is_adult: mediaConsentAdult, consent: null });
    if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, athlete_id: 'ath_test' });
    if (url.includes('/api/pilot/sessions/list')) {
      if (listThrowsAfterUpdate && updated) throw new TypeError('Failed to fetch');
      return json({ items: sessions });
    }
    if (url.includes('/api/pilot/athlete/check-in')) return json({ today: null, recent: [] });
    return json({ ok: true, items: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  clearRoleSession();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function openEndForm() {
  render(<AthleteWorkspace />);
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'End training' }));
  await screen.findByRole('group', { name: 'How hard was the session you just finished?' });
}
const press = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'End training' }));
  await flush();
};
const firstSlipBox = () => screen.getByLabelText(/slipped first/) as HTMLTextAreaElement;
const nextTimeBox = () => screen.getByLabelText(/differently next time/) as HTMLTextAreaElement;

describe('the hand-over', () => {
  it('sends no log when nothing was answered', async () => {
    await openEndForm();
    await press();
    expect(updatePosts()).toHaveLength(1);
    expect(logPosts()).toHaveLength(0);
  });

  it('sends ONE post to the athlete\'s own route after the check-out saved, and never inside the check-out body', async () => {
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: QUALITY(4, 'Solid') }));
    fireEvent.change(firstSlipBox(), { target: { value: ' guard dropped late ' } });
    fireEvent.change(nextTimeBox(), { target: { value: 'keep the left hand up' } });
    await press();
    expect(updatePosts()).toHaveLength(1);
    expect(Object.keys(updatePosts()[0].body).filter((key) => /quality|failure|adjustment|slip/i.test(key))).toEqual([]);
    expect(logPosts()).toHaveLength(1);
    expect(logPosts()[0].body).toEqual({
      session_id: 's1', session_quality: 4, first_technical_failure: 'guard dropped late', next_training_adjustment: 'keep the left hand up',
    });
    expect(calls.indexOf(updatePosts()[0])).toBeLessThan(calls.indexOf(logPosts()[0]));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });

  it('a failed check-out sends nothing and keeps the answers on screen for the retry', async () => {
    updateAnswer = () => json({ error: 'No.' }, false, 500);
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: QUALITY(2, 'Wobbly') }));
    fireEvent.change(firstSlipBox(), { target: { value: 'footwork' } });
    await press();
    expect(logPosts()).toHaveLength(0);
    expect(firstSlipBox().value).toBe('footwork');
    expect(screen.getByRole('button', { name: QUALITY(2, 'Wobbly') })).toHaveAttribute('aria-pressed', 'true');
    // the retry then goes through: one log, with the same words
    updateAnswer = () => json({ ok: true });
    await press();
    expect(logPosts()).toHaveLength(1);
    expect(logPosts()[0].body.first_technical_failure).toBe('footwork');
  });

  it('a failed log never changes what the check-out said: it is logged, and the notes are "not known whether"', async () => {
    logAnswer = () => json({ error: 'x' }, false, 500);
    await openEndForm();
    fireEvent.change(firstSlipBox(), { target: { value: 'footwork' } });
    await press();
    expect(logPosts()).toHaveLength(1);
    expect(screen.queryByText(/That did not take/)).toBeNull();
    expect(screen.getAllByText(/^Logged\./).length).toBeGreaterThan(0);
    expect(document.querySelector('[data-after-training-line]')?.textContent).toContain('It is not known whether these notes saved');
    expect((screen.getAllByLabelText(/slipped first/)[0] as HTMLTextAreaElement).value).toBe('footwork');
  });

  it('a failed re-read after the saved check-out still sends the notes, and the check-out message is not changed to a failure', async () => {
    listThrowsAfterUpdate = true;
    await openEndForm();
    fireEvent.change(nextTimeBox(), { target: { value: 'breathe out' } });
    await press();
    expect(logPosts()).toHaveLength(1);
    expect(logPosts()[0].body.next_training_adjustment).toBe('breathe out');
  });

  it('the three inputs are disabled while the check-out is out, and the notes sent are the ones captured at the press', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const base = global.fetch as jest.Mock;
    const original = base.getMockImplementation() as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    base.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/sessions/update')) await gate;
      return original(input, init);
    });
    await openEndForm();
    fireEvent.change(firstSlipBox(), { target: { value: 'before the press' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await flush();
    expect(firstSlipBox().disabled).toBe(true);
    expect(nextTimeBox().disabled).toBe(true);
    expect(screen.getByRole('button', { name: QUALITY(3, 'Okay') })).toBeDisabled();
    await act(async () => { release(); });
    await flush();
    expect(logPosts()).toHaveLength(1);
    expect(logPosts()[0].body.first_technical_failure).toBe('before the press');
  });

  it('a tab switch keeps an open card and its words, and sends nothing again', async () => {
    logAnswer = () => json({ error: 'x' }, false, 500);
    await openEndForm();
    fireEvent.change(firstSlipBox(), { target: { value: 'footwork' } });
    await press();
    expect(logPosts()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Floor' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    await flush();
    expect((screen.getAllByLabelText(/slipped first/)[0] as HTMLTextAreaElement).value).toBe('footwork');
    expect(logPosts()).toHaveLength(1);
  });

  it('ending the role session while a card holds words clears the card; none of the words is in storage', async () => {
    logAnswer = () => json({ error: 'x' }, false, 500);
    await openEndForm();
    fireEvent.change(firstSlipBox(), { target: { value: 'footwork' } });
    await press();
    expect(document.querySelector('[data-after-training-log]')).not.toBeNull();
    await act(async () => { clearRoleSession(); });
    expect(document.querySelector('[data-after-training-log]')).toBeNull();
    expect(document.body.innerHTML).not.toContain('footwork');
    // The page keeps its own, older storage (other features); what matters is that none of it holds the words.
    const stored = [window.localStorage, window.sessionStorage].flatMap((store) => Object.keys(store).map((key) => `${key}=${store.getItem(key)}`));
    expect(stored.join('\n')).not.toContain('footwork');
    expect(JSON.stringify(window.history.state)).not.toContain('footwork');
  });
});

// NUTRI-1 PR 11a: the "who can see this" line, tied to the same adult/minor read the server pairs with.
describe('the who-can-see line on the athlete\'s own screens', () => {
  const seenBy = () => Array.from(document.querySelectorAll('[data-seen-by-line]')).map((el) => `${el.getAttribute('data-seen-by-line')}: ${el.textContent}`);

  it('shows at check-out and on the card for an athlete whose adult read is unread or failed (counts as a minor)', async () => {
    mediaConsentAdult = 'unread';
    logAnswer = () => json({ error: 'x' }, false, 500);
    await openEndForm();
    expect(seenBy()).toEqual(['check_out: Your coaches and gym staff, and a parent linked to your account, can see your answers to the next three questions.']);
    fireEvent.change(firstSlipBox(), { target: { value: 'footwork' } });
    await press();
    expect(seenBy()).toEqual(['after_training: Your coaches and gym staff, and a parent linked to your account, can see what you save here.']);
  });

  it('sits directly above the first of the three after-training questions and not among the other check-out questions', async () => {
    mediaConsentAdult = false;
    await openEndForm();
    await flush();
    const line = document.querySelector('[data-seen-by-line="check_out"]') as HTMLElement;
    expect(line).not.toBeNull();
    // the line is at the TOP of one wrapper that holds exactly the three after-training questions ...
    const group = line.parentElement as HTMLElement;
    expect(group.hasAttribute('data-after-training-group')).toBe(true);
    expect(group.firstElementChild).toBe(line);
    expect(group.textContent).toContain('How did your technique hold up?');
    expect(group.textContent).toContain('slipped first');
    expect(group.textContent).toContain('differently next time');
    // ... and effort, minutes, the session note, the session type and enjoyment are all outside it
    for (const other of ['How hard was the session you just finished?', 'How much did you enjoy it?']) {
      expect(group.textContent).not.toContain(other);
    }
    // directly followed by the technique question's fieldset ...
    const next = line.nextElementSibling as HTMLElement;
    expect(next.tagName).toBe('FIELDSET');
    expect(next.textContent).toContain('How did your technique hold up?');
    // ... and the question before it is NOT one of the three (it is the session-type tag's fieldset or another block a parent does not read)
    const before = line.previousElementSibling as HTMLElement | null;
    expect(before?.textContent ?? '').not.toContain('How did your technique hold up?');
    expect(before?.textContent ?? '').not.toContain('slipped first');
    // the line is not inside the effort, minutes, tag or enjoyment blocks
    for (const text of ['How hard was the session you just finished?', 'How much did you enjoy it?']) {
      const block = Array.from(document.querySelectorAll('fieldset')).find((el) => el.textContent?.includes(text));
      if (block) expect(block.contains(line)).toBe(false);
    }
  });

  it('shows for a minor, and never for an adult, at check-out and on the card', async () => {
    mediaConsentAdult = false;
    await openEndForm();
    await flush();
    expect(seenBy()).toHaveLength(1);
    cleanup();
    mediaConsentAdult = true;
    logAnswer = () => json({ error: 'x' }, false, 500);
    await openEndForm();
    await flush();
    expect(seenBy()).toHaveLength(0);
    fireEvent.change(firstSlipBox(), { target: { value: 'footwork' } });
    await press();
    expect(document.querySelector('[data-after-training-log]')).not.toBeNull();
    expect(seenBy()).toHaveLength(0);
  });
});
