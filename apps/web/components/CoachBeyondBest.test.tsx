/**
 * @jest-environment jsdom
 */

// GAIN-1: "After a miss: beyond the best recorded before it" renders the
// planned words from the rows it is given, says nothing it was not given, and
// never fetches.

import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';

import CoachBeyondBest from './CoachBeyondBest';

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

describe('CoachBeyondBest', () => {
  // ATTREAD-1c (27C-F6): the panel says how attempts with no recorded assignment are read.
  test('says which attempts are read together', () => {
    render(<CoachBeyondBest athleteId="ath-1" attempts={[attempt({})]} />);
    expect(screen.getByRole('heading').parentElement?.textContent).toContain(
      'When no assignment was recorded, attempts at the same metric and place are read together, whatever the drill; a recorded session id is its own place.',
    );
  });

  test('a miss, the best before it, the attempt beyond it and the attempts in between', () => {
    render(
      <CoachBeyondBest
        athleteId="ath-1"
        attempts={[
          attempt({ attempt_id: 'att-0', attempted_at: '2026-12-01T21:00:00.000Z', effective_target_value: '9', effective_achieved_value: '9', effective_made: true }),
          attempt({}),
          attempt({ attempt_id: 'att-2', attempted_at: '2026-12-05T21:00:00.000Z', effective_achieved_value: '7' }),
          attempt({ attempt_id: 'att-3', attempted_at: '2026-12-07T21:00:00.000Z', effective_target_value: '12', effective_achieved_value: '12', effective_made: true }),
        ]}
      />,
    );
    expect(screen.getByRole('heading', { name: 'After a miss: beyond the best recorded before it' })).toBeTruthy();
    expect(screen.getByText(/From the 4 attempts read for this athlete: a best recorded before them is not counted\./)).toBeTruthy();
    expect(screen.getByText('Missed · 8 reps (target 10 reps) · Open floor · Dec 3, 2026, 4:10 PM')).toBeTruthy();
    // Both misses (Dec 3 and Dec 5) have the Dec 1 attempt as the best before them.
    expect(screen.getAllByText(/^Best recorded before this miss in these attempts: hardest target made 9 reps \(Dec 1.*\) · best result 9 reps \(Dec 1.*\)$/)).toHaveLength(2);
    expect(screen.getByText(
      'Went beyond the best recorded before this miss: harder target made and better result · 12 reps (target 12 reps) · Dec 7, 2026, 4:00 PM · 2 attempts later, 4 days later',
    )).toBeTruthy();
    expect(screen.getByText('In between: missed 7 reps (target 10 reps)')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('a better time on a missed target; disputed and partly done listed in between', () => {
    const t = { metric_kind: 'time_seconds', direction: 'at_most' };
    render(
      <CoachBeyondBest
        athleteId="ath-1"
        attempts={[
          attempt({ ...t, attempt_id: 'att-0', attempted_at: '2026-12-01T21:00:00.000Z', effective_target_value: '95', effective_achieved_value: '94', effective_made: true }),
          attempt({ ...t, effective_target_value: '90', effective_achieved_value: '96' }),
          attempt({ ...t, attempt_id: 'att-2', attempted_at: '2026-12-03T21:20:00.000Z', effective_target_value: '90', effective_achieved_value: '80', review_state: 'disputed', effective_made: null }),
          attempt({ ...t, attempt_id: 'att-3', attempted_at: '2026-12-03T21:30:00.000Z', effective_target_value: '90', effective_achieved_value: '85', partial_held: 'pace' }),
          attempt({ ...t, attempt_id: 'att-4', attempted_at: '2026-12-03T21:40:00.000Z', effective_target_value: '90', effective_achieved_value: '93', effective_made: false }),
        ]}
      />,
    );
    expect(screen.getByText('Missed · Time 96s (target 90s) · Open floor · Dec 3, 2026, 4:10 PM')).toBeTruthy();
    expect(screen.getByText(/^Went beyond the best recorded before this miss: better result \(target missed\) · 93s \(target 90s\) · .* · 3 attempts later, same day$/)).toBeTruthy();
    expect(screen.getByText('In between: disputed 80s (target 90s), partly done 85s (target 90s)')).toBeTruthy();
  });

  test('not yet beyond, and a miss with no best before it', () => {
    render(
      <CoachBeyondBest
        athleteId="ath-1"
        attempts={[
          attempt({ attempt_id: 'att-0', attempted_at: '2026-12-01T21:00:00.000Z', effective_target_value: '10', effective_achieved_value: '10', effective_made: true }),
          attempt({ effective_target_value: '11', effective_achieved_value: '9' }),
          attempt({ attempt_id: 'att-2', attempted_at: '2026-12-04T21:00:00.000Z', effective_target_value: '10', effective_achieved_value: '10', effective_made: true }),
          attempt({ attempt_id: 'att-9', metric_kind: 'rounds', attempted_at: '2026-12-02T21:00:00.000Z', effective_target_value: '3', effective_achieved_value: '2' }),
        ]}
      />,
    );
    expect(screen.getByText('Not yet beyond it · 1 attempt since')).toBeTruthy();
    expect(screen.getByText('Since this miss: made 10 reps (target 10 reps)')).toBeTruthy();
    expect(screen.getByText('No best recorded before this miss in these attempts, so nothing to go beyond')).toBeTruthy();
    expect(screen.getByText(/hardest target made none recorded · best result none recorded/)).toBeTruthy();
  });

  test("another athlete's rows are not shown", () => {
    render(<CoachBeyondBest athleteId="ath-1" attempts={[attempt({ athlete_id: 'ath-2' })]} />);
    // The other athlete's row is not read, so it is not counted.
    expect(screen.getByText('No missed attempts in the 0 attempts read for this athlete.')).toBeTruthy();
  });

  test('says how many attempts were read, however many Show older loaded', () => {
    const rows = Array.from({ length: 120 }, (_, i) => attempt({ attempt_id: `a-${i}`, effective_made: true, effective_achieved_value: '10' }));
    render(<CoachBeyondBest athleteId="ath-1" attempts={rows} />);
    expect(screen.getByText('No missed attempts in the 120 attempts read for this athlete.')).toBeTruthy();
    expect(screen.queryByText(/newest 50/)).toBeNull();
  });

  test('rows without their reviewed result are not read', () => {
    const row = attempt({});
    delete (row as Record<string, unknown>).effective_made;
    render(<CoachBeyondBest athleteId="ath-1" attempts={[row as never]} />);
    expect(screen.getByText('Not shown: these attempts came without their reviewed result.')).toBeTruthy();
    expect(screen.queryByText(/^Missed ·/)).toBeNull();
  });
});
