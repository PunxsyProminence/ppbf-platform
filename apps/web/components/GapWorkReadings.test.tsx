/** @jest-environment jsdom */

// "Readings around each piece of work" (SHADOW_IMPROVE_DESIGN.md 4.1, 4.2 and 7.2; slice 8): read only when opened,
// every reason in plain words, no change, average, rate or order, and an answer it does not know never drawn.

import '@testing-library/jest-dom';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Activity, useState } from 'react';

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
  before: ['2026-03-02', '2026-03-04', '2026-03-06', '2026-03-08', '2026-03-10'].map((day) => ({ ...reading(day), left_out_by_rule_2: false })),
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
const read = (...pieces: PieceOfWork[]) => ({ state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: 'slip' }, state: 'read', check_in_force: true, pieces, removed_by_rule_4: 0 }] });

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
const shown = () => [...card().querySelectorAll('h3, p, h4, h5, h6')].map((line) => line.textContent ?? '').filter(Boolean);
async function opened(body: unknown, status = 200): Promise<string[]> {
  replies = [{ status, body }];
  render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
  await toggle();
  return shown();
}
const WINDOW = 'Before: the last 5 readings before the work’s first session. After: the first 5 after its last session. The “Readings before and after” card, where a gap has one, counts from the start day instead.';
const COUNTS = 'This card counts a coach’s report only where two coaches have marked the same chances often enough, so a session can read differently here than on the “Readings before and after” card.';
const BANNED = /\b(change|average|rate|rates|helped|improv\w*|better|worse|higher|lower|best|first choice)\b|[+↑↓%]/i;
const FAILED = 'The readings around each piece of work could not be read. Close and open to try again.';

