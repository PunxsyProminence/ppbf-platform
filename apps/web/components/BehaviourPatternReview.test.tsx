/**
 * @jest-environment jsdom
 */

/*
 * One athlete's recurring patterns at a dated review point on the Passbook
 * (lane FPR-1, CAP-O-018; plan #2478). What is pinned:
 * - one GET for exactly this athlete and a day that has ended, and no write;
 * - the level and counts shown with the review date (LL-Q2 A), and what the
 *   next level still needs, in words;
 * - unverified readings shown and said not to count; set-aside attempts said;
 * - no bar in force said once, never read as "no patterns";
 * - a failed or refused read never read as "no patterns";
 * - an answer for another day is not drawn.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import BehaviourPatternReview, { lastClosedGymDay } from './BehaviourPatternReview';

type Answer = { status: number; body: unknown };
let answer: (url: string) => Answer;
let calls: Array<{ url: string; method: string }>;

const YESTERDAY = '2026-12-06';

function payload(overrides: Record<string, unknown> = {}, reviewDate = YESTERDAY) {
  return {
    ok: true, reviewDate, asOf: '2026-12-07T04:59:59.999Z',
    bars: { pattern: { version: 2 }, calibration: { version: 1 } },
    notEvaluated: null,
    behaviours: [{
      behaviourKey: 'bk_a', label: 'Drops lead hand after jab', tier: 'emerging',
      standings: {
        emerging: { met: true, shortfalls: [] },
        pattern: { met: false, shortfalls: ['sessions', 'observers'] },
        established: { met: false, shortfalls: ['sessions'] },
      },
      counts: { sessions: 3, codedChances: 8, occurrences: 6, share: 0.75, contexts: 2, spanDays: 9, coaches: 1, trailingMisses: 0 },
      withheld: [], disputedAttempts: 1, uncountedDissentAttempts: 0, heldForRulingConflictAttempts: 0,
      singleObserver: true, calibrationBarInForce: true, unverifiedCounts: { codedChances: 4, occurrences: 3 },
      ...overrides,
    }],
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-07T15:00:00Z'), doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
  calls = [];
  answer = () => ({ status: 200, body: payload() });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' });
    const a = answer(String(input));
    return { ok: a.status < 400, status: a.status, json: async () => a.body } as Response;
  }) as unknown as typeof fetch;
});

afterEach(() => jest.useRealTimers());

async function show() {
  await act(async () => { render(<BehaviourPatternReview athleteId="ath-1" />); });
}

test('the review day is the last gym day that has ended, never today', () => {
  expect(lastClosedGymDay(new Date('2026-12-07T15:00:00Z'))).toBe('2026-12-06');
  expect(lastClosedGymDay(new Date('2026-12-07T03:00:00Z'))).toBe('2026-12-05'); // 22:00 on the 6th at the gym
});

test('one GET for this athlete and yesterday; the level is shown with the date and counts', async () => {
  await show();
  expect(calls).toEqual([{ url: expect.stringMatching(/\/api\/pilot\/coach\/behaviour-patterns\?athleteId=ath-1&reviewDate=2026-12-06$/), method: 'GET' }]);
  expect(screen.getByRole('heading', { name: 'Patterns at review: December 6, 2026' })).toBeTruthy();
  expect(screen.getByText('Drops lead hand after jab')).toBeTruthy();
  expect(screen.getByText('Level: Emerging')).toBeTruthy();
  expect(screen.getByText(/Shown in 6 of 8 counted chances, 75% of chances,\s+3 sessions, 2 settings,\s+1 coach, over 9 days\./)).toBeTruthy();
  expect(screen.getByText('For Pattern it still needs more sessions, more calibrated coaches who agree.')).toBeTruthy();
  expect(screen.getByText('Unverified: 4 chances from readings by coaches not yet calibrated together, or whose calibration has lapsed because they have not double-coded enough recently, or naming no coach (shown in 3): shown, not counted.')).toBeTruthy();
  expect(screen.getByText('1 attempt was read both ways by the coaches: left out of the counts.')).toBeTruthy();
  expect(screen.getByText('Only one coach has seen it.')).toBeTruthy();
  expect(screen.getByText(/pattern bar version 2, calibration bar version 1/)).toBeTruthy();
  expect(screen.getByText(/From the reports as recorded now/)).toBeTruthy();
  const date = screen.getByLabelText('Review day (a day that has ended)') as HTMLInputElement;
  expect(date.max).toBe(YESTERDAY);
});

test('a share just under a bar is rounded down, never up to the bar', async () => {
  answer = () => ({ status: 200, body: payload({ counts: { sessions: 3, codedChances: 44, occurrences: 35, share: 35 / 44, contexts: 2, spanDays: 9, coaches: 1, trailingMisses: 0 } }) });
  await show();
  expect(screen.getByText(/Shown in 35 of 44 counted chances, 79% of chances/)).toBeTruthy();
});

test('what is still needed is for the level after the one met, even if a lower level is not met', async () => {
  answer = () => ({ status: 200, body: payload({
    tier: 'pattern',
    standings: {
      emerging: { met: false, shortfalls: ['lapsed'] },
      pattern: { met: true, shortfalls: [] },
      established: { met: false, shortfalls: ['sessions'] },
    },
  }) });
  await show();
  expect(screen.getByText('For Established it still needs more sessions.')).toBeTruthy();
  expect(screen.queryByText(/For Emerging/)).toBeNull();
});

test('film against a coach and a held ruling are said, and no level is shown', async () => {
  answer = () => ({ status: 200, body: payload({ tier: null, withheld: ['VIDEO_CONTRADICTS_OBSERVER'], heldForRulingConflictAttempts: 2 }) });
  await show();
  expect(screen.getByText('No level met')).toBeTruthy();
  expect(screen.getByText('Film disagrees with a coach’s report: no level is given until a person looks.')).toBeTruthy();
  expect(screen.getByText('2 attempts are held for a ruling: no level is given until it is settled.')).toBeTruthy();
});

test('choosing another ended day asks for that day; a later day than yesterday is not asked for', async () => {
  answer = (url) => ({ status: 200, body: payload({}, /reviewDate=([0-9-]+)/.exec(url)?.[1]) });
  await show();
  const date = screen.getByLabelText('Review day (a day that has ended)');
  await act(async () => { fireEvent.change(date, { target: { value: '2026-11-30' } }); });
  expect(calls.at(-1)?.url).toMatch(/reviewDate=2026-11-30$/);
  expect(screen.getByRole('heading', { name: 'Patterns at review: November 30, 2026' })).toBeTruthy();
  const before = calls.length;
  await act(async () => { fireEvent.change(date, { target: { value: '2026-12-07' } }); });
  expect(calls.length).toBe(before);
});

test('an answer for another day is not drawn', async () => {
  answer = () => ({ status: 200, body: payload({}, '2026-11-01') });
  await show();
  expect(screen.queryByText('Drops lead hand after jab')).toBeNull();
  expect(screen.getByRole('alert').textContent).toBe('The pattern review could not be loaded. Try again.');
});

test('no bar in force is said, never read as no patterns', async () => {
  answer = () => ({ status: 200, body: { ...payload(), notEvaluated: 'no_pattern_bar_in_force', behaviours: [] } });
  await show();
  expect(screen.getByText('No pattern bar is in force, so no review is worked out.')).toBeTruthy();
  expect(screen.queryByText(/No behaviour reports/)).toBeNull();
});

test('a failed read and a refused athlete each say so; neither reads as no patterns', async () => {
  answer = () => ({ status: 500, body: {} });
  const { unmount } = render(<BehaviourPatternReview athleteId="ath-1" />);
  await act(async () => {});
  expect(screen.getByRole('alert').textContent).toBe('The pattern review could not be loaded. Try again.');
  unmount();
  answer = () => ({ status: 404, body: { error: 'Not found' } });
  await show();
  expect(screen.getByRole('alert').textContent).toBe('Patterns could not be shown for this athlete.');
  expect(screen.queryByText(/No behaviour reports/)).toBeNull();
});

test('an athlete with no reports up to the day reads as none up to that day', async () => {
  answer = () => ({ status: 200, body: { ...payload(), behaviours: [] } });
  await show();
  expect(screen.getByText('No current behaviour reports of this athlete at this review day. Older reports are history and count toward no level.')).toBeTruthy();
});
