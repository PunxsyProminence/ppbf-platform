// RECOVER-1 named test (docs/current/RECOVER1_PLAN.md section 9). The rule that
// says, after each missed attempt, the next attempt at the same thing and how
// long it took to make one again -- from the rows the coach page already holds.

import { computeMade, DEFAULT_DIRECTION, type AttemptMetricKind } from '@/src/server/pilot/trainingAttempts';

import { buildRecoveryEntries, classifyAttempt, gymDaysBetween, type RecoveryAttemptRow } from './attemptRecovery';

// trainingAttempts imports the database module; nothing here touches it.
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

let seq = 0;
// A reps attempt at the open floor, made or missed by its numbers as the server
// would compute it, unreviewed and unmarked, unless overridden.
function row(overrides: Partial<RecoveryAttemptRow> & { target?: string | null; achieved?: string | null } = {}): RecoveryAttemptRow {
  seq += 1;
  const { target = '10', achieved = '8', ...rest } = overrides;
  const direction = rest.direction ?? 'at_least';
  const made = target === null || achieved === null
    ? null
    : computeMade(Number(target), Number(achieved), direction as 'at_least' | 'at_most');
  return {
    attempt_id: `att-${String(seq).padStart(3, '0')}`,
    athlete_id: 'ath-1',
    context_type: 'open_floor',
    context_id: null,
    metric_kind: 'reps',
    direction,
    attempted_at: '2026-12-01T17:00:00.000Z',
    review_state: null,
    effective_target_value: target,
    effective_achieved_value: achieved,
    effective_made: made,
    partial_held: null,
    partial_did_not_hold: null,
    ...rest,
  };
}

const at = (iso: string) => ({ attempted_at: iso });

