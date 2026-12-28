import { formatGymMonthDay, gymDayIso } from '../../lib/gymTime';
import { query, queryOne } from './db';
import { getDatedTransferReadout, TRANSFER_WINDOW_DAYS, transferCutoff } from './falseProgress';
import {
  getPerformanceRollup,
  PERFORMANCE_WINDOW_DAYS_DEFAULT,
  type AthletePerformanceRow,
} from './performanceAnalytics';
import {
  getWeeklyLoadCoverage,
  getWeeklySessionLoads,
  LOAD_JUMP_PRIOR_WEEKS,
  LOAD_JUMP_RATIO,
  readFamilyLoadNumbers,
  readLoadJumps,
  type FamilyLoadNumbers,
  type LoadJumpReading,
  type WeeklyLoadRow,
} from './weeklySessionLoad';
import { isMinor } from './wallDisplay';
import {
  getWellnessWindows,
  readWellnessDeclines,
  type WellnessDecline,
} from './wellnessTrend';

// Deterministic gap suggestions (owner decision 2026-08-15, recorded in
// docs/current/ACTIVE_WORK.md): simple transparent rules over records the gym
// already keeps, producing SUGGESTED gaps that a coach confirms or dismisses.
//
// The boundaries this module is built around:
//
//   * SUGGESTIONS ARE COMPUTED, NEVER STORED. pilot.progression_gaps has a
//     check-constrained status vocabulary with no 'suggested' state, and that
//     is treated as a feature: nothing an athlete can ever see exists until a
//     coach confirms a suggestion, at which point the coach's confirmation
//     creates an ordinary gap through the ordinary route. There is no
//     shadow-queue of machine opinions sitting in the database.
//
//   * NO ML, NO SCORES, NO INFERENCE. Every rule is an arithmetic comparison
//     a coach can check by hand against the same numbers the analytics page
//     shows them. The SHADOW statistics lane owns real inference; these rules
//     deliberately do not reach for it.
//
//   * EACH RULE REFUSES THIN DATA. A direction read into two check-ins or a
//     single training day is noise wearing a trend's clothes; every rule has
//     an explicit floor below which it stays silent.
//
//   * AN OPEN GAP SUPPRESSES ITS OWN TYPE. If the coach already has an open
//     gap of the type a rule would suggest, the rule says nothing -- the work
//     is already on the coach's board.
//
// gap_type must land inside the schema's check constraint
// ('technique','strength','endurance','skill','mental','tactical','recovery','life_skill';
// 'recovery' and 'life_skill' added by pilot_slice_postgres_progression_gap_recovery_migration.sql;
// no rule here writes 'life_skill', which only a coach records), so each
// rule maps to the nearest honest bucket and the evidence carries the detail.

export const READINESS_DROP_POINTS = 1.0;
export const READINESS_MIN_CHECKINS_PER_HALF = 2;
export const TRAINING_DAYS_MIN_EARLY = 3;
export const TRAINING_DAYS_DROP_RATIO = 0.5;

export type SuggestionRule =
  | 'readiness_falling'
  | 'training_days_dropping'
  | 'assignments_stalled'
  | 'transfer_check_failed'
  | 'competition_loss_unresolved'
  | 'load_jumped'
  | 'load_up_wellness_down';

export interface GapSuggestion {
  athlete_id: string;
  rule: SuggestionRule;
  gap_type: 'endurance' | 'mental' | 'skill' | 'technique' | 'recovery';
  suggested_description: string;
  evidence: Record<string, number | string>;
}

export interface StalledAssignmentRow {
  athlete_id: string;
  stalled_count: number;
  oldest_due_date: string;
  // Newest due date among the stalled drills: the freshest evidence this rule has
  // (TRAIN-3 PR c). Absent on a row built without it; the oldest date stands in.
  newest_due_date?: string;
}

// TRAIN-3 PR c (30C-F1). The day each COMPLETED gap type was closed, per athlete: the gym day of the
// newest completed gap's updated_at (moveProgressionGap sets it on the move; completed is final).
// A rule stays quiet for that type until its evidence is later than that day.
export type ClosedGapDays = ReadonlyMap<string, ReadonlyMap<string, string>>;

// Rules 6 and 7 read this week against the four weeks before it (weeklySessionLoad.ts,
// wellnessTrend.ts), so their window is those five weeks.
export const LOAD_SIGNAL_WINDOW_DAYS = (LOAD_JUMP_PRIOR_WEEKS + 1) * 7;

