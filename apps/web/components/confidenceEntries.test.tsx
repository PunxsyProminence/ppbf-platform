/**
 * @jest-environment jsdom
 */

/*
 * The coach passbook's confidence-entry panel (CONF-1c; CAP-J-003 "Confidence stability").
 * docs/current/CONF1_PLAN.md section 7. What is pinned:
 * - one GET for exactly this athlete; entries newest day first, in words, author by name;
 * - nothing scored, counted, trended or labelled (no stability score, index, streak, trend, trait or
 *   personality word), and no account id drawn;
 * - Save waits for a "when" word and a "how sure of themselves they looked" word; both are required,
 *   so a chosen word tapped again stays chosen; a double tap while a save is in flight writes ONE
 *   entry; the saved entry is listed and the form clears;
 * - the chosen word is marked with a glyph and aria-pressed, never colour alone;
 * - Remove only on the author's own, after a second "Yes"; one DELETE for that entry;
 * - a refused or failed read is never "no entries"; another athlete's answer is not drawn;
 * - a 400 shows the route's words, and nothing is listed;
 * - "Show older entries" asks for the page after the last entry the SERVER sent, never after an
 *   entry this panel added, and never after a hidden one (the route answers a hidden entry's id as
 *   an unknown one): after Remove, the last entry still shown is the cursor, and with none left the
 *   first page is read again; an entry it already shows is not listed twice;
 * - a remove whose answer is lost never says "nothing was changed": it reads the list again; a failed
 *   re-read after a remove that went through says it went through;
 * - a save whose answer is lost never says "nothing was saved": it reads the list again and keeps
 *   the draft; the fields are held while a save is in flight.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import ConfidenceEntries from './ConfidenceEntries';

const WORDS = {
  moment: [
    { word: 'before_sparring', shown: 'Before sparring' },
    { word: 'after_sparring', shown: 'After sparring' },
    { word: 'before_a_bout', shown: 'Before a bout' },
    { word: 'after_a_loss', shown: 'After a loss' },
    { word: 'after_a_win', shown: 'After a win' },
    { word: 'in_training', shown: 'In training' },
    { word: 'something_else', shown: 'Something else' },
  ],
  looked: [
    { word: 'looked_sure', shown: 'Looked sure of themselves' },
    { word: 'looked_settled', shown: 'Looked settled' },
    { word: 'looked_unsure', shown: 'Looked unsure' },
    { word: 'looked_shaken', shown: 'Looked shaken' },
    { word: 'hard_to_tell', shown: 'Hard to tell' },
  ],
};

function entry(overrides: Record<string, unknown> = {}) {
  return {
    entry_id: '00000000-0000-4000-8000-000000000001',
    athlete_id: 'ath-1',
    observed_on: '2026-12-01',
    moment: 'before_sparring',
    looked: 'looked_unsure',
    what_showed_it: 'Kept checking the door before the first round',
    context_note: 'First spar back after a layoff',
    author_name: 'Coach Rivera',
    author_role: 'coach',
    created_at: '2026-12-01T18:00:00.000Z',
    own: false,
    ...overrides,
  };
}

type Answer = { status: number; body: unknown };
let answers: Answer[];
let calls: Array<{ url: string; method: string; body?: unknown }>;
let release: (() => void) | null;

function listAnswer(entries: unknown[], more = false): Answer {
  // The route's `next`: the place after the last entry it sent (here the id stands for the place).
  const last = (entries as Array<{ entry_id: string }>)[entries.length - 1];
  return { status: 200, body: { ok: true, words: WORDS, text_max: 500, entries, more, next: last ? `c1.${last.entry_id}` : null } };
}

beforeEach(() => {
  calls = [];
  answers = [];
  release = null;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const next = answers.shift() ?? { status: 500, body: {} };
    // Status 0 stands for an answer lost on the way back.
    if (next.status === 0) throw new TypeError('Failed to fetch');
    if (init?.method === 'POST' && release === null) await new Promise<void>((resolve) => { release = resolve; });
    return { ok: next.status < 400, status: next.status, json: async () => next.body } as Response;
  }) as unknown as typeof fetch;
});

async function show(first: Answer) {
  answers.push(first);
  await act(async () => { render(<ConfidenceEntries athleteId="ath-1" />); });
}

function pick(moment: string, looked: string) {
  fireEvent.click(screen.getByRole('button', { name: moment }));
  fireEvent.click(screen.getByRole('button', { name: looked }));
}

it('reads this athlete once and lists entries in words, with no account id, score, count, trend or label', async () => {
  await show(listAnswer([
    entry(),
    entry({ entry_id: '00000000-0000-4000-8000-000000000002', observed_on: '2026-11-20', moment: 'after_a_win', looked: 'looked_sure', what_showed_it: null, context_note: null }),
    entry({ entry_id: '00000000-0000-4000-8000-000000000003', observed_on: '2026-11-02', moment: 'after_a_win', looked: 'looked_sure', what_showed_it: null, context_note: null }),
  ]));
  expect(calls).toEqual([{ url: expect.stringContaining('/api/pilot/coach/confidence-entries?athleteId=ath-1'), method: 'GET', body: undefined }]);
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(3);
  expect(items[0].textContent).toContain('When: Before sparring');
  expect(items[0].textContent).toContain('Looked unsure');
  expect(items[0].textContent).toContain('What the coach saw: Kept checking the door before the first round');
  expect(items[0].textContent).toContain('What was going on: First spar back after a layoff');
  expect(items[0].textContent).toContain('Coach Rivera');
  expect(items[1].textContent).toContain('After a win');
  expect(items[1].textContent).toContain('Looked sure of themselves');
  expect(items[1].textContent).not.toContain('What the coach saw');
  expect(items[1].textContent).not.toContain('What was going on');
  // Two entries with the same words stay two entries: nothing is summed, streaked or trended.
  expect(items[2].textContent).toContain('Looked sure of themselves');
  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(/score|index|streak|trend|average|stable|stability|steady|consisten|trait|personality|resilien|anxi|\d+\s*(entries|times|in a row)|[↑↓↗↘]/i);
  expect(text).not.toContain('acct-');
  expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
});

it('a double tap on Save while it is in flight writes one entry; it is listed and the form clears', async () => {
  await show(listAnswer([]));
  const save = screen.getByRole('button', { name: 'Save confidence entry' });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'After a loss' }));
  expect((save as HTMLButtonElement).disabled).toBe(true);
  const word = screen.getByRole('button', { name: 'Looked shaken' });
  fireEvent.click(word);
  expect(word.getAttribute('aria-pressed')).toBe('true');
  expect(word.textContent).toContain('✓');
  expect((save as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(screen.getByLabelText('What you saw (optional)'), { target: { value: 'Head down walking back to the bench' } });

  answers.push({ status: 201, body: { ok: true, entry: entry({ entry_id: '00000000-0000-4000-8000-0000000000aa', moment: 'after_a_loss', looked: 'looked_shaken', what_showed_it: 'Head down walking back to the bench', context_note: null, own: true }) } });
  // Both taps land inside one act(), before React re-renders the button as disabled: it is the
  // in-flight ref that refuses the second.
  await act(async () => {
    fireEvent.click(save);
    fireEvent.click(save);
  });
  expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('What you saw (optional)') as HTMLTextAreaElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Hard to tell' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { release?.(); });

  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  expect(calls[1].body).toEqual({ athleteId: 'ath-1', observedOn: expect.any(String), moment: 'after_a_loss', looked: 'looked_shaken', whatShowedIt: 'Head down walking back to the bench', contextNote: '' });
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Looked shaken');
  expect((screen.getByLabelText('What you saw (optional)') as HTMLTextAreaElement).value).toBe('');
  expect(screen.getByRole('button', { name: 'After a loss' }).getAttribute('aria-pressed')).toBe('false');
});

it('both words are required: a chosen word tapped again stays chosen, and the other word in its group replaces it', async () => {
  await show(listAnswer([]));
  pick('Before a bout', 'Looked settled');
  fireEvent.click(screen.getByRole('button', { name: 'Looked settled' }));
  expect(screen.getByRole('button', { name: 'Looked settled' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Hard to tell' }));
  expect(screen.getByRole('button', { name: 'Looked settled' }).getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByRole('button', { name: 'Hard to tell' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.change(screen.getByLabelText('What was going on (optional)'), { target: { value: 'Weigh-in ran late' } });
  release = () => {};
  answers.push({ status: 201, body: { ok: true, entry: entry({ own: true, moment: 'before_a_bout', looked: 'hard_to_tell' }) } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save confidence entry' })); });
  expect(calls[1].body).toMatchObject({ moment: 'before_a_bout', looked: 'hard_to_tell', contextNote: 'Weigh-in ran late' });
});

it('removes only the author\'s own entry, after a second yes, with one DELETE for that entry', async () => {
  await show(listAnswer([entry({ own: true }), entry({ entry_id: '00000000-0000-4000-8000-000000000002', own: false })]));
  const removeButtons = screen.getAllByRole('button', { name: /Remove your confidence entry/ });
  expect(removeButtons).toHaveLength(1);
  fireEvent.click(removeButtons[0]);
  answers.push({ status: 200, body: { ok: true } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this confidence entry' })); });
  expect(calls.filter((call) => call.method === 'DELETE')).toEqual([
    { url: expect.stringContaining('entryId=00000000-0000-4000-8000-000000000001'), method: 'DELETE', body: undefined },
  ]);
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it('a refused remove says so and keeps the entry', async () => {
  await show(listAnswer([entry({ own: true })]));
  fireEvent.click(screen.getByRole('button', { name: /Remove your confidence entry/ }));
  answers.push({ status: 403, body: { error: 'Only the coach who wrote this entry may hide it.' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this confidence entry' })); });
  expect(screen.getByRole('alert').textContent).toContain('Nothing was changed');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it.each([
  ['forbidden', { status: 403, body: { error: 'Forbidden' } }, 'could not be shown'],
  ['refused', { status: 404, body: { error: 'Not found' } }, 'could not be shown'],
  ['failed', { status: 500, body: {} }, 'could not be loaded'],
  ['about another athlete', listAnswer([entry({ athlete_id: 'ath-2' })]), 'could not be loaded'],
  ['missing a word list', { status: 200, body: { ok: true, words: { moment: WORDS.moment }, entries: [], more: false } }, 'could not be loaded'],
])('a %s read says so and is never "no entries"', async (_label, answer, words) => {
  await show(answer as Answer);
  expect(screen.getByRole('alert').textContent).toContain(words);
  expect(document.body.textContent).not.toContain('No confidence entries recorded yet');
  expect(document.body.textContent).not.toContain('Kept checking the door');
});

it('a refused save shows the route\'s words and lists nothing', async () => {
  await show(listAnswer([]));
  pick('In training', 'Looked unsure');
  release = () => {};
  answers.push({ status: 400, body: { error: 'The day cannot be later than tomorrow.' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save confidence entry' })); });
  expect(screen.getByRole('alert').textContent).toContain('The day cannot be later than tomorrow.');
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
});

it('"Show older entries" asks for the page after the last entry shown', async () => {
  await show(listAnswer([entry()], true));
  answers.push(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000009', observed_on: '2026-10-01' })]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older confidence entries' })); });
  expect(calls[1].url).toContain('before=c1.00000000-0000-4000-8000-000000000001');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Show older confidence entries' })).toBeNull();
});

it.each([
  ['a 500', { status: 500, body: {} }],
  ['an unreadable 201', { status: 201, body: { ok: true } }],
])('a save answered with %s may have been written: it says so, reads the list again and keeps the draft', async (_label, answer) => {
  await show(listAnswer([]));
  pick('Before sparring', 'Looked unsure');
  fireEvent.change(screen.getByLabelText('What you saw (optional)'), { target: { value: 'Asked to go last' } });
  release = () => {};
  answers.push(answer as Answer, listAnswer([entry({ own: true, what_showed_it: 'Asked to go last' })]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save confidence entry' })); });
  expect(calls.map((call) => call.method)).toEqual(['GET', 'POST', 'GET']);
  expect(screen.getByRole('alert').textContent).toContain('It is not known whether that was saved');
  expect(document.body.textContent).not.toContain('Nothing was changed');
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('What the coach saw: Asked to go last');
  expect((screen.getByLabelText('What you saw (optional)') as HTMLTextAreaElement).value).toBe('Asked to go last');
  expect(screen.getByRole('button', { name: 'Before sparring' }).getAttribute('aria-pressed')).toBe('true');
});

it('a back-dated save while older pages are unread waits for its page; paging follows the server', async () => {
  await show(listAnswer([entry()], true));
  pick('Before sparring', 'Looked unsure');
  release = () => {};
  const backDated = entry({ entry_id: '00000000-0000-4000-8000-0000000000bb', observed_on: '2026-04-01', what_showed_it: 'Old one', own: true });
  answers.push({ status: 201, body: { ok: true, entry: backDated } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save confidence entry' })); });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  answers.push(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000009', observed_on: '2026-05-15' }), backDated]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older confidence entries' })); });
  expect(calls[2].url).toContain('before=c1.00000000-0000-4000-8000-000000000001');
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(3);
  expect(items[1].textContent).toContain('Kept checking the door');
  expect(items[2].textContent).toContain('Old one');
});

it('an entry already shown is not listed twice when an older page repeats it', async () => {
  await show(listAnswer([entry()], true));
  answers.push(listAnswer([entry()]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older confidence entries' })); });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it('after the coach removes every entry shown, "Show older" still pages from the server cursor, and "none" is never said', async () => {
  await show(listAnswer([entry({ own: true })], true));
  fireEvent.click(screen.getByRole('button', { name: /Remove your confidence entry/ }));
  answers.push({ status: 200, body: { ok: true } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this confidence entry' })); });
  expect(calls.map((call) => call.method)).toEqual(['GET', 'DELETE']);
  expect(document.body.textContent).not.toContain('No confidence entries recorded yet');
  answers.push(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000009', observed_on: '2026-10-01', what_showed_it: 'An older one' })]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older confidence entries' })); });
  expect(calls[2].url).toContain('before=c1.00000000-0000-4000-8000-000000000001');
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('What the coach saw: An older one');
});

it('after the coach removes the last entry shown, older pages still follow the cursor the server sent', async () => {
  await show(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000001' }), entry({ entry_id: '00000000-0000-4000-8000-000000000002', observed_on: '2026-11-20', own: true })], true));
  fireEvent.click(screen.getByRole('button', { name: /Remove your confidence entry/ }));
  answers.push({ status: 200, body: { ok: true } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this confidence entry' })); });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  answers.push(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000009', observed_on: '2026-10-01', what_showed_it: 'An older one' })]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older confidence entries' })); });
  // The route pages from the removed entry's own time and id, so the page is not lost.
  expect(calls[2].url).toContain('before=c1.00000000-0000-4000-8000-000000000002');
  expect(screen.getAllByRole('listitem')[1].textContent).toContain('What the coach saw: An older one');
});

it.each([
  ['lost', { status: 0, body: null }],
  ['a 500', { status: 500, body: {} }],
])('a remove whose answer is %s may have gone through: it says so and reads the list again', async (_label, answer) => {
  await show(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000001' }), entry({ entry_id: '00000000-0000-4000-8000-000000000002', observed_on: '2026-11-20', own: true })], true));
  fireEvent.click(screen.getByRole('button', { name: /Remove your confidence entry/ }));
  answers.push(answer as Answer, listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000001' }), entry({ entry_id: '00000000-0000-4000-8000-000000000003', observed_on: '2026-11-02' })], true));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this confidence entry' })); });
  expect(calls.map((call) => call.method)).toEqual(['GET', 'DELETE', 'GET']);
  expect(calls[2].url).not.toContain('before=');
  expect(screen.getByRole('alert').textContent).toContain('It is not known whether that was removed');
  expect(document.body.textContent).not.toContain('Nothing was changed');
  // The list the server sent again: the removed entry is gone, and paging follows that list.
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(document.body.textContent).not.toContain('(you)');
  answers.push(listAnswer([]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older confidence entries' })); });
  expect(calls[3].url).toContain('before=c1.00000000-0000-4000-8000-000000000003');
});

it('removing a middle entry keeps the cursor on the last entry the server sent', async () => {
  await show(listAnswer([
    entry({ entry_id: '00000000-0000-4000-8000-000000000001' }),
    entry({ entry_id: '00000000-0000-4000-8000-000000000002', observed_on: '2026-11-20', own: true }),
    entry({ entry_id: '00000000-0000-4000-8000-000000000003', observed_on: '2026-11-02' }),
  ], true));
  fireEvent.click(screen.getByRole('button', { name: /Remove your confidence entry/ }));
  answers.push({ status: 200, body: { ok: true } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this confidence entry' })); });
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  answers.push(listAnswer([]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older confidence entries' })); });
  expect(calls.map((call) => call.method)).toEqual(['GET', 'DELETE', 'GET']);
  expect(calls[2].url).toContain('before=c1.00000000-0000-4000-8000-000000000003');
});

it('removing the only entry with nothing older reads nothing more and shows no entries', async () => {
  await show(listAnswer([entry({ own: true })]));
  fireEvent.click(screen.getByRole('button', { name: /Remove your confidence entry/ }));
  answers.push({ status: 200, body: { ok: true } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this confidence entry' })); });
  expect(calls.map((call) => call.method)).toEqual(['GET', 'DELETE']);
  expect(document.body.textContent).toContain('No confidence entries recorded yet.');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('a failed first read offers Try again, which reads the list again for the same athlete', async () => {
  await show({ status: 500, body: {} });
  expect(screen.getByRole('alert').textContent).toContain('could not be loaded');
  answers.push(listAnswer([entry()]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
  expect(calls.map((call) => call.method)).toEqual(['GET', 'GET']);
  expect(calls[1].url).toContain('athleteId=ath-1');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('a failed Try again stays unavailable and offers Try again once more, never "no entries"', async () => {
  await show({ status: 500, body: {} });
  answers.push({ status: 500, body: {} });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
  expect(screen.getByRole('alert').textContent).toContain('could not be loaded');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  expect(document.body.textContent).not.toContain('No confidence entries recorded yet');
});

describe('the day a passbook left open past midnight saves', () => {
  afterEach(() => { jest.useRealTimers(); });

  async function openThenSave(pickDay: string | null) {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'setTimeout', 'clearTimeout'] });
    jest.setSystemTime(new Date('2026-12-10T17:00:00Z')); // noon in the gym's zone
    await show(listAnswer([]));
    jest.setSystemTime(new Date('2026-12-11T17:00:00Z')); // the next gym day, same open panel
    if (pickDay) fireEvent.change(screen.getByLabelText('Day you saw it'), { target: { value: pickDay } });
    pick('In training', 'Looked settled');
    answers.push({ status: 201, body: { ok: true, entry: entry({ entry_id: '00000000-0000-4000-8000-0000000000bb', own: true }) } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save confidence entry' })); });
    await act(async () => { release?.(); });
    return calls.find((call) => call.method === 'POST')?.body as { observedOn: string };
  }

  it('is today when the coach never picked a day', async () => {
    expect((await openThenSave(null)).observedOn).toBe('2026-12-11');
  });

  it('is the picked day when the coach picked one', async () => {
    expect((await openThenSave('2026-12-09')).observedOn).toBe('2026-12-09');
  });
});
