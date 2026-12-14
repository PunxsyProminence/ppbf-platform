// GAIN-1 named test (docs/current/GAIN1_PLAN.md section 6). After each missed
// attempt: the athlete's own best at the same thing recorded before it, and the
// first later attempt that went beyond that best -- from the rows the coach
// page already holds, by RECOVER-1's rules.

import { computeMade } from '@/src/server/pilot/trainingAttempts';

import { buildRecoveryEntries, type RecoveryAttemptRow } from './attemptRecovery';
import { buildBeyondBestEntries } from './beyondBest';

// trainingAttempts imports the database module; nothing here touches it.
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

let seq = 0;
let minute = 0;
// A reps attempt at the open floor, made or missed by its numbers as the server
// would compute it, unreviewed and unmarked, each a minute after the last.
function row(overrides: Partial<RecoveryAttemptRow> & { target?: string | null; achieved?: string | null } = {}): RecoveryAttemptRow {
  seq += 1;
  minute += 1;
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
    attempted_at: new Date(Date.UTC(2026, 11, 1, 17, minute)).toISOString(),
    review_state: null,
    effective_target_value: target,
    effective_achieved_value: achieved,
    effective_made: made,
    partial_held: null,
    partial_did_not_hold: null,
    ...rest,
  };
}

// The entry for one miss (a later miss has its own entry, newest first).
function entryFor(rows: RecoveryAttemptRow[], miss: RecoveryAttemptRow) {
  const entry = buildBeyondBestEntries(rows, 'ath-1').find((item) => item.miss.row.attempt_id === miss.attempt_id);
  if (!entry) throw new Error(`no entry for ${miss.attempt_id}`);
  return entry;
}

const ids = (attempts: { row: RecoveryAttemptRow }[]) => attempts.map((attempt) => attempt.row.attempt_id);

beforeEach(() => {
  seq = 0;
  minute = 0;
});

