// The state is read on the gym's day (America/New_York), so a queued phase turns
// current at the gym's midnight, not at UTC midnight (26D-F11). The clock is fixed;
// the database is mocked.

import { query } from './db';
import { listPhases } from './programPhases';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

const ROWS = [
  { phase_name: 'Next', started_on: '2026-03-01', ended_on: null },
  { phase_name: 'Running', started_on: '2026-01-01', ended_on: '2026-02-28' },
];

afterEach(() => {
  jest.useRealTimers();
});

test.each([
  // 04:30 UTC on March 1 is still February 28 at the gym.
  ['2026-03-01T04:30:00Z', [['Running', 'current'], ['Next', 'upcoming']]],
  ['2026-03-01T05:30:00Z', [['Next', 'current'], ['Running', 'closed']]],
])('at %s', async (instant, expected) => {
  jest.useFakeTimers().setSystemTime(new Date(instant));
  (query as jest.Mock).mockResolvedValue(ROWS);
  const phases = await listPhases('org-1');
  expect(phases.map((p) => [p.phase_name, p.state])).toEqual(expected);
});