function dayMinus(isoDay: string, days: number): string {
  const at = new Date(`${isoDay}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return '';
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
}

// Rule 4 input: one row per (athlete, metric) that the false-progress module
// (module 053) already classified as 'not_transferring' -- strong in
// controlled practice, weak live, with real attempt counts on both sides.
// Deliberately the same shape falseProgress.ts hands back per metric, so
// this rule adds no interpretation of its own on top of that verdict.
export interface TransferFailureRow {
  athlete_id: string;
  metric_kind: string;
  controlled_makes: number;
  controlled_misses: number;
  live_makes: number;
  live_misses: number;
  newest_day?: string;
}

// Rule 5 input: a recorded competition loss (owner doctrine 2026-08-16,
// enforced by the database in externalCompetition.ts): a loss cannot be
// written without a non-blank lesson_note. That fact and its lesson
// currently live only on the external-competition page; Rule 5 below is how
// it reaches Progression Intelligence instead of staying stranded there.
// Grouped per athlete like the stalled-assignment rows, evidenced by the
// most recent loss.
export interface CompetitionLossRow {
  athlete_id: string;
  loss_count: number;
  most_recent_lesson_note: string;
  most_recent_competition_name: string;
  most_recent_competition_date: string;
  /** The gym day a loss of this athlete's was last entered or changed (31D-F1; OVERWATCH GO on #2710,
   *  option A: `updated_at`). The silence rule compares this, not the bout day, so a loss typed in
   *  late for an old bout is not hidden by a gap closed since the bout. */
  last_entered_day?: string | null;
}

/**
 * Pure rule evaluation over already-fetched aggregates. Exported separately
 * from the query wrapper so the rules are testable with no database and a
 * coach-facing doc can state them from one place.
 */
export function deriveSuggestions(
  rollup: readonly AthletePerformanceRow[],
  stalled: readonly StalledAssignmentRow[],
  openGapTypesByAthlete: ReadonlyMap<string, ReadonlySet<string>>,
  transferFailures: readonly TransferFailureRow[] = [],
  competitionLosses: readonly CompetitionLossRow[] = [],
  loadJumps: readonly LoadJumpReading[] = [],
  wellnessDeclines: readonly WellnessDecline[] = [],
  closedGapDays: ClosedGapDays = new Map(),
  today: string = gymDayIso() ?? '',
  // The gym day of the oldest instant the transfer read holds. Across a
  // daylight-saving change it is not always `today` minus the window.
  transferFirstDay: string = dayMinus(today, TRANSFER_WINDOW_DAYS),
): GapSuggestion[] {
  const suggestions: GapSuggestion[] = [];

  const openTypes = (athleteId: string) => openGapTypesByAthlete.get(athleteId) ?? new Set<string>();
  // A gap of this type was completed, and the evidence reaches back to or before the day it was
  // closed: the coach already answered this reading. `from` is the first day the evidence covers.
  const closedBefore = (athleteId: string, gapType: string, from: string) => {
    const closed = closedGapDays.get(athleteId)?.get(gapType);
    return closed !== undefined && from !== '' && from <= closed;
  };
  // Open, deferred, or (for a rolling window) completed within the window the rule reads. A window of
  // N days is today and the N-1 days before it (performanceAnalytics.ts, weeklySessionLoad.ts), so
  // its first day is today - (N - 1); the rule speaks again once that day is after the close day.
  const silenced = (athleteId: string, gapType: string, windowDays: number) =>
    openTypes(athleteId).has(gapType)
    || (closedGapDays.get(athleteId)?.get(gapType) !== undefined
      && closedBefore(athleteId, gapType, dayMinus(today, windowDays - 1)));
  // Same, for evidence that is a dated fact (a loss date, a due date).
  const silencedByDate = (athleteId: string, gapType: string, evidenceDay: string) =>
    openTypes(athleteId).has(gapType) || closedBefore(athleteId, gapType, evidenceDay);

  // Rule 7 is decided first because it speaks INSTEAD of Rules 1 and 6 for
  // the same athlete (see deriveLoadUpWellnessDown); it is pushed last so the
  // board keeps its rule order.
  const loadUpWellnessDown = deriveLoadUpWellnessDown(rollup, loadJumps, wellnessDeclines, silenced);
  const athletesWithRule7 = new Set(loadUpWellnessDown.map((s) => s.athlete_id));
  // An open recovery gap silences Rule 1 only where Rule 7 would otherwise
  // speak (a load jump is present): that is the confirmed Rule 7 observation
  // still on the board. A recovery gap filed for any other reason leaves a
  // plain readiness drop to Rule 1, as before Rule 7.
  const athletesLoadJumped = new Set(
    loadJumps.filter((reading) => reading.ratio >= LOAD_JUMP_RATIO).map((reading) => reading.athlete_id),
  );

  for (const row of rollup) {
    // Rule 1: readiness falling. Both halves of the window must carry enough
    // staff-entered scores to mean anything, and the newer half must sit at least
    // READINESS_DROP_POINTS below the older one. Silent where Rule 7 already
    // shows this drop, or a confirmed Rule 7 (open recovery gap with the load
    // jump still present) means the coach has it.
    if (
      row.readiness_early_avg != null
      && row.readiness_late_avg != null
      && readinessDropped(row)
      && !silenced(row.athlete_id, 'endurance', PERFORMANCE_WINDOW_DAYS_DEFAULT)
      && !(silenced(row.athlete_id, 'recovery', LOAD_SIGNAL_WINDOW_DAYS) && athletesLoadJumped.has(row.athlete_id))
      && !athletesWithRule7.has(row.athlete_id)
    ) {
      suggestions.push({
        athlete_id: row.athlete_id,
        rule: 'readiness_falling',
        gap_type: 'endurance',
        suggested_description:
          // The scores are typed in by gym staff at intake review (the only writer of pilot.readiness, method 'staff_entered_intake'; a coach or a gym admin), not an athlete's own check-ins: the words say so.
          // This sentence is also stored as the gap's description, which staff read; the family reads familyGapDescription's line instead.
          `Readiness scores gym staff entered fell from an average of ${row.readiness_early_avg.toFixed(1)} to `
          + `${row.readiness_late_avg.toFixed(1)} across the recent window. Worth a recovery/conditioning look.`,
        evidence: {
          readiness_early_avg: Number(row.readiness_early_avg.toFixed(2)),
          readiness_late_avg: Number(row.readiness_late_avg.toFixed(2)),
          readiness_early_count: row.readiness_early_count,
          readiness_late_count: row.readiness_late_count,
        },
      });
    }

    // Rule 2: training days dropping. Only fires when the older half showed a
    // real habit (TRAINING_DAYS_MIN_EARLY distinct days) that the newer half
    // has lost at least half of. A register must exist for the newer half: no
    // marks there is "nobody took the register", not a dropped habit.
    if (
      row.training_days_recorded_late > 0
      && row.training_days_early >= TRAINING_DAYS_MIN_EARLY
      && row.training_days_late <= row.training_days_early * TRAINING_DAYS_DROP_RATIO
      && !silenced(row.athlete_id, 'mental', PERFORMANCE_WINDOW_DAYS_DEFAULT)
    ) {
      suggestions.push({
        athlete_id: row.athlete_id,
        rule: 'training_days_dropping',
        gap_type: 'mental',
        suggested_description:
          `Training days dropped from ${row.training_days_early} to ${row.training_days_late} between the older `
          + `and newer halves of the window. Worth a consistency conversation.`,
        evidence: {
          training_days_early: row.training_days_early,
          training_days_late: row.training_days_late,
        },
      });
    }
  }

  // Rule 3: assignments stalled past their due date. Grouped per athlete so a
  // kid with three overdue drills gets one suggestion, not three.
  const athletesWithMentalSuggestion = new Set(
    suggestions.filter((s) => s.gap_type === 'mental').map((s) => s.athlete_id),
  );
  for (const row of stalled) {
    if (silencedByDate(row.athlete_id, 'mental', row.newest_due_date ?? row.oldest_due_date)) continue;
    // One 'mental' suggestion per athlete: if rule 2 already spoke for this
    // athlete, fold the stalled evidence into silence rather than doubling up.
    if (athletesWithMentalSuggestion.has(row.athlete_id)) continue;

    suggestions.push({
      athlete_id: row.athlete_id,
      rule: 'assignments_stalled',
      gap_type: 'mental',
      suggested_description:
        `${row.stalled_count} drill assignment${row.stalled_count === 1 ? '' : 's'} past due `
        + `(oldest due ${row.oldest_due_date}) without completion. Worth a follow-through check.`,
      evidence: {
        stalled_count: row.stalled_count,
        oldest_due_date: row.oldest_due_date,
      },
    });
  }

  // Rule 4: transfer check failed. The false-progress module (module 053)
  // already computes, per athlete per metric, whether a skill that looks
  // mastered in controlled practice (session, drill_assignment, assessment)
  // is holding up in live sparring. A 'not_transferring' verdict is exactly
  // the kind of fact this engine already turns into a suggestion for other
  // signals -- so read it the same way, with no extra inference layered on
  // top of that module's own classification. One suggestion per failing
  // metric, not bundled per athlete: "jab-cross doesn't transfer" and "low
  // kick doesn't transfer" are two different coaching conversations, unlike
  // the interchangeable overdue-drill rows rule 3 bundles.
  for (const failure of transferFailures) {
    // The transfer read's lower bound is an instant; silent while a closed skill gap reaches its gym day.
    if (silencedByDate(failure.athlete_id, 'skill', transferFirstDay)) continue;

    const controlledTotal = failure.controlled_makes + failure.controlled_misses;
    const liveTotal = failure.live_makes + failure.live_misses;
    const controlledRate = controlledTotal > 0 ? failure.controlled_makes / controlledTotal : 0;
    const liveRate = liveTotal > 0 ? failure.live_makes / liveTotal : 0;

    suggestions.push({
      athlete_id: failure.athlete_id,
      rule: 'transfer_check_failed',
      gap_type: 'skill',
      suggested_description:
        `${failure.metric_kind} holds up in controlled practice (${failure.controlled_makes}/${controlledTotal}, `
        + `${Math.round(controlledRate * 100)}%) but is not transferring to live sparring `
        + `(${failure.live_makes}/${liveTotal}, ${Math.round(liveRate * 100)}%). Worth a pressure-tested look.`,
      evidence: {
        metric_kind: failure.metric_kind,
        controlled_makes: failure.controlled_makes,
        controlled_misses: failure.controlled_misses,
        live_makes: failure.live_makes,
        live_misses: failure.live_misses,
      },
    });
  }

  // Rule 5: a competitive loss with its mandatory lesson note. Grouped per
  // athlete like Rule 3, so a run of losses produces one suggestion, not one
  // per entry -- evidenced by the most recent lesson so the coach sees the
  // exact note that would otherwise stay stranded on the competition page.
  for (const row of competitionLosses) {
    // The suggestion's words still name the bout day; only the silence compares the entered day.
    if (silencedByDate(row.athlete_id, 'technique', row.last_entered_day ?? row.most_recent_competition_date)) continue;

    suggestions.push({
      athlete_id: row.athlete_id,
      rule: 'competition_loss_unresolved',
      gap_type: 'technique',
      suggested_description:
        `${row.loss_count} recorded competition loss${row.loss_count === 1 ? '' : 'es'}, most recently at `
        + `${row.most_recent_competition_name} (${row.most_recent_competition_date}): `
        + `"${row.most_recent_lesson_note}". Worth turning the lesson into a tracked gap.`,
      evidence: {
        loss_count: row.loss_count,
        most_recent_competition_name: row.most_recent_competition_name,
        most_recent_competition_date: row.most_recent_competition_date,
        most_recent_lesson_note: row.most_recent_lesson_note,
      },
    });
  }

  // Rule 6: training load jumped (Jason 2026-10-04). This week's session load
  // (RPE x minutes, last 7 days) at LOAD_JUMP_RATIO times or more the
  // athlete's usual week; weeklySessionLoad.ts owns the window, the
  // minimum-history floor and the CORE-13 ratio. The research rates the
  // acute:chronic ratio as contested, so the wording is a prompt to look --
  // never a diagnosis, a limit, or an instruction to deload. 'endurance' is the
  // nearest honest bucket, shared with Rule 1: an open recovery/conditioning
  // gap already has the coach looking at this athlete's load. One 'endurance'
  // suggestion per athlete, as Rule 3 does for 'mental': if Rule 1 already
  // spoke for this athlete, stay silent, or confirming one would leave the
  // other on the board to file a second open endurance gap. (Since Rule 7, a
  // readiness drop plus a load jump is Rule 7's card and Rule 1 stays silent,
  // so this guard is a belt behind that, not the path that normally decides.)
  // It cannot fire today on the readings the app generates. Rule 1 is the only
  // endurance card pushed before this loop, and for an athlete whose ratio
  // reaches LOAD_JUMP_RATIO it is silent in each case: readiness did not drop;
  // or it did and no recovery gap silences the athlete, so Rule 7 takes them;
  // or it did and one does (open, deferred, or completed within
  // LOAD_SIGNAL_WINDOW_DAYS), which silences Rule 1 itself. The ratios are
  // finite: readLoadJumps (weeklySessionLoad.ts) gives no reading without
  // logged load in the usual weeks, and acuteChronicWorkloadRatio
  // (formulas/primitives.ts) rejects non-finite operands, a zero chronic load
  // and a non-finite quotient.
  // Separately, and whether or not those guards stay: the Python twin's to_fixed
  // (research/sim/ppbf_sim/js_compat.py) must keep returning JavaScript's
  // strings for -0, 1e21 and above, and non-finite values.
  const athletesWithEnduranceSuggestion = new Set(
    suggestions.filter((s) => s.gap_type === 'endurance').map((s) => s.athlete_id),
  );
  for (const reading of loadJumps) {
    if (reading.ratio < LOAD_JUMP_RATIO) continue;
    if (silenced(reading.athlete_id, 'endurance', LOAD_SIGNAL_WINDOW_DAYS)) continue;
    if (athletesWithEnduranceSuggestion.has(reading.athlete_id)) continue;
    // Rule 7 already carries this same load reading for the athlete, or the
    // coach confirmed it as an open recovery gap: the jump is on the board.
    if (athletesWithRule7.has(reading.athlete_id)) continue;
    if (silenced(reading.athlete_id, 'recovery', LOAD_SIGNAL_WINDOW_DAYS)) continue;

    const acute = Math.round(reading.acute_load);
    const usual = Math.round(reading.usual_weekly_load);
    const ratio = reading.ratio.toFixed(1);
    suggestions.push({
      athlete_id: reading.athlete_id,
      rule: 'load_jumped',
      gap_type: 'endurance',
      suggested_description:
        `Training load jumped: ${acute} over the last 7 days against a usual week of ${usual} `
        + `(${ratio}x, averaged over ${reading.prior_weeks_with_load} of the ${LOAD_JUMP_PRIOR_WEEKS} weeks before`
        + `${restNote(reading)}; session RPE x minutes, unvalidated). Worth a look.`,
      evidence: {
        acute_load: acute,
        usual_weekly_load: usual,
        ratio: Number(reading.ratio.toFixed(2)),
        // The ratio exactly as the coach's text shows it, so the athlete and
        // parent wording (familyGapDescription below) shows the same figure.
        ratio_shown: ratio,
        prior_weeks_with_load: reading.prior_weeks_with_load,
        ...restEvidence(reading),
      },
    });
  }

  suggestions.push(...loadUpWellnessDown);
  return suggestions;
}

// Rest-week provenance for the coach (D21, 2026-12-22): a marked rest week is
// a recorded 0 in the usual week, so a ratio over one says so. With none, the
// coach text and evidence are exactly as before. REST_NOTE must match what
// restNote writes: it is taken back out of adult family wording.
const REST_NOTE = /, includes \d+ marked rest weeks?(, back from rest)?/;

function restNote(reading: LoadJumpReading): string {
  const count = reading.rest_weeks_marked;
  if (count === 0) return '';
  return `, includes ${countOf(count, 'marked rest week')}${reading.back_from_rest ? ', back from rest' : ''}`;
}

function restEvidence(reading: LoadJumpReading): Record<string, number> {
  if (reading.rest_weeks_marked === 0) return {};
  return { rest_weeks_marked: reading.rest_weeks_marked, back_from_rest: reading.back_from_rest ? 1 : 0 };
}

/** Rule 1's test, shared with Rule 7 so "readiness fell" means one thing. */
export function readinessDropped(row: AthletePerformanceRow): boolean {
  return (
    row.readiness_early_avg != null
    && row.readiness_late_avg != null
    && row.readiness_early_count >= READINESS_MIN_CHECKINS_PER_HALF
    && row.readiness_late_count >= READINESS_MIN_CHECKINS_PER_HALF
    && row.readiness_early_avg - row.readiness_late_avg >= READINESS_DROP_POINTS
  );
}

/**
 * Rule 7: load up, wellness down (Jason 2026-10-04, OD-2026-10-04-015).
 *
 * Fires when Rule 6's load jump holds (the same reading, the same
 * LOAD_JUMP_RATIO) AND, over the same window, the athlete's check-in energy
 * fell or soreness rose by a point or more (wellnessTrend.ts), or Rule 1's
 * readiness drop holds. Every signal that held is shown with its numbers, so
 * the coach can check each by hand.
 *
 * The wording is Jason's: it shows the numbers, says unvalidated, and ends
 * "Consider whether a lighter week fits." It names an option for the coach to
 * weigh; it is never an instruction to deload, a limit or a diagnosis, and
 * nothing happens unless the coach confirms it.
 *
 * gap_type 'recovery' (Jason's pick; the bucket #1202 added). It speaks
 * INSTEAD of Rule 6 for the athlete -- it carries the same load numbers -- and
 * instead of Rule 1 -- its readiness numbers ride along when that drop holds.
 * An open recovery gap silences Rules 7 and 6 for that athlete, and Rule 1
 * while the load jump holds: the coach has already confirmed this observation
 * and the work is on their board. An open endurance gap (say, a confirmed
 * Rule 6) does not silence Rule 7: falling wellness is new information.
 */
function deriveLoadUpWellnessDown(
  rollup: readonly AthletePerformanceRow[],
  loadJumps: readonly LoadJumpReading[],
  wellnessDeclines: readonly WellnessDecline[],
  silenced: (athleteId: string, gapType: string, windowDays: number) => boolean,
): GapSuggestion[] {
  const rollupByAthlete = new Map(rollup.map((row) => [row.athlete_id, row]));
  const suggestions: GapSuggestion[] = [];

  for (const reading of loadJumps) {
    if (reading.ratio < LOAD_JUMP_RATIO) continue;
    if (silenced(reading.athlete_id, 'recovery', LOAD_SIGNAL_WINDOW_DAYS)) continue;

    const declines = wellnessDeclines.filter((decline) => decline.athlete_id === reading.athlete_id);
    const row = rollupByAthlete.get(reading.athlete_id);
    const readiness =
      row != null && row.readiness_early_avg != null && row.readiness_late_avg != null && readinessDropped(row)
        ? { row, early: row.readiness_early_avg, late: row.readiness_late_avg }
        : null;
    if (declines.length === 0 && !readiness) continue;

    const acute = Math.round(reading.acute_load);
    const usual = Math.round(reading.usual_weekly_load);
    const evidence: Record<string, number | string> = {
      acute_load: acute,
      usual_weekly_load: usual,
      ratio: Number(reading.ratio.toFixed(2)),
      prior_weeks_with_load: reading.prior_weeks_with_load,
      ...restEvidence(reading),
    };
    const signals: string[] = [];
    for (const decline of declines) {
      signals.push(`${decline.item} ${decline.prior_avg.toFixed(1)} → ${decline.recent_avg.toFixed(1)}`);
      evidence[`${decline.item}_prior_avg`] = Number(decline.prior_avg.toFixed(2));
      evidence[`${decline.item}_recent_avg`] = Number(decline.recent_avg.toFixed(2));
      evidence[`${decline.item}_prior_count`] = decline.prior_count;
      evidence[`${decline.item}_recent_count`] = decline.recent_count;
    }
    if (readiness) {
      signals.push(`readiness ${readiness.early.toFixed(1)} → ${readiness.late.toFixed(1)}`);
      evidence.readiness_early_avg = Number(readiness.early.toFixed(2));
      evidence.readiness_late_avg = Number(readiness.late.toFixed(2));
      evidence.readiness_early_count = readiness.row.readiness_early_count;
      evidence.readiness_late_count = readiness.row.readiness_late_count;
    }

    suggestions.push({
      athlete_id: reading.athlete_id,
      rule: 'load_up_wellness_down',
      gap_type: 'recovery',
      suggested_description:
        `Load up, wellness down: ${acute} this week vs a usual ${usual} `
        + `(${reading.ratio.toFixed(1)}x${restNote(reading)}); `
        + `${signals.join('; ')}. Session RPE x minutes, unvalidated. Consider whether a lighter week fits.`,
      evidence,
    });
  }
  return suggestions;
}

export async function getStalledAssignments(
  organizationId: string,
  athleteIds: readonly string[],
  asOf?: Date,
): Promise<StalledAssignmentRow[]> {
  if (athleteIds.length === 0) return [];
  return query<StalledAssignmentRow>(
    `select athlete_id,
            count(*)::int as stalled_count,
            min(due_date)::text as oldest_due_date,
            max(due_date)::text as newest_due_date
     from pilot.drill_assignments
     where organization_id = $1 and athlete_id = any($2::text[])
       and status in ('assigned', 'in_progress')
       and due_date is not null and due_date < coalesce($3::date, now()::date)
       and completion_percentage < 100
     group by athlete_id`,
    // With an asOf, "overdue" is judged by its gym day; without, by the database's date.
    [organizationId, [...athleteIds], asOf ? gymDayIso(asOf) : null],
  );
}

// One row per athlete with an unresolved recorded loss, carrying the most
// recent competition/lesson via a per-athlete window ranking -- the same
// "group but keep the newest detail" shape getStalledAssignments uses,
// joined out to pilot.external_competitions the same way
// listCompetitionEntries in externalCompetition.ts does, for the date and
// name a coach needs to recognize the fight being referenced.
export async function getCompetitionLosses(
  organizationId: string,
  athleteIds: readonly string[],
): Promise<CompetitionLossRow[]> {
  if (athleteIds.length === 0) return [];
  const rows = await query<Omit<CompetitionLossRow, 'last_entered_day'> & { last_entered_at: Date | string }>(
    `select athlete_id,
            loss_count::int as loss_count,
            lesson_note as most_recent_lesson_note,
            competition_name as most_recent_competition_name,
            competition_date::text as most_recent_competition_date,
            last_entered_at
     from (
       select e.athlete_id,
              e.lesson_note,
              c.competition_name,
              c.competition_date,
              count(*) over (partition by e.athlete_id) as loss_count,
              max(e.updated_at) over (partition by e.athlete_id) as last_entered_at,
              row_number() over (
                partition by e.athlete_id
                order by c.competition_date desc, e.updated_at desc
              ) as rn
       from pilot.external_competition_entries e
       join pilot.external_competitions c
         on c.organization_id = e.organization_id and c.competition_id = e.competition_id
       where e.organization_id = $1 and e.athlete_id = any($2::text[]) and e.result = 'lost'
         and e.status = 'entered'
     ) ranked
     where rn = 1`,
    [organizationId, [...athleteIds]],
  );
  // Withdrawn entries are left out above: a withdrawn loss no longer stands, and withdrawing moves
  // updated_at, which would otherwise bring a closed suggestion back for it (OVERWATCH GO on #2710).
  return rows.map(({ last_entered_at, ...row }) => ({
    ...row,
    last_entered_day: gymDayIso(last_entered_at) ?? null,
  }));
}

// The gap types that keep a suggestion quiet for an athlete. A DEFERRED gap counts (TRAIN-3, 22C-F8):
// "put off for now" must not be undone by the same rule suggesting the gap again on the next load.
// A COMPLETED gap does not: a fresh signal after it may suggest a new gap.
export async function getOpenGapTypes(
  organizationId: string,
  athleteIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  if (athleteIds.length === 0) return new Map();
  const rows = await query<{ athlete_id: string; gap_type: string }>(
    `select distinct athlete_id, gap_type
     from pilot.progression_gaps
     where organization_id = $1 and athlete_id = any($2::text[])
       and status in ('identified', 'assigned', 'in_progress', 'deferred')`,
    [organizationId, [...athleteIds]],
  );
  const byAthlete = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!byAthlete.has(row.athlete_id)) byAthlete.set(row.athlete_id, new Set());
    byAthlete.get(row.athlete_id)!.add(row.gap_type);
  }
  return byAthlete;
}

// The day each completed gap type was closed, per athlete (TRAIN-3 PR c, 30C-F1).
export async function getClosedGapDays(
  organizationId: string,
  athleteIds: readonly string[],
): Promise<ClosedGapDays> {
  if (athleteIds.length === 0) return new Map();
  const rows = await query<{ athlete_id: string; gap_type: string; closed_at: Date | string }>(
    `select athlete_id, gap_type, max(updated_at) as closed_at
     from pilot.progression_gaps
     where organization_id = $1 and athlete_id = any($2::text[]) and status = 'completed'
     group by athlete_id, gap_type`,
    [organizationId, [...athleteIds]],
  );
  const byAthlete = new Map<string, Map<string, string>>();
  for (const row of rows) {
    const day = gymDayIso(row.closed_at);
    if (!day) continue;
    if (!byAthlete.has(row.athlete_id)) byAthlete.set(row.athlete_id, new Map());
    byAthlete.get(row.athlete_id)!.set(row.gap_type, day);
  }
  return byAthlete;
}

// Rule 4's data source. falseProgress.ts is deliberately one-athlete-at-a-time
// ("No cross-athlete reads, ever") so this fans out per athlete rather than
// asking that module for a batched query it does not offer.
async function getTransferFailures(
  organizationId: string,
  athleteIds: readonly string[],
  asOf?: Date,
): Promise<TransferFailureRow[]> {
  if (athleteIds.length === 0) return [];
  const perAthlete = await Promise.all(
    athleteIds.map(async (athleteId) => {
      const readouts = await getDatedTransferReadout(organizationId, athleteId, TRANSFER_WINDOW_DAYS, asOf);
      return readouts
        .filter((readout) => readout.state === 'not_transferring')
        .map((readout) => ({
          athlete_id: athleteId,
          metric_kind: readout.metric_kind,
          controlled_makes: readout.controlled_makes,
          controlled_misses: readout.controlled_misses,
          live_makes: readout.live_makes,
          live_misses: readout.live_misses,
          newest_day: readout.newest_day,
        }));
    }),
  );
  return perAthlete.flat();
}

/** Everything the rules read, fetched once: the rules here and the board's
 * blocked cards and ordering (suggestionBoard.ts) see the same reads. */
export async function readSuggestionInputs(organizationId: string, athleteIds: readonly string[], asOf?: Date) {
  const [rollup, stalled, openGaps, transferFailures, competitionLosses, weeklyLoads, wellnessWindows, loadCoverage, closedGapDays] = await Promise.all([
    getPerformanceRollup(organizationId, athleteIds, PERFORMANCE_WINDOW_DAYS_DEFAULT, asOf),
    getStalledAssignments(organizationId, athleteIds, asOf),
    getOpenGapTypes(organizationId, athleteIds),
    getTransferFailures(organizationId, athleteIds, asOf),
    getCompetitionLosses(organizationId, athleteIds),
    getWeeklySessionLoads(organizationId, athleteIds, asOf),
    getWellnessWindows(organizationId, athleteIds, asOf),
    // Which weeks are complete enough for Rule 6 (and so Rule 7) to speak:
    // attended vs rated sessions and the coach's rest/away marks (R6-b2).
    getWeeklyLoadCoverage(organizationId, athleteIds, asOf),
    getClosedGapDays(organizationId, athleteIds),
  ]);
  return { rollup, stalled, openGaps, transferFailures, competitionLosses, weeklyLoads, wellnessWindows, loadCoverage, closedGapDays };
}

export type SuggestionInputs = Awaited<ReturnType<typeof readSuggestionInputs>>;

export function deriveFromInputs(organizationId: string, inputs: SuggestionInputs, asOf?: Date): GapSuggestion[] {
  return deriveSuggestions(
    inputs.rollup,
    inputs.stalled,
    inputs.openGaps,
    inputs.transferFailures,
    inputs.competitionLosses,
    readLoadJumps(organizationId, inputs.weeklyLoads, inputs.loadCoverage, asOf?.toISOString()),
    readWellnessDeclines(inputs.wellnessWindows),
    inputs.closedGapDays,
    gymDayIso(asOf) ?? '',
    gymDayIso(transferCutoff(asOf ?? new Date())) ?? '',
  );
}

export async function getGapSuggestions(
  organizationId: string,
  athleteIds: readonly string[],
): Promise<GapSuggestion[]> {
  if (athleteIds.length === 0) return [];
  return deriveFromInputs(organizationId, await readSuggestionInputs(organizationId, athleteIds));
}

// ---------------------------------------------------------------------------
// GAP JUSTIFICATION -- the narrow, additive read this module also owns.
//
// When a coach confirms a suggestion above (see the coach progression-
// intelligence page's handleConfirmSuggestion), the resulting
// pilot.progression_gaps row is written with detected_from set to
// `deterministic_rule:<rule>` and detection_data set to this module's own
// `evidence` object for that rule. The exact numbers already land in the
// gap's own gap_description as prose (see each rule's suggested_description
// above), which staff read as stored. For staff this section restates that
// same justification as typed fields, scoped to exactly the rollup fields the
// rule that flagged this gap actually used. An athlete or parent reads
// familyGapDescription and familyGapJustifications instead: words, no fields.
//
// A manually-created gap (detected_from = 'coach_observation' or anything
// else that is not this prefix) gets no justification: there is no rule
// evidence to restate, and showing rollup numbers next to it would imply a
// connection that was never made.
//
// assignments_stalled is deliberately mapped to an EMPTY field list: its
// evidence (stalled_count, oldest_due_date) comes from getStalledAssignments
// above, which is not part of AthletePerformanceRow / the Performance
// Analytics rollup at all. There is nothing in the rollup to slice for it,
// and the assignment's own due_date/completion_percentage are already visible
// to the athlete/parent via GET /api/pilot/progression/assignments -- so
// this rule contributes no rows to getGapJustifications rather than reaching
// for an approximate substitute.
//
// transfer_check_failed and competition_loss_unresolved are empty for exactly
// the same reason, and between them they are the case that proves the Record's
// exhaustiveness is worth keeping. Rule 4's evidence (metric_kind,
// controlled_makes/misses, live_makes/misses) comes from the false-progress
// readout over pilot.training_attempts; Rule 5's (loss_count, the lesson note,
// the competition name and date) comes from pilot.external_competition_entries.
// Neither is anything the Performance Analytics rollup carries. Reaching for a
// rollup field that merely correlates with a transfer failure or a competition
// loss would be inventing a justification the rule never actually read.
//
// Both were added by PRs that were green in isolation and broke main on merge,
// which is worth stating plainly here: three of the five rules now in this
// union arrived that way. See the "not done" note in the PR that added this
// comment -- the durable fix is a branch-protection setting, not more code.
//
// The map is typed Record<SuggestionRule, ...> rather than Partial<...> on
// purpose: a new rule cannot be added to the union without the compiler
// stopping here and forcing a decision about what an athlete or parent is
// shown as its justification. That is a deliberate speed bump on a
// minor-facing disclosure surface, so if a future rule has no rollup
// evidence, map it to [] as these two are -- do not loosen the type.

const DETECTED_FROM_RULE_PREFIX = 'deterministic_rule:';

/**
 * The exact AthletePerformanceRow fields each deterministic rule reads (see
 * deriveSuggestions above) -- restated here as an explicit allowlist so the
 * athlete/parent-facing justification slice has one place to import from
 * rather than a second, possibly-drifting list of "safe" fields.
 */
export const RULE_JUSTIFICATION_FIELDS: Readonly<Record<SuggestionRule, readonly (keyof AthletePerformanceRow)[]>> = {
  readiness_falling: [
    'avg_readiness',
    'readiness_count',
    'readiness_early_avg',
    'readiness_late_avg',
    'readiness_early_count',
    'readiness_late_count',
  ],
  training_days_dropping: ['training_days', 'training_days_early', 'training_days_late'],
  assignments_stalled: [],
  transfer_check_failed: [],
  competition_loss_unresolved: [],
  // Rule 6's evidence is a 5-week bucketed read from weeklySessionLoad.ts, not
  // the rollup's 28-day avg_session_load; slicing that field would show a
  // different number than the rule read. Same reasoning as Rules 4 and 5.
  load_jumped: [],
  // Rule 7 reads Rule 6's bucketed load plus check-in wellness
  // (wellnessTrend.ts), neither of which is a rollup field.
  load_up_wellness_down: [],
};

/** Extracts the rule name from a gap's stored detected_from, or null when the
 * gap was not produced by a confirmed deterministic suggestion (manual gaps,
 * or any future detected_from vocabulary this module does not recognise). */
export function ruleFromDetectedFrom(detectedFrom: string | null | undefined): SuggestionRule | null {
  if (!detectedFrom || !detectedFrom.startsWith(DETECTED_FROM_RULE_PREFIX)) return null;
  const rule = detectedFrom.slice(DETECTED_FROM_RULE_PREFIX.length);
  return rule in RULE_JUSTIFICATION_FIELDS ? (rule as SuggestionRule) : null;
}

export interface FamilyGapSource {
  gap_description: string;
  detected_from: string | null;
  detection_data: Record<string, unknown> | null;
}

/**
 * The words an athlete or parent reads for a confirmed gap. Rule 6
 * (load_jumped) gets Jason's plain sentence (2026-10-05, "A: Plain text");
 * the coach keeps the stored text, and every other gap is returned as stored.
 * The ratio comes from the stored evidence, rounded as the coach text rounds
 * it; when the gap carries no usable ratio, the stored text is returned rather
 * than a made-up number (overwatch, 2026-10-05).
 *
 * READINESS AND CHECK-INS (SHADOW build item 19, D6): no family reader, adult
 * or under-18, gets a check-in item, a check-in value or a readiness score
 * from a confirmed Rule 1 or Rule 7 gap, whatever its stored text or evidence
 * says. Rule 1 reads READINESS_FAMILY_LINE, and familyGapJustifications gives
 * it no "Why". Rule 7 reads its training-load part only: for an adult, Rule
 * 6's sentence; for an under-18, as below.
 *
 * UNDER-18s (OD-2026-11-17-004, OW25-31 A, "No ratio for under-18s; plain
 * numbers"): for a confirmed Rule 6 or Rule 7 gap, an under-18 athlete and
 * their parents read plain numbers instead -- logged sessions and minutes in
 * the confirmed week against the usual weeks' low-high range, and "Your coach
 * is looking at it." No ratio and no coach phrasing. With no usable load
 * numbers (or a failed read) they read LOAD_FAMILY_FALLBACK, never the stored
 * coach text (it carries the ratio).
 */
export function familyGapDescription(gap: FamilyGapSource, reader: FamilyReader): string {
  const rule = ruleFromDetectedFrom(gap.detected_from);
  if (rule === 'readiness_falling') return READINESS_FAMILY_LINE;
  if (rule !== 'load_jumped' && rule !== 'load_up_wellness_down') return gap.gap_description;
  if (reader.minor) return minorLoadSentence(reader);
  const ratio = loadJumpRatioShown(gap.detection_data, gap.gap_description);
  if (ratio === null) {
    // Rule 7's stored text names check-in items, so it is never the fallback.
    return rule === 'load_up_wellness_down' ? LOAD_FAMILY_FALLBACK : gap.gap_description.replace(REST_NOTE, '');
  }
  return `Your training this week was about ${ratio} times your usual week. Your coach is keeping an eye on it.`;
}

function loadJumpRatioShown(data: Record<string, unknown> | null, storedText: string): string | null {
  if (!data) return null;
  const shown = data.ratio_shown;
  if (typeof shown === 'string' && /^\d+\.\d$/.test(shown)) return shown;
  // Gaps confirmed before ratio_shown existed: the coach text itself says
  // "(2.4x," (Rule 7: "(2.4x)") -- take that, because rounding the stored 2-decimal ratio again
  // can disagree with it (2.449 -> 2.45 -> 2.5). Then the stored ratio.
  const fromText = /\((\d+\.\d)x[,)]/.exec(storedText);
  if (fromText) return fromText[1];
  const ratio = typeof data.ratio === 'number' ? data.ratio : Number.NaN;
  return Number.isFinite(ratio) && ratio > 0 ? ratio.toFixed(1) : null;
}

/** Who is reading a family gap, resolved per gap by getFamilyGapReaders. */
export interface FamilyReader {
  /** isMinor at read time. An unknown date of birth is a minor: the brief's
   * default, the same rule OD-2026-10-04-010 set for the adult pathway. */
  minor: boolean;
  /** The confirmed week's numbers (under-18 load gaps only), or null. */
  loadNumbers: FamilyLoadNumbers | null;
  /** "Nov 14": the gym day the gap was confirmed, the end of that week. */
  weekEnding: string | null;
}

export const ADULT_FAMILY_READER: FamilyReader = Object.freeze({ minor: false, loadNumbers: null, weekEnding: null });

/** What a family reader gets for a load gap with no usable numbers. */
export const LOAD_FAMILY_FALLBACK = 'Your coach is looking at your recent training.';

/** The readiness signal in family words. It names no source, item, value or
 * direction, so it stays true if Rule 1's source changes (D6). */
export const READINESS_FAMILY_LINE = 'Your coach is looking at how your training and recovery are going.';

function minorLoadSentence(reader: FamilyReader): string {
  const numbers = reader.loadNumbers;
  if (!numbers || !reader.weekEnding) return LOAD_FAMILY_FALLBACK;
  const { this_week: week, usual } = numbers;
  return [
    `In the 7 days to ${reader.weekEnding}: ${countOf(week.sessions, 'logged session')}, ${countOf(week.minutes, 'minute')}.`,
    `A usual week before that: ${rangeOf(usual.sessions_low, usual.sessions_high, 'logged session')}, `
      + `${rangeOf(usual.minutes_low, usual.minutes_high, 'minute')}.`,
    'Your coach is looking at it.',
  ].join(' ');
}

function countOf(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? '' : 's'}`;
}

function rangeOf(low: number, high: number, noun: string): string {
  return low === high ? countOf(low, noun) : `${low} to ${countOf(high, noun)}`;
}

const FAMILY_LOAD_RULES: ReadonlySet<SuggestionRule> = new Set(['load_jumped', 'load_up_wellness_down']);

/** The live athlete's date of birth for the family wording; null when unset or
 * the row is gone (both read as a minor, as athleteMinorLimits.ts does). */
export async function readAthleteDobForFamilyWording(organizationId: string, athleteId: string): Promise<string | null> {
  const row = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob
       from pilot.athletes
      where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  return row?.dob ?? null;
}

/**
 * One FamilyReader per gap, in order, for an athlete or parent reading this
 * athlete's gaps. An adult needs no further read. For an under-18, each
 * Rule 6/7 gap's numbers are read now from Rule 6's own weekly buckets
 * anchored at the gap's created_at (when the coach confirmed it), so they
 * describe the confirmed week whenever the family reads it. Computed at read
 * time, never stored. One read per distinct confirm day.
 */
export async function getFamilyGapReaders(
  organizationId: string,
  athleteId: string,
  dob: string | null | undefined,
  gaps: readonly { detected_from: string | null; created_at: unknown }[],
  now: Date = new Date(),
): Promise<FamilyReader[]> {
  if (!isMinor(dob, now)) return gaps.map(() => ADULT_FAMILY_READER);

  const byDay = new Map<string, Promise<WeeklyLoadRow[] | null>>();
  return Promise.all(gaps.map(async (gap): Promise<FamilyReader> => {
    const rule = ruleFromDetectedFrom(gap.detected_from);
    const anchor = gap.created_at instanceof Date || typeof gap.created_at === 'string'
      ? new Date(gap.created_at)
      : null;
    const day = anchor && Number.isFinite(anchor.getTime()) ? gymDayIso(anchor) : null;
    const weekEnding = anchor && day ? formatGymMonthDay(anchor) : null;
    if (!rule || !FAMILY_LOAD_RULES.has(rule) || !anchor || !day || !weekEnding) {
      return { minor: true, loadNumbers: null, weekEnding: null };
    }
    if (!byDay.has(day)) {
      // A failed read costs only this gap its numbers (Overwatch 2026-11-19):
      // it reads the no-number line, and the rest of the gaps or passbook
      // still loads. Never a ratio, never a made-up number. Logged as db.ts's
      // sanitizedPoolErrorLog logs pool errors: a validated SQLSTATE at most
      // (the same 5-character test as db.ts's sanitizedSqlState, inlined so
      // the many test mocks of ./db need not carry it), never the raw message
      // (it can name the host or user), the athlete or the record.
      byDay.set(day, getWeeklySessionLoads(organizationId, [athleteId], anchor).catch((error: unknown) => {
        const raw = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        const code = typeof raw === 'string' && /^[0-9A-Z]{5}$/.test(raw) ? raw : null;
        console.warn('family load numbers unread', code ? { code } : {});
        return null;
      }));
    }
    const rows = await byDay.get(day)!;
    return { minor: true, loadNumbers: rows ? readFamilyLoadNumbers(rows, athleteId) : null, weekEnding };
  }));
}

export interface GapJustificationSource {
  gap_id: string;
  detected_from: string | null;
  /** What the rule read when the gap was filed (the suggestion's evidence). */
  detection_data?: Record<string, unknown> | null;
  created_at?: string | Date | null;
}

export interface GapJustification {
  gap_id: string;
  rule: SuggestionRule;
  /** Today's numbers, from the current rollup. */
  fields: Partial<Record<keyof AthletePerformanceRow, number | null>>;
  /**
   * The numbers the gap was filed on, staff only (6F-F4). One entry per allowed
   * field; null means that number was not kept with the gap. It never falls back
   * to today's number.
   */
  filed: Partial<Record<keyof AthletePerformanceRow, number | null>>;
  /** When the gap was filed (ISO), or null when unknown. */
  filed_at: string | null;
}

/** What an athlete or parent reads behind a gap: the gap and a plain
 * sentence. No rule name and no analytics fields (OD-2026-10-08-003 R4,
 * "Family wording only": the rule numbers behind a gap are staff's). */
export interface FamilyGapJustification {
  gap_id: string;
  explanation: string;
}

const FAMILY_JUSTIFICATION_WORDING: Readonly<Record<SuggestionRule, string | null>> = {
  // SHADOW build item 19 (D6): no "Why" for Rule 1. Any sentence here would
  // name the readiness signal's source and direction to a family reader; the
  // gap's own family line (READINESS_FAMILY_LINE) is what they read. Staff
  // keep the rule and its fields.
  readiness_falling: null,
  training_days_dropping:
    'You have trained on fewer days lately than you did earlier in the month. Your coach is keeping an eye on it.',
  // No justification is produced for these (RULE_JUSTIFICATION_FIELDS is
  // empty), so no family sentence either; the gap's own family wording
  // (familyGapDescription) is what they read.
  assignments_stalled: null,
  transfer_check_failed: null,
  competition_loss_unresolved: null,
  load_jumped: null,
  load_up_wellness_down: null,
};

/**
 * The family-facing form of a justification: the same gaps a staff reader
 * gets a rule and fields for, each reduced to one plain sentence. Same
 * split as familyGapDescription (Jason 2026-10-05, "A: Plain text"): staff
 * keep the numbers, the family gets the words. A rule with no family
 * sentence is dropped rather than leaking its name.
 */
export function familyGapJustifications(items: readonly GapJustification[]): FamilyGapJustification[] {
  const out: FamilyGapJustification[] = [];
  for (const item of items) {
    const explanation = FAMILY_JUSTIFICATION_WORDING[item.rule];
    if (explanation) out.push({ gap_id: item.gap_id, explanation });
  }
  return out;
}

/**
 * Pure projection: given the one performance row for an athlete and the
 * detection source of each of their gaps, returns the allowed-fields-only
 * justification for every rule-generated gap. Gaps with no rule (manual), an
 * unrecognised rule, or an empty field list (assignments_stalled) contribute
 * nothing. Exported separately from getGapJustifications below so the
 * allowlisting is testable with no database, the same split
 * deriveSuggestions/getGapSuggestions already uses.
 */
export function buildGapJustifications(
  row: AthletePerformanceRow | undefined,
  gaps: readonly GapJustificationSource[],
): GapJustification[] {
  if (!row) return [];

  const justifications: GapJustification[] = [];
  for (const gap of gaps) {
    const rule = ruleFromDetectedFrom(gap.detected_from);
    if (!rule) continue;
    const allowedFields = RULE_JUSTIFICATION_FIELDS[rule];
    if (allowedFields.length === 0) continue;

    const fields: Partial<Record<keyof AthletePerformanceRow, number | null>> = {};
    for (const field of allowedFields) {
      fields[field] = row[field] as number | null;
    }
    const stored = gap.detection_data && typeof gap.detection_data === 'object' ? gap.detection_data : {};
    const filed: Partial<Record<keyof AthletePerformanceRow, number | null>> = {};
    for (const field of allowedFields) {
      const value = (stored as Record<string, unknown>)[field];
      filed[field] = typeof value === 'number' && Number.isFinite(value) ? value : null;
    }
    const filedAtDate = gap.created_at ? new Date(gap.created_at) : null;
    const filed_at = filedAtDate && !Number.isNaN(filedAtDate.getTime()) ? filedAtDate.toISOString() : null;
    justifications.push({ gap_id: gap.gap_id, rule, fields, filed, filed_at });
  }
  return justifications;
}

/**
 * DB-calling wrapper: one rollup fetch for the single athlete (default
 * window, same as the suggestion engine reads), projected down through
 * buildGapJustifications. Athlete-scoped by construction -- the caller
 * supplies exactly one athlete_id, already authorised by
 * assertActorCanAccessAthlete before this runs.
 */
export async function getGapJustifications(
  organizationId: string,
  athleteId: string,
  gaps: readonly GapJustificationSource[],
): Promise<GapJustification[]> {
  // Skip the rollup fetch entirely when nothing in this athlete's gaps could
  // ever produce a justification -- an athlete whose gaps are all manual
  // observations (the common case) costs this endpoint one query, not six.
  const hasEligibleGap = gaps.some((gap) => {
    const rule = ruleFromDetectedFrom(gap.detected_from);
    return rule !== null && RULE_JUSTIFICATION_FIELDS[rule].length > 0;
  });
  if (!hasEligibleGap) return [];

  const [row] = await getPerformanceRollup(organizationId, [athleteId], PERFORMANCE_WINDOW_DAYS_DEFAULT);
  return buildGapJustifications(row, gaps);
}
