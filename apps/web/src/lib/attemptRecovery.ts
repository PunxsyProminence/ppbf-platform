// RECOVER-1 (CAP-G-018, CAP-G-019): after each missed attempt, the next attempt
// at the same thing and how long it took to make one again. Read-only and pure:
// it reads only the attempt rows the coach attempt log already loaded for one
// athlete (GET /api/pilot/training-attempts, the existing gate) and says what
// happened, never why. No score, rate, average or comparison; nothing written.
//
// The rule (docs/current/RECOVER1_PLAN.md section 3; OVERWATCH GO on #2519):
// - made / missed is the EFFECTIVE verdict (a coach correction counts, a dispute
//   abstains), the verdict falseProgress.ts already counts. Where it is empty and
//   the effective target and achieved are both present, it is read from them by
//   the row's direction (the same comparison as trainingAttempts.computeMade).
// - a partly-done attempt is neither a make nor a miss (FAIL-1, Q2 A on #2495),
//   unless a coach has corrected it: the correction replaces the mark (ATTREAD-1);
//   so are a measurement (no target) and a disputed attempt. A neither attempt
//   still counts as an attempt in between.
// - "the same thing": same athlete, metric, direction, context type and context id.
// - Q1 A: only a make at the same target or a harder one (read by direction)
//   ends a recovery; an easier make counts as an attempt in between.

import { gymDayIso } from './gymTime';

export interface RecoveryAttemptRow {
  attempt_id: string;
  athlete_id?: string | null;
  context_type: string;
  context_id?: string | null;
  metric_kind: string;
  direction: string;
  attempted_at: string;
  review_state?: string | null;
  effective_target_value?: string | null;
  effective_achieved_value?: string | null;
  effective_made?: boolean | null;
  partial_held?: string | null;
  partial_did_not_hold?: string | null;
}

export type RecoveryOutcome = 'made' | 'missed' | 'measurement' | 'partly_done' | 'disputed';

export interface ClassifiedAttempt {
  row: RecoveryAttemptRow;
  outcome: RecoveryOutcome;
  target: number | null;
  achieved: number | null;
}

export interface RecoveryEntry {
  miss: ClassifiedAttempt;
  /** The first later attempt at the same thing, any outcome; null when none. */
  next: ClassifiedAttempt | null;
  /** The first later make at the same thing at the same or a harder target. */
  madeAgain: { attempt: ClassifiedAttempt; attemptsLater: number; daysLater: number } | null;
  /** Attempts at the same thing after the miss (all of them when not made again). */
  attemptsSince: number;
}

function toNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** made / missed / neither for one row, by the rule above. */
export function classifyAttempt(row: RecoveryAttemptRow): ClassifiedAttempt {
  const target = toNumber(row.effective_target_value);
  const achieved = toNumber(row.effective_achieved_value);
  const base = { row, target, achieved };
  // A coach's correction replaces the partly-done mark (ATTREAD-1).
  if (row.review_state !== 'corrected' && (row.partial_held != null || row.partial_did_not_hold != null)) return { ...base, outcome: 'partly_done' };
  if (row.review_state === 'disputed') return { ...base, outcome: 'disputed' };
  if (row.effective_made === true) return { ...base, outcome: 'made' };
  if (row.effective_made === false) return { ...base, outcome: 'missed' };
  if (target !== null && achieved !== null) {
    if (row.direction === 'at_least') return { ...base, outcome: achieved >= target ? 'made' : 'missed' };
    if (row.direction === 'at_most') return { ...base, outcome: achieved <= target ? 'made' : 'missed' };
  }
  return { ...base, outcome: 'measurement' };
}

export function sameThingKey(row: RecoveryAttemptRow): string {
  return JSON.stringify([row.athlete_id ?? null, row.metric_kind, row.direction, row.context_type, row.context_id ?? null]);
}

/** How a compares with b by the stored direction: positive when a is the
 * harder target or the better result (higher for at_least, lower for at_most),
 * 0 when equal, negative otherwise; null for a missing value or an unknown
 * direction. (GAIN-1 reads results with it too.) */
export function byDirection(direction: string, a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  if (direction === 'at_least') return Math.sign(a - b);
  if (direction === 'at_most') return Math.sign(b - a);
  return null;
}

/** A make at the same target as the miss, or a harder one read by direction. */
function atSameOrHarderTarget(make: ClassifiedAttempt, miss: ClassifiedAttempt): boolean {
  const comparison = byDirection(miss.row.direction, make.target, miss.target);
  return comparison !== null && comparison >= 0;
}

/** Whole gym calendar days between two instants (America/New_York). */
export function gymDaysBetween(earlier: string, later: string): number | null {
  const a = gymDayIso(earlier);
  const b = gymDayIso(later);
  if (!a || !b) return null;
  const utc = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(b) - utc(a)) / 86_400_000);
}

/** One entry per missed attempt, newest miss first. Input order does not matter. */
export function buildRecoveryEntries(rows: readonly RecoveryAttemptRow[]): RecoveryEntry[] {
  // Oldest first; an exact tie is ordered by attempt id so the order is stable.
  // A row whose time cannot be read cannot be placed, so it is left out.
  const ordered = rows
    .filter((row) => Number.isFinite(Date.parse(row.attempted_at)))
    .map(classifyAttempt)
    .sort((x, y) => {
      const byTime = Date.parse(x.row.attempted_at) - Date.parse(y.row.attempted_at);
      if (byTime !== 0) return byTime;
      return x.row.attempt_id < y.row.attempt_id ? -1 : x.row.attempt_id > y.row.attempt_id ? 1 : 0;
    });

  const entries: RecoveryEntry[] = [];
  ordered.forEach((miss, index) => {
    if (miss.outcome !== 'missed') return;
    const key = sameThingKey(miss.row);
    const later = ordered.slice(index + 1).filter((attempt) => sameThingKey(attempt.row) === key);
    const makeIndex = later.findIndex((attempt) => attempt.outcome === 'made' && atSameOrHarderTarget(attempt, miss));
    let madeAgain: RecoveryEntry['madeAgain'] = null;
    if (makeIndex >= 0) {
      const days = gymDaysBetween(miss.row.attempted_at, later[makeIndex].row.attempted_at);
      if (days !== null) madeAgain = { attempt: later[makeIndex], attemptsLater: makeIndex + 1, daysLater: days };
    }
    entries.push({ miss, next: later[0] ?? null, madeAgain, attemptsSince: later.length });
  });
  return entries.reverse();
}
