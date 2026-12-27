/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import BehaviourPairShare from '@/components/BehaviourPairShare';

// ALGO-PAIR-SHARE-WARN: the coach's own pairs against the double-coding share.
// Below, at and above the bar; no calibrated pair; a failed read says it could
// not be checked and is never "no pairs".

const base = { ok: true, asOfDay: '2026-12-06', notEvaluated: null, calibrationBarInForce: true, minimumShare: 0.2, windowDays: 84 };
const pair = (overrides: Record<string, unknown> = {}) => ({
  behaviour: 'Drops lead hand', colleague: 'Sam Example', sharedSessions: 9, sessions: 30, moreAllowed: 15, state: 'room', ...overrides,
});

const fetchMock = jest.fn();
const answer = (body: unknown, status = 200) => fetchMock.mockResolvedValue({ ok: status < 400, status, json: async () => body });
const page = () => document.body.textContent ?? '';

beforeEach(() => { global.fetch = fetchMock as unknown as typeof fetch; });
afterEach(() => { cleanup(); fetchMock.mockReset(); });

async function show(pairs: unknown[], overrides: Record<string, unknown> = {}) {
  answer({ ...base, pairs, ...overrides });
  render(<BehaviourPairShare />);
  await waitFor(() => expect(page()).not.toContain('Checking your double-marking'));
}

test('it reads the staff route once, with the session and no parameter', async () => {
  await show([]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/pilot\/coach\/behaviour-double-read$/);
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'include' });
});

test('above the bar: the counts and the room left', async () => {
  await show([pair()]);
  expect(screen.getByText('Drops lead hand, with Sam Example: you both marked the same attempt in 9 of 30 sessions.')).toBeInTheDocument();
  expect(screen.getByText('If nothing else changes, the share still holds with up to 15 more sessions where you don’t both mark the same attempt.')).toBeInTheDocument();
  expect(page()).toContain('All athletes.');
  expect(page()).toContain('at least 20% of the sessions');
  expect(page()).toContain('over the last 84 days');
  expect(page()).toContain('Counted to the end of December 6, 2026.');
  expect(screen.getByText('Sessions drop out after 84 days, so this can fall even if nobody marks alone. Reports filed or changed later can change it too.')).toBeInTheDocument();
});

test('above the bar with room for one says one session', async () => {
  await show([pair({ moreAllowed: 1 })]);
  expect(screen.getByText('If nothing else changes, the share still holds with 1 more session where you don’t both mark the same attempt.')).toBeInTheDocument();
});

test('at the bar: the next one puts the pair under, and says how to avoid it without comparing', async () => {
  await show([pair({ sharedSessions: 6, moreAllowed: 0, state: 'at_bar' })]);
  expect(screen.getByText('One more session without an attempt you both mark puts this pair under. Next time, both mark the same attempts, each on your own screen, without comparing.')).toBeInTheDocument();
});

test('below the bar: said, with what stopped counting', async () => {
  await show([pair({ sharedSessions: 5, moreAllowed: 0, state: 'below' })]);
  expect(screen.getByText('At the end of December 6, 2026 this pair was under the share, so attempts you both marked did not count. Your own marks count only if you are calibrated with another colleague. Both mark the same attempts, separately, in more sessions.')).toBeInTheDocument();
  expect(page()).not.toMatch(/share still holds/);
});

test('no session in the window: said', async () => {
  await show([pair({ sharedSessions: 0, sessions: 0, moreAllowed: 0, state: 'no_sessions' })]);
  expect(screen.getByText('Neither of you marked it in the last 84 days, so the pair is not calibrated.')).toBeInTheDocument();
});

test('no calibrated pair: says there is no share to keep up', async () => {
  await show([]);
  expect(page()).toContain('No behaviour has a pair of yours with a current colleague that passes the agreement check, so there is no share to keep up.');
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each([
  [{ notEvaluated: 'no_pattern_bar_in_force', minimumShare: null, windowDays: null }, 'No pattern bar is in force, so this is not worked out.'],
  [{ notEvaluated: 'pattern_bar_unreadable', minimumShare: null, windowDays: null }, 'The pattern bar in force cannot be read, so this is not worked out.'],
  [{ notEvaluated: 'calibration_bar_unreadable', minimumShare: null, windowDays: null }, 'The calibration bar in force cannot be read, so this is not worked out.'],
  [{ calibrationBarInForce: false, minimumShare: null }, 'No calibration bar is in force, so no pair is calibrated.'],
])('a bar missing or unreadable is said, never "no pairs"', async (overrides, words) => {
  await show([], overrides);
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(page()).not.toContain('there is no share to keep up');
});

test.each([
  ['a server error', () => answer({ ok: false }, 500)],
  ['a refusal', () => answer({ ok: false }, 403)],
  ['no connection', () => fetchMock.mockRejectedValue(new Error('offline'))],
  ['an answer without pairs', () => answer(base)],
  ['a pair it cannot read', () => answer({ ...base, pairs: [pair({ sessions: 'many' })] })],
])('%s: says it could not be checked', async (_name, serve) => {
  serve();
  render(<BehaviourPairShare />);
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Your double-marking could not be checked.'));
  expect(page()).not.toContain('there is no share to keep up');
});

test('loading then the answer, in one status region that is there from the first render', async () => {
  let release: (value: unknown) => void = () => {};
  fetchMock.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  render(<BehaviourPairShare />);
  const status = screen.getByRole('status');
  expect(status).toHaveTextContent('Checking your double-marking…');
  release({ ok: true, status: 200, json: async () => ({ ...base, pairs: [pair()] }) });
  await waitFor(() => expect(status).toHaveTextContent('9 of 30 sessions'));
  expect(screen.getByRole('status')).toBe(status);
});

test('the failure, then Try again, then the answer: all in the same region, and focus is not lost with the button', async () => {
  answer({ ok: false }, 500);
  render(<BehaviourPairShare />);
  const status = screen.getByRole('status');
  await waitFor(() => expect(status).toHaveTextContent('Your double-marking could not be checked.'));
  answer({ ...base, pairs: [pair()] });
  const retry = screen.getByRole('button', { name: 'Try again' });
  retry.focus();
  fireEvent.click(retry);
  expect(status).toHaveFocus();
  expect(status).toHaveTextContent('Checking your double-marking…');
  await waitFor(() => expect(status).toHaveTextContent('9 of 30 sessions'));
  expect(screen.getByRole('status')).toBe(status);
  expect(status).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});
