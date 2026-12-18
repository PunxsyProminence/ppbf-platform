/**
 * @jest-environment jsdom
 */

/*
 * 28D-F4 (App Overwatch's ruling on the "stale until reload" class: re-read when a person comes back,
 * no timer). The passbook's three entry panels (confidence, reset, frustration) read once when the
 * athlete opened. Now each reads again, from its own route, when the screen comes back into view
 * (useRereadOnReturn). Pinned for each panel:
 * - a return (visibilitychange to visible) re-reads and a second coach's removed entry goes, the
 *   replacement shows;
 * - none while the document is hidden;
 * - visibilitychange + focus on the same return are ONE read;
 * - a failed re-read keeps what is shown and never turns it into "no entries";
 * - a refusal on the re-read (access taken away) replaces the list with "could not be shown";
 * - while a save is in flight the re-read's answer is not applied (the save refreshes the list).
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

import ConfidenceEntries from './ConfidenceEntries';
import FrustrationResponses from './FrustrationResponses';
import ResetEntries from './ResetEntries';

type Answer = { status: number; body: unknown };

const CONFIDENCE_WORDS = {
  moment: [{ word: 'in_training', shown: 'In training' }],
  looked: [{ word: 'looked_settled', shown: 'Looked settled' }],
};
const RESET_WORDS = {
  setback: [{ word: 'mistake', shown: 'A mistake' }],
  reset_how: [{ word: 'breath', shown: 'A breath' }],
  back_on_task: [{ word: 'right_away', shown: 'Right away' }],
};
const FRUSTRATION_WORDS = [{ word: 'went_quiet', shown: 'Went quiet' }];

const base = { athlete_id: 'ath-1', observed_on: '2026-12-01', author_name: 'Coach Rivera', author_role: 'coach', created_at: '2026-12-01T18:00:00.000Z', own: false };

interface Panel {
  readonly name: string;
  readonly element: () => ReactElement;
  readonly words: unknown;
  readonly entry: (id: string, text: string) => Record<string, unknown>;
  readonly textOf: (text: string) => string;
}

const PANELS: Panel[] = [
  {
    name: 'ConfidenceEntries',
    element: () => <ConfidenceEntries athleteId="ath-1" />,
    words: CONFIDENCE_WORDS,
    entry: (id, text) => ({ ...base, entry_id: id, moment: 'in_training', looked: 'looked_settled', what_showed_it: text, context_note: null }),
    textOf: (text) => text,
  },
  {
    name: 'ResetEntries',
    element: () => <ResetEntries athleteId="ath-1" />,
    words: RESET_WORDS,
    entry: (id, text) => ({ ...base, entry_id: id, setback: 'mistake', what_happened: text, reset_how: 'breath', reset_note: null, back_on_task: 'right_away' }),
    textOf: (text) => text,
  },
  {
    name: 'FrustrationResponses',
    element: () => <FrustrationResponses athleteId="ath-1" />,
    words: FRUSTRATION_WORDS,
    entry: (id, text) => ({ ...base, entry_id: id, set_off_by: text, response_word: 'went_quiet', response_note: null, back_to_work: null }),
    textOf: (text) => text,
  },
];

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}
async function comeBack(event: 'visibilitychange' | 'focus' = 'visibilitychange') {
  await act(async () => {
    if (event === 'focus') window.dispatchEvent(new Event('focus'));
    else document.dispatchEvent(new Event('visibilitychange'));
  });
}

let answers: Answer[];
let calls: Array<{ url: string; method: string }>;
let gate: Promise<void> | null;
let openGate: (() => void) | null;
let getHold: Promise<void> | null;
let openGetHold: (() => void) | null;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  jest.setSystemTime(new Date('2026-12-10T17:00:00Z'));
  setVisibility('visible');
  answers = [];
  calls = [];
  gate = null;
  openGate = null;
  getHold = null;
  openGetHold = null;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' });
    if ((init?.method === 'POST' || init?.method === 'DELETE') && gate) await gate;
    if (!init?.method && getHold) { const held = getHold; getHold = null; await held; }
    const next = answers.shift() ?? { status: 500, body: {} };
    return { ok: next.status < 400, status: next.status, json: async () => next.body } as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  setVisibility('visible');
});

describe.each(PANELS)('$name re-reads when the coach comes back', (panel) => {
  const list = (entries: unknown[]): Answer => ({ status: 200, body: { ok: true, words: panel.words, text_max: 500, entries, more: false } });
  const ID_A = '00000000-0000-4000-8000-0000000000a1';
  const ID_B = '00000000-0000-4000-8000-0000000000b2';

  async function show(first: Answer) {
    answers.push(first);
    await act(async () => { render(panel.element()); });
    jest.advanceTimersByTime(1500); // past the hook's gap between reads
  }

  it('shows a second coach\'s removal and replacement after a return', async () => {
    await show(list([panel.entry(ID_A, 'Old note from the first read')]));
    expect(document.body.textContent).toContain('Old note from the first read');
    answers.push(list([panel.entry(ID_B, 'Replacement note')]));
    await comeBack();
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
    expect(document.body.textContent).toContain('Replacement note');
    expect(document.body.textContent).not.toContain('Old note from the first read');
  });

  it('reads nothing while the document is hidden', async () => {
    await show(list([panel.entry(ID_A, 'Shown note')]));
    setVisibility('hidden');
    await comeBack();
    await comeBack('focus');
    jest.advanceTimersByTime(60_000);
    expect(calls).toHaveLength(1);
  });

  it('is one read for visibilitychange and focus on the same return, and no timer reads', async () => {
    await show(list([panel.entry(ID_A, 'Shown note')]));
    answers.push(list([panel.entry(ID_A, 'Shown note')]));
    await comeBack('visibilitychange');
    await comeBack('focus');
    jest.advanceTimersByTime(600_000);
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });

  it('keeps what is shown when the re-read fails, and never says "no entries"', async () => {
    await show(list([panel.entry(ID_A, 'Kept note')]));
    answers.push({ status: 500, body: {} });
    await comeBack();
    expect(document.body.textContent).toContain('Kept note');
    expect(document.body.textContent).not.toContain('could not be loaded');
    expect(document.body.textContent).not.toMatch(/No (confidence|reset|frustration)[^.]*recorded yet/i);
  });

  it('replaces the list with "could not be shown" when the re-read is refused (access taken away)', async () => {
    await show(list([panel.entry(ID_A, 'Private note')]));
    answers.push({ status: 403, body: { error: 'Forbidden' } });
    await comeBack();
    expect(document.body.textContent).not.toContain('Private note');
    expect(document.body.textContent).toContain('could not be shown');
  });

  it('does not apply a re-read answer while a remove is in flight', async () => {
    await show(list([{ ...panel.entry(ID_A, 'Own note'), own: true }]));
    fireEvent.click(screen.getByRole('button', { name: /Remove your/ }));
    // The re-read's GET takes the first answer; the DELETE, held until the gate opens, takes the second.
    answers.push(list([panel.entry(ID_B, 'Should not land during the remove')]));
    answers.push({ status: 200, body: { ok: true } });
    gate = new Promise<void>((resolve) => { openGate = resolve; });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Yes, remove this/ })); });
    await comeBack();
    expect(calls.map((c) => c.method)).toEqual(['GET', 'DELETE', 'GET']);
    expect(document.body.textContent).not.toContain('Should not land during the remove');
    await act(async () => { openGate?.(); });
    expect(document.body.textContent).not.toContain('Should not land during the remove');
    expect(document.body.textContent).not.toContain('Own note');
  });

  it('drops a re-read that began before a write and answers after it (a stale snapshot must not undo it)', async () => {
    await show(list([{ ...panel.entry(ID_A, 'Own note'), own: true }]));
    // The return's GET is held; the coach removes the entry meanwhile; then the GET answers with the old list.
    getHold = new Promise<void>((resolve) => { openGetHold = resolve; });
    await comeBack();
    fireEvent.click(screen.getByRole('button', { name: /Remove your/ }));
    answers.push({ status: 200, body: { ok: true } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Yes, remove this/ })); });
    expect(document.body.textContent).not.toContain('Own note');
    answers.push(list([{ ...panel.entry(ID_A, 'Own note'), own: true }]));
    await act(async () => { openGetHold?.(); });
    expect(document.body.textContent).not.toContain('Own note');
  });
});
