// The staff-only "did it work" results read: SHADOW U5 design section 7.1
// (docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md), work item SHADOW-RES-1.
//
// One item per rule-filed gap of one athlete, computed on read from stored rows
// by the engine (gapOutcome.ts) under the bar this gym has in force, if any.
// Nothing is judged here: with no bar, no start day or too few readings the item
// says 'unassessed' with the engine's own reason. No number is written here
// either: the two "needed" figures come from the thresholds the judge returned.
//
// ACCESS IS THE CALLER'S. The route admits staff only and checks the athlete
// (route.ts) before calling this. Nothing here may join a family response.
//
// THE ONLY WRITE is closing this athlete's expired start-day attempts (7.3, "The
// expiry pass"), committed before the snapshot. The start day itself is only read.

import { gymDayIso } from '../../lib/gymTime';
import { databaseNow } from './databaseClock';
import { query, queryOne, readOnClient, sanitizedSqlState, withTransaction } from './db';
import { assessGapOutcome, type GapOutcome, type GapOutcomeReading } from './gapOutcome';
import { gapOutcomeVerdictInForce, listActiveLearningPolicies } from './learningPolicies';
import { binomialUpperTail } from './patterns/inference/singleCase';
import { getAthleteGapDetectionSources, type GapDetectionSource } from './progression';
import { ruleFromDetectedFrom } from './progressionSuggestions';

export interface GapOutcomeChecks {
  /** Mann-Whitney + NAP. */
  singleCase: {
    verdict: string;
    improvedPairs: number;
    totalPairs: number;
    needed: number;
  };
  /** The conservative dual criterion. */
  dualCriterion: {
    verdict: string;
    pointsBeyondBothLines: number;
    afterPoints: number;
    /** Null when no count of these points could meet the bar. */
    pointsNeeded: number | null;
    immediacy: boolean | null;
  };
}

/** Design 7.1, "Response item". While change_pending, the verdict, checks, readings and start day are withheld. */
export interface GapOutcomeItem {
  gap_id: string;
  outcome: GapOutcome['outcome'] | null;
  reasons: GapOutcome['reasons'];
  measure: GapOutcome['measure'];
  baseline: readonly number[] | null;
  after: readonly number[] | null;
  evaluation_day: string | null;
  start_day: string | null;
  start_day_version: number;
  start_day_changed: boolean;
  can_record_start_day: boolean;
  change_pending: boolean;
  checks: GapOutcomeChecks | null;
}

interface StartDayRow {
  gap_id: string;
  start_day: string | null;
  start_day_version: number;
  start_day_changed: boolean;
  change_pending: boolean;
}

/** NAP floor times the pairs, up to the next half pair; the tolerance keeps 0.96 of 25 at 24, not 24.5. */
export function pairsNeeded(minimumNonoverlap: number, totalPairs: number): number {
  return Math.ceil(minimumNonoverlap * totalPairs * 2 - 1e-9) / 2;
}

/** The fewest points whose one-tailed binomial tail is at or below alpha, or null when none is. */
export function pointsNeeded(alpha: number, afterPoints: number): number | null {
  for (let points = 0; points <= afterPoints; points += 1) {
    if (binomialUpperTail(points, afterPoints) <= alpha) return points;
  }
  return null;
}

/**
 * Both checks' answers, only when ruling C ran and did not abstain. On an
 * abstention one check may still have an answer, and showing it would offer one
 * test as a result (design section 5), so none is given.
 */
export function checksOf(result: GapOutcome): GapOutcomeChecks | null {
  const { rulingC, thresholds } = result;
  if (result.outcome === 'unassessed' || rulingC === null || rulingC === 'abstains' || thresholds === null) return null;
  const { singleCase, dualCriterion } = rulingC;
  const { improvedPairs, totalPairs } = singleCase.nonoverlap;
  return {
    singleCase: {
      verdict: singleCase.verdict,
      improvedPairs,
      totalPairs,
      needed: pairsNeeded(thresholds.minimumNonoverlap, totalPairs),
    },
    dualCriterion: {
      verdict: dualCriterion.verdict,
      pointsBeyondBothLines: dualCriterion.pointsBeyondBothLines,
      afterPoints: dualCriterion.afterPoints,
      pointsNeeded: pointsNeeded(thresholds.dualCriterion.alpha, dualCriterion.afterPoints),
      immediacy: dualCriterion.immediacy,
    },
  };
}

/** The server's stamp (7.2), or null: a missing or unreadable one is never replaced by another day. */
function evaluationDayOf(source: GapDetectionSource): string | null {
  const day = source.detection_data?.evaluated_on;
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day ? day : null;
}

