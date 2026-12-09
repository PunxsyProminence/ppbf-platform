/**
 * @jest-environment jsdom
 */

/*
 * Start and end of a session on the Transfer Check page (lane FATIGUE-1,
 * CAP-D-021; plan #2520). What is pinned:
 * - one GET for exactly this athlete and period, and no write;
 * - the first 3 and last 3, their averages and the change, read the right way
 *   round for the direction (time lower is better);
 * - a gym-day group says it is attempts on a day, never one named session;
 * - not enough attempts said in the brief's words; a failed or refused read
 *   never reads as "not enough";
 * - an answer for another athlete is not drawn.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import SessionStartEndPanel from './SessionStartEndPanel';

type Answer = { status: number; body: unknown };
let answer: (url: string) => Answer | Promise<Answer>;
let calls: Array<{ url: string; method: string }>;

function comparison(overrides: Record<string, unknown> = {}) {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 3, 15, m)).toISOString();
  return {
    grouped_by: 'gym_day', gym_day: '2026-12-03', metric_kind: 'time_seconds', direction: 'at_most',
    attempt_count: 8, disputed_count: 1, partly_done_count: 1,
    first: [55, 56, 55].map((v, i) => ({ attempted_at: at(i), achieved: v, target: 60, outcome: 'met' })),
    last: [62, 63, 64].map((v, i) => ({ attempted_at: at(i + 10), achieved: v, target: 60, outcome: 'missed' })),
    first_average: 55.333333, last_average: 63, difference: 7.666667, reading: 'not_as_good',
    first_tally: { met: 3, targeted: 3 }, last_tally: { met: 0, targeted: 3 }, targets_differ: false,
    ...overrides,
  };
}

const readout = (overrides: Record<string, unknown> = {}) =>
  ({ days: 60, comparisons: [comparison()], too_small_groups: 2, read_full: false, ...overrides });

beforeEach(() => {
  calls = [];
  answer = () => ({ status: 200, body: readout() });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    const { status, body } = await answer(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
  }) as typeof fetch;
});

async function renderFor(athleteId = 'ath-1') {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<SessionStartEndPanel athleteId={athleteId} />);
  });
  return view;
}

test('reads once for this athlete and the default 60 days, writes nothing, and shows the comparison read the right way round', async () => {
  await renderFor();
  expect(calls).toEqual([{ url: expect.stringContaining('/api/pilot/coach/session-start-end?athlete_id=ath-1&days=60'), method: 'GET' }]);
  expect(screen.getByText(/Time · Session attempts on Dec 3 · 8 attempts/)).toBeTruthy();
  expect(screen.getByText(/First 3 .*: 55, 56, 55 \(average 55\.33\)\./)).toBeTruthy();
  expect(screen.getByText(/Last 3 .*: 62, 63, 64 \(average 63\)\./)).toBeTruthy();
  expect(screen.getByText(
    'The last 3 were 7.67 s higher. For this measure, lower is better, so the end was not as good as the start.',
  )).toBeTruthy();
  expect(screen.getByText('Targets met: first 3, 3 of 3; last 3, 0 of 3.')).toBeTruthy();
  expect(screen.getByText('1 attempt left out: under dispute.')).toBeTruthy();
  expect(screen.getByText('1 partly done, counted as neither met nor missed.')).toBeTruthy();
  expect(screen.getByText('In this period, 2 other measures in a session had fewer than 6 attempts.')).toBeTruthy();
  expect(screen.queryByText(/Recorded session/)).toBeNull();
});

test('reps read higher as better, a recorded session is named as one, and equal averages match', async () => {
  answer = () => ({ status: 200, body: readout({ too_small_groups: 0, comparisons: [
    comparison({ grouped_by: 'recorded_session', metric_kind: 'reps', direction: 'at_least', difference: 3, reading: 'better', disputed_count: 0, partly_done_count: 0 }),
    comparison({ metric_kind: 'reps', direction: 'at_least', difference: 0, reading: 'same', disputed_count: 0, partly_done_count: 0, targets_differ: true }),
  ] }) });
  await renderFor();
  expect(screen.getByText(/Reps · Recorded session, Dec 3/)).toBeTruthy();
  expect(screen.getByText('The last 3 were 3 reps higher. For this measure, higher is better, so the end was better than the start.')).toBeTruthy();
  expect(screen.getByText('The end matched the start.')).toBeTruthy();
  expect(screen.getByText('Targets were not the same across these attempts.')).toBeTruthy();
});

test('no comparison says not enough attempts, in the brief\'s words', async () => {
  answer = () => ({ status: 200, body: readout({ comparisons: [], too_small_groups: 3 }) });
  await renderFor();
  expect(screen.getByText(/^Not enough attempts in one session yet\./)).toBeTruthy();
});

test('a failed, wrong-shaped or refused read is said, never read as not enough', async () => {
  answer = () => ({ status: 500, body: {} });
  const view = await renderFor();
  expect(screen.getByRole('alert').textContent).toMatch(/could not be loaded/);
  expect(screen.queryByText(/Not enough attempts/)).toBeNull();
  view.unmount();

  answer = () => ({ status: 200, body: { items: [] } });
  const wrongShape = await renderFor();
  expect(screen.getByRole('alert').textContent).toMatch(/could not be loaded/);
  wrongShape.unmount();

  answer = () => ({ status: 403, body: {} });
  await renderFor();
  expect(screen.getByRole('alert').textContent).toBe('Not shown for this athlete.');
  expect(screen.queryByText(/Not enough attempts/)).toBeNull();
});

test('the period control asks again for that period', async () => {
  await renderFor();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '90' } });
  });
  expect(calls[calls.length - 1].url).toContain('days=90');
  expect(calls.every((c) => c.method === 'GET')).toBe(true);
});

test('an answer for another athlete is not drawn', async () => {
  let release!: (a: Answer) => void;
  answer = (url) => (url.includes('ath-1')
    ? new Promise<Answer>((resolve) => { release = resolve; })
    : { status: 200, body: readout({ comparisons: [], too_small_groups: 0 }) });
  const view = await renderFor('ath-1');
  await act(async () => {
    view.rerender(<SessionStartEndPanel athleteId="ath-2" />);
  });
  await act(async () => {
    release({ status: 200, body: readout() });
  });
  expect(screen.queryByText(/Session attempts on/)).toBeNull();
  expect(screen.getByText(/^Not enough attempts in one session yet\./)).toBeTruthy();
});

test('a small difference never prints as 0, and one rep is singular', async () => {
  answer = () => ({ status: 200, body: readout({ too_small_groups: 0, comparisons: [
    comparison({ first_average: 10.003333, last_average: 10, difference: -0.003333, reading: 'better', disputed_count: 0, partly_done_count: 0 }),
    comparison({ metric_kind: 'reps', direction: 'at_least', difference: 1, reading: 'better', disputed_count: 0, partly_done_count: 0 }),
  ] }) });
  await renderFor();
  expect(screen.getByText('The last 3 were 0.0033 s lower. For this measure, lower is better, so the end was better than the start.')).toBeTruthy();
  expect(screen.getByText(/^The last 3 were 1 rep higher\./)).toBeTruthy();
});

test('a comparison of the wrong shape is a failed read, not a blank page', async () => {
  answer = () => ({ status: 200, body: readout({ comparisons: [{ metric_kind: 'reps' }] }) });
  await renderFor();
  expect(screen.getByRole('alert').textContent).toMatch(/could not be loaded/);
});
