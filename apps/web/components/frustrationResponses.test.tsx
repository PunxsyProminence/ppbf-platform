/**
 * @jest-environment jsdom
 */

/*
 * The coach passbook's frustration-response panel (FRUST-1c; CAP-J-004, CAP-G-010). The lane's
 * named pass/fail test for 1c. What is pinned:
 * - one GET for exactly this athlete; entries newest day first, in words, author by name;
 * - nothing scored, counted or labelled, and no account id drawn;
 * - Save waits for what set it off and a word; a double tap while a save is in flight writes ONE
 *   entry (OVERWATCH addition 3); the saved entry is listed and the form clears;
 * - the chosen word is marked with a glyph and aria-pressed, never colour alone;
 * - Remove only on the author's own, after a second "Yes"; one DELETE for that entry;
 * - a refused or failed read is never "no entries"; another athlete's answer is not drawn;
 * - a 400 shows the route's words, and nothing is listed;
 * - "Show older entries" asks for the page after the last entry the SERVER sent, never after an
 *   entry this panel added, and an entry it already shows is not listed twice;
 * - a save whose answer is lost never says "nothing was saved": it reads the list again and keeps
 *   the draft; the fields are held while a save is in flight.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import FrustrationResponses from './FrustrationResponses';

const WORDS = [
  { word: 'kept_working', shown: 'Kept working' },
  { word: 'went_quiet', shown: 'Went quiet' },
  { word: 'showed_it', shown: 'Showed it out loud' },
  { word: 'rushed_or_forced', shown: 'Rushed or forced it' },
  { word: 'stepped_away', shown: 'Stepped away' },
  { word: 'something_else', shown: 'Something else' },
];

function entry(overrides: Record<string, unknown> = {}) {
  return {
    entry_id: '00000000-0000-4000-8000-000000000001',
    athlete_id: 'ath-1',
    observed_on: '2026-12-01',
    set_off_by: 'Lost the round on points',
    response_word: 'went_quiet',
    response_note: 'Stopped talking, kept the gloves up',
    back_to_work: 'A minute and some water',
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
  return { status: 200, body: { ok: true, words: WORDS, text_max: 500, entries, more } };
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
  await act(async () => { render(<FrustrationResponses athleteId="ath-1" />); });
}

it('reads this athlete once and lists entries in words, with no account id, score or count', async () => {
  await show(listAnswer([entry(), entry({ entry_id: '00000000-0000-4000-8000-000000000002', observed_on: '2026-11-20', response_word: 'kept_working', response_note: null, back_to_work: null })]));
  expect(calls).toEqual([{ url: expect.stringContaining('/api/pilot/coach/frustration-responses?athleteId=ath-1'), method: 'GET', body: undefined }]);
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(2);
  expect(items[0].textContent).toContain('Went quiet');
  expect(items[0].textContent).toContain('Coach Rivera');
  expect(items[0].textContent).toContain('Set off by: Lost the round on points');
  expect(items[1].textContent).toContain('Kept working');
  expect(items[1].textContent).not.toContain('How:');
  const text = document.body.textContent ?? '';
  expect(text).not.toMatch(/score|total|trend|\b\d+ (entries|times)\b/i);
  expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
});

it('a double tap on Save while it is in flight writes one entry; it is listed and the form clears', async () => {
  await show(listAnswer([]));
  const save = screen.getByRole('button', { name: 'Save entry' });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('What set it off'), { target: { value: 'Missed the slip three times' } });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  const word = screen.getByRole('button', { name: 'Stepped away' });
  fireEvent.click(word);
  expect(word.getAttribute('aria-pressed')).toBe('true');
  expect(word.textContent).toContain('✓');
  expect((save as HTMLButtonElement).disabled).toBe(false);

  answers.push({ status: 201, body: { ok: true, entry: entry({ entry_id: '00000000-0000-4000-8000-0000000000aa', response_word: 'stepped_away', own: true, set_off_by: 'Missed the slip three times' }) } });
  // Both taps land inside one act(), before React re-renders the button as disabled: it is the
  // in-flight ref that refuses the second. Keep both taps here; checking `disabled` alone is weaker.
  await act(async () => {
    fireEvent.click(save);
    fireEvent.click(save);
  });
  expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('What set it off') as HTMLTextAreaElement).disabled).toBe(true);
  await act(async () => { release?.(); });

  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  expect(calls[1].body).toMatchObject({ athleteId: 'ath-1', setOffBy: 'Missed the slip three times', responseWord: 'stepped_away' });
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Stepped away');
  expect((screen.getByLabelText('What set it off') as HTMLTextAreaElement).value).toBe('');
});

it('removes only the author\'s own entry, after a second yes, with one DELETE for that entry', async () => {
  await show(listAnswer([entry({ own: true }), entry({ entry_id: '00000000-0000-4000-8000-000000000002', own: false })]));
  const removeButtons = screen.getAllByRole('button', { name: /Remove your entry/ });
  expect(removeButtons).toHaveLength(1);
  fireEvent.click(removeButtons[0]);
  answers.push({ status: 200, body: { ok: true } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this entry' })); });
  expect(calls.filter((call) => call.method === 'DELETE')).toEqual([
    { url: expect.stringContaining('entryId=00000000-0000-4000-8000-000000000001'), method: 'DELETE', body: undefined },
  ]);
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it.each([
  ['forbidden', { status: 403, body: { error: 'Forbidden' } }, 'could not be shown'],
  ['refused', { status: 404, body: { error: 'Not found' } }, 'could not be shown'],
  ['failed', { status: 500, body: {} }, 'could not be loaded'],
  ['about another athlete', listAnswer([entry({ athlete_id: 'ath-2' })]), 'could not be loaded'],
])('a %s read says so and is never "no entries"', async (_label, answer, words) => {
  await show(answer as Answer);
  expect(screen.getByRole('alert').textContent).toContain(words);
  expect(document.body.textContent).not.toContain('No frustration responses recorded yet');
  expect(document.body.textContent).not.toContain('Lost the round');
});

it('a refused save shows the route\'s words and lists nothing', async () => {
  await show(listAnswer([]));
  fireEvent.change(screen.getByLabelText('What set it off'), { target: { value: 'x' } });
  fireEvent.click(screen.getByRole('button', { name: 'Went quiet' }));
  release = () => {};
  answers.push({ status: 400, body: { error: 'The day cannot be later than tomorrow.' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save entry' })); });
  expect(screen.getByRole('alert').textContent).toContain('The day cannot be later than tomorrow.');
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
});

it('"Show older entries" asks for the page after the last entry shown', async () => {
  await show(listAnswer([entry()], true));
  answers.push(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000009', observed_on: '2026-10-01' })]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older entries' })); });
  expect(calls[1].url).toContain('before=00000000-0000-4000-8000-000000000001');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Show older entries' })).toBeNull();
});

it.each([
  ['a 500', { status: 500, body: {} }],
  ['an unreadable 201', { status: 201, body: { ok: true } }],
])('a save answered with %s may have been written: it says so, reads the list again and keeps the draft', async (_label, answer) => {
  await show(listAnswer([]));
  fireEvent.change(screen.getByLabelText('What set it off'), { target: { value: 'Missed the slip' } });
  fireEvent.click(screen.getByRole('button', { name: 'Went quiet' }));
  release = () => {};
  answers.push(answer as Answer, listAnswer([entry({ own: true, set_off_by: 'Missed the slip' })]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save entry' })); });
  expect(calls.map((call) => call.method)).toEqual(['GET', 'POST', 'GET']);
  expect(screen.getByRole('alert').textContent).toContain('It is not known whether that was saved');
  expect(document.body.textContent).not.toContain('Nothing was changed');
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Set off by: Missed the slip');
  expect((screen.getByLabelText('What set it off') as HTMLTextAreaElement).value).toBe('Missed the slip');
});

it('a back-dated save while older pages are unread waits for its page; paging follows the server', async () => {
  await show(listAnswer([entry()], true));
  fireEvent.change(screen.getByLabelText('What set it off'), { target: { value: 'Old one' } });
  fireEvent.click(screen.getByRole('button', { name: 'Went quiet' }));
  release = () => {};
  const backDated = entry({ entry_id: '00000000-0000-4000-8000-0000000000bb', observed_on: '2026-04-01', set_off_by: 'Old one', own: true });
  answers.push({ status: 201, body: { ok: true, entry: backDated } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save entry' })); });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  answers.push(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000009', observed_on: '2026-05-15' }), backDated]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older entries' })); });
  expect(calls[2].url).toContain('before=00000000-0000-4000-8000-000000000001');
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(3);
  expect(items[1].textContent).toContain('Set off by: Lost the round');
  expect(items[2].textContent).toContain('Set off by: Old one');
});

it('an entry already shown is not listed twice when an older page repeats it', async () => {
  await show(listAnswer([entry()], true));
  answers.push(listAnswer([entry()]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older entries' })); });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it('after the coach removes every entry shown, older entries can still be reached from the server cursor', async () => {
  await show(listAnswer([entry({ own: true })], true));
  fireEvent.click(screen.getByRole('button', { name: /Remove your entry/ }));
  answers.push({ status: 200, body: { ok: true } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this entry' })); });
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  answers.push(listAnswer([entry({ entry_id: '00000000-0000-4000-8000-000000000009', observed_on: '2026-10-01', set_off_by: 'An older one' })]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older entries' })); });
  expect(calls[2].url).toContain('before=00000000-0000-4000-8000-000000000001');
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Set off by: An older one');
});

it.each([
  ['lost', { status: 0, body: null }],
  ['a 500', { status: 500, body: {} }],
])('a remove whose answer is %s may have gone through: it says so and reads the list again', async (_label, answer) => {
  await show(listAnswer([entry({ own: true })]));
  fireEvent.click(screen.getByRole('button', { name: /Remove your entry/ }));
  answers.push(answer as Answer, listAnswer([]));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this entry' })); });
  expect(calls.map((call) => call.method)).toEqual(['GET', 'DELETE', 'GET']);
  expect(calls[2].url).not.toContain('before=');
  expect(screen.getByRole('alert').textContent).toContain('It is not known whether that was removed');
  expect(document.body.textContent).not.toContain('Nothing was changed');
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
});

it('a remove answered 400 shows the route\'s words, never a "not known" line', async () => {
  await show(listAnswer([entry({ own: true })]));
  fireEvent.click(screen.getByRole('button', { name: /Remove your entry/ }));
  answers.push({ status: 403, body: { error: 'x' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this entry' })); });
  expect(screen.getByRole('alert').textContent).toContain('Nothing was changed');
  expect(calls.map((call) => call.method)).toEqual(['GET', 'DELETE']);
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it('with every loaded entry removed and older ones unread, it never says "No frustration responses recorded yet"', async () => {
  await show(listAnswer([entry({ own: true })], true));
  fireEvent.click(screen.getByRole('button', { name: /Remove your entry/ }));
  answers.push({ status: 200, body: { ok: true } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this entry' })); });
  expect(document.body.textContent).not.toContain('No frustration responses recorded yet');
  expect(screen.getByRole('button', { name: 'Show older entries' })).toBeTruthy();
});

it('with nothing loaded and nothing older, it says "No frustration responses recorded yet"', async () => {
  await show(listAnswer([]));
  expect(document.body.textContent).toContain('No frustration responses recorded yet');
});

it('a lost remove answer whose re-read also fails keeps the entry shown and still says it is not known', async () => {
  await show(listAnswer([entry({ own: true })]));
  fireEvent.click(screen.getByRole('button', { name: /Remove your entry/ }));
  answers.push({ status: 0, body: null }, { status: 500, body: {} });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this entry' })); });
  expect(screen.getByRole('alert').textContent).toContain('It is not known whether that was removed');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});
