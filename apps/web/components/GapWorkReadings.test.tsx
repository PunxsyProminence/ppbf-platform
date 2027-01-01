/** @jest-environment jsdom */

// "Readings around each piece of work" (SHADOW_IMPROVE_DESIGN.md 4.1, 4.2 and 7.2; slice 8): read only when opened,
// every reason in plain words, no change, average, rate or order, and an answer it does not know never drawn.

import '@testing-library/jest-dom';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { EPISODE_REASONS } from '@/src/server/pilot/improvementEpisodes';
import { NOT_COUNTED_REASONS, type PieceOfWork } from '@/src/server/pilot/improvementWorkReadings';

import { answerOf, GapWorkReadings, loadWords, pieceWords } from './GapWorkReadings';

// The engine's reason lists are read below; its database client does not load in jsdom.
jest.mock('@/src/server/pilot/db', () => ({}));

const reading = (day: string, over = {}) => ({ day, value: 0.5, chances: 4, shown: 2, ...over });
const piece = (over: Partial<PieceOfWork> = {}): PieceOfWork => ({
  execution_id: 'exe-made-up-1',
  option: { kind: 'drill', lineage: 'lin-made-up', version: 2, demand_level: 'B', name: 'Slip and return' },
  chosen_through_options: false,
  usable: true,
  reasons: [],
  session_days: ['2026-03-12', '2026-03-14'],
  before: ['2026-03-02', '2026-03-04', '2026-03-06', '2026-03-08', '2026-03-10'].map((day, i) => ({ ...reading(day), left_out_by_rule_2: i < 2 })),
  after: ['2026-03-16', '2026-03-18', '2026-03-20', '2026-03-22', '2026-03-24'].map((day) => reading(day)),
  sessions_without_reading: [{ days: ['2026-03-17'], phase: 'after', reasons: ['COACHES_NOT_CHECKED'] }],
  costs: {
    sessions: { known: true, value: 2 },
    minutes: { known: false, reason: 'MINUTES_NOT_RECORDED', planned: 40 },
    load: { known: false, reason: 'WEEK_NOT_FULLY_RATED', fromDay: '2026-03-02', toDay: '2026-03-29', weeks: [] },
  },
  setting: { standing: 'practice_only' },
  holds: [{ kind: 'contact_only', from_day: '2026-03-19', to_day: null }],
  restrictions: [{ from_day: '2026-03-01', to_day: '2026-03-08' }],
  ...over,
} as PieceOfWork);
const read = (...pieces: PieceOfWork[]) => ({ state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: 'slip' }, state: 'read', pieces, removed_by_rule_4: 0 }] });

let replies: { status: number; body: unknown }[];
let asked: string[];
beforeEach(() => {
  replies = [{ status: 200, body: read(piece()) }];
  asked = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    asked.push(String(input));
    const answer = replies.length > 1 ? replies.shift()! : replies[0];
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body } as Response;
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

const card = () => screen.getByTestId('gap-work-readings-gap-1');
const toggle = async (action: 'Show' | 'Hide' = 'Show') => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: `${action} the readings around each piece of work: Name gap-1` })); });
};
const shown = () => [...card().querySelectorAll('h3, p, h4, h5')].map((line) => line.textContent ?? '').filter(Boolean);
async function opened(body: unknown, status = 200): Promise<string[]> {
  replies = [{ status, body }];
  render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
  await toggle();
  return shown();
}
const WINDOW = 'Before: the last 5 readings before the work’s first session. After: the first 5 after its last session. “Readings before and after” counts from the start day instead.';
const FAILED = 'The readings around each piece of work could not be read. Close and open to try again.';