describe('the words', () => {
  test.each(EPISODE_REASONS.map((reason) => [reason]))('%s is worded, and an answer with it is drawn', (reason) => {
    const words = pieceWords(piece({ usable: false, reasons: [reason] }));
    expect(words.lines[2]).toMatch(/^Not usable\. [A-Z].+\.$/);
    expect(words.lines[2]).not.toMatch(BANNED);
    expect(answerOf(read(piece({ usable: false, reasons: [reason] })))).not.toBeNull();
  });

  test('no two reasons share their words', () => {
    const unusable = EPISODE_REASONS.map((reason) => pieceWords(piece({ usable: false, reasons: [reason] })).lines[2]);
    const noReading = NOT_COUNTED_REASONS.map((reason) => pieceWords(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: [reason] }] })).lines[5]);
    expect(new Set(unusable).size).toBe(EPISODE_REASONS.length);
    expect(new Set(noReading).size).toBe(NOT_COUNTED_REASONS.length);
  });

  test('two reasons for one session stay apart, so a reason with "or" in it is not read across the other', () => {
    const { lines } = pieceWords(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: ['BEFORE_CHECK_WINDOW', 'COACHES_NOT_CHECKED'] }] }));
    expect(lines[5]).toBe('Sessions with reports but no reading: March 9, 2026, before the work: no reading, because it is from before the 84 days the check of the coaches reaches back; and because its coaches have not passed the check of two coaches marking the same chances, or a report does not name its coach.');
  });

  test('where rule 2 left readings out, they are marked, and "too few before" counts only those not left out', () => {
    const before = piece().before.map((each, i) => ({ ...each, left_out_by_rule_2: i < 2 }));
    const { lines } = pieceWords(piece({ usable: false, reasons: ['TOO_FEW_BEFORE'], before }));
    expect(lines[2]).toBe('Not usable. Fewer than 5 readings before it that are not left out.');
    expect(lines[3]).toBe('Before: March 2, 2026: shown on 2 of 4 chances (left out); March 4, 2026: shown on 2 of 4 chances (left out); March 6, 2026: shown on 2 of 4 chances; March 8, 2026: shown on 2 of 4 chances; March 10, 2026: shown on 2 of 4 chances.');
  });

  test('where rule 2 had no day to apply, the readings before say they cannot be placed', () => {
    const before = piece().before.map((each) => ({ ...each, left_out_by_rule_2: null }));
    const { lines } = pieceWords(piece({ usable: false, reasons: ['OPTION_NOT_RECORDED', 'NO_START_DAY'], before }));
    expect(lines[3].match(/\(cannot be placed\)/g)).toHaveLength(5);
  });

  test.each([
    ['all_training', 'Training holds: no training, March 5, 2026 to March 7, 2026.'],
    ['contact_only', 'Training holds: no contact, March 5, 2026 to March 7, 2026.'],
    ['conditioning_only', 'Training holds: no conditioning, March 5, 2026 to March 7, 2026.'],
  ])('a %s hold is named by what it stops and its days', (kind, line) => {
    expect(pieceWords(piece({ holds: [{ kind, from_day: '2026-03-05', to_day: '2026-03-07' }] })).lines).toContain(line);
  });

  test.each(NOT_COUNTED_REASONS.map((reason) => [reason]))('a session with no reading because of %s says why, with no share', (reason) => {
    const { lines } = pieceWords(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: [reason] }] }));
    const line = lines.find((each) => each.startsWith('Sessions with reports but no reading'))!;
    expect(line).toMatch(/^Sessions with reports but no reading: March 9, 2026, before the work: no reading, because (it|its|there|the|a) [a-z].+\.$/);
    expect(line).not.toMatch(/shown on|\d+ of \d+/);
    expect(line).not.toMatch(BANNED);
  });

  test('a piece in plain dates and words: the costs, the setting, a hold by kind and a restriction by days', () => {
    expect(pieceWords(piece())).toEqual({
      title: 'Slip and return, version 2, level B',
      lines: [
        'Picked by hand.',
        'Sessions: March 12, 2026, March 14, 2026.',
        'Usable.',
        'Before: March 2, 2026: shown on 2 of 4 chances; March 4, 2026: shown on 2 of 4 chances; March 6, 2026: shown on 2 of 4 chances; March 8, 2026: shown on 2 of 4 chances; March 10, 2026: shown on 2 of 4 chances.',
        'After: March 16, 2026: shown on 2 of 4 chances; March 18, 2026: shown on 2 of 4 chances; March 20, 2026: shown on 2 of 4 chances; March 22, 2026: shown on 2 of 4 chances; March 24, 2026: shown on 2 of 4 chances.',
        'Sessions with reports but no reading: March 17, 2026, after the work: no reading, because its coaches have not passed the check of two coaches marking the same chances, or a report does not name its coach.',
        'Sessions counted: 2. Minutes recorded: not known (planned 40, not used).',
        'Setting: in practice only. Not shown the wanted way in another setting on the 2nd to the 6th day after the last session.',
        'Training holds: no contact, from March 19, 2026, not ended.',
        'Restrictions in force: March 1, 2026 to March 8, 2026.',
      ],
    });
  });

  test('a setting not known because a report the card does not count leaves it in doubt says so (OVERWATCH 8285340808)', () => {
    const line = (setting: PieceOfWork['setting']) => pieceWords(piece({ setting })).lines.find((each) => each.startsWith('Setting:'));
    expect(line({ standing: 'not_known', reasons: ['NOT_COUNTED_DIFFER'] })).toBe('Setting: not known. A coach’s report this card does not count shows, or may show, the wanted way in another setting.');
    expect(line({ standing: 'not_known', reasons: ['NOT_SHOWN'] })).toBe('Setting: not known.');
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

  const target = (over: Record<string, unknown>) => ({ state: 'read', targets: [{ ...read(piece()).targets[0], ...over }] });
  test.each([
    ['a state it does not know', { state: 'read', targets: [{ target: { kind: 'energy' }, state: 'guessed' }] }],
    ['no target named', { state: 'read', targets: [{ state: 'work_not_identified' }] }],
    ['a target kind it does not know', target({ target: { kind: 'wellness' } })],
    ['no word on whether the check is in force', target({ check_in_force: undefined })],
    ['an unreadable target with no word on the check', { state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: 'slip' }, state: 'unreadable', reasons: [] }] }],
    ['a check in force that is not yes or no', target({ check_in_force: 'no' })],
    ['no targets', { state: 'read', targets: [] }],
    ['an unusable reason it does not know', read(piece({ usable: false, reasons: ['A_NEW_REASON' as never] }))],
    ['a reason on a piece called usable', read(piece({ reasons: ['TOO_FEW_AFTER'] }))],
    ['a session reason it does not know', read(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: ['A_NEW_REASON' as never] }] }))],
    ['no costs', read({ ...piece(), costs: undefined } as never)],
    ['a known cost with no value', read(piece({ costs: { ...piece().costs, sessions: { known: true } as never } }))],
    ['a known cost of zero', read(piece({ costs: { ...piece().costs, sessions: { known: true, value: 0 } } }))],
    ['a known cost below zero', read(piece({ costs: { ...piece().costs, minutes: { known: true, value: -5, planned: null } } }))],
    ['a level it does not know', read(piece({ option: { ...piece().option!, demand_level: 'Z' } }))],
    ['a setting not known with no reasons', read(piece({ setting: { standing: 'not_known' } as never }))],
    ['a reading with no day', read(piece({ after: [{ ...reading('2026-03-16'), day: undefined as never }] }))],
    ['a reading with no chances', read(piece({ after: [reading('2026-03-16', { chances: null, shown: null })] }))],
    ['a hold kind it does not know', read(piece({ holds: [{ kind: 'constructor', from_day: '2026-03-05', to_day: null }] }))],
    ['a restriction with no days', read(piece({ restrictions: [{ from_day: 'soon', to_day: null }] }))],
    ['a rule 2 flag it does not know', read(piece({ before: [{ ...reading('2026-03-02'), left_out_by_rule_2: 'maybe' as never }] }))],
    ['an answer of another kind', { state: 'something' }],
  ])('%s is never drawn', (_name, body) => {
    expect(answerOf(body as Record<string, unknown>)).toBeNull();
  });
});

