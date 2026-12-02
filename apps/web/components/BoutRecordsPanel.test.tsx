/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';

import BoutRecordsPanel, { BOUT_TYPE_WORDS, METHOD_WORDS, PRESENTATION_WORDS, RESULT_WORDS } from './BoutRecordsPanel';

/*
 * The staff panel for bout records (P8, BB2-9a and 9b). The route decides every rule
 * (boutRecords.pg.test.ts, boutRecordsStore.pg.test.ts); this asserts what the
 * SURFACE promises: not recorded is never none, a linked bout's result is the
 * entry's and is never sent, the third-knockout reading is shown with every
 * figure and its source and holds nothing, each form sends what it was given,
 * one write at a time, and a failed read is never "nothing recorded".
 */

const FIGURES = [
  { text: 'Figure one.', source: 'Source one' }, { text: 'Figure two.', source: 'Source two' },
  { text: 'Figure three.', source: 'Source three' }, { text: 'Figure four.', source: 'Source four' },
];

function bout(overrides: Record<string, unknown> = {}) {
  return {
    bout_id: '11111111-1111-4111-8111-111111111111', entry_id: null, competition_name: null, bout_date: '2026-10-02',
    sanctioning_body: 'USA Boxing', bout_type: 'competitive', scheduled_rounds: 3, round_length_sec: 120, rounds_completed: 3,
    method: 'wp_unanimous', result: 'won', lesson_note: '', headgear: 'yes', glove_oz: 10, post_bout_presentation: 'normal',
    coach_note: '', restriction_issued: null, restriction_id: null, voided_at: null, void_reason: null, third_knockout: null,
    ...overrides,
  };
}

function entry(overrides: Record<string, unknown> = {}) {
  return {
    entry_id: 'en-1', competition_id: 'c-1', competition_name: 'Golden Gloves', competition_date: '2026-09-20',
    competition_status: 'completed', location: '', sanctioning_body: 'USA Boxing', result: null, lesson_note: '', ...overrides,
  };
}

let calls: Array<{ url: string; method: string; body?: Record<string, unknown> }>;

function serve(
  bouts: unknown[] | 'fail' | 403 | 'throw' | 'null',
  entries: unknown[] | 'fail' = [],
  post: { status?: number; error?: string; hold?: boolean } = {},
) {
  calls = [];
  global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const reply = (status: number, body: unknown) => Promise.resolve({ ok: status < 300, status, json: async () => body } as Response);
    if (method === 'POST') {
      if (post.hold) return new Promise<Response>(() => {});
      const status = post.status ?? 201;
      return reply(status, status < 300 ? { ok: true } : { error: post.error });
    }
    if (String(url).includes('athlete-competition-history')) return entries === 'fail' ? reply(500, {}) : reply(200, { items: entries });
    if (bouts === 'throw') return Promise.reject(new TypeError('Failed to fetch'));
    if (bouts === 'fail') return reply(500, {});
    if (bouts === 'null') return reply(200, null);
    if (bouts === 403) return reply(403, { error: 'Forbidden' });
    return reply(200, { ok: true, bouts });
  }) as unknown as typeof fetch;
}

async function show(...args: Parameters<typeof serve>) {
  serve(...args);
  await act(async () => {
    render(<BoutRecordsPanel athleteId="ath-1" athleteName="Rosa" />);
  });
}

const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.body);
const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save bout' }));
  });
};
const openForm = () => fireEvent.click(screen.getByRole('button', { name: 'Record a bout' }));

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

