/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';

import BoutRecordsPanel, { BOUT_TYPE_WORDS, METHOD_WORDS, PRESENTATION_WORDS, RESULT_WORDS, SOURCE_WORDS } from './BoutRecordsPanel';
import { ATHLETE_SAFETY_PAGE, takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

/*
 * The staff panel for bout records (P8, BB2-9a, 9b and 9c). The route decides every rule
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
/** What the bouts' read answers once a POST has gone out; unset: the same as before. */
let boutsAfterPost: unknown[] | 'fail' | undefined;

function serve(
  bouts: unknown[] | 'fail' | 403 | 'throw' | 'null',
  entries: unknown[] | 'fail' = [],
  post: { status?: number; error?: string; hold?: boolean; throws?: boolean } = {},
  restrictions: unknown[] | 'fail' | 'hold' = [],
) {
  calls = [];
  global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const reply = (status: number, body: unknown) => Promise.resolve({ ok: status < 300, status, json: async () => body } as Response);
    if (method === 'POST') {
      if (post.hold) return new Promise<Response>(() => {});
      if (post.throws) return Promise.reject(new TypeError('Failed to fetch'));
      const status = post.status ?? 201;
      return reply(status, status < 300 ? { ok: true } : { error: post.error });
    }
    if (String(url).includes('athlete-competition-history')) return entries === 'fail' ? reply(500, {}) : reply(200, { items: entries });
    if (String(url).includes('medical-restrictions')) {
      if (restrictions === 'hold') return new Promise<Response>(() => {});
      return restrictions === 'fail' ? reply(500, {}) : reply(200, { ok: true, today: '2026-12-02', restrictions });
    }
    if (boutsAfterPost !== undefined && calls.some((c) => c.method === 'POST')) {
      return boutsAfterPost === 'fail' ? reply(500, {}) : reply(200, { ok: true, bouts: boutsAfterPost });
    }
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
    fireEvent.click(screen.getByRole('button', { name: /^(Save bout|Saving…)$/ }));
  });
};
const openForm = () => fireEvent.click(screen.getByRole('button', { name: 'Record a bout' }));

