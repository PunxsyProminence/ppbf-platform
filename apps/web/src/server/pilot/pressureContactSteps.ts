import { gymDayIso } from '@/src/lib/gymTime';

import { query } from './db';
import { CONTROLLED_CONTEXTS, LIVE_CONTEXTS, TRANSFER_WINDOW_DAYS } from './falseProgress';
import type { AttemptDirection, AttemptMetricKind } from './trainingAttempts';

// Practice to live (lane PRESS-1, CAP-G-009; plan docs/current/PRESS1_PLAN.md,
// OVERWATCH GO on #2523 for PRESS-1a). For ONE athlete and ONE measure, what was
// recorded in each attempt context, step by step: controlled practice, then live
// sparring. Counts and values as recorded. It says what was recorded, never why:
// no score, rate, difference, verdict or label of the athlete. It stores nothing
// and changes nothing.
//
// Why these steps and nothing finer. An attempt records its context and a
// measure, never a skill or a level of contact (plan section 1). The two steps
// are the Transfer Check's own classes (falseProgress.CONTROLLED_CONTEXTS and
// LIVE_CONTEXTS), imported, so they cannot drift from it. Inside a step the
// contexts keep those lists' order, which is the Attempt Log's list order --
// NOT a contact order (Q1 A): no ruling orders the sparring contexts.
// open_floor and film_study are in neither step, as in the Transfer Check; they
// are counted, never placed.
//
// Reads the EFFECTIVE interpretation (BASE-06), as every attempt reader does: a
// correction's values count; a disputed attempt has no effective value and is
// left out and counted. A partly-done attempt is neither met nor missed (FAIL-1,
// the transfer check's rule). An attempt both disputed and partly done counts as
// disputed: it has no effective value to show (the Transfer Check drops it either way).
//
// The period is the Transfer Check's own rolling window (now() minus N days,
// falseProgress.getTransferReadout), so a step's met and missed counts are the
// counts that check flags from. Met and missed are the writer's stored verdict,
// never recomputed here, so a time (at_most) keeps its own direction.
//
// One athlete at a time, their own attempts only, org-scoped. NO cross-athlete
// read or comparison (trainingAttempts.ts header). The caller checks who may ask
// (the route: staff roles + assertActorCanAccessAthlete).

export const PRESSURE_PERIOD_DAYS = [30, 60, 90] as const;
export type PressurePeriodDays = (typeof PRESSURE_PERIOD_DAYS)[number];
// The Transfer Check's window (falseProgress.TRANSFER_WINDOW_DAYS), as the plan names.
export const PRESSURE_DEFAULT_DAYS = TRANSFER_WINDOW_DAYS as PressurePeriodDays;
export const PRESSURE_READ_LIMIT = 2000;
/** Attempts shown per context line, newest first; the rest are counted. */
export const PRESSURE_SHOWN_PER_LINE = 10;

export function isPressurePeriodDays(value: number): value is PressurePeriodDays {
  return (PRESSURE_PERIOD_DAYS as readonly number[]).includes(value);
}

export const PRESSURE_STEPS = [
  { step: 'controlled_practice', contexts: CONTROLLED_CONTEXTS },
  { step: 'live_sparring', contexts: LIVE_CONTEXTS },
] as const;
export type PressureStepKey = (typeof PRESSURE_STEPS)[number]['step'];

/** The only columns read. No note, review reason, partial text, recorder, name
 * or id is selected, so none can reach the answer. */
export interface PressureRow {
  attempted_at: string | Date;
  context_type: string;
  direction: AttemptDirection;
  effective_target_value: string | null;
  effective_achieved_value: string | null;
  effective_made: boolean | null;
  partly_done: boolean;
}

export type PressureOutcome = 'met' | 'missed' | 'partly_done' | 'no_target';

export interface PressureAttempt {
  attempted_at: string;
  /** The gym's calendar day (YYYY-MM-DD). */
  gym_day: string;
  achieved: number;
  target: number | null;
  direction: AttemptDirection;
  outcome: PressureOutcome;
}

export interface PressureContextLine {
  context_type: string;
  /** Attempts with a value: met + missed + partly_done + no_target. */
  attempts: number;
  met: number;
  missed: number;
  partly_done: number;
  no_target: number;
  /** Disputed attempts: no effective value, left out and counted. */
  disputed: number;
  /** Up to PRESSURE_SHOWN_PER_LINE attempts with a value, newest first. */
  shown: PressureAttempt[];
  /** Attempts with a value beyond those shown. */
  more: number;
}

export interface PressureStep {
  step: PressureStepKey;
  /** Attempts with a value across the step's contexts: what the step rests on. */
  attempts: number;
  contexts: PressureContextLine[];
}

export interface PressureMeasure {
  metric_kind: string;
  /** Every attempt of this measure in the period, all contexts, disputed included. */
  attempts: number;
}