describe('RECOVER-1 attemptRecovery', () => {
  test('1. a miss then a make at the same thing: next is the make, 1 attempt, same day', () => {
    const miss = row({ ...at('2026-12-03T21:10:00Z'), achieved: '8' });
    const make = row({ ...at('2026-12-03T21:12:00Z'), achieved: '10' });
    const [entry, ...rest] = buildRecoveryEntries([make, miss]);
    expect(rest).toHaveLength(0);
    expect(entry.miss.row.attempt_id).toBe(miss.attempt_id);
    expect(entry.next?.row.attempt_id).toBe(make.attempt_id);
    expect(entry.madeAgain).toMatchObject({ attemptsLater: 1, daysLater: 0 });
    expect(entry.madeAgain?.attempt.row.attempt_id).toBe(make.attempt_id);
  });

  test('2. miss, miss, make two gym days later: each miss has its own entry', () => {
    const first = row({ ...at('2026-12-01T17:00:00Z'), achieved: '8' });
    const second = row({ ...at('2026-12-02T17:00:00Z'), achieved: '9' });
    const make = row({ ...at('2026-12-03T17:00:00Z'), achieved: '11' });
    const entries = buildRecoveryEntries([make, second, first]);
    expect(entries.map((e) => e.miss.row.attempt_id)).toEqual([second.attempt_id, first.attempt_id]);
    const [forSecond, forFirst] = entries;
    expect(forFirst.next?.row.attempt_id).toBe(second.attempt_id);
    expect(forFirst.next?.outcome).toBe('missed');
    expect(forFirst.madeAgain).toMatchObject({ attemptsLater: 2, daysLater: 2 });
    expect(forSecond.madeAgain).toMatchObject({ attemptsLater: 1, daysLater: 1 });
  });

  test('3. direction: times are at_most, the rest at_least, and the reading agrees with computeMade', () => {
    const t92 = classifyAttempt({ ...row({ metric_kind: 'time_seconds', direction: 'at_most', target: '90', achieved: '92' }), effective_made: null });
    const t89 = classifyAttempt({ ...row({ metric_kind: 'time_seconds', direction: 'at_most', target: '90', achieved: '89' }), effective_made: null });
    expect(t92.outcome).toBe('missed');
    expect(t89.outcome).toBe('made');
    const r8 = classifyAttempt({ ...row({ target: '10', achieved: '8' }), effective_made: null });
    const r10 = classifyAttempt({ ...row({ target: '10', achieved: '10' }), effective_made: null });
    expect(r8.outcome).toBe('missed');
    expect(r10.outcome).toBe('made');

    // For every metric at its default direction, the stored verdict and the
    // fallback reading (verdict emptied) give the same answer as computeMade.
    for (const metric of Object.keys(DEFAULT_DIRECTION) as AttemptMetricKind[]) {
      const direction = DEFAULT_DIRECTION[metric];
      for (const [target, achieved] of [['10', '8'], ['10', '10'], ['10', '12']]) {
        const expected = computeMade(Number(target), Number(achieved), direction) ? 'made' : 'missed';
        const stored = row({ metric_kind: metric, direction, target, achieved });
        expect(classifyAttempt(stored).outcome).toBe(expected);
        expect(classifyAttempt({ ...stored, effective_made: null }).outcome).toBe(expected);
      }
    }

    // A miss on time is recovered by a faster time, not a slower one.
    const miss = row({ metric_kind: 'time_seconds', direction: 'at_most', target: '90', achieved: '92', ...at('2026-12-01T17:00:00Z') });
    const slower = row({ metric_kind: 'time_seconds', direction: 'at_most', target: '90', achieved: '95', ...at('2026-12-01T17:05:00Z') });
    const faster = row({ metric_kind: 'time_seconds', direction: 'at_most', target: '90', achieved: '88', ...at('2026-12-01T17:10:00Z') });
    const [forSlower, forMiss] = buildRecoveryEntries([miss, slower, faster]);
    expect(forMiss.madeAgain).toMatchObject({ attemptsLater: 2, daysLater: 0 });
    expect(forMiss.madeAgain?.attempt.row.attempt_id).toBe(faster.attempt_id);
    expect(forSlower.miss.row.attempt_id).toBe(slower.attempt_id);
  });

  test('4. corrected, disputed, partly done and measured follow the effective verdict and the partial rule', () => {
    // Corrected to a make: raw made false is not read; effective made true is.
    // The rows carry the source fields too (as the attempts GET returns them);
    // a reader of the raw fields would get these wrong.
    const raw = (made: boolean, achieved: string) => ({ made, target_value: '10', achieved_value: achieved });
    const corrected = classifyAttempt({ ...row({ achieved: '8' }), ...raw(false, '8'), review_state: 'corrected', effective_achieved_value: '10', effective_made: true } as RecoveryAttemptRow);
    expect(corrected.outcome).toBe('made');
    // Corrected to a miss.
    const correctedMiss = classifyAttempt({ ...row({ achieved: '10' }), ...raw(true, '10'), review_state: 'corrected', effective_achieved_value: '8', effective_made: false } as RecoveryAttemptRow);
    expect(correctedMiss.outcome).toBe('missed');
    // Disputed: the view empties target, achieved and verdict.
    const disputed = classifyAttempt({ ...row(), ...raw(false, '8'), review_state: 'disputed', effective_target_value: null, effective_achieved_value: null, effective_made: null } as RecoveryAttemptRow);
    expect(disputed.outcome).toBe('disputed');
    // Partly done: the server's made stays as computed (false here) -- still neither.
    const partly = classifyAttempt({ ...row({ achieved: '8' }), partial_held: 'feet', partial_did_not_hold: 'hands' });
    expect(partly.outcome).toBe('partly_done');
    // A partly-done attempt whose numbers would read as a make is also neither.
    expect(classifyAttempt({ ...row({ achieved: '12' }), partial_held: 'a', partial_did_not_hold: 'b' }).outcome).toBe('partly_done');
    // Measured: no target, no verdict.
    expect(classifyAttempt(row({ target: null, achieved: '7' })).outcome).toBe('measurement');

    // None of them is listed as a miss; each counts as an attempt in between and
    // none ends a recovery.
    const miss = row({ ...at('2026-12-01T17:00:00Z'), achieved: '8' });
    const p = { ...row({ ...at('2026-12-01T17:01:00Z'), achieved: '12' }), partial_held: 'a', partial_did_not_hold: 'b' };
    const d = { ...row({ ...at('2026-12-01T17:02:00Z'), achieved: '12' }), review_state: 'disputed', effective_target_value: null, effective_achieved_value: null, effective_made: null };
    const m = row({ ...at('2026-12-01T17:03:00Z'), target: null, achieved: '12' });
    const pMiss = { ...row({ ...at('2026-12-01T17:04:00Z'), achieved: '5' }), partial_held: 'a', partial_did_not_hold: 'b' };
    const entries = buildRecoveryEntries([miss, p, d, m, pMiss]);
    expect(entries.map((e) => e.miss.row.attempt_id)).toEqual([miss.attempt_id]);
    expect(entries[0].next?.outcome).toBe('partly_done');
    expect(entries[0].madeAgain).toBeNull();
    expect(entries[0].attemptsSince).toBe(4);

    const make = row({ ...at('2026-12-02T17:00:00Z'), achieved: '10' });
    const [after] = buildRecoveryEntries([miss, p, d, m, pMiss, make]);
    expect(after.madeAgain).toMatchObject({ attemptsLater: 5, daysLater: 1 });
  });

  test('4b. ATTREAD-1: a coach correction replaces the partly-done mark', () => {
    const partial = { partial_held: 'a', partial_did_not_hold: 'b' };
    expect(classifyAttempt({ ...row({ achieved: '12' }), ...partial, review_state: 'corrected' }).outcome).toBe('made');
    expect(classifyAttempt({ ...row({ achieved: '5' }), ...partial, review_state: 'corrected' }).outcome).toBe('missed');
    expect(classifyAttempt({ ...row({ target: null, achieved: '7' }), ...partial, review_state: 'corrected' }).outcome).toBe('measurement');
    // Confirmed is not a correction: still partly done.
    expect(classifyAttempt({ ...row({ achieved: '12' }), ...partial, review_state: 'confirmed' }).outcome).toBe('partly_done');
  });

  test('5. a different context type, context id, metric or athlete is not the same thing', () => {
    const miss = row({ ...at('2026-12-01T17:00:00Z'), context_type: 'session', context_id: 'ses-1' });
    const otherId = row({ ...at('2026-12-01T17:01:00Z'), context_type: 'session', context_id: 'ses-2', achieved: '12' });
    const otherType = row({ ...at('2026-12-01T17:02:00Z'), context_type: 'open_floor', context_id: null, achieved: '12' });
    const otherMetric = row({ ...at('2026-12-01T17:03:00Z'), context_type: 'session', context_id: 'ses-1', metric_kind: 'rounds', achieved: '12' });
    const otherAthlete = row({ ...at('2026-12-01T17:04:00Z'), context_type: 'session', context_id: 'ses-1', athlete_id: 'ath-2', achieved: '12' });
    const [entry] = buildRecoveryEntries([miss, otherId, otherType, otherMetric, otherAthlete]);
    expect(entry.next).toBeNull();
    expect(entry.madeAgain).toBeNull();
    expect(entry.attemptsSince).toBe(0);

    const same = row({ ...at('2026-12-01T17:05:00Z'), context_type: 'session', context_id: 'ses-1', achieved: '12' });
    const [joined] = buildRecoveryEntries([miss, otherId, otherType, otherMetric, otherAthlete, same]);
    expect(joined.madeAgain?.attempt.row.attempt_id).toBe(same.attempt_id);
    expect(joined.madeAgain?.attemptsLater).toBe(1);
  });

  test('6. Q1 A: an easier make does not end a recovery; the same or a harder target does', () => {
    const miss = row({ ...at('2026-12-01T17:00:00Z'), target: '10', achieved: '8' });
    const easier = row({ ...at('2026-12-01T17:01:00Z'), target: '8', achieved: '8' });
    const [onlyEasier] = buildRecoveryEntries([miss, easier]);
    expect(onlyEasier.next?.outcome).toBe('made');
    expect(onlyEasier.madeAgain).toBeNull();
    expect(onlyEasier.attemptsSince).toBe(1);

    const harder = row({ ...at('2026-12-01T17:02:00Z'), target: '12', achieved: '12' });
    const [withHarder] = buildRecoveryEntries([miss, easier, harder]);
    expect(withHarder.madeAgain).toMatchObject({ attemptsLater: 2, daysLater: 0 });

    // at_most: a longer allowed time is easier, a shorter one harder.
    const tMiss = row({ ...at('2026-12-01T17:00:00Z'), metric_kind: 'time_seconds', direction: 'at_most', target: '90', achieved: '92' });
    const tEasier = row({ ...at('2026-12-01T17:01:00Z'), metric_kind: 'time_seconds', direction: 'at_most', target: '100', achieved: '95' });
    const tHarder = row({ ...at('2026-12-01T17:02:00Z'), metric_kind: 'time_seconds', direction: 'at_most', target: '85', achieved: '84' });
    const [tEntry] = buildRecoveryEntries([tMiss, tEasier]);
    expect(tEntry.madeAgain).toBeNull();
    const [tEntry2] = buildRecoveryEntries([tMiss, tEasier, tHarder]);
    expect(tEntry2.madeAgain?.attempt.row.attempt_id).toBe(tHarder.attempt_id);
    expect(tEntry2.madeAgain?.attemptsLater).toBe(2);

    // Same target.
    const same = row({ ...at('2026-12-01T17:03:00Z'), target: '10', achieved: '10' });
    const [withSame] = buildRecoveryEntries([miss, easier, same]);
    expect(withSame.madeAgain?.attempt.row.attempt_id).toBe(same.attempt_id);
  });

  test('7. not made again yet, and no later attempt at all', () => {
    const miss = row({ ...at('2026-12-01T17:00:00Z') });
    const again = row({ ...at('2026-12-02T17:00:00Z'), achieved: '9' });
    const entries = buildRecoveryEntries([miss, again]);
    const forFirst = entries.find((e) => e.miss.row.attempt_id === miss.attempt_id)!;
    expect(forFirst.madeAgain).toBeNull();
    expect(forFirst.attemptsSince).toBe(1);
    const forLast = entries.find((e) => e.miss.row.attempt_id === again.attempt_id)!;
    expect(forLast.next).toBeNull();
    expect(forLast.madeAgain).toBeNull();
    expect(forLast.attemptsSince).toBe(0);
    expect(buildRecoveryEntries([])).toEqual([]);
    expect(buildRecoveryEntries([row({ achieved: '12' })])).toEqual([]);
  });

  test('8. days are gym calendar days (America/New_York), not 24-hour periods', () => {
    // 23:30 and 00:30 the next gym day (EST is UTC-5): one day apart.
    expect(gymDaysBetween('2026-12-02T04:30:00Z', '2026-12-02T05:30:00Z')).toBe(1);
    // 00:30 and 23:30 the same gym day: same day, though 23 hours apart.
    expect(gymDaysBetween('2026-12-02T05:30:00Z', '2026-12-03T04:30:00Z')).toBe(0);
    const miss = row({ ...at('2026-12-02T04:30:00Z') });
    const make = row({ ...at('2026-12-02T05:30:00Z'), achieved: '10' });
    expect(buildRecoveryEntries([miss, make])[0].madeAgain?.daysLater).toBe(1);
  });

  test('5b. direction is part of the key; numbers are compared as numbers', () => {
    const miss = row({ ...at('2026-12-01T17:00:00Z'), metric_kind: 'time_seconds', direction: 'at_most', target: '90', achieved: '92' });
    const otherDirection = row({ ...at('2026-12-01T17:01:00Z'), metric_kind: 'time_seconds', direction: 'at_least', target: '90', achieved: '95' });
    const [entry] = buildRecoveryEntries([miss, otherDirection]).filter((e) => e.miss.row.attempt_id === miss.attempt_id);
    expect(entry.next).toBeNull();
    // "10.0" is the same target as "10".
    const rMiss = row({ ...at('2026-12-01T17:00:00Z'), target: '10', achieved: '8' });
    const rMake = row({ ...at('2026-12-01T17:01:00Z'), target: '10.0', achieved: '10.0' });
    expect(buildRecoveryEntries([rMiss, rMake])[0].madeAgain?.attemptsLater).toBe(1);
    // Partly done and disputed together: still neither.
    expect(classifyAttempt({ ...row({ achieved: '12' }), review_state: 'disputed', effective_made: null, partial_held: 'a', partial_did_not_hold: 'b' }).outcome)
      .toBe('partly_done');
  });

  test('8b. gym days across the spring and autumn clock changes', () => {
    // 2026-03-08 02:00 EST -> EDT. 23:30 EST on Mar 7 to 00:30 EDT on Mar 9: 2 days.
    expect(gymDaysBetween('2026-03-08T04:30:00Z', '2026-03-09T04:30:00Z')).toBe(2);
    // 2026-11-01 02:00 EDT -> EST. 00:30 EDT Nov 1 to 23:30 EST Nov 1: same day (24 hours apart).
    expect(gymDaysBetween('2026-11-01T04:30:00Z', '2026-11-02T04:30:00Z')).toBe(0);
  });

  test('9. input order does not matter; an exact tie is ordered by attempt id', () => {
    const miss = row({ ...at('2026-12-01T17:00:00Z') });
    const a = row({ ...at('2026-12-01T17:05:00Z'), achieved: '9' });
    const b = row({ ...at('2026-12-01T17:05:00Z'), achieved: '10' });
    const forward = buildRecoveryEntries([miss, a, b]);
    const backward = buildRecoveryEntries([b, a, miss]);
    expect(backward).toEqual(forward);
    const forMiss = forward.find((e) => e.miss.row.attempt_id === miss.attempt_id)!;
    expect(forMiss.next?.row.attempt_id).toBe(a.attempt_id < b.attempt_id ? a.attempt_id : b.attempt_id);
    expect(forMiss.madeAgain).toMatchObject({ attemptsLater: 2 });
  });
});
