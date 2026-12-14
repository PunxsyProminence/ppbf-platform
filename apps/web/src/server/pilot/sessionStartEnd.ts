import { GYM_TIME_ZONE, gymDayIso } from '@/src/lib/gymTime';

import { query } from './db';
import { MIN_ATTEMPTS_PER_SIDE } from './falseProgress';
import type { AttemptDirection } from './trainingAttempts';

// Start and end of a session (lane FATIGUE-1, CAP-D-021; plan
// docs/current/FATIGUE1_PLAN.md, OVERWATCH GO on #2520). For ONE athlete, the
// first 3 and the last 3 attempts of one measure in one session, side by side
// (first and last as LOGGED: attempted_at is when the attempt was saved),
// read the right way round for each attempt's stored direction. It says what
// changed, never why: no score, no grade, no label of the athlete, no fatigue
// verdict. It stores nothing and changes nothing.
//
// One session (OVERWATCH Q = A): attempts logged with context 'session',
// grouped by their recorded session id where one exists; otherwise, since no
// screen records one today, by the gym calendar day -- and the answer says
// which, so a gym-day group never reads as one named session.
//
// The minimum is the transfer check's: 3 attempts a side
// (falseProgress.MIN_ATTEMPTS_PER_SIDE), so 6 in one group. Fewer, and one off
// attempt decides the reading. Attempts in the middle are counted, not compared.
//
// Reads the EFFECTIVE interpretation (BASE-06), as every attempt reader does:
// a correction's values count; a disputed attempt has no effective values (the
// view nulls them only for a dispute) and is left out and counted. A partly-done
// attempt keeps its value but is neither met nor missed (FAIL-1, the transfer
// check's rule).
//
// One athlete at a time, their own attempts only, org-scoped. NO cross-athlete
// read or comparison (trainingAttempts.ts header). The caller checks who may
// ask (the route: staff roles + assertActorCanAccessAthlete).

export const START_END_SIDE = MIN_ATTEMPTS_PER_SIDE;
export const START_END_MIN_ATTEMPTS = START_END_SIDE * 2;
export const START_END_PERIOD_DAYS = [30, 60, 90] as const;
export type StartEndPeriodDays = (typeof START_END_PERIOD_DAYS)[number];
// The transfer check's window (falseProgress.TRANSFER_WINDOW_DAYS), as the plan names.
export const START_END_DEFAULT_DAYS: StartEndPeriodDays = 60;
export const START_END_READ_LIMIT = 2000;

export function isStartEndPeriodDays(value: number): value is StartEndPeriodDays {
  return (START_END_PERIOD_DAYS as readonly number[]).includes(value);
}

/** The only columns read. No note, review reason, partial text, recorder,
 * name or id is selected, so none can reach the answer. */
export interface StartEndRow {
  attempted_at: string | Date;
  context_id: string | null;
  metric_kind: string;
  direction: AttemptDirection;
  effective_target_value: string | null;
  effective_achieved_value: string | null;
  effective_made: boolean | null;
  partly_done: boolean;
}

export type StartEndOutcome = 'met' | 'missed' | 'partly_done' | 'no_target';
export type StartEndReading = 'better' | 'same' | 'not_as_good';

export interface StartEndAttempt {
  attempted_at: string;
  achieved: number;
  target: number | null;
  outcome: StartEndOutcome;
}

export interface StartEndSideTally {
  met: number;
  /** Attempts with a target and no partly-done mark: the ones that can be met or missed. */
  targeted: number;
}

export interface StartEndComparison {
  grouped_by: 'recorded_session' | 'gym_day';
  /** The gym day of the group's first attempt (YYYY-MM-DD). */
  gym_day: string;
  metric_kind: string;
  direction: AttemptDirection;
  /** Attempts with a value in the group (first, middle and last). */
  attempt_count: number;
  disputed_count: number;
  partly_done_count: number;
  first: StartEndAttempt[];
  last: StartEndAttempt[];
  first_average: number;
  last_average: number;
  /** last_average - first_average. */
  difference: number;
  reading: StartEndReading;
  first_tally: StartEndSideTally;
  last_tally: StartEndSideTally;
  targets_differ: boolean;
}

export interface StartEndReadout {
  days: StartEndPeriodDays;
  comparisons: StartEndComparison[];
  /** Groups with at least one attempt but fewer than 6 with a value. */
  too_small_groups: number;
  /** True when the read hit START_END_READ_LIMIT, so older attempts were not read. */
  read_full: boolean;
}

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function outcomeOf(row: StartEndRow): StartEndOutcome {
  if (row.partly_done) return 'partly_done';
  if (row.effective_made === null) return 'no_target';
  return row.effective_made ? 'met' : 'missed';
}

function attemptOut(row: StartEndRow): StartEndAttempt {
  return {
    attempted_at: iso(row.attempted_at),
    achieved: Number(row.effective_achieved_value),
    target: row.effective_target_value === null ? null : Number(row.effective_target_value),
    outcome: outcomeOf(row),
  };
}

function tally(side: StartEndAttempt[]): StartEndSideTally {
  const counted = side.filter((a) => a.outcome === 'met' || a.outcome === 'missed');
  return { met: counted.filter((a) => a.outcome === 'met').length, targeted: counted.length };
}

function average(side: StartEndAttempt[]): number {
  return round6(side.reduce((sum, a) => sum + a.achieved, 0) / side.length);
}