describe('the words', () => {
  test.each(EPISODE_REASONS.map((reason) => [reason]))('%s is worded, and an answer with it is drawn', (reason) => {
    const words = pieceWords(piece({ usable: false, reasons: [reason] }));
    expect(words.lines[2]).toMatch(/^Not usable\. [A-Z].+\.$/);
    expect(answerOf(read(piece({ usable: false, reasons: [reason] })))).not.toBeNull();
  });

  test.each(NOT_COUNTED_REASONS.map((reason) => [reason]))('a session with no reading because of %s says why, with no share', (reason) => {
    const { lines } = pieceWords(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: [reason] }] }));
    const line = lines.find((each) => each.startsWith('Sessions with reports but no reading'))!;
    expect(line).toMatch(/^Sessions with reports but no reading: March 9, 2026, before the work: no reading, because [a-z].+\.$/);
    expect(line).not.toMatch(/shown on|\d+ of \d+/);
  });

  test('a piece in plain dates and words: rule 2 marked, the costs, the setting, a hold by kind and a restriction by days', () => {
    expect(pieceWords(piece())).toEqual({
      title: 'Slip and return, version 2, level B',
      lines: [
        'Picked by hand.',
        'Sessions: March 12, 2026, March 14, 2026.',
        'Usable.',
        'Before: March 2, 2026: shown on 2 of 4 chances (left out); March 4, 2026: shown on 2 of 4 chances (left out); March 6, 2026: shown on 2 of 4 chances; March 8, 2026: shown on 2 of 4 chances; March 10, 2026: shown on 2 of 4 chances.',
        'After: March 16, 2026: shown on 2 of 4 chances; March 18, 2026: shown on 2 of 4 chances; March 20, 2026: shown on 2 of 4 chances; March 22, 2026: shown on 2 of 4 chances; March 24, 2026: shown on 2 of 4 chances.',
        'Sessions with reports but no reading: March 17, 2026, after the work: no reading, because its coaches have not marked the same chances often enough.',
        'Sessions counted: 2. Minutes recorded: not known (planned 40, not used).',
        'Setting: in practice only. Not shown the wanted way in another setting on the 2nd to the 6th day after the last session.',
        'Training holds: no contact, from March 19, 2026, not ended.',
        'Restrictions in force: March 1, 2026 to March 8, 2026.',
      ],
    });
  });

  test('chosen through "Show options", a sighting in another setting, and an option with no name or level', () => {
    const { title, lines } = pieceWords(piece({
      chosen_through_options: true,
      option: { kind: 'drill', lineage: 'lin-made-up', version: 1, demand_level: null, name: null },
      setting: { standing: 'shown_elsewhere', sightings: [{ day: '2026-03-17', setting: 'context:open_floor' }, { day: '2026-03-18', setting: 'context:technical_sparring' }] },
      holds: [], restrictions: [], sessions_without_reading: [],
    }));
    expect(title).toBe('An option no longer in the library, version 1');
    expect(lines).toContain('Chosen through “Show options”.');
    expect(lines).toContain('Setting: shown the wanted way in Open floor, on March 17, 2026; in Technical sparring, on March 18, 2026.');
    expect(lines.some((line) => /hold|Restriction|no reading/.test(line))).toBe(false);
  });

  test('load stands apart, as "unvalidated in boxing", a number only where it is known', () => {
    expect(loadWords(piece())).toBe('Session effort × minutes: not known. Unvalidated in boxing.');
    const known = piece({ costs: { ...piece().costs, load: { known: true, value: 1234, fromDay: '2026-03-02', toDay: '2026-03-29', weeks: [] } } });
    expect(loadWords(known)).toBe('Session effort × minutes: 1234, over March 2, 2026 to March 29, 2026. Unvalidated in boxing.');
  });

  test('an answer this screen does not know is never drawn', () => {
    expect(answerOf({ state: 'read', targets: [{ target: { kind: 'energy' }, state: 'guessed' }] })).toBeNull();
    expect(answerOf(read(piece({ reasons: ['A_NEW_REASON' as never] })))).toBeNull();
    expect(answerOf(read(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: ['A_NEW_REASON' as never] }] })))).toBeNull();
    expect(answerOf(read({ ...piece(), costs: undefined } as never))).toBeNull();
    expect(answerOf({ state: 'something' })).toBeNull();
  });
});