afterEach(() => {
  cleanup();
  boutsAfterPost = undefined;
  clearRoleSession();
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

  test('the entries not read leave a bout not linked possible, and say so', async () => {
    await show([], 'fail');
    openForm();
    expect(screen.getByText('The competition entries could not be loaded; a bout can still be recorded not linked.')).toBeTruthy();
    expect(screen.getByLabelText('Competition entry').getAttribute('aria-describedby')).toBe('bout-entry-hint');
    expect(screen.getByLabelText('Bout date')).toBeTruthy();
  });

  test('nothing can be recorded before the first read settles, and the entries are not called unloaded', async () => {
    global.fetch = jest.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    await act(async () => {
      render(<BoutRecordsPanel athleteId="ath-1" athleteName="Rosa" />);
    });
    expect((screen.getByRole('button', { name: 'Record a bout' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });
});

const BASE = { 'Bout date': '2026-10-01', 'Sanctioning body': 'USA Boxing', Result: 'won', 'Bout type': 'competitive', Method: 'wp_split', 'Rounds completed': '3' };
const fill = (fields: Record<string, string>) => {
  for (const [label, value] of Object.entries(fields)) choose(label, value);
};

describe('recording', () => {
  test('a bout not linked sends exactly what was given; not known is not sent', async () => {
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
    choose('Headgear', 'no');
    choose('Glove weight', '12');
    choose('After the bout', 'slowed');
    choose('Coach note', ' Hands low late. ');
    await save();
    expect(posts()).toEqual([{
      action: 'record', athlete_id: 'ath-1', bout_type: 'competitive', method: 'rsc', rounds_completed: 2, bout_date: '2026-10-01',
      sanctioning_body: 'USA Boxing', result: 'lost', lesson_note: 'Jab first.', scheduled_rounds: 3, round_length_sec: 120, headgear: 'no',
      glove_oz: 12, post_bout_presentation: 'slowed', coach_note: 'Hands low late.',
    }]);
    expect(screen.getByRole('status').textContent).toBe('Bout saved.');
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: 'Save bout' })).toBeNull();
  });

  test('a win with no lesson sends no lesson', async () => {
    await show([]);
    openForm();
    fill(BASE);
    await save();
    expect(posts()).toEqual([{ action: 'record', athlete_id: 'ath-1', bout_type: 'competitive', method: 'wp_split', rounds_completed: 3,
      bout_date: '2026-10-01', sanctioning_body: 'USA Boxing', result: 'won' }]);
  });

  test.each([
    [{ 'Rounds scheduled': '15', 'Rounds completed': '0', 'Round length (seconds)': '30' }, { scheduled_rounds: 15, rounds_completed: 0, round_length_sec: 30 }],
    [{ 'Rounds scheduled': '1', 'Rounds completed': '1', 'Round length (seconds)': '300' }, { scheduled_rounds: 1, rounds_completed: 1, round_length_sec: 300 }],
  ])('the edges the server takes are sent (%o)', async (fields, sent) => {
    await show([]);
    openForm();
    fill({ ...BASE, ...fields });
    await save();
    expect(posts()[0]).toMatchObject(sent);
  });

  test('a linked bout sends the entry and no date, result or lesson; only entries that can take a bout are offered', async () => {
    await show(
      [bout({ bout_id: 'a', entry_id: 'en-2' }), bout({ bout_id: 'b', entry_id: 'en-4', voided_at: '2026-10-04T00:00:00Z' })],
      [entry(), entry({ entry_id: 'en-2', competition_name: 'Already read' }), entry({ entry_id: 'en-3', competition_name: 'Called off', competition_status: 'cancelled' }),
        entry({ entry_id: 'en-4', competition_name: 'Voided bout' }),
        entry({ entry_id: 'en-5', competition_name: 'Next year', competition_date: '2099-01-10', competition_status: 'planned' })],
    );
    openForm();
    const options = within(screen.getByLabelText('Competition entry')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Choose the competition entry, or Not linked', 'Not linked to a competition entry',
      'Sep 20, 2026 · Golden Gloves', 'Sep 20, 2026 · Voided bout']);
    choose('Competition entry', 'en-1');
    expect(screen.queryByLabelText('Bout date')).toBeNull();
    expect(screen.queryByLabelText('Result')).toBeNull();
    expect(screen.queryByLabelText(/Sanctioning body/)).toBeNull();
    expect(screen.getByText("Dated Sep 20, 2026, under USA Boxing: the competition's day and body.")).toBeTruthy();
    expect(screen.getByText('No result on the competition entry yet; a gym admin records it there.')).toBeTruthy();
    choose('Bout type', 'competitive');
    choose('Method', 'wp_split');
    choose('Rounds completed', '3');
    await save();
    expect(posts()).toEqual([{ action: 'record', athlete_id: 'ath-1', bout_type: 'competitive', method: 'wp_split', rounds_completed: 3, entry_id: 'en-1' }]);
  });

  test('with entries offered, the entry is chosen, never assumed not linked', async () => {
    await show([], [entry()]);
    openForm();
    expect((screen.getByLabelText('Competition entry') as HTMLSelectElement).value).toBe('');
    expect(screen.queryByLabelText('Bout date')).toBeNull();
    fill({ 'Bout type': 'competitive', Method: 'wp_split', 'Rounds completed': '3' });
    await save();
    expect(posts()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('Choose the competition entry, or Not linked to a competition entry.');
    choose('Competition entry', 'none');
    fill(BASE);
    await save();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).not.toHaveProperty('entry_id');
  });

  test('a linked competition with no body on file asks for one, and shows the entry result', async () => {
    await show([], [entry({ sanctioning_body: '', result: 'won' })]);
    openForm();
    choose('Competition entry', 'en-1');
    expect(screen.getByText("Dated Sep 20, 2026: the competition's day.")).toBeTruthy();
    expect(screen.getByText('Result: Won (from the competition entry).')).toBeTruthy();
    fill({ 'Bout type': 'competitive', Method: 'wp_split', 'Rounds completed': '3' });
    await save();
    expect(posts()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('The competition has no sanctioning body on file. Enter it.');
    choose('Sanctioning body (the competition has none on file)', 'USA Boxing');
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

  test('a new method asks afresh: an answer is never carried to another question or sent on a points bout', async () => {
    await show([]);
    openForm();
    fill(BASE);
    choose('Method', 'ko');
    choose('Was a restriction issued after this knockout?', 'yes');
    choose('Method', 'rsc');
    expect((screen.getByLabelText('Did the ringside physician issue a Restriction Affidavit?') as HTMLSelectElement).value).toBe('');
    choose('Did the ringside physician issue a Restriction Affidavit?', 'no');
    choose('Method', 'wp_split');
    await save();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).not.toHaveProperty('restriction_issued');
  });

  test.each([
    ['nothing chosen', {}, 'Choose the bout type and the method, and enter the rounds completed; Save needs all three.'],
    ['a bout not linked without its result', { ...BASE, Result: '' }, 'A bout not linked to a competition entry needs its date, sanctioning body and result.'],
    ['a loss without its lesson', { ...BASE, Result: 'lost' }, 'A loss needs its lesson.'],
    ['a part round', { ...BASE, 'Rounds completed': '2.5' }, 'Rounds completed is a whole number from 0 to 15.'],
    ['rounds completed over 15', { ...BASE, 'Rounds completed': '16' }, 'Rounds completed is a whole number from 0 to 15.'],
    ['no rounds scheduled', { ...BASE, 'Rounds scheduled': '0' }, 'Rounds scheduled is a whole number from 1 to 15.'],
    ['a round length in minutes', { ...BASE, 'Round length (seconds)': '2' }, 'Round length is in seconds: a whole number from 30 to 300.'],
    ['more rounds completed than scheduled', { ...BASE, 'Rounds scheduled': '3', 'Rounds completed': '4' }, 'Rounds completed cannot be more than the rounds scheduled.'],
    ['a Dev Bout that is competitive', { ...BASE, Method: 'dev_bout', Result: 'no_decision' },
      'A Dev Bout is developmental, not linked to a competition entry, with the result No decision.'],
    ['a Dev Bout with a result', { ...BASE, 'Bout type': 'developmental', Method: 'dev_bout' },
      'A Dev Bout is developmental, not linked to a competition entry, with the result No decision.'],
    ['no decision on a competitive bout', { ...BASE, Result: 'no_decision' }, 'No decision is the result of a developmental bout only.'],
    ['a date after today', { ...BASE, 'Bout date': '2099-01-01' }, 'The bout date cannot be after today.'],
  ] as const)('%s is refused here, in words, with nothing sent', async (_what, fields, words) => {
    await show([]);
    openForm();
    fill(fields);
    await save();
    expect(posts()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain(words);
    expect(screen.getByRole('button', { name: 'Save bout' })).toBeTruthy();
  });

  test('a developmental Dev Bout with no decision is sent', async () => {
    await show([]);
    openForm();
    fill({ ...BASE, 'Bout type': 'developmental', Method: 'dev_bout', Result: 'no_decision' });
    await save();
    expect(posts()[0]).toMatchObject({ bout_type: 'developmental', method: 'dev_bout', result: 'no_decision' });
  });

  const fillLinked = () => {
    openForm();
    choose('Competition entry', 'en-1');
    choose('Bout type', 'competitive');
    choose('Method', 'wp_split');
    choose('Rounds completed', '3');
  };

  test("a refusal is \"Not saved\" in the server's words; the form stays open and the list is read again", async () => {
    await show([], [entry()], { status: 409, error: 'This competition entry already has a recorded bout. Record another bout of the same competition unlinked.' });
    fillLinked();
    await save();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Not saved');
    expect(alert.textContent).toContain('This competition entry already has a recorded bout.');
    expect(screen.getByRole('button', { name: 'Save bout' })).toBeTruthy();
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(4);
  });

  test('an entry the read after a refusal no longer offers is not shown chosen, and is not sent', async () => {
    await show([], [entry()]);
    fillLinked();
    serve([bout({ entry_id: 'en-1' })], [entry()], { status: 409, error: 'This competition entry already has a recorded bout.' });
    await save();
    expect(posts()).toHaveLength(1);
    const select = screen.getByLabelText('Competition entry') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(screen.getByText('The competition entry chosen is no longer on the list. Choose again.')).toBeTruthy();
    expect(screen.queryByText(/Dated Sep 20, 2026/)).toBeNull();
    await save();
    expect(posts()).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('That competition entry is no longer on the list. Choose again, or record the bout not linked.');
    expect(screen.queryByText('The competition entry chosen is no longer on the list. Choose again.')).toBeNull();
  });

  test.each([['a 504', { status: 504 }], ['no answer', { throws: true }]] as const)(
    '%s is "not known if saved", never "not saved"; the form closes and the list is read again',
    async (_what, post) => {
      await show([], [entry()], post);
      fillLinked();
      await save();
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('Not known if saved');
      expect(alert.textContent).toContain('The answer did not come back, so this bout may or may not have saved.');
      expect(alert.textContent).not.toContain('Not saved');
      expect(screen.queryByRole('button', { name: 'Save bout' })).toBeNull();
      expect(calls.filter((c) => c.method === 'GET')).toHaveLength(4);
    },
  );

  test('Cancel and a fresh form leave no old outcome showing', async () => {
    await show([], [entry()], { status: 409, error: 'This competition entry already has a recorded bout.' });
    fillLinked();
    await save();
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alert')).toBeNull();
    openForm();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a fresh form after "not known if saved" starts with no old outcome', async () => {
    await show([], [entry()], { status: 504 });
    fillLinked();
    await save();
    expect(screen.getByRole('alert').textContent).toContain('Not known if saved');
    openForm();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('one write at a time: a second tap while one is out sends nothing', async () => {
    await show([], [entry()], { hold: true });
    fillLinked();
    await save();
    await save();
    expect(posts()).toHaveLength(1);
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).closest('fieldset')?.disabled).toBe(true);
  });
});

describe('a live bout: answer, link, void and the KO restriction (9c)', () => {
  const KO = '33333333-3333-4333-8333-333333333333';
  const R1 = '44444444-4444-4444-8444-444444444444';
  const R2 = '55555555-5555-4555-8555-555555555555';
  function restriction(overrides: Record<string, unknown> = {}) {
    return {
      restriction_id: R1, athlete_id: 'ath-1', source: 'ringside_affidavit', loss_of_consciousness: 'unknown',
      start_date: '2026-10-02', minimum_end_date: '2026-11-01', release_signed_on: null, note: '', voided_at: null, state: 'active',
      ...overrides,
    };
  }
  const row = () => screen.getByTestId('bout-record');
  const click = async (name: string) => {
    await act(async () => {
      fireEvent.click(within(row()).getByRole('button', { name }));
    });
  };
  const restrictionReads = () => calls.filter((c) => c.url.includes('/api/pilot/coach/medical-restrictions')).length;

  test("the restriction sources are the server's, in its order", () => {
    const source = readFileSync(path.join(__dirname, '../src/server/pilot/medicalRestrictions.ts'), 'utf8');
    const listed = [...(source.match(/export const MEDICAL_RESTRICTION_SOURCES = \[([\s\S]*?)\] as const/)?.[1] ?? '')
      .matchAll(/'([a-z0-9_]+)'/gi)].map((m) => m[1]);
    expect(SOURCE_WORDS.map(([key]) => key)).toEqual(listed);
    expect(listed).toHaveLength(4);
  });

  // Lane BB2-FU, PR FU-4: the words of the Medical restrictions panel, one
  // shared list, so a linked restriction never reads as a stored key.
  test('a restriction from any source reads in the medical restrictions panel\'s words, never its key', async () => {
    await show([bout({ bout_id: KO, method: 'ko', result: 'lost', lesson_note: 'x', restriction_issued: 'yes', bout_date: '2026-10-02' })], [], {}, [
      restriction({ restriction_id: R1, start_date: '2026-10-02', source: 'usab_unsanctioned_event' }),
      restriction({ restriction_id: R2, start_date: '2026-10-03', source: 'other' }),
    ]);
    await click('Link a medical restriction');
    const select = within(row()).getByLabelText('Medical restriction starting on or after this bout') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Choose the restriction',
      'From Oct 2, 2026 · USA Boxing (unsanctioned event, 30-day medical suspension) · minimum end date Nov 1, 2026',
      'From Oct 3, 2026 · Other · minimum end date Nov 1, 2026',
    ]);
    expect(row().textContent).not.toContain('usab_unsanctioned_event');
  });

  test.each([
    ['ko', 'Was a restriction issued after this knockout?'],
    ['rsc', 'Did the ringside physician issue a Restriction Affidavit?'],
    ['rsc_i', 'Did the ringside physician issue a Restriction Affidavit?'],
  ])('a %s bout not yet answered asks its question, and sends the answer once chosen', async (method, words) => {
    await show([bout({ bout_id: KO, method, result: 'lost', lesson_note: 'Chin down.', restriction_issued: 'unknown' })]);
    expect(within(row()).getByLabelText(words)).toBeTruthy();
    fireEvent.change(within(row()).getByLabelText(words), { target: { value: 'no' } });
    await click('Save answer: No');
    expect(posts()).toEqual([{ action: 'answer_restriction', bout_id: KO, restriction_issued: 'no' }]);
    expect(within(row()).getByRole('status').textContent).toBe('Answer saved.');
  });

  test('no answer chosen sends nothing and says so in the row', async () => {
    await show([bout({ bout_id: KO, method: 'ko', result: 'won', restriction_issued: 'unknown' })]);
    await click('Save answer');
    expect(posts()).toEqual([]);
    expect(within(row()).getByRole('alert').textContent).toContain('Choose yes or no first.');
  });

  test.each([['yes'], ['no'], [null]])('answered %s, the question is not asked again', async (answered) => {
    await show([bout({ bout_id: KO, method: answered === null ? 'wp_unanimous' : 'ko', restriction_issued: answered })]);
    expect(within(row()).queryByRole('button', { name: /^Save answer/ })).toBeNull();
  });

  test('a voided bout takes nothing: no question, link, void or KO restriction', async () => {
    createPersistentRoleSession('admin');
    await show([bout({ bout_id: KO, method: 'ko', restriction_issued: 'unknown', voided_at: '2026-10-05T12:00:00Z', void_reason: 'Wrong member' })]);
    expect(within(row()).queryAllByRole('button')).toHaveLength(0);
    expect(within(row()).queryByRole('link')).toBeNull();
  });

  test('links a live restriction of the member starting on or after the bout; none before it or entered in error', async () => {
    await show([bout({ bout_id: KO, method: 'ko', result: 'lost', lesson_note: 'x', restriction_issued: 'yes', bout_date: '2026-10-02' })], [], {}, [
      restriction({ restriction_id: R2, start_date: '2026-10-20', source: 'training_knockout_or_concussion' }),
      restriction({ restriction_id: R1, start_date: '2026-10-02' }),
      restriction({ restriction_id: '66666666-6666-4666-8666-666666666666', start_date: '2026-10-01' }),
      restriction({ restriction_id: '77777777-7777-4777-8777-777777777777', start_date: '2026-10-10', voided_at: '2026-10-11T00:00:00Z' }),
    ]);
    expect(restrictionReads()).toBe(0);
    await click('Link a medical restriction');
    expect(calls[calls.length - 1].url).toContain('/api/pilot/coach/medical-restrictions?athlete_id=ath-1');
    const select = within(row()).getByLabelText('Medical restriction starting on or after this bout') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Choose the restriction',
      'From Oct 2, 2026 · Ringside physician (Restriction Affidavit) · minimum end date Nov 1, 2026',
      'From Oct 20, 2026 · Training knockout or concussion · minimum end date Nov 1, 2026',
    ]);
    fireEvent.change(select, { target: { value: R2 } });
    await click('Link restriction');
    expect(posts()).toEqual([{ action: 'link_restriction', bout_id: KO, restriction_id: R2 }]);
    expect(within(row()).getByRole('status').textContent).toBe('Restriction linked.');
    expect(within(row()).queryByLabelText('Medical restriction starting on or after this bout')).toBeNull();
  });

  test('no restriction chosen sends nothing', async () => {
    await show([bout({ bout_id: KO, restriction_issued: null })], [], {}, [restriction({ start_date: '2026-10-03' })]);
    await click('Link a medical restriction');
    await click('Link restriction');
    expect(posts()).toEqual([]);
    expect(within(row()).getByRole('alert').textContent).toContain('Choose the restriction first.');
  });

  test.each([
    ['answered no', { restriction_issued: 'no' }],
    ['not known yet', { restriction_issued: 'unknown' }],
    ['already linked', { restriction_issued: 'yes', restriction_id: R1 }],
  ])('a bout %s is not offered a link', async (_why, overrides) => {
    await show([bout({ bout_id: KO, method: 'ko', ...overrides })]);
    expect(within(row()).queryByRole('button', { name: 'Link a medical restriction' })).toBeNull();
  });

  test('a bout with no question asked may link one', async () => {
    await show([bout({ bout_id: KO, method: 'abd', restriction_issued: null })]);
    expect(within(row()).getByRole('button', { name: 'Link a medical restriction' })).toBeTruthy();
  });

  test('none to link, not loaded, or one row unreadable: said, never a choice of nothing', async () => {
    await show([bout({ bout_id: KO })], [], {}, [restriction({ start_date: '2026-09-01' })]);
    await click('Link a medical restriction');
    expect(row().textContent).toContain('No medical restriction of this athlete starts on or after this bout, so none can be linked.');
    cleanup();
    await show([bout({ bout_id: KO })], [], {}, 'fail');
    await click('Link a medical restriction');
    expect(row().textContent).toContain('The medical restrictions could not be loaded, so none can be linked now. This does not mean there are none.');
    cleanup();
    await show([bout({ bout_id: KO })], [], {}, [restriction({ start_date: '2026-10-09' }), { restriction_id: R2 }]);
    await click('Link a medical restriction');
    expect(row().textContent).toContain('could not be loaded');
    expect(within(row()).queryByLabelText('Medical restriction starting on or after this bout')).toBeNull();
  });

  test('while the restrictions load, that is what the row says', async () => {
    await show([bout({ bout_id: KO })], [], {}, 'hold');
    await click('Link a medical restriction');
    expect(row().textContent).toContain('Loading the medical restrictions…');
  });

  test('Cancel closes the link and clears its outcome', async () => {
    await show([bout({ bout_id: KO })], [], {}, [restriction()]);
    await click('Link a medical restriction');
    await click('Link restriction');
    expect(within(row()).getByRole('alert')).toBeTruthy();
    await click('Cancel');
    expect(within(row()).queryByRole('alert')).toBeNull();
    expect(within(row()).getByRole('button', { name: 'Link a medical restriction' })).toBeTruthy();
  });

  test('a coach is not offered the void; a gym admin marks it entered in error with a reason', async () => {
    createPersistentRoleSession('coach');
    await show([bout({ bout_id: KO })]);
    expect(within(row()).queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
    cleanup();
    clearRoleSession();
    createPersistentRoleSession('admin');
    await show([bout({ bout_id: KO })]);
    await click('Mark entered in error');
    await click('Mark entered in error');
    expect(posts()).toEqual([]);
    expect(within(row()).getByRole('alert').textContent).toContain('Say why this record was entered in error.');
    fireEvent.change(within(row()).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: '  Wrong member  ' } });
    await click('Mark entered in error');
    expect(posts()).toEqual([{ action: 'void', bout_id: KO, reason: 'Wrong member' }]);
    expect(within(row()).getByRole('status').textContent).toBe('Marked entered in error.');
  });

  test('on a KO the member lost, nothing linked, "Record the restriction" opens Athlete Safety for this member', async () => {
    await show([bout({ bout_id: KO, method: 'ko', result: 'lost', lesson_note: 'x', restriction_issued: 'unknown' })]);
    const link = within(row()).getByRole('link', { name: 'Record the restriction' });
    expect(link.getAttribute('href')).toBe(`${ATHLETE_SAFETY_PAGE}#medical-restrictions`);
    fireEvent.click(link);
    expect(takeArrivalAthlete(ATHLETE_SAFETY_PAGE)).toBe('ath-1');
  });

  test.each([
    ['a KO lost with a restriction linked', { method: 'ko', result: 'lost', lesson_note: 'x', restriction_issued: 'yes', restriction_id: R1 }],
    ['an RSC lost', { method: 'rsc', result: 'lost', lesson_note: 'x', restriction_issued: 'unknown' }],
    ['a KO the member won', { method: 'ko', result: 'won', restriction_issued: 'unknown' }],
  ])('%s is not offered "Record the restriction"', async (_what, overrides) => {
    await show([bout({ bout_id: KO, ...overrides })]);
    expect(within(row()).queryByRole('link', { name: 'Record the restriction' })).toBeNull();
  });

  test("a refusal reads in the server's words in that row, never below", async () => {
    await show([bout({ bout_id: KO, method: 'ko', restriction_issued: 'unknown' }), bout({ bout_id: 'b2' })], [], {
      status: 409, error: 'Whether a restriction was issued is already on file: yes.',
    });
    const [ko, other] = screen.getAllByTestId('bout-record');
    fireEvent.change(within(ko).getByLabelText('Was a restriction issued after this knockout?'), { target: { value: 'yes' } });
    await act(async () => {
      fireEvent.click(within(ko).getByRole('button', { name: 'Save answer: Yes' }));
    });
    const alert = within(screen.getAllByTestId('bout-record')[0]).getByRole('alert');
    expect(alert.textContent).toContain('Not saved');
    expect(alert.textContent).toContain('Whether a restriction was issued is already on file: yes.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(other).queryByRole('alert')).toBeNull();
  });

  test.each([['a 504', { status: 504 }], ['no answer', { throws: true }]])(
    '%s reads "not known if saved" in the row, and the list is read again',
    async (_what, post) => {
      await show([bout({ bout_id: KO, method: 'ko', restriction_issued: 'unknown' })], [], post);
      fireEvent.change(within(row()).getByLabelText('Was a restriction issued after this knockout?'), { target: { value: 'yes' } });
      await click('Save answer: Yes');
      const alert = within(row()).getByRole('alert');
      expect(alert.textContent).toContain('Not known if saved');
      expect(alert.textContent).toContain('No reply came back, so this may or may not have saved.');
      expect(calls.filter((c) => c.method === 'GET')).toHaveLength(4);
    },
  );

  test('one write at a time across rows: a second tap while one is out sends nothing', async () => {
    await show([bout({ bout_id: KO, method: 'ko', restriction_issued: 'unknown' }), bout({ bout_id: 'b2', method: 'ko', restriction_issued: 'unknown' })],
      [], { hold: true });
    const [first, second] = screen.getAllByTestId('bout-record');
    for (const each of [first, second]) {
      fireEvent.change(within(each).getByLabelText('Was a restriction issued after this knockout?'), { target: { value: 'yes' } });
    }
    for (const each of [first, first, second]) {
      await act(async () => {
        fireEvent.click(within(each).getByRole('button', { name: 'Save answer: Yes' }));
      });
    }
    expect(posts()).toHaveLength(1);
    expect((within(second).getByRole('button', { name: 'Save answer: Yes' }) as HTMLButtonElement).closest('fieldset')?.disabled).toBe(true);
  });

  /** The restrictions' reads answer only when the test says, in any order. */
  function holdRestrictions() {
    const pending: Array<(response: Response) => void> = [];
    const base = global.fetch;
    global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
      if (!String(url).includes('medical-restrictions')) return base(url, init);
      calls.push({ url: String(url), method: 'GET' });
      return new Promise<Response>((resolve) => pending.push(resolve));
    }) as unknown as typeof fetch;
    return (i: number, status: number, body: unknown) => act(async () => {
      pending[i]({ ok: status < 300, status, json: async () => body } as Response);
    });
  }

  test("each bout's controls are named for that bout", async () => {
    await show([bout({ bout_id: KO, entry_id: 'en-1', competition_name: 'Golden Gloves', result: null })]);
    expect(screen.getByRole('group', { name: 'The bout of Oct 2, 2026, Golden Gloves' })).toBeTruthy();
  });

  test('when the list cannot be read again after a write, its outcome still shows', async () => {
    await show([bout({ bout_id: KO, method: 'ko', restriction_issued: 'unknown' })], [], { status: 504 });
    boutsAfterPost = 'fail';
    fireEvent.change(within(row()).getByLabelText('Was a restriction issued after this knockout?'), { target: { value: 'yes' } });
    await click('Save answer: Yes');
    expect(screen.queryByTestId('bout-record')).toBeNull();
    expect(screen.getByText('The bout records could not be loaded. This does not mean there are none.')).toBeTruthy();
    expect(screen.getByText(/^No reply came back, so this may or may not have saved\./)).toBeTruthy();
  });

  test('a refused link reads the restrictions again, and a link the list no longer allows is not offered', async () => {
    await show([bout({ bout_id: KO, restriction_issued: null })], [], { status: 409, error: 'A restriction is already linked to this bout.' },
      [restriction({ start_date: '2026-10-03' })]);
    boutsAfterPost = [bout({ bout_id: KO, restriction_issued: null, restriction_id: R1 })];
    await click('Link a medical restriction');
    fireEvent.change(within(row()).getByLabelText('Medical restriction starting on or after this bout'), { target: { value: R1 } });
    await click('Link restriction');
    expect(within(row()).getByRole('alert').textContent).toContain('A restriction is already linked to this bout.');
    expect(restrictionReads()).toBe(2);
    expect(within(row()).queryByLabelText('Medical restriction starting on or after this bout')).toBeNull();
    expect(within(row()).queryByRole('button', { name: 'Link restriction' })).toBeNull();
  });

  test("an earlier link's late read never lands over the newest", async () => {
    await show([bout({ bout_id: KO }), bout({ bout_id: 'b2' })]);
    const answer = holdRestrictions();
    const [first, second] = screen.getAllByTestId('bout-record');
    await act(async () => {
      fireEvent.click(within(first).getByRole('button', { name: 'Link a medical restriction' }));
    });
    await act(async () => {
      fireEvent.click(within(second).getByRole('button', { name: 'Link a medical restriction' }));
    });
    await answer(1, 200, { ok: true, restrictions: [restriction({ start_date: '2026-10-05' })] });
    await answer(0, 500, {});
    expect(within(second).getByLabelText('Medical restriction starting on or after this bout')).toBeTruthy();
    expect(second.textContent).not.toContain('could not be loaded');
  });

  test('opening a link again reads afresh, never showing the old list meanwhile', async () => {
    await show([bout({ bout_id: KO })], [], {}, [restriction({ start_date: '2026-10-05' })]);
    await click('Link a medical restriction');
    expect(within(row()).getByLabelText('Medical restriction starting on or after this bout')).toBeTruthy();
    await click('Cancel');
    holdRestrictions();
    await click('Link a medical restriction');
    expect(within(row()).queryByLabelText('Medical restriction starting on or after this bout')).toBeNull();
    expect(row().textContent).toContain('Loading the medical restrictions…');
  });

  test('opening a link or the void clears an old outcome', async () => {
    createPersistentRoleSession('admin');
    await show([bout({ bout_id: KO, method: 'ko', restriction_issued: 'unknown' }), bout({ bout_id: 'b2' })]);
    const [ko, other] = screen.getAllByTestId('bout-record');
    await act(async () => {
      fireEvent.click(within(ko).getByRole('button', { name: 'Save answer' }));
    });
    expect(screen.getByRole('alert')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(other).getByRole('button', { name: 'Link a medical restriction' }));
    });
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => {
      fireEvent.click(within(ko).getByRole('button', { name: 'Save answer' }));
    });
    expect(screen.getByRole('alert')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(other).getByRole('button', { name: 'Mark entered in error' }));
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('an answer that may not have saved is asked afresh, and a void reason typed in the row is kept', async () => {
    createPersistentRoleSession('admin');
    await show([bout({ bout_id: KO, method: 'ko', restriction_issued: 'unknown' })], [], { status: 504 });
    await click('Mark entered in error');
    fireEvent.change(within(row()).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong member' } });
    fireEvent.change(within(row()).getByLabelText('Was a restriction issued after this knockout?'), { target: { value: 'yes' } });
    await click('Save answer: Yes');
    expect((within(row()).getByLabelText('Was a restriction issued after this knockout?') as HTMLSelectElement).value).toBe('');
    expect((within(row()).getByLabelText('Entered in error? Say why (gym admin only)') as HTMLInputElement).value).toBe('Wrong member');
  });

  test('with no role known, the void is not offered', async () => {
    await show([bout({ bout_id: KO })]);
    expect(within(row()).queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
  });

  test('a click that opens another tab, or one during a write, hands nothing over', async () => {
    await show([bout({ bout_id: KO, method: 'ko', result: 'lost', lesson_note: 'x', restriction_issued: 'unknown' })], [], { hold: true });
    fireEvent.click(within(row()).getByRole('link', { name: 'Record the restriction' }), { ctrlKey: true });
    expect(takeArrivalAthlete(ATHLETE_SAFETY_PAGE)).toBeNull();
    fireEvent.change(within(row()).getByLabelText('Was a restriction issued after this knockout?'), { target: { value: 'yes' } });
    await click('Save answer: Yes');
    const link = within(row()).getByRole('link', { name: 'Record the restriction' });
    expect(link.getAttribute('aria-disabled')).toBe('true');
    expect(fireEvent.click(link)).toBe(false);
    expect(takeArrivalAthlete(ATHLETE_SAFETY_PAGE)).toBeNull();
  });
  test('a second link or void tap while one write is out sends nothing', async () => {
    createPersistentRoleSession('admin');
    await show([bout({ bout_id: KO })], [], { hold: true }, [restriction({ start_date: '2026-10-05' })]);
    await click('Link a medical restriction');
    fireEvent.change(within(row()).getByLabelText('Medical restriction starting on or after this bout'), { target: { value: R1 } });
    await click('Link restriction');
    await click('Link restriction');
    expect(posts()).toHaveLength(1);
    cleanup();
    await show([bout({ bout_id: KO })], [], { hold: true });
    await click('Mark entered in error');
    fireEvent.change(within(row()).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong member' } });
    await click('Mark entered in error');
    await click('Mark entered in error');
    expect(posts()).toHaveLength(1);
  });
});
