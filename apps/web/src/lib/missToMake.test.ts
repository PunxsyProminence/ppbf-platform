// CHANGED-1 named test (docs/current/CHANGED1_PLAN.md section 6): after a miss
// that RECOVER-1 says was made again, what was recorded differently, and which
// interventions and holds were recorded for the athlete in between.

import { buildRecoveryEntries } from './attemptRecovery';
import {
  buildMissToMakePairs,
  executionStart,
  executionsDuring,
  holdsDuring,
  type ExecutionRecord,
  type HoldRecord,
  type MissToMakeAttemptRow,
} from './missToMake';

let seq = 0;
// A reps attempt at the open floor, target 10, made iff achieved >= target.
function row(achieved: number, attemptedAt: string, overrides: Partial<MissToMakeAttemptRow> & { target?: number } = {}): MissToMakeAttemptRow {
  seq += 1;
  const { target = 10, ...rest } = overrides;
  return {
    attempt_id: `att-${String(seq).padStart(3, '0')}`,
    athlete_id: 'ath-1',
    context_type: 'open_floor',
    context_id: null,
    metric_kind: 'reps',
    direction: 'at_least',
    attempted_at: attemptedAt,
    review_state: null,
    effective_target_value: String(target),
    effective_achieved_value: String(achieved),
    effective_made: achieved >= target,
    partial_held: null,
    partial_did_not_hold: null,
    note: '',
    recorded_by_role: 'coach',
    ...rest,
  };
}

const D1 = '2026-12-01T22:00:00.000Z';
const D2 = '2026-12-02T22:00:00.000Z';
const D3 = '2026-12-03T22:00:00.000Z';
const D4 = '2026-12-04T22:00:00.000Z';

describe('pairs come from RECOVER-1, unchanged', () => {
  test('a miss made again only at an easier target is not shown', () => {
    const rows = [row(8, D1), row(9, D2, { target: 8 })];
    expect(buildRecoveryEntries(rows)[0].madeAgain).toBeNull();
    expect(buildMissToMakePairs(rows, 'ath-1')).toEqual([]);
  });

  test('a miss made again at the same or a harder target is shown with the make RECOVER-1 picked', () => {
    const miss = row(8, D1);
    const make = row(12, D3, { target: 12 });
    const pairs = buildMissToMakePairs([make, miss], 'ath-1');
    expect(pairs).toHaveLength(1);
    expect(pairs[0].miss.row.attempt_id).toBe(miss.attempt_id);
    expect(pairs[0].make.row.attempt_id).toBe(make.attempt_id);
    expect(pairs[0].daysBetween).toBe(2);
  });

  test('the attempts in between at this measure are exactly RECOVER-1\'s count, oldest first', () => {
    const rows = [
      row(8, D1),
      row(3, '2026-12-01T23:00:00.000Z', { metric_kind: 'rounds' }),
      row(9, D2),
      row(9, '2026-12-02T23:00:00.000Z', { target: 8 }), // an easier make: in between
      row(5, D2, { context_type: 'session' }),
      row(10, D3),
    ];
    const pairs = buildMissToMakePairs(rows, 'ath-1');
    expect(pairs).toHaveLength(2); // both misses were made again at D3; newest first
    const pair = pairs.find((item) => item.miss.row.attempt_id === rows[0].attempt_id)!;
    for (const each of pairs) {
      const recovery = buildRecoveryEntries(rows).find((item) => item.miss.row.attempt_id === each.miss.row.attempt_id)!;
      expect(each.between).toHaveLength(recovery.madeAgain!.attemptsLater - 1);
    }
    const entry = buildRecoveryEntries(rows).find((item) => item.miss.row.attempt_id === pair.miss.row.attempt_id)!;
    expect(pair.between).toHaveLength(entry.madeAgain!.attemptsLater - 1);
    expect(pair.between.map((item) => item.outcome)).toEqual(['missed', 'made']);
    expect(pair.otherBetween).toBe(2);
  });

  test('rows for another athlete are dropped before pairing', () => {
    const rows = [row(8, D1), row(10, D2, { athlete_id: 'ath-2' })];
    expect(buildMissToMakePairs(rows, 'ath-1')).toEqual([]);
    expect(buildMissToMakePairs([row(8, D1, { athlete_id: 'ath-2' }), row(10, D2, { athlete_id: 'ath-2' })], 'ath-1')).toEqual([]);
  });
});