describe('buildBeyondBestEntries', () => {
  test('a harder target made after the miss goes beyond the hardest target made before it', () => {
    const before = row({ target: '9', achieved: '9' });
    const miss = row({ target: '10', achieved: '8' });
    const sameAgain = row({ target: '10', achieved: '9' }); // missed, result 9 equals the best: not beyond
    const harder = row({ target: '11', achieved: '11' });
    const entry = entryFor([harder, miss, sameAgain, before], miss);
    expect(entry.miss.row.attempt_id).toBe(miss.attempt_id);
    expect(entry.best.hardestTargetMade?.row.attempt_id).toBe(before.attempt_id);
    expect(entry.best.bestResult?.row.attempt_id).toBe(before.attempt_id);
    expect(entry.beyond?.attempt.row.attempt_id).toBe(harder.attempt_id);
    expect(entry.beyond?.way).toBe('both');
    expect(entry.beyond?.attemptsLater).toBe(2);
    expect(entry.beyond?.daysLater).toBe(0);
    expect(ids(entry.between)).toEqual([sameAgain.attempt_id]);
  });

  test('making the missed target again is not beyond when an earlier best was harder', () => {
    const before = row({ target: '12', achieved: '12' });
    const miss = row({ target: '13', achieved: '11' });
    const madeAgainEasier = row({ target: '12', achieved: '12' });
    const entry = entryFor([before, miss, madeAgainEasier], miss);
    expect(entry.beyond).toBeNull();
    expect(ids(entry.between)).toEqual([madeAgainEasier.attempt_id]);
  });

  test('a better result on a missed attempt goes beyond the best result (way: better result)', () => {
    const before = row({ target: '10', achieved: '10' });
    const miss = row({ target: '12', achieved: '9' });
    const betterMiss = row({ target: '12', achieved: '11' });
    const entry = entryFor([before, miss, betterMiss], miss);
    expect(entry.beyond?.attempt.row.attempt_id).toBe(betterMiss.attempt_id);
    expect(entry.beyond?.way).toBe('better_result');
    expect(entry.beyond?.attempt.outcome).toBe('missed');
  });

  test('at_most reads lower as harder and better (a time)', () => {
    const t = { metric_kind: 'time_seconds', direction: 'at_most' };
    const before = row({ ...t, target: '95', achieved: '94' });
    const miss = row({ ...t, target: '90', achieved: '92' });
    const slower = row({ ...t, target: '90', achieved: '96' });
    const faster = row({ ...t, target: '95', achieved: '93' }); // made, easier target, better time
    const entry = entryFor([before, miss, slower, faster], miss);
    expect(entry.best.hardestTargetMade?.target).toBe(95);
    expect(entry.best.bestResult?.achieved).toBe(94);
    expect(entry.beyond?.attempt.row.attempt_id).toBe(faster.attempt_id);
    expect(entry.beyond?.way).toBe('better_result');
    expect(ids(entry.between)).toEqual([slower.attempt_id]);
  });

  test('equal is not beyond; the first attempt that recorded the best is the one shown', () => {
    const first = row({ target: '10', achieved: '10' });
    const tie = row({ target: '10', achieved: '10' });
    const miss = row({ target: '11', achieved: '9' });
    const equal = row({ target: '10', achieved: '10' });
    const entry = entryFor([first, tie, miss, equal], miss);
    expect(entry.best.hardestTargetMade?.row.attempt_id).toBe(first.attempt_id);
    expect(entry.best.bestResult?.row.attempt_id).toBe(first.attempt_id);
    expect(entry.beyond).toBeNull();
  });

  test('disputed and partly done attempts set no best, are never beyond, and are listed in between', () => {
    const disputedBefore = row({ target: '20', achieved: '20', review_state: 'disputed', effective_made: null });
    const partlyBefore = row({ target: '15', achieved: '15', partial_held: 'feet', partial_did_not_hold: 'hands' });
    const before = row({ target: '9', achieved: '9' });
    const miss = row({ target: '10', achieved: '8' });
    const disputedAfter = row({ target: '30', achieved: '30', review_state: 'disputed', effective_made: null });
    const partlyAfter = row({ target: '25', achieved: '25', partial_held: 'feet', partial_did_not_hold: null });
    const beyond = row({ target: '10', achieved: '10' });
    const entry = entryFor([disputedBefore, partlyBefore, before, miss, disputedAfter, partlyAfter, beyond], miss);
    expect(entry.best.hardestTargetMade?.row.attempt_id).toBe(before.attempt_id);
    expect(entry.best.bestResult?.row.attempt_id).toBe(before.attempt_id);
    expect(entry.beyond?.attempt.row.attempt_id).toBe(beyond.attempt_id);
    expect(entry.beyond?.attemptsLater).toBe(3);
    expect(ids(entry.between)).toEqual([disputedAfter.attempt_id, partlyAfter.attempt_id]);
    expect(entry.between.map((attempt) => attempt.outcome)).toEqual(['disputed', 'partly_done']);
  });

  test('P1: a measurement counts toward the best result and can go beyond it, never as a target made', () => {
    const measuredBefore = row({ target: null, achieved: '12' });
    const miss = row({ target: '10', achieved: '8' });
    const measuredAfter = row({ target: null, achieved: '13' });
    const entry = entryFor([measuredBefore, miss, measuredAfter], miss);
    expect(entry.best.hardestTargetMade).toBeNull();
    expect(entry.best.bestResult?.row.attempt_id).toBe(measuredBefore.attempt_id);
    expect(entry.beyond?.attempt.row.attempt_id).toBe(measuredAfter.attempt_id);
    expect(entry.beyond?.way).toBe('better_result');
  });

  test('no best before the miss: nothing to go beyond, and every attempt since is listed', () => {
    const miss = row({ target: '10', achieved: '8' });
    const made = row({ target: '12', achieved: '12' });
    const entry = entryFor([miss, made], miss);
    expect(entry.best).toEqual({ hardestTargetMade: null, bestResult: null });
    expect(entry.beyond).toBeNull();
    expect(ids(entry.between)).toEqual([made.attempt_id]);
  });

  test("only the same thing counts, and another athlete's rows are left out", () => {
    const before = row({ target: '9', achieved: '9' });
    const miss = row({ target: '10', achieved: '8' });
    const otherAthlete = row({ athlete_id: 'ath-2', target: '20', achieved: '20' });
    const otherMetric = row({ metric_kind: 'rounds', target: '20', achieved: '20' });
    const otherContext = row({ context_type: 'session', target: '20', achieved: '20' });
    const otherContextId = row({ context_id: 'ctx-9', target: '20', achieved: '20' });
    const otherDirection = row({ direction: 'at_most', target: '1', achieved: '1' });
    const entries = buildBeyondBestEntries(
      [before, miss, otherAthlete, otherMetric, otherContext, otherContextId, otherDirection], 'ath-1');
    expect(entries).toHaveLength(1);
    expect(entries[0].beyond).toBeNull();
    expect(entries[0].between).toEqual([]);
    expect(buildBeyondBestEntries([row({ athlete_id: 'ath-2' })], 'ath-1')).toEqual([]);
  });

  test('coach-corrected values are the ones read', () => {
    const before = row({ target: '9', achieved: '9' });
    const miss = row({ target: '10', achieved: '8' });
    // The athlete logged 12; the coach corrected it to 9 (the effective value): not beyond.
    const corrected = row({ target: '10', achieved: '9', review_state: 'corrected', effective_made: false });
    const entry = entryFor([before, miss, corrected], miss);
    expect(entry.beyond).toBeNull();
  });

  test('days are gym calendar days (America/New_York), not UTC days', () => {
    const before = row({ target: '9', achieved: '9', attempted_at: '2026-12-01T15:00:00.000Z' });
    const miss = row({ target: '10', achieved: '8', attempted_at: '2026-12-01T16:00:00.000Z' });
    // 03:30 UTC on Dec 4 is still Dec 3 at the gym: two gym days later.
    const beyond = row({ target: '11', achieved: '11', attempted_at: '2026-12-04T03:30:00.000Z' });
    const entry = entryFor([before, miss, beyond], miss);
    expect(entry.beyond?.daysLater).toBe(2);
  });

  test("each miss is RECOVER-1's, and the attempts after it are RECOVER-1's own next attempt and count", () => {
    const rows = [
      row({ target: '9', achieved: '9' }),
      row({ target: '10', achieved: '8' }),
      row({ target: null, achieved: '9' }),
      row({ target: '10', achieved: '7', partial_held: 'x' }),
      row({ target: '11', achieved: '10' }),
      row({ target: '10', achieved: '10', attempted_at: 'not a time' }),
      row({ metric_kind: 'rounds', target: '3', achieved: '2' }),
      row({ target: '12', achieved: '12' }),
    ];
    const recovery = buildRecoveryEntries(rows);
    const entries = buildBeyondBestEntries(rows, 'ath-1');
    expect(entries.map((entry) => entry.miss.row.attempt_id)).toEqual(recovery.map((entry) => entry.miss.row.attempt_id));
    entries.forEach((entry, index) => {
      const after = entry.beyond ? [...entry.between, entry.beyond.attempt] : entry.between;
      expect(after[0]?.row.attempt_id ?? null).toBe(recovery[index].next?.row.attempt_id ?? null);
      if (!entry.beyond) expect(after).toHaveLength(recovery[index].attemptsSince);
      else expect(after.length).toBeLessThanOrEqual(recovery[index].attemptsSince);
    });
  });
});
