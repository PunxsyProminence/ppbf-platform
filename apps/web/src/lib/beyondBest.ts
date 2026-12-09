// GAIN-1 (CAP-G-013): after each missed attempt, the athlete's own best at the
// same thing recorded before that miss, and the first later attempt that went
// beyond it. Pure and read-only, over the attempt rows the coach attempt log
// already loaded for one athlete (GET /api/pilot/training-attempts, the
// existing gate). What happened, never why: no cause, score, rate, verdict or
// label, and no comparison with anyone else. Plan: docs/current/GAIN1_PLAN.md
// (OVERWATCH GO on #2532, P1 as recommended).
//
// RECOVER-1's rules, not new ones (src/lib/attemptRecovery.ts): which attempts
// are misses (buildRecoveryEntries), made / missed / measurement / partly done /
// disputed (classifyAttempt), "the same thing" (sameThingKey), harder or better
// by the stored direction (byDirection) and gym days (gymDaysBetween).
// - Best recorded before the miss, over attempts at the same thing before it:
//   the hardest target MADE, and the best RESULT of a made, missed or
//   measurement attempt (P1: a measurement counts toward the result, never as a
//   target made).
// - Beyond it: the first later attempt at the same thing that is a make at a
//   strictly harder target than that hardest target, or has a strictly better
//   result than that best result. Equal is not beyond.
// - Partly done and disputed attempts are neither a make nor a miss (RECOVER-1):
//   they set no best and do not go beyond one; they are listed in between.

import {
  buildRecoveryEntries,
  byDirection,
  classifyAttempt,
  gymDaysBetween,
  sameThingKey,
  type ClassifiedAttempt,
  type RecoveryAttemptRow,
} from './attemptRecovery';

export type BeyondWay = 'harder_target_made' | 'better_result' | 'both';

export interface BestBefore {
  /** The first attempt that made the hardest target before the miss. */
  hardestTargetMade: ClassifiedAttempt | null;
  /** The first attempt that recorded the best result before the miss. */
  bestResult: ClassifiedAttempt | null;
}

export interface BeyondBestEntry {
  miss: ClassifiedAttempt;
  best: BestBefore;
  /** The first later attempt beyond the best; null when none, or no best. */
  beyond: { attempt: ClassifiedAttempt; way: BeyondWay; attemptsLater: number; daysLater: number | null } | null;
  /** Attempts at the same thing after the miss and before the one beyond
   * (all of them since the miss when none is beyond), oldest first. */
  between: ClassifiedAttempt[];
}

const countsAsTargetMade = (attempt: ClassifiedAttempt) => attempt.outcome === 'made' && attempt.target !== null;
const countsAsResult = (attempt: ClassifiedAttempt) =>
  (attempt.outcome === 'made' || attempt.outcome === 'missed' || attempt.outcome === 'measurement') && attempt.achieved !== null;

// Strictly harder / better by the stored direction; false when either is missing.
const beats = (direction: string, a: number | null, b: number | null) => (byDirection(direction, a, b) ?? 0) > 0;

// RECOVER-1's placing order (buildRecoveryEntries): time, then attempt id. Used
// only to split the same-thing attempts around a miss; beyondBest.test.ts pins
// that the attempts after a miss are RECOVER-1's own next attempt and count.
function placedBefore(a: RecoveryAttemptRow, b: RecoveryAttemptRow): boolean {
  const byTime = Date.parse(a.attempted_at) - Date.parse(b.attempted_at);
  return byTime !== 0 ? byTime < 0 : a.attempt_id < b.attempt_id;
}

function bestBefore(earlier: readonly ClassifiedAttempt[], direction: string): BestBefore {
  let hardestTargetMade: ClassifiedAttempt | null = null;
  let bestResult: ClassifiedAttempt | null = null;
  for (const attempt of earlier) {
    if (countsAsTargetMade(attempt) && (!hardestTargetMade || beats(direction, attempt.target, hardestTargetMade.target))) {
      hardestTargetMade = attempt;
    }
    if (countsAsResult(attempt) && (!bestResult || beats(direction, attempt.achieved, bestResult.achieved))) {
      bestResult = attempt;
    }
  }
  return { hardestTargetMade, bestResult };
}

function wayBeyond(attempt: ClassifiedAttempt, best: BestBefore, direction: string): BeyondWay | null {
  const harder = countsAsTargetMade(attempt) && best.hardestTargetMade !== null
    && beats(direction, attempt.target, best.hardestTargetMade.target);
  const better = countsAsResult(attempt) && best.bestResult !== null
    && beats(direction, attempt.achieved, best.bestResult.achieved);
  if (harder && better) return 'both';
  if (harder) return 'harder_target_made';
  if (better) return 'better_result';
  return null;
}

/** One entry per missed attempt, newest miss first. Rows for any athlete
 * other than athleteId are left out first (as CHANGED-1 does). */
export function buildBeyondBestEntries(rows: readonly RecoveryAttemptRow[], athleteId: string): BeyondBestEntry[] {
  const own = rows.filter((row) => row.athlete_id == null || row.athlete_id === athleteId);
  // As RECOVER-1: a row whose time cannot be read cannot be placed.
  const placed = own
    .filter((row) => Number.isFinite(Date.parse(row.attempted_at)))
    .map(classifyAttempt)
    .sort((x, y) => (placedBefore(x.row, y.row) ? -1 : placedBefore(y.row, x.row) ? 1 : 0));

  return buildRecoveryEntries(own).map(({ miss }) => {
    const direction = miss.row.direction;
    const key = sameThingKey(miss.row);
    const same = placed.filter((attempt) => sameThingKey(attempt.row) === key);
    const earlier = same.filter((attempt) => placedBefore(attempt.row, miss.row));
    const later = same.filter((attempt) => placedBefore(miss.row, attempt.row));
    const best = bestBefore(earlier, direction);
    for (let index = 0; index < later.length; index += 1) {
      const way = wayBeyond(later[index], best, direction);
      if (way) {
        return {
          miss,
          best,
          beyond: {
            attempt: later[index],
            way,
            attemptsLater: index + 1,
            daysLater: gymDaysBetween(miss.row.attempted_at, later[index].row.attempted_at),
          },
          between: later.slice(0, index),
        };
      }
    }
    return { miss, best, beyond: null, between: later };
  });
}