describe('what was recorded differently', () => {
  test('each line differs only where the two records differ', () => {
    const miss = row(8, D1, { recorded_by_role: 'athlete', note: 'slow start' });
    const make = row(10, D2, { recorded_by_role: 'athlete', note: '  slow start ', review_state: 'confirmed' });
    const [pair] = buildMissToMakePairs([miss, make], 'ath-1');
    expect(pair.differs).toEqual({ target: false, result: true, review: true, recorder: false, note: false });
  });

  test('organization_admin and admin are the same recorder ("staff")', () => {
    const [pair] = buildMissToMakePairs([
      row(8, D1, { recorded_by_role: 'organization_admin' }),
      row(10, D2, { recorded_by_role: 'admin' }),
    ], 'ath-1');
    expect(pair.differs.recorder).toBe(false);
  });
});

describe('interventions and holds recorded during the time between', () => {
  const [pair] = buildMissToMakePairs([row(8, D1), row(10, D3)], 'ath-1');
  const execution = (id: string, start: string | null, end: string | null, extra: Partial<ExecutionRecord> = {}): ExecutionRecord => ({
    execution_id: id, athlete_id: 'ath-1', protocol_title: 'Footwork reset', version: 1, status: 'completed',
    actual_start: start, actual_end: end, created_at: start ?? D1, ...extra,
  });
  const hold = (id: string, placed: string, extra: Partial<HoldRecord> = {}): HoldRecord => ({
    hold_id: id, athlete_id: 'ath-1', scope: 'contact_only', status: 'active',
    placed_at: placed, lifted_at: null, expires_at: null, ...extra,
  });

  test('an intervention overlapping the time between is listed; one wholly before or after is not', () => {
    const items = [
      execution('inside', D2, D2),
      execution('spans', '2026-11-20T22:00:00.000Z', null, { status: 'in_progress' }),
      execution('before', '2026-11-20T22:00:00.000Z', '2026-11-25T22:00:00.000Z'),
      execution('after', D4, null),
      execution('not-started', null, null, { created_at: D2 }),
      execution('superseded', D2, D2, { status: 'superseded' }),
      execution('other-athlete', D2, D2, { athlete_id: 'ath-2' }),
    ];
    expect(executionsDuring(pair, items, 'ath-1').map((item) => item.execution_id)).toEqual(['inside', 'spans', 'not-started']);
  });

  test('a corrected record (version 2) without actual_start is not placed by its correction time', () => {
    const later = '2027-01-15T22:00:00.000Z'; // the correction, long after the make
    const items = [
      execution('corrected-ended-inside', null, D2, { version: 2, created_at: later }),
      execution('corrected-open', null, null, { version: 2, created_at: later, status: 'in_progress' }),
      execution('corrected-ended-before', null, '2026-11-25T22:00:00.000Z', { version: 2, created_at: later }),
      execution('corrected-started-after', D4, null, { version: 2, created_at: later }),
    ];
    expect(executionStart(items[0])).toBeNull();
    expect(executionStart(items[3])).toBe(D4);
    expect(executionStart(execution('first', null, null, { created_at: D2 }))).toBe(D2);
    expect(executionsDuring(pair, items, 'ath-1').map((item) => item.execution_id)).toEqual(['corrected-ended-inside', 'corrected-open']);
  });

  test('a hold overlapping the time between is listed; one lifted before the miss or placed after the make is not', () => {
    const items = [
      hold('active', D2),
      hold('lifted-inside', '2026-11-28T22:00:00.000Z', { status: 'lifted', lifted_at: D2 }),
      hold('lifted-before', '2026-11-20T22:00:00.000Z', { status: 'lifted', lifted_at: '2026-11-25T22:00:00.000Z' }),
      hold('expired-before', '2026-11-20T22:00:00.000Z', { status: 'expired', expires_at: '2026-11-30T22:00:00.000Z' }),
      hold('placed-after', D4),
      hold('other-athlete', D2, { athlete_id: 'ath-2' }),
    ];
    expect(holdsDuring(pair, items, 'ath-1').map((item) => item.hold_id)).toEqual(['active', 'lifted-inside']);
  });
});
