/**
 * @jest-environment jsdom
 */

// RECOVER-1: "After a miss" renders the proposed words from the rows it is
// given, says nothing it was not given, and never fetches.

import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';

import CoachAttemptRecovery from './CoachAttemptRecovery';

function attempt(overrides: Record<string, unknown>) {
  return {
    attempt_id: 'att-1',
    athlete_id: 'ath-1',
    context_type: 'open_floor',
    context_id: null,
    metric_kind: 'reps',
    direction: 'at_least',
    attempted_at: '2026-12-03T21:10:00.000Z',
    review_state: null,
    effective_target_value: '10',
    effective_achieved_value: '8',
    effective_made: false,
    partial_held: null,
    partial_did_not_hold: null,
    ...overrides,
  };
}

let fetchSpy: jest.Mock;
beforeEach(() => {
  fetchSpy = jest.fn();
  (global as unknown as { fetch: jest.Mock }).fetch = fetchSpy;
});
afterEach(cleanup);

describe('CoachAttemptRecovery', () => {
  // ATTREAD-1c (27C-F6): the panel says how attempts with no recorded assignment are read.
  test('says which attempts are read together', () => {
    render(<CoachAttemptRecovery attempts={[attempt({})]} />);
    expect(screen.getByRole('heading').parentElement?.textContent).toContain(
      'When no assignment was recorded, attempts at the same metric and place are read together, whatever the drill; a recorded session id is its own place.',
    );
  });

  test('a miss, its next attempt and when it was made again', () => {
    render(
      <CoachAttemptRecovery
        attempts={[
          attempt({ attempt_id: 'att-2', attempted_at: '2026-12-03T21:12:00.000Z', effective_achieved_value: '10', effective_made: true }),
          attempt({}),
        ]}
      />,
    );
    expect(screen.getByRole('heading', { name: 'After a miss' })).toBeTruthy();
    expect(screen.getByText('Missed · 8 reps (target 10 reps) · Open floor · Dec 3, 2026, 4:10 PM')).toBeTruthy();
    expect(screen.getByText('Next attempt: made · 10 reps (target 10 reps) · Dec 3, 2026, 4:12 PM')).toBeTruthy();
    expect(screen.getByText('Made again: 1 attempt later, same day')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('a time miss not made again yet, with a partly-done attempt since', () => {
    render(
      <CoachAttemptRecovery
        attempts={[
          attempt({
            attempt_id: 'att-2', metric_kind: 'time_seconds', direction: 'at_most', context_type: 'session',
            attempted_at: '2026-12-04T22:05:00.000Z', effective_target_value: '90', effective_achieved_value: '88',
            effective_made: true, partial_held: 'pace', partial_did_not_hold: 'finish',
          }),
          attempt({
            metric_kind: 'time_seconds', direction: 'at_most', context_type: 'session',
            attempted_at: '2026-12-01T22:00:00.000Z', effective_target_value: '90', effective_achieved_value: '92',
          }),
        ]}
      />,
    );
    expect(screen.getByText('Missed · Time 92s (target 90s) · Session · Dec 1, 2026, 5:00 PM')).toBeTruthy();
    expect(screen.getByText('Next attempt: partly done · 88s (target 90s) · Dec 4, 2026, 5:05 PM')).toBeTruthy();
    expect(screen.getByText('Not made again yet · 1 attempt since')).toBeTruthy();
  });

  test('a miss with nothing since, and the empty state', () => {
    const { unmount } = render(<CoachAttemptRecovery attempts={[attempt({})]} />);
    expect(screen.getByText('No attempt at this since')).toBeTruthy();
    expect(screen.getByText('Not made again yet')).toBeTruthy();
    unmount();

    render(<CoachAttemptRecovery attempts={[attempt({ effective_achieved_value: '12', effective_made: true })]} />);
    expect(screen.getByText('No missed attempts in the 1 attempt read for this athlete.')).toBeTruthy();
    expect(screen.queryByText(/^Missed ·/)).toBeNull();
  });

  test('27C-F3: after Show older the section says how many attempts were read, not "newest 50"', () => {
    const rows = Array.from({ length: 120 }, (_, i) => attempt({
      attempt_id: `att-${i}`, effective_achieved_value: '12', effective_made: true,
    }));
    render(<CoachAttemptRecovery attempts={rows} />);
    expect(screen.getByText('No missed attempts in the 120 attempts read for this athlete.')).toBeTruthy();
    expect(screen.getByText(/From the 120 attempts read for this athlete/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/newest 50/);
  });

  test('rows without the reviewed result are not read as "no missed attempts"', () => {
    const row = attempt({});
    delete (row as Record<string, unknown>).effective_made;
    render(<CoachAttemptRecovery attempts={[row]} />);
    expect(screen.getByText('Not shown: these attempts came without their reviewed result.')).toBeTruthy();
    expect(screen.queryByText(/No missed attempts/)).toBeNull();
  });

  test('no score, rate, average or ranking words', () => {
    const { container } = render(
      <CoachAttemptRecovery
        attempts={[attempt({}), attempt({ attempt_id: 'att-2', attempted_at: '2026-12-05T21:00:00.000Z', effective_achieved_value: '11', effective_made: true })]}
      />,
    );
    expect(container.textContent).toContain('Made again: 1 attempt later, 2 days later');
    expect(container.textContent).not.toMatch(/score|rate|average|rank|%|grade|better than|worse than/i);
  });
});