describe('the card', () => {
  test('it says its own window before it is opened, and reads nothing until then', async () => {
    render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
    expect(shown()).toEqual(['Readings around each piece of work', WINDOW]);
    expect(asked).toEqual([]);
    await toggle();
    expect(asked).toEqual(['/api/pilot/progression/work-readings?athlete_id=ath-1&gap_id=gap-1']);
    await toggle('Hide');
    await toggle();
    expect(asked).toHaveLength(1);
  });

  test('no change, average, rate, order, sign or arrow, and nothing says the work helped', async () => {
    const text = (await opened(read(piece(), piece({ execution_id: 'exe-made-up-2', usable: false, reasons: ['TOO_FEW_AFTER'] })))).join(' ');
    expect(text).not.toMatch(/\b(change|average|rate|rates|helped|improv\w*|better|worse|higher|lower|best|first choice)\b|[+↑↓%]/i);
    expect(text).toContain('Not usable. Fewer than 5 readings after it so far.');
  });

  const COUNTS = 'This card counts a coach’s report only where two coaches have marked the same chances often enough, so a session can read differently here than in “Readings before and after”.';
  test('why a session can read differently on the two cards, said once with no number beside it, and that the gym has not switched its check on', async () => {
    const lines = await opened(read(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: ['NO_CHECK_IN_FORCE'] }] })));
    expect(lines.filter((line) => line.includes('read differently'))).toEqual([`${COUNTS} This gym has not switched that check on yet, so no report counts.`]);
    expect(COUNTS).not.toMatch(/\d/);
  });

  test('with a check in force, the line says why and nothing more', async () => {
    expect((await opened(read(piece()))).filter((line) => line.includes('read differently'))).toEqual([COUNTS]);
  });

  test('load is under its own heading, after the drill\'s costs', async () => {
    const lines = await opened(read(piece()));
    const costs = lines.indexOf('Sessions counted: 2. Minutes recorded: not known (planned 40, not used).');
    expect(lines.slice(costs + 1)).toEqual(expect.arrayContaining(['Everything the athlete did', 'Session effort × minutes: not known. Unvalidated in boxing.']));
    expect(lines.indexOf('Everything the athlete did')).toBeGreaterThan(costs);
  });

  test.each([
    ['a gap with no target', { state: 'not_measured' }, ['Not measured by the app.']],
    ['energy', { state: 'read', targets: [{ target: { kind: 'energy' }, state: 'work_not_identified' }] }, ['Energy', 'Which work was done for it cannot be identified, so nothing is listed.']],
    ['readings that cannot be read', { state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: 'slip' }, state: 'unreadable', reasons: ['DUPLICATE_SESSION'] }] }, ['Behaviour slip', 'Its readings could not be read cleanly, so nothing is listed.']],
    ['no work', { state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: 'slip' }, state: 'read', pieces: [], removed_by_rule_4: 0 }] }, ['Behaviour slip', 'No recorded work on it.']],
  ])('%s says so plainly, never as an empty list', async (_name, body, expected) => {
    const lines = await opened(body);
    expect(lines.slice(0, 2)).toEqual(['Readings around each piece of work', WINDOW]);
    expect(lines).toEqual(expect.arrayContaining(expected));
    if (body.state === 'not_measured') expect(lines).toHaveLength(3);
  });

  test('how many rule 4 left unusable is shown', async () => {
    const lines = await opened({ ...read(piece()), targets: [{ ...read(piece()).targets[0], removed_by_rule_4: 2 }] });
    expect(lines).toContain('Not usable because other work on it overlapped, or a coach’s review called it confounded: 2.');
  });

  test.each([
    [401, 'Your sign-in has ended. Sign in again, then reload.'],
    [403, 'This gap could not be found for this athlete, or your access to their work has ended. Reload to check.'],
    [404, 'This gap could not be found for this athlete, or your access to their work has ended. Reload to check.'],
    [500, FAILED],
  ])('a %i says so, and draws no readings', async (status, line) => {
    const lines = await opened({ error: 'words' }, status);
    expect(lines).toEqual(['Readings around each piece of work', WINDOW, line]);
  });

  test('an answer it does not know is a failed read, and opening again reads again', async () => {
    replies = [{ status: 200, body: read(piece({ reasons: ['A_NEW_REASON' as never] })) }, { status: 200, body: read(piece()) }];
    render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
    await toggle();
    expect(shown()).toContain(FAILED);
    await toggle('Hide');
    await toggle();
    expect(asked).toHaveLength(2);
    expect(shown()).toContain('Slip and return, version 2, level B');
  });

  test('a read still open when the card goes is stopped', async () => {
    let signal: AbortSignal | undefined;
    global.fetch = jest.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const view = render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
    await toggle();
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });

  test('with no athlete whose data is on screen, there is no card', () => {
    render(<GapWorkReadings athleteId="" gapId="gap-1" gapName="Name gap-1" />);
    expect(screen.queryByTestId('gap-work-readings-gap-1')).toBeNull();
  });
});