/** 7.3 "Eligibility": a Rule 7 gap, raised on energy, with a server-stamped evaluation day. */
function canRecordStartDay(source: GapDetectionSource, evaluationDay: string | null): boolean {
  return ruleFromDetectedFrom(source.detected_from) === 'load_up_wellness_down'
    && typeof source.detection_data?.energy_recent_avg === 'number'
    && evaluationDay !== null;
}

/**
 * Closes up to 100 of this athlete's attempts still pending after 60 seconds, in
 * its own transaction (7.3). One a writer holds is skipped. A failure leaves the
 * rows pending, so their gaps stay hidden, and the read goes on.
 */
async function closeExpiredAttempts(organizationId: string, athleteId: string): Promise<void> {
  try {
    await withTransaction(async (client) => {
      await client.query(`set local lock_timeout = '2s'`);
      await client.query(
        `update pilot.progression_gap_start_day_attempts set status = 'expired'
          where attempt_id in (
            select attempt_id from pilot.progression_gap_start_day_attempts
             where organization_id = $1 and athlete_id = $2 and status = 'pending'
               and created_at < clock_timestamp() - interval '60 seconds'
             order by created_at
             limit 100
             for update skip locked)`,
        [organizationId, athleteId],
      );
    });
  } catch (error) {
    const code = sanitizedSqlState((error as { code?: unknown } | null)?.code);
    console.warn('gap-outcomes: expired start-day attempts not closed', code ? { code } : {});
  }
}

/** The athlete's items, or null when the athlete is not live in this gym as of the snapshot. */
export async function readGapOutcomes(organizationId: string, athleteId: string): Promise<GapOutcomeItem[] | null> {
  await closeExpiredAttempts(organizationId, athleteId);

  // One snapshot: the pending attempts, the start day, its version and what the
  // verdict is computed from are all seen as of the same moment (7.1).
  return withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    return readOnClient(client, async () => {
      const live = await queryOne(
        `select 1 as live from pilot.athletes
          where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
        [organizationId, athleteId],
      );
      if (!live) return null;

      const sources = await getAthleteGapDetectionSources(organizationId, athleteId);
      const startDays = await query<StartDayRow>(
        `select g.gap_id, g.delivered_on::text as start_day, g.start_day_version, g.start_day_changed,
                exists (select 1 from pilot.progression_gap_start_day_attempts a
                         where a.organization_id = g.organization_id and a.athlete_id = g.athlete_id
                           and a.gap_id = g.gap_id and a.status = 'pending') as change_pending
           from pilot.progression_gaps g
          where g.organization_id = $1 and g.athlete_id = $2`,
        [organizationId, athleteId],
      );
      // Days after the gym's today are left out, as wellnessTrend.ts leaves them out.
      const readings = await query<{ observed_at: string; value: number | null }>(
        `select checked_in_on::text as observed_at, energy as value from pilot.athlete_check_ins
          where organization_id = $1 and athlete_id = $2 and checked_in_on <= $3::date
          order by checked_in_on`,
        [organizationId, athleteId, gymDayIso(await databaseNow())],
      );
      const bar = gapOutcomeVerdictInForce(await listActiveLearningPolicies(organizationId));

      const startDayOf = new Map(startDays.map((row) => [row.gap_id, row]));
      const energy: GapOutcomeReading[] = readings.map((row) => ({ observedAt: row.observed_at, value: row.value }));
      return sources.flatMap((source): GapOutcomeItem[] => {
        const stored = startDayOf.get(source.gap_id)!; // the same rows, in the same snapshot
        const evaluationDay = evaluationDayOf(source);
        const result = assessGapOutcome({
          gapId: source.gap_id,
          detectedFrom: source.detected_from,
          detectionData: source.detection_data,
          evaluationDay,
          deliveredDay: stored.start_day,
          readings: energy,
        }, bar);
        // A gap a coach filed by hand has no item: there was never anything to compare (section 3).
        if (result.reasons.includes('NOT_A_RULE_GAP')) return [];
        const pending = stored.change_pending;
        return [{
          gap_id: source.gap_id,
          outcome: pending ? null : result.outcome,
          reasons: pending ? [] : result.reasons,
          measure: pending ? null : result.measure,
          baseline: pending ? null : result.baseline,
          after: pending ? null : result.after,
          evaluation_day: evaluationDay,
          start_day: pending ? null : stored.start_day,
          start_day_version: stored.start_day_version,
          start_day_changed: stored.start_day_changed,
          can_record_start_day: canRecordStartDay(source, evaluationDay),
          change_pending: pending,
          checks: pending ? null : checksOf(result),
        }];
      });
    });
  });
}