describe('the card', () => {
  test('it says its own window before it is opened, reads nothing until then, and reads again on each open', async () => {
    render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
    expect(shown()).toEqual(['Readings around each piece of work', WINDOW]);
    expect(asked).toEqual([]);
    await toggle();
    expect(asked).toEqual(['/api/pilot/progression/work-readings?athlete_id=ath-1&gap_id=gap-1']);
    await toggle('Hide');
    expect(asked).toHaveLength(1);
    await toggle();
    expect(asked).toHaveLength(2);
  });

  test('the button controls a region that is there while it is open, and a status line is there from the start', async () => {
    render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
    const button = screen.getByRole('button', { name: 'Show the readings around each piece of work: Name gap-1' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('status')).toBeInTheDocument();
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(button.getAttribute('aria-controls')!)).not.toBeNull();
    await act(async () => {});
  });

  test('no change, average, rate, order, sign or arrow, and nothing says the work helped', async () => {
    const text = (await opened(read(piece(), piece({ execution_id: 'exe-made-up-2', usable: false, reasons: ['TOO_FEW_AFTER'] })))).join(' ');
    expect(text).not.toMatch(BANNED);
    expect(text).toContain('Not usable. Fewer than 5 readings after it so far.');
  });

  const noCheck = (over: Partial<PieceOfWork>) => ({ state: 'read', targets: [{ ...read(piece(over)).targets[0], check_in_force: false }] });
  test('why a session can read differently on the two cards, said once with no number beside it, and that the gym has no check of the coaches in force', async () => {
    const lines = await opened(noCheck({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: ['NO_CHECK_IN_FORCE'] }] }));
    expect(lines.filter((line) => line.includes('read differently'))).toEqual([`${COUNTS} This gym has no check of the coaches in force, so no report counts.`]);
    expect(COUNTS).not.toMatch(/\d/);
  });

  test('the target\'s own field says the check is not on, though every session listed is on two days (OVERWATCH 8284867659 point 4)', async () => {
    const lines = await opened(noCheck({ sessions_without_reading: [{ days: ['2026-03-09', '2026-03-10'], phase: 'before', reasons: ['ON_TWO_DAYS'] }] }));
    expect(lines.filter((line) => line.includes('read differently'))).toEqual([`${COUNTS} This gym has no check of the coaches in force, so no report counts.`]);
  });

  test('an unreadable target whose gym has no check in force says so too', async () => {
    const lines = await opened({ state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: 'slip' }, state: 'unreadable', check_in_force: false, reasons: ['UNREADABLE_DAY'] }] });
    expect(lines).toContain(`${COUNTS} This gym has no check of the coaches in force, so no report counts.`);
    expect(lines).toContain('Its readings could not be read cleanly, so nothing is listed.');
  });

  test('with a check in force, the line says why and nothing more', async () => {
    expect((await opened(read(piece()))).filter((line) => line.includes('read differently'))).toEqual([COUNTS]);
  });

  test('with a check in force, a session\'s reason does not say it is off: the target\'s field does', async () => {
    const stale = read(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: ['NO_CHECK_IN_FORCE'] }] }));
    expect((await opened(stale)).filter((line) => line.includes('read differently'))).toEqual([COUNTS]);
  });

  test('a session on two days is listed with both days, though it is past the readings shown (OVERWATCH 8284867659 point 3)', () => {
    const { lines } = pieceWords(piece({ usable: false, reasons: ['SESSION_ON_TWO_DAYS'], sessions_without_reading: [{ days: ['2026-04-20', '2026-04-21'], phase: 'after', reasons: ['ON_TWO_DAYS'] }] }));
    expect(lines).toContain('Sessions with reports but no reading: April 20, 2026, April 21, 2026, after the work: no reading, because its reports are on more than one day.');
    expect(lines).toContain('Not usable. A session near it has reports on more than one day.');
  });

  test('a session on three days is listed with all three, and the words stay true for it (Codex 5118053210)', () => {
    const { lines } = pieceWords(piece({ sessions_without_reading: [{ days: ['2026-04-20', '2026-04-21', '2026-04-22'], phase: 'after', reasons: ['ON_TWO_DAYS'] }] }));
    expect(lines).toContain('Sessions with reports but no reading: April 20, 2026, April 21, 2026, April 22, 2026, after the work: no reading, because its reports are on more than one day.');
  });

  test('a session with only failed captures says so (OVERWATCH 8284867659 point 2)', () => {
    const { lines } = pieceWords(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: ['CAPTURE_FAILED'] }] }));
    expect(lines).toContain('Sessions with reports but no reading: March 9, 2026, before the work: no reading, because its reports were all saved as failed captures.');
  });

  test('load is under its own heading, after the drill\'s costs', async () => {
    const lines = await opened(read(piece()));
    const costs = lines.indexOf('Sessions counted: 2. Minutes recorded: not known (planned 40, not used).');
    expect(lines.slice(costs + 1)).toEqual(expect.arrayContaining(['Everything the athlete did', 'Session effort × minutes: not known. Unvalidated in boxing.']));
    expect(lines.indexOf('Everything the athlete did')).toBeGreaterThan(costs);
  });

  test.each([
    ['a gap with no target', { state: 'not_measured' }, ['Not measured by the app.', 'No target has been chosen for this gap.']],
    ['energy', { state: 'read', targets: [{ target: { kind: 'energy' }, state: 'work_not_identified' }] }, ['Energy', 'Which work was done for it cannot be identified, so nothing is listed.']],
    ['readings that cannot be read', { state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: 'slip' }, state: 'unreadable', check_in_force: true, reasons: ['DUPLICATE_SESSION'] }] }, ['Behaviour slip', 'Its readings could not be read cleanly, so nothing is listed.']],
    ['no work', { state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: 'slip' }, state: 'read', check_in_force: true, pieces: [], removed_by_rule_4: 0 }] }, ['Behaviour slip', 'No recorded work on it.']],
  ])('%s says so plainly, never as an empty list', async (_name, body, expected) => {
    const lines = await opened(body);
    expect(lines.slice(0, 2)).toEqual(['Readings around each piece of work', WINDOW]);
    expect(lines).toEqual(expect.arrayContaining(expected));
    if (body.state === 'not_measured') expect(lines).toHaveLength(4);
  });

  test('how many rule 4 left unusable is shown', async () => {
    const lines = await opened({ ...read(piece()), targets: [{ ...read(piece()).targets[0], removed_by_rule_4: 2 }] });
    expect(lines).toContain('Not usable because other work on it overlapped or could not be placed, or a coach’s review called it confounded: 2.');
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

  test('a refusal stays on the card when it is closed: hiding the readings does not dismiss it (Codex 5118053194)', async () => {
    for (const status of [401, 403, 404]) {
      replies = [{ status, body: { error: 'words' } }];
      const { unmount } = render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
      await toggle();
      const refusal = screen.getByRole('status').textContent;
      expect(refusal).toMatch(status === 401 ? /sign-in has ended/ : /could not be found for this athlete/);
      await toggle('Hide');
      expect(screen.getByRole('status').textContent).toBe(refusal);
      unmount();
    }
  });

  test('a refusal stands: opening again does not read again', async () => {
    replies = [{ status: 404, body: { error: 'words' } }];
    render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
    await toggle();
    await toggle('Hide');
    await toggle();
    expect(asked).toHaveLength(1);
  });

  test('an answer it does not know is a failed read, and opening again reads again', async () => {
    replies = [{ status: 200, body: read(piece({ reasons: ['A_NEW_REASON' as never] })) }, { status: 200, body: read(piece()) }];
    render(<GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" />);
    await toggle();
    expect(shown()).toContain(FAILED);
    await toggle('Hide');
    // Only a refusal stays when the card is closed; a failed read is asked again on the next open.
    expect(screen.getByRole('status').textContent).toBe('');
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

describe('what the card may say and when it reads (OVERWATCH 8289503595)', () => {
  test('work with no option recorded says nothing on how it was picked', () => {
    const { title, lines } = pieceWords(piece({ option: null, chosen_through_options: false }));
    expect(title).toBe('Option not recorded');
    expect(lines.some((line) => /Picked by hand|Show options/.test(line))).toBe(false);
    expect(pieceWords(piece()).lines).toContain('Picked by hand.');
  });

  test('a session with no usable coach’s report before the work is worded as that', () => {
    const { lines } = pieceWords(piece({ sessions_without_reading: [{ days: ['2026-03-09'], phase: 'before', reasons: ['NO_SESSION_BEFORE_WORK'] }] }));
    expect(lines).toContain('Sessions with reports but no reading: March 9, 2026, before the work: no reading, because there is no session before the work with a usable coach’s report on this behaviour, so its coaches cannot be checked.');
  });

  // The page as RoleSessionGate draws it: hidden by an Activity, which keeps state (consoleDelivery.test.tsx has the same).
  function GatedCard() {
    const [hidden, setHidden] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setHidden((now) => !now)}>Hide or show the page</button>
        <Activity mode={hidden ? 'hidden' : 'visible'}><GapWorkReadings athleteId="ath-1" gapId="gap-1" gapName="Name gap-1" /></Activity>
      </>
    );
  }
  const hideOrShow = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hide or show the page' })); }); };

  test('a read the hidden page stopped is a failed read, and closing and opening reads again', async () => {
    let first = true;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input));
      if (first) { first = false; return new Promise<Response>(() => {}); }
      return { ok: true, status: 200, json: async () => read(piece()) } as Response;
    }) as unknown as typeof fetch;
    render(<GatedCard />);
    await toggle();
    expect(screen.getByRole('status').textContent).toBe('Reading...');
    await hideOrShow();
    await hideOrShow();
    expect(screen.getByRole('status').textContent).toBe(FAILED);
    await toggle('Hide');
    await toggle();
    expect(asked).toHaveLength(2);
    expect(shown()).toContain('Slip and return, version 2, level B');
  });
});