export interface PressureReadout {
  days: PressurePeriodDays;
  /** The measures this athlete has attempts in over the period, for the picker. */
  measures: PressureMeasure[];
  /** The measure asked for, or null when none was asked. */
  metric_kind: string | null;
  /** Inside a step, contexts are in the Attempt Log's list order, not a contact order. */
  context_order: 'list_order';
  /** Null when no measure was asked. */
  steps: PressureStep[] | null;
  /** Attempts with a value in contexts on neither step (open floor, film study). */
  not_placed: number;
  /** Disputed attempts in contexts on neither step. */
  not_placed_disputed: number;
  /** True only when more than PRESSURE_READ_LIMIT attempts of the measure exist in
   * the period: the oldest were not read, so the lines count fewer than measures[]. */
  read_limit_hit: boolean;
}

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function outcomeOf(row: PressureRow): PressureOutcome {
  if (row.partly_done) return 'partly_done';
  if (row.effective_made === null) return 'no_target';
  return row.effective_made ? 'met' : 'missed';
}

function emptyLine(contextType: string): PressureContextLine {
  return { context_type: contextType, attempts: 0, met: 0, missed: 0, partly_done: 0, no_target: 0, disputed: 0, shown: [], more: 0 };
}

/** Pure: places one athlete's attempts of one measure on the two steps. Rows
 * arrive newest first. Exported for tests. */
export function placeOnSteps(rows: readonly PressureRow[]): {
  steps: PressureStep[];
  not_placed: number;
  not_placed_disputed: number;
} {
  const lines = new Map<string, PressureContextLine>();
  for (const { contexts } of PRESSURE_STEPS) {
    for (const context of contexts) lines.set(context, emptyLine(context));
  }

  let notPlaced = 0;
  let notPlacedDisputed = 0;
  for (const row of rows) {
    const disputed = row.effective_achieved_value === null;
    const line = lines.get(row.context_type);
    if (!line) {
      if (disputed) notPlacedDisputed += 1;
      else notPlaced += 1;
      continue;
    }
    if (disputed) {
      line.disputed += 1;
      continue;
    }
    const outcome = outcomeOf(row);
    line.attempts += 1;
    line[outcome] += 1;
    if (line.shown.length < PRESSURE_SHOWN_PER_LINE) {
      line.shown.push({
        attempted_at: iso(row.attempted_at),
        gym_day: gymDayIso(row.attempted_at) ?? '',
        achieved: Number(row.effective_achieved_value),
        target: row.effective_target_value === null ? null : Number(row.effective_target_value),
        direction: row.direction,
        outcome,
      });
    } else {
      line.more += 1;
    }
  }

  const steps = PRESSURE_STEPS.map(({ step, contexts }) => {
    const contextLines = contexts.map((context) => lines.get(context) as PressureContextLine);
    return {
      step,
      attempts: contextLines.reduce((sum, line) => sum + line.attempts, 0),
      contexts: contextLines,
    };
  });
  return { steps, not_placed: notPlaced, not_placed_disputed: notPlacedDisputed };
}

// The Transfer Check's window, exactly (falseProgress.getTransferReadout).
const PERIOD_START = 'now() - make_interval(days => $3)';

/** One athlete's attempts of one measure over the period, placed on the steps. */
export async function getPressureContactSteps(
  organizationId: string,
  athleteId: string,
  metricKind: AttemptMetricKind | null,
  days: PressurePeriodDays = PRESSURE_DEFAULT_DAYS,
): Promise<PressureReadout> {
  const measureRows = await query<{ metric_kind: string; attempts: string | number }>(
    `select v.metric_kind, count(*) as attempts
     from pilot.v_training_attempts_effective v
     where v.organization_id = $1 and v.athlete_id = $2
       and v.attempted_at >= ${PERIOD_START}
     group by v.metric_kind
     order by v.metric_kind`,
    [organizationId, athleteId, days],
  );
  const measures = measureRows.map((row) => ({ metric_kind: row.metric_kind, attempts: Number(row.attempts) }));

  const base = { days, measures, metric_kind: metricKind, context_order: 'list_order' as const };
  if (metricKind === null) {
    return { ...base, steps: null, not_placed: 0, not_placed_disputed: 0, read_limit_hit: false };
  }

  const rows = await query<PressureRow>(
    `select v.attempted_at, v.context_type, v.direction,
       v.effective_target_value::text as effective_target_value,
       v.effective_achieved_value::text as effective_achieved_value,
       v.effective_made,
       exists (select 1 from pilot.training_attempt_partials p
                where p.organization_id = v.organization_id and p.attempt_id = v.attempt_id)
              -- A coach's correction replaces the partly-done mark (ATTREAD-1).
              and v.review_state is distinct from 'corrected' as partly_done
     from pilot.v_training_attempts_effective v
     where v.organization_id = $1 and v.athlete_id = $2
       and v.metric_kind = $4
       and v.attempted_at >= ${PERIOD_START}
     order by v.attempted_at desc, v.attempt_id desc
     limit $5`,
    // One row past the limit says whether the limit was hit; that row is not used.
    [organizationId, athleteId, days, metricKind, PRESSURE_READ_LIMIT + 1],
  );
  const readLimitHit = rows.length > PRESSURE_READ_LIMIT;
  const kept = readLimitHit ? rows.slice(0, PRESSURE_READ_LIMIT) : rows;
  return { ...base, ...placeOnSteps(kept), read_limit_hit: readLimitHit };
}
