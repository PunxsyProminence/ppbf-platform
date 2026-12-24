import { gymDayIso } from '../../lib/gymTime';
import { query } from './db';

// False-progress detection (register module 053): the honesty check on
// gains. A rep that holds in drills and vanishes in sparring is not
// progress yet -- it is practice-context skill that has not transferred.
// This module DETECTS that pattern deterministically from the attempts
// ledger and surfaces it as a flag for coach review with the raw counts
// attached. It stores nothing, decides nothing, and scores nothing --
// the coach looks at the facts and coaches.
//
// Context classes: controlled (session, drill_assignment, assessment)
// versus live (the four sparring contexts). open_floor and film_study are
// deliberately in NEITHER class -- open floor is unsupervised-mixed and
// film study is observation, so counting either side would blur the
// comparison this module exists to sharpen.
//
// One athlete at a time, their own attempts only. No cross-athlete reads,
// ever.

export const CONTROLLED_CONTEXTS = ['session', 'drill_assignment', 'assessment'] as const;
export const LIVE_CONTEXTS = ['technical_sparring', 'sparring_games', 'sparring_drills', 'open_sparring'] as const;

export const TRANSFER_WINDOW_DAYS = 60;

/** The oldest instant the window still holds when read as of `asOf`: whole
 * 24-hour days back, as the database (UTC) counts them. The read below and the
 * suggestion rule's suppression day both come from this, so they agree across a
 * daylight-saving change at the gym. */
export function transferCutoff(asOf: Date, windowDays: number = TRANSFER_WINDOW_DAYS): Date {
  return new Date(asOf.getTime() - windowDays * 86_400_000);
}

// Flag thresholds -- display rules for review flags, never stored
// verdicts. All raw counts travel with every flag so a coach can disagree
// with the rule by looking at the same facts.
export const MIN_ATTEMPTS_PER_SIDE = 3;
export const CONTROLLED_STRONG_RATE = 0.7;
export const LIVE_WEAK_RATE = 0.3;

export type TransferState =
  | 'not_transferring'      // strong in practice, weak live -- the false-progress flag
  | 'untested_live'         // strong in practice, no live attempts at all
  | 'transferring'          // strong in practice AND holding live
  | 'insufficient_evidence'; // not enough targeted attempts to say anything

export interface MetricTransferReadout {
  metric_kind: string;
  controlled_makes: number;
  controlled_misses: number;
  live_makes: number;
  live_misses: number;
  state: TransferState;
}

/** Pure classification over the four counts. Exported so tests pin every
 * boundary: the default is insufficient_evidence -- unknown is not clear,
 * and a thin record never produces a flag in either direction. */
export function classifyTransfer(counts: {
  controlledMakes: number;
  controlledMisses: number;
  liveMakes: number;
  liveMisses: number;
}): TransferState {
  const controlledTotal = counts.controlledMakes + counts.controlledMisses;
  const liveTotal = counts.liveMakes + counts.liveMisses;

  if (controlledTotal < MIN_ATTEMPTS_PER_SIDE) return 'insufficient_evidence';
  const controlledRate = counts.controlledMakes / controlledTotal;
  if (controlledRate < CONTROLLED_STRONG_RATE) return 'insufficient_evidence';

  // Practice is strong. What does live say?
  if (liveTotal === 0) return 'untested_live';
  if (liveTotal < MIN_ATTEMPTS_PER_SIDE) return 'insufficient_evidence';

  const liveRate = counts.liveMakes / liveTotal;
  if (liveRate <= LIVE_WEAK_RATE) return 'not_transferring';
  return 'transferring';
}

/** The readout without the date: what coaches are shown. */
export async function getTransferReadout(
  organizationId: string,
  athleteId: string,
  windowDays: number = TRANSFER_WINDOW_DAYS,
): Promise<MetricTransferReadout[]> {
  const dated = await getDatedTransferReadout(organizationId, athleteId, windowDays);
  return dated.map((row) => {
    const readout = { ...row };
    delete readout.newest_day;
    return readout;
  });
}

/** Per-metric transfer readout for one athlete over the window, with the gym
 * day of the newest counted attempt for the suggestion board (D22). Only
 * TARGETED attempts count (made is not null): a measurement without a
 * target carries no verdict and therefore no transfer signal. */
export async function getDatedTransferReadout(
  organizationId: string,
  athleteId: string,
  windowDays: number = TRANSFER_WINDOW_DAYS,
  asOf?: Date,
): Promise<(MetricTransferReadout & { newest_day?: string })[]> {
  const rows = await query<{
    metric_kind: string;
    controlled_makes: string;
    controlled_misses: string;
    live_makes: string;
    live_misses: string;
    newest_at?: Date | string | null;
  }>(
    // BASE-06: read the EFFECTIVE interpretation, not the raw attempt. A
    // coach correction changes effective_made; a current dispute makes it NULL
    // and `effective_made is not null` drops the attempt from both sides --
    // disputed is abstention, counted as neither a make nor a miss, while the
    // attempt still exists as an event. Unreviewed and confirmed attempts keep
    // the source verdict unchanged. Context class, window and thresholds are
    // untouched.
    // FAIL-1 (CAP-G-002): an attempt marked partly done counts as neither a
    // make nor a miss, by the same rule as a dispute (OVERWATCH on #2495, Q2
    // A). An unmarked attempt counts exactly as before.
    `select metric_kind,
       count(*) filter (where context_type = any($4) and effective_made) as controlled_makes,
       count(*) filter (where context_type = any($4) and not effective_made) as controlled_misses,
       count(*) filter (where context_type = any($5) and effective_made) as live_makes,
       count(*) filter (where context_type = any($5) and not effective_made) as live_misses,
       max(attempted_at) filter (where context_type = any($4) or context_type = any($5)) as newest_at
     from pilot.v_training_attempts_effective v
     where organization_id = $1 and athlete_id = $2
       and effective_made is not null
       and attempted_at >= coalesce($6::timestamptz, now() - make_interval(days => $3))
       and ($7::timestamptz is null or attempted_at <= $7::timestamptz)
       -- A coach's correction replaces the partly-done mark (ATTREAD-1).
       and (v.review_state = 'corrected' or not exists (select 1 from pilot.training_attempt_partials p
                        where p.organization_id = v.organization_id and p.attempt_id = v.attempt_id))
     group by metric_kind
     order by metric_kind`,
    [organizationId, athleteId, windowDays, [...CONTROLLED_CONTEXTS], [...LIVE_CONTEXTS],
      asOf ? transferCutoff(asOf, windowDays).toISOString() : null, asOf?.toISOString() ?? null],
  );

  return rows.map((row) => {
    const counts = {
      controlledMakes: Number(row.controlled_makes),
      controlledMisses: Number(row.controlled_misses),
      liveMakes: Number(row.live_makes),
      liveMisses: Number(row.live_misses),
    };
    return {
      metric_kind: row.metric_kind,
      controlled_makes: counts.controlledMakes,
      controlled_misses: counts.controlledMisses,
      live_makes: counts.liveMakes,
      live_misses: counts.liveMisses,
      state: classifyTransfer(counts),
      ...(row.newest_at ? { newest_day: gymDayIso(row.newest_at) ?? undefined } : {}),
    };
  });
}