test("every list is the server's, in its order", () => {
  const source = readFileSync(path.join(__dirname, '../src/server/pilot/boutRecords.ts'), 'utf8');
  const list = (name: string) => [...(source.match(new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const`))?.[1] ?? '')
    .matchAll(/'([a-z0-9_]+)'/gi)].map((m) => m[1]);
  expect(METHOD_WORDS.map(([key]) => key)).toEqual(list('BOUT_METHODS'));
  expect(RESULT_WORDS.map(([key]) => key)).toEqual(list('BOUT_RESULTS'));
  expect(PRESENTATION_WORDS.map(([key]) => key)).toEqual(list('POST_BOUT_PRESENTATIONS'));
  expect(BOUT_TYPE_WORDS.map(([key]) => key)).toEqual(list('BOUT_TYPES'));
  expect(list('BOUT_METHODS')).toHaveLength(11);
  expect(source).toContain('export const GLOVE_OZ = [10, 12, 16] as const;');
});

test("keeps the server's order", async () => {
  await show([bout({ bout_id: 'a', bout_date: '2026-09-01' }), bout({ bout_id: 'b', bout_date: '2026-10-02' }), bout({ bout_id: 'c', bout_date: '2026-08-15' })]);
  expect(screen.getAllByTestId('bout-record').map((row) => row.textContent?.slice(0, 12))).toEqual(['Sep 1, 2026 ', 'Oct 2, 2026 ', 'Aug 15, 2026']);
});

test('reads the bouts and the competition entries of the member', async () => {
  await show([]);
  expect(calls.map((c) => c.url)).toEqual([
    expect.stringContaining('/api/pilot/coach/bout-records?athlete_id=ath-1'),
    expect.stringContaining('/api/pilot/coach/athlete-competition-history?athlete_id=ath-1'),
  ]);
  expect(screen.getByText('No bout recorded for this athlete.')).toBeTruthy();
});

describe('words', () => {
  test('not recorded is never none or zero', async () => {
    await show([bout({ result: null, scheduled_rounds: null, round_length_sec: null, rounds_completed: 0, headgear: 'unknown',
      glove_oz: null, post_bout_presentation: null })]);
    const row = screen.getByTestId('bout-record');
    expect(within(row).getByText('Result not recorded')).toBeTruthy();
    expect(row.textContent).toContain('0 rounds completed (rounds scheduled not recorded), round length not recorded');
    expect(row.textContent).toContain('Headgear not recorded, glove weight not recorded. After the bout: not recorded.');
  });

  test("a linked bout's result is the entry's, and says so", async () => {
    await show([
      bout({ bout_id: 'a', entry_id: 'en-1', competition_name: 'Golden Gloves', result: 'lost', lesson_note: 'Keep the hands up.' }),
      bout({ bout_id: 'b', entry_id: 'en-2', competition_name: 'Silver Mittens', result: null }),
      bout({ bout_id: 'c' }),
    ]);
    const [lost, open, unlinked] = screen.getAllByTestId('bout-record');
    expect(lost.textContent).toContain('Golden Gloves');
    expect(lost.textContent).toContain('Lost (from the competition entry)');
    expect(lost.textContent).toContain('Lesson: Keep the hands up.');
    expect(within(open).getByText('Result not recorded on the competition entry yet')).toBeTruthy();
    expect(within(unlinked).getByText('Won')).toBeTruthy();
    expect(unlinked.textContent).toContain('Not linked to a competition');
  });

  test('the facts in words; a restriction answer and a linked restriction', async () => {
    const linked = '22222222-2222-4222-8222-222222222222';
    await show([bout({ method: 'ko', bout_type: 'developmental', restriction_issued: 'unknown' }),
      bout({ bout_id: 'b', method: 'rsc', restriction_issued: 'yes', restriction_id: linked }),
      bout({ bout_id: 'c', method: 'rsc_i', headgear: 'no', restriction_issued: 'no' }),
      bout({ bout_id: 'd', method: 'ko', restriction_issued: 'yes' }),
      bout({ bout_id: 'e', method: 'wp_split', restriction_id: linked })]);
    const [ko, rsc, rscI, koYes, points] = screen.getAllByTestId('bout-record');
    expect(ko.textContent).toContain('Developmental · Knockout (KO) · 3 of 3 rounds completed, 120-second rounds');
    expect(ko.textContent).toContain('Headgear, 10 oz gloves. After the bout: normal.');
    expect(within(ko).getByText('Restriction issued: not known.')).toBeTruthy();
    expect(within(rsc).getByText('Restriction issued: yes. A medical restriction is linked to this bout; Medical restrictions shows its current state.')).toBeTruthy();
    expect(rscI.textContent).toContain('No headgear, 10 oz gloves.');
    expect(within(rscI).getByText('Restriction issued: no.')).toBeTruthy();
    expect(within(koYes).getByText('Restriction issued: yes.')).toBeTruthy();
    expect(within(points).getByText('A medical restriction is linked to this bout; Medical restrictions shows its current state.')).toBeTruthy();
    expect(points.textContent).not.toContain('Restriction issued');
  });

  test('a voided bout reads entered in error, with no result and no reading', async () => {
    await show([bout({ voided_at: '2026-10-04T00:00:00Z', void_reason: 'Wrong member', method: 'ko', result: 'lost',
      third_knockout: { status: 'third', ko_losses: 3, ko_result_not_recorded: 0, from: '2025-10-03', to: '2026-10-02', figures: FIGURES, counted_from: 'Counted.' } })]);
    const row = screen.getByTestId('bout-record');
    expect(row.textContent).toContain('Marked entered in error: Wrong member. What was entered is kept below.');
    expect(row.textContent).not.toContain('Lost');
    expect(screen.queryByTestId('bout-third-knockout')).toBeNull();
  });
});

describe('the third-knockout reading', () => {
  test.each([
    ['third', 'lost', 3, 0, 'Three or more knockout losses in the 365 days ending on this bout', 'From Oct 3, 2025 to Oct 2, 2026: 3 KO losses.'],
    ['third', 'lost', 4, 0, 'Three or more knockout losses in the 365 days ending on this bout', 'From Oct 3, 2025 to Oct 2, 2026: 4 KO losses.'],
    ['not_known', 'no_contest', 2, 1, 'Knockout losses in the 365 days ending on this bout: not every result is known',
      'From Oct 3, 2025 to Oct 2, 2026: 2 KO losses, and 1 KO bout whose record does not say who was knocked out (result not recorded, draw, no decision or no contest).'],
    ['not_known', null, 1, 2, 'Knockout losses in the 365 days ending on this bout: not every result is known',
      'From Oct 3, 2025 to Oct 2, 2026: 1 KO loss, and 2 KO bouts whose record does not say who was knocked out'],
  ] as const)('%s (%s): every figure with its source, none picked, holding nothing', async (status, result, losses, unknown, title, counts) => {
    await show([bout({ method: 'ko', result,
      third_knockout: { status, ko_losses: losses, ko_result_not_recorded: unknown, from: '2025-10-03', to: '2026-10-02', figures: FIGURES,
        counted_from: 'Counted from bout records only.' } })]);
    const reading = screen.getByTestId('bout-third-knockout');
    expect(reading.textContent).toContain(title);
    expect(reading.textContent).toContain(counts);
    expect(reading.textContent).toContain("USA Boxing's documents give different periods, listed below; none is picked here.");
    for (const figure of FIGURES) expect(reading.textContent).toContain(`${figure.text} Source: ${figure.source}.`);
    expect(reading.textContent).toContain('Counted from bout records only.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(within(reading).queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Record a bout' })).toBeTruthy();
  });
});

describe('reading fails', () => {
  test.each([['a 500', 'fail'], ['a thrown fetch', 'throw'], ['a 200 with no body', 'null']] as const)('%s is "not loaded", never "none on file"', async (_what, bouts) => {
    await show(bouts);
    expect(screen.getByRole('alert').textContent).toBe('The bout records could not be loaded. This does not mean there are none.');
    expect(screen.queryByText('No bout recorded for this athlete.')).toBeNull();
  });

  test('Try again reads again', async () => {
    await show('fail');
    serve([bout()]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try loading the bout records again' }));
    });
    expect(calls.map((c) => c.url)).toEqual([
      expect.stringContaining('/api/pilot/coach/bout-records?athlete_id=ath-1'),
      expect.stringContaining('/api/pilot/coach/athlete-competition-history?athlete_id=ath-1'),
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByTestId('bout-record')).toHaveLength(1);
  });

  test('the newest read wins over a slower older one', async () => {
    let n = 0;
    let releaseFirst = () => {};
    global.fetch = jest.fn((url: RequestInfo | URL) => {
      if (!String(url).includes('bout-records')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [] }) } as Response);
      n += 1;
      const body = { ok: true, bouts: [bout({ sanctioning_body: n === 1 ? 'Old read' : 'New read' })] };
      const response = { ok: true, status: 200, json: async () => body } as Response;
      if (n === 1) return new Promise<Response>((resolve) => { releaseFirst = () => resolve(response); });
      return Promise.resolve(response);
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<StrictMode><BoutRecordsPanel athleteId="ath-1" athleteName="Rosa" /></StrictMode>);
    });
    expect(n).toBe(2);
    await act(async () => {
      releaseFirst();
    });
    expect(screen.getByTestId('bout-record').textContent).toContain('New read');
  });

  test('a 403 says who may see them, with nothing to try again, and nothing can be recorded', async () => {
    await show(403);
    expect(screen.getByRole('alert').textContent).toContain('You don’t have access to this athlete’s bout records.');
    expect(screen.queryByRole('button', { name: 'Try loading the bout records again' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Record a bout' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('a row it cannot draw whole is counted, never drawn', async () => {
    await show([bout({ bout_id: 'a', glove_oz: '10' }), bout({ bout_id: 'b', third_knockout: { status: 'third' } }), bout({ bout_id: 'c' })]);
    expect(screen.getAllByTestId('bout-record')).toHaveLength(1);
    expect(screen.getByTestId('bout-records-hidden').textContent).toContain('2 bout records could not be shown, so this list is not complete.');
  });

  test('every row unreadable is counted, never "No bout recorded"', async () => {
    await show([bout({ glove_oz: '10' })]);
    expect(screen.queryAllByTestId('bout-record')).toHaveLength(0);
    expect(screen.getByTestId('bout-records-hidden').textContent).toContain('1 bout record could not be shown, so this list is not complete.');
    expect(screen.queryByText('No bout recorded for this athlete.')).toBeNull();
  });

  test('the entries not read leave an unlinked bout possible, and say so', async () => {
    await show([], 'fail');
    openForm();
    expect(screen.getByText('The competition entries could not be loaded; a bout can still be recorded unlinked.')).toBeTruthy();
    expect(screen.getByLabelText('Bout date')).toBeTruthy();
  });
});

describe('recording', () => {
  test('an unlinked bout sends exactly what was given; not known is not sent', async () => {
    await show([]);
    openForm();
    choose('Bout date', '2026-10-01');
    choose('Sanctioning body', ' USA Boxing ');
    choose('Result', 'lost');
    choose('Lesson (needed on a loss)', 'Jab first.');
    choose('Bout type', 'competitive');
    choose('Method', 'rsc');
    choose('Rounds scheduled', '3');
    choose('Rounds completed', '2');
    choose('Round length (seconds)', '120');
    choose('Glove weight', '12');
    await save();
    expect(posts()).toEqual([{
      action: 'record', athlete_id: 'ath-1', bout_type: 'competitive', method: 'rsc', rounds_completed: 2, bout_date: '2026-10-01',
      sanctioning_body: 'USA Boxing', result: 'lost', lesson_note: 'Jab first.', scheduled_rounds: 3, round_length_sec: 120, glove_oz: 12,
    }]);
    expect(screen.getByRole('status').textContent).toBe('Bout saved.');
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: 'Save bout' })).toBeNull();
  });

  test('a linked bout sends the entry and no date, result or lesson; a cancelled or already-read entry is not offered', async () => {
    await show(
      [bout({ bout_id: 'a', entry_id: 'en-2' }), bout({ bout_id: 'b', entry_id: 'en-4', voided_at: '2026-10-04T00:00:00Z' })],
      [entry(), entry({ entry_id: 'en-2', competition_name: 'Already read' }), entry({ entry_id: 'en-3', competition_name: 'Called off', competition_status: 'cancelled' }),
        entry({ entry_id: 'en-4', competition_name: 'Voided bout' })],
    );
    openForm();
    const options = within(screen.getByLabelText('Competition entry')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Not linked to a competition entry', 'Sep 20, 2026 · Golden Gloves', 'Sep 20, 2026 · Voided bout']);
    choose('Competition entry', 'en-1');
    expect(screen.queryByLabelText('Bout date')).toBeNull();
    expect(screen.queryByLabelText('Result')).toBeNull();
    expect(screen.queryByLabelText(/Sanctioning body/)).toBeNull();
    expect(screen.getByText(/The result is the entry's: record it on the competition entry\./)).toBeTruthy();
    choose('Bout type', 'competitive');
    choose('Method', 'wp_split');
    choose('Rounds completed', '3');
    await save();
    expect(posts()).toEqual([{ action: 'record', athlete_id: 'ath-1', bout_type: 'competitive', method: 'wp_split', rounds_completed: 3, entry_id: 'en-1' }]);
  });

  test('a linked competition with no body on file asks for one', async () => {
    await show([], [entry({ sanctioning_body: '' })]);
    openForm();
    choose('Competition entry', 'en-1');
    choose('Sanctioning body (the competition has none on file)', 'USA Boxing');
    choose('Bout type', 'competitive');
    choose('Method', 'wp_split');
    choose('Rounds completed', '3');
    await save();
    expect(posts()[0]).toMatchObject({ entry_id: 'en-1', sanctioning_body: 'USA Boxing' });
  });

  test.each([
    ['ko', 'Was a restriction issued after this knockout?'],
    ['rsc', 'Did the ringside physician issue a Restriction Affidavit?'],
    ['rsc_i', 'Did the ringside physician issue a Restriction Affidavit?'],
  ])('on %s the restriction question is asked; not known is not sent, an answer is', async (method, label) => {
    await show([], [entry()]);
    openForm();
    choose('Competition entry', 'en-1');
    choose('Bout type', 'competitive');
    choose('Method', method);
    choose('Rounds completed', '1');
    expect((screen.getByLabelText(label) as HTMLSelectElement).value).toBe('');
    await save();
    expect(posts()[0]).not.toHaveProperty('restriction_issued');
    openForm();
    choose('Competition entry', 'en-1');
    choose('Bout type', 'competitive');
    choose('Method', method);
    choose('Rounds completed', '1');
    choose(label, 'yes');
    await save();
    expect(posts()[1]).toMatchObject({ restriction_issued: 'yes' });
  });

  test('the restriction question is not asked on a points bout', async () => {
    await show([]);
    openForm();
    choose('Method', 'wp_unanimous');
    expect(screen.queryByLabelText(/restriction/i)).toBeNull();
  });

  test.each([
    ['nothing chosen', {}, 'Choose the bout type and the method, and enter the rounds completed; Save needs all three.'],
    ['an unlinked bout without its result', { 'Bout type': 'competitive', Method: 'ko', 'Rounds completed': '1', 'Bout date': '2026-10-01', 'Sanctioning body': 'USA Boxing' },
      'A bout not linked to a competition entry needs its date, sanctioning body and result.'],
    ['a loss without its lesson', { 'Bout type': 'competitive', Method: 'ko', 'Rounds completed': '1', 'Bout date': '2026-10-01', 'Sanctioning body': 'USA Boxing', Result: 'lost' },
      'A loss needs its lesson.'],
    ['a round count that is not whole', { 'Bout type': 'competitive', Method: 'ko', 'Rounds completed': '2.5' }, 'Rounds and round length are whole numbers.'],
  ] as const)('%s is refused here, with nothing sent', async (_what, fields, words) => {
    await show([]);
    openForm();
    for (const [label, value] of Object.entries(fields)) choose(label, value);
    await save();
    expect(posts()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain(words);
    expect(screen.getByRole('button', { name: 'Save bout' })).toBeTruthy();
  });

  const fillLinked = () => {
    openForm();
    choose('Competition entry', 'en-1');
    choose('Bout type', 'competitive');
    choose('Method', 'wp_split');
    choose('Rounds completed', '3');
  };

  test("a refusal is \"Not saved\" in the server's words, and the form stays open", async () => {
    await show([], [entry()], { status: 409, error: 'This competition entry already has a recorded bout. Record another bout of the same competition unlinked.' });
    fillLinked();
    await save();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Not saved');
    expect(alert.textContent).toContain('This competition entry already has a recorded bout.');
    expect(screen.getByRole('button', { name: 'Save bout' })).toBeTruthy();
  });

  test('a 5xx or no answer is "not known if saved", never "not saved"; the form closes and the list is read again', async () => {
    await show([], [entry()], { status: 504 });
    fillLinked();
    await save();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Not known if saved');
    expect(alert.textContent).toContain('Check what the screen shows before trying again.');
    expect(alert.textContent).not.toContain('Not saved');
    expect(screen.queryByRole('button', { name: 'Save bout' })).toBeNull();
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(4);
  });

  test('one write at a time: a second tap while one is out sends nothing', async () => {
    await show([], [entry()], { hold: true });
    fillLinked();
    await save();
    await save();
    expect(posts()).toHaveLength(1);
    expect((screen.getByRole('button', { name: 'Save bout' }) as HTMLButtonElement).closest('fieldset')?.disabled).toBe(true);
  });
});
