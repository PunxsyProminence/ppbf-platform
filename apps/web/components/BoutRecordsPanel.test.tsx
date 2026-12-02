/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';

import BoutRecordsPanel, { BOUT_TYPE_WORDS, METHOD_WORDS, PRESENTATION_WORDS, RESULT_WORDS } from './BoutRecordsPanel';

/*
 * The staff panel for bout records (P8, BB2-9a: the list and the reading). The
 * route decides every rule (boutRecords.pg.test.ts); this asserts what the
 * SURFACE promises: not recorded is never none, a linked bout's result is the
 * entry's, the third-knockout reading is shown with every figure and its source
 * and holds nothing, and a failed read is never "nothing recorded".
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

let calls: Array<{ url: string; method: string; body?: Record<string, unknown> }>;

function serve(bouts: unknown[] | 'fail' | 403 | 'throw' | 'null') {
  calls = [];
  global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const reply = (status: number, body: unknown) => Promise.resolve({ ok: status < 300, status, json: async () => body } as Response);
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

test('reads the bouts of the member', async () => {
  await show([]);
  expect(calls.map((c) => c.url)).toEqual([expect.stringContaining('/api/pilot/coach/bout-records?athlete_id=ath-1')]);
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
    expect(calls).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByTestId('bout-record')).toHaveLength(1);
  });

  test('the newest read wins over a slower older one', async () => {
    let n = 0;
    let releaseFirst = () => {};
    global.fetch = jest.fn(() => {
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

  test('a 403 says who may see them, with nothing to try again', async () => {
    await show(403);
    expect(screen.getByRole('alert').textContent).toContain('You don’t have access to this athlete’s bout records.');
    expect(screen.queryByRole('button', { name: 'Try loading the bout records again' })).toBeNull();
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
});