/** at_least: higher is better. at_most (times): lower is better. */
export function readingOf(direction: AttemptDirection, difference: number): StartEndReading {
  if (difference === 0) return 'same';
  const higherIsBetter = direction === 'at_least';
  return (difference > 0) === higherIsBetter ? 'better' : 'not_as_good';
}

/** Which session an attempt belongs to: its recorded session id, else its gym day. */
function sessionOf(row: StartEndRow): { key: string; recorded: boolean } {
  const recordedId = row.context_id?.trim() ? row.context_id.trim() : null;
  return recordedId !== null
    ? { key: `id:${recordedId}`, recorded: true }
    : { key: `day:${gymDayIso(row.attempted_at) ?? ''}`, recorded: false };
}

/** Pure: groups one athlete's session attempts and compares the first and last
 * three of each group that has enough. Exported for tests. */
export function compareStartEnd(rows: readonly StartEndRow[]): {
  comparisons: StartEndComparison[];
  too_small_groups: number;
} {
  const groups = new Map<string, { recorded: boolean; rows: StartEndRow[] }>();
  for (const row of rows) {
    const session = sessionOf(row);
    // Direction is part of the key: two directions are never mixed.
    const key = JSON.stringify([session.key, row.metric_kind, row.direction]);
    const group = groups.get(key) ?? { recorded: session.recorded, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const found: Array<{ sortAt: number; comparison: StartEndComparison }> = [];
  let tooSmall = 0;
  for (const group of groups.values()) {
    const ordered = group.rows
      .map((row, index) => ({ row, index, at: new Date(row.attempted_at).getTime() }))
      .sort((a, b) => a.at - b.at || b.index - a.index) // rows arrive newest first
      .map((entry) => entry.row);
    const disputed = ordered.filter((row) => row.effective_achieved_value === null);
    const valued = ordered.filter((row) => row.effective_achieved_value !== null);
    if (valued.length < START_END_MIN_ATTEMPTS) {
      tooSmall += 1;
      continue;
    }
    const first = valued.slice(0, START_END_SIDE).map(attemptOut);
    const last = valued.slice(-START_END_SIDE).map(attemptOut);
    const firstAverage = average(first);
    const lastAverage = average(last);
    const difference = round6(lastAverage - firstAverage);
    const targets = new Set([...first, ...last].map((a) => (a.target === null ? 'none' : String(a.target))));
    const head = valued[0];
    found.push({ sortAt: new Date(valued[valued.length - 1].attempted_at).getTime(), comparison: {
      grouped_by: group.recorded ? 'recorded_session' : 'gym_day',
      gym_day: gymDayIso(head.attempted_at) ?? '',
      metric_kind: head.metric_kind,
      direction: head.direction,
      attempt_count: valued.length,
      disputed_count: disputed.length,
      partly_done_count: valued.filter((row) => row.partly_done).length,
      first,
      last,
      first_average: firstAverage,
      last_average: lastAverage,
      difference,
      reading: readingOf(head.direction, difference),
      first_tally: tally(first),
      last_tally: tally(last),
      targets_differ: targets.size > 1,
    } });
  }

  found.sort((a, b) => b.sortAt - a.sortAt || a.comparison.metric_kind.localeCompare(b.comparison.metric_kind));
  return {
    comparisons: found.map((entry) => entry.comparison),
    too_small_groups: tooSmall,
  };
}

/** One athlete's session attempts over the period, compared start to end. */
export async function getSessionStartEnd(
  organizationId: string,
  athleteId: string,
  days: StartEndPeriodDays = START_END_DEFAULT_DAYS,
): Promise<StartEndReadout> {
  const rows = await query<StartEndRow>(
    `select v.attempted_at, v.context_id, v.metric_kind, v.direction,
       v.effective_target_value::text as effective_target_value,
       v.effective_achieved_value::text as effective_achieved_value,
       v.effective_made,
       exists (select 1 from pilot.training_attempt_partials p
                where p.organization_id = v.organization_id and p.attempt_id = v.attempt_id)
              -- A coach's correction replaces the partly-done mark (ATTREAD-1).
              and v.review_state is distinct from 'corrected' as partly_done
     from pilot.v_training_attempts_effective v
     where v.organization_id = $1 and v.athlete_id = $2
       and v.context_type = 'session'
       -- From the gym's midnight N days ago, so the oldest day is read whole.
       and v.attempted_at >= ((now() at time zone '${GYM_TIME_ZONE}')::date - $3::int)::timestamp
                             at time zone '${GYM_TIME_ZONE}'
     order by v.attempted_at desc, v.attempt_id desc
     limit $4`,
    // One row past the limit says whether the limit was hit; that row is not used.
    [organizationId, athleteId, days, START_END_READ_LIMIT + 1],
  );
  // A full read may have cut the oldest session read partway through, so its
  // "first 3" would not be its start: that session is left out entirely.
  const readFull = rows.length > START_END_READ_LIMIT;
  const used = readFull ? rows.slice(0, START_END_READ_LIMIT) : rows;
  const cut = readFull ? sessionOf(used[used.length - 1]).key : null;
  const kept = cut === null ? used : used.filter((row) => sessionOf(row).key !== cut);
  const { comparisons, too_small_groups } = compareStartEnd(kept);
  return { days, comparisons, too_small_groups, read_full: readFull };
}
