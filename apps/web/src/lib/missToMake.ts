// CHANGED-1 (CAP-G-017): after a missed attempt that was later made, what was
// recorded differently between the two, and what was recorded for the athlete
// in between. Pure and read-only, over records the coach already reads:
// the attempt rows the coach attempt log loaded (GET /api/pilot/training-attempts),
// the athlete's intervention executions (GET /api/pilot/coach/intervention-executions)
// and training holds (GET /api/pilot/training-holds). Differences in the
// records, never reasons: no cause, score, verdict or label. The plan is
// docs/current/CHANGED1_PLAN.md (OVERWATCH GO on #2526).
//
// The pairing is RECOVER-1's, not a new one: buildRecoveryEntries decides which
// miss was made again (same thing; a make at the same or a harder target, Q1 A
// on #2519). This module only reads its entries.

import { buildRecoveryEntries, classifyAttempt, type ClassifiedAttempt, type RecoveryAttemptRow } from './attemptRecovery';

export interface MissToMakeAttemptRow extends RecoveryAttemptRow {
  note?: string | null;
  recorded_by_role?: string | null;
}

export interface ExecutionRecord {
  execution_id: string;
  athlete_id: string;
  protocol_title: string | null;
  version: number;
  status: string;
  actual_start: string | null;
  actual_end: string | null;
  created_at: string;
}

export interface HoldRecord {
  hold_id: string;
  athlete_id: string;
  scope: string;
  status: string;
  placed_at: string;
  lifted_at: string | null;
  expires_at: string | null;
}

export type CompareKey = 'target' | 'result' | 'review' | 'recorder' | 'note';
export const COMPARE_KEYS: readonly CompareKey[] = ['target', 'result', 'review', 'recorder', 'note'];

export interface MissToMakePair {
  miss: ClassifiedAttempt;
  make: ClassifiedAttempt;
  daysBetween: number;
  /** Attempts at the same thing between the miss and the make, oldest first. */
  between: ClassifiedAttempt[];
  /** Attempts at anything else between the two. */
  otherBetween: number;
  /** true where the two attempts' records differ on that line. */
  differs: Record<CompareKey, boolean>;
}

/** The value each compared line reads from one attempt. */
export function compareValue(attempt: ClassifiedAttempt, key: CompareKey): string {
  const row = attempt.row as MissToMakeAttemptRow;
  switch (key) {
    case 'target': return attempt.target === null ? '' : String(attempt.target);
    case 'result': return attempt.achieved === null ? '' : String(attempt.achieved);
    case 'review': return row.review_state ?? '';
    case 'recorder': return row.recorded_by_role === 'organization_admin' ? 'admin' : row.recorded_by_role ?? '';
    case 'note': return (row.note ?? '').trim();
  }
}

// Time, then attempt id: the order buildRecoveryEntries places attempts in.
const instant = (row: RecoveryAttemptRow) => Date.parse(row.attempted_at);
function before(a: RecoveryAttemptRow, b: RecoveryAttemptRow): boolean {
  const byTime = instant(a) - instant(b);
  return byTime !== 0 ? byTime < 0 : a.attempt_id < b.attempt_id;
}

// The same five fields RECOVER-1 keys "the same thing" on (attemptRecovery.ts
// sameThingKey). Used only to list the attempts in between; missToMake.test.ts
// pins that their count is RECOVER-1's own attemptsLater - 1.
function sameThing(a: RecoveryAttemptRow, b: RecoveryAttemptRow): boolean {
  return (a.athlete_id ?? null) === (b.athlete_id ?? null) && a.metric_kind === b.metric_kind
    && a.direction === b.direction && a.context_type === b.context_type && (a.context_id ?? null) === (b.context_id ?? null);
}

/** One pair per miss that RECOVER-1 says was made again, newest miss first.
 * Rows for any athlete other than athleteId are left out first. */
export function buildMissToMakePairs(rows: readonly MissToMakeAttemptRow[], athleteId: string): MissToMakePair[] {
  const own = rows.filter((row) => row.athlete_id == null || row.athlete_id === athleteId);
  const placed = own.filter((row) => Number.isFinite(instant(row)));
  const pairs: MissToMakePair[] = [];
  for (const entry of buildRecoveryEntries(own)) {
    if (!entry.madeAgain) continue;
    const miss = entry.miss;
    const make = entry.madeAgain.attempt;
    const inside = placed.filter((row) => before(miss.row, row) && before(row, make.row));
    const between = inside.filter((row) => sameThing(row, miss.row)).sort((a, b) => (before(a, b) ? -1 : 1));
    const differs = {} as Record<CompareKey, boolean>;
    for (const key of COMPARE_KEYS) differs[key] = compareValue(miss, key) !== compareValue(make, key);
    pairs.push({
      miss,
      make,
      daysBetween: entry.madeAgain.daysLater,
      between: between.map(classifyAttempt),
      otherBetween: inside.length - between.length,
      differs,
    });
  }
  return pairs;
}

// A record overlaps the time between when it started on or before the make and
// has no recorded end, or ended on or after the miss. A start that is not
// known (null) never leaves a record out: only an end before the miss does. A
// start that cannot be read is treated as not known, and so is an end.
function overlaps(pair: MissToMakePair, start: string | null, end: string | null): boolean {
  const from = start === null ? NaN : Date.parse(start);
  if (Number.isFinite(from) && from > instant(pair.make.row)) return false;
  if (end === null) return true;
  const to = Date.parse(end);
  return !Number.isFinite(to) || to >= instant(pair.miss.row);
}

/** When an intervention's record says it started: actual_start, else when the
 * first version was recorded (startExecution writes the row at the start). A
 * correction is a new row (version > 1) whose created_at is the correction's
 * time, not the start, so without actual_start its start is not known: null.
 * (Reading the lineage's first row would be a new reader; this lane adds none.) */
export function executionStart(item: ExecutionRecord): string | null {
  if (item.actual_start) return item.actual_start;
  return item.version === 1 ? item.created_at : null;
}

/** The interventions recorded for this athlete during the time between. */
export function executionsDuring(pair: MissToMakePair, executions: readonly ExecutionRecord[], athleteId: string): ExecutionRecord[] {
  return executions.filter((item) => item.athlete_id === athleteId && item.status !== 'superseded'
    && overlaps(pair, executionStart(item), item.actual_end));
}

/** When a hold's recorded end is: its lift, or its expiry once it has expired. */
export function holdEnd(hold: HoldRecord): string | null {
  if (hold.lifted_at) return hold.lifted_at;
  return hold.status === 'expired' ? hold.expires_at : null;
}

/** The training holds recorded for this athlete during the time between. */
export function holdsDuring(pair: MissToMakePair, holds: readonly HoldRecord[], athleteId: string): HoldRecord[] {
  return holds.filter((hold) => hold.athlete_id === athleteId && overlaps(pair, hold.placed_at, holdEnd(hold)));
}
