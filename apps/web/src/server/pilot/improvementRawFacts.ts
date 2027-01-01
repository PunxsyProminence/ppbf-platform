/**
 * Raw facts around a piece of work (ALGO-IMPROVE slice 6,
 * docs/current/SHADOW_IMPROVE_DESIGN.md sections 3.1, 4.1 "A reading" and
 * 4.2). Pure: rows in, facts out. No query, no clock, no route, and nothing in
 * the app calls it yet.
 *
 * WHAT IT GIVES
 *   readings  -- one athlete's records of one target, as the readings an
 *                episode is cut from (slice 2 will take them as
 *                `{ day, value, observers, times }`, oldest first, in
 *                its PR 2c). A behaviour
 *                gives one reading per session, its share of chances shown;
 *                energy gives one gym day's check-in answer. Each carries its
 *                gym clock times for TIMING-4, or null when any is not known.
 *                A session on more than one gym day gives no reading and is
 *                listed with its days, and a session of disputed attempts
 *                only is listed with its day, clocks and observers, in two
 *                lists every `read` result carries.
 *   costs     -- what a piece of work cost: delivered sessions, recorded
 *                minutes and session load, each a number or "not known" with
 *                its reason. Nothing is divided by a cost here.
 *   setting   -- one piece of work's setting standing (3.1; App Overwatch
 *                8191315834 on #3005). One window, 3.1's own: the reports on
 *                the 2nd to the 6th gym day after the last delivered session,
 *                with a stored direction and a known trained setting.
 *                `shown_elsewhere` when 3.1's line holds for one of them;
 *                `practice_only` when every report in the window has a known
 *                setting, at least one shows the wanted side in the trained
 *                setting and none shows it in another; else `not_known`. A
 *                setting is known only as one of the nine trained-setting keys
 *                other than `context:session`, which names the whole session
 *                and is the sampled-window form's starting value (App
 *                Overwatch 8224441495). Energy has no setting and gets no standing.
 *
 * Only a person's report counts, in readings and in the standing; the others
 * are listed with a reason. An `asOf` that is not an instant with a zone throws.
 *
 * WHAT IT DOES NOT GIVE. No episode window, rule 2 or usability check (slice
 * 2's), no change, average, rate, "higher" or "lower" (section 8 holds them
 * back), and nothing is stored. A missing or unreadable input is never filled
 * in: it is "not known", or the readings are `unreadable`.
 */

import { formatGymClock24, gymDayIso } from '../../lib/gymTime';
import { daysBefore, type GapOutcomeReading, gymDayOf, isDay, isEnergy } from './gapOutcome';
import { collapseToEpisodes } from './patterns/episodes';
import { trainedSettingError } from './interventionExecutions';
import { admitObservations, scopeFailure } from './patterns/evidence';
import { buildSessionRateSeries } from './patterns/inference/drift';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import type { BehaviourObservation, PatternReasonCode } from './patterns/types';
import {
  LOAD_JUMP_PRIOR_WEEKS,
  readLoadWeekCoverage,
  type WeeklyCoverageRow,
  type WeeklyLoadRow,
} from './weeklySessionLoad';

// ---------------------------------------------------------------- readings

/** One reading, in the shape slice 2's episodes take, with the raw counts beside it. */
export interface ImprovementReading {
  /** The gym day (YYYY-MM-DD). */
  readonly day: string;
  /** A behaviour: the share of chances in which it was shown. Energy: the 1-5 answer. */
  readonly value: number;
  /**
   * A behaviour: the coaches who observed the session, sorted. Empty when any
   * report in the session names no coach, so the session can never pass as
   * observed by the coaches it does name (patterns/lessons.ts
   * seriesObserverBlockers). Energy: null, because nobody observes a check-in.
   */
  readonly observers: readonly string[] | null;
  /** A behaviour's chances (attempts) and the chances it was shown in; null for energy. */
  readonly chances: number | null;
  readonly shown: number | null;
  readonly sessionId: string | null;
  /**
   * Gym clock times, "HH:MM:SS", sorted. A behaviour: one for each report the
   * day and observers are read from, because TIMING-4 reads every one (App
   * Overwatch 8227183934, item 1). Energy: the check-in's. Null when any one
   * is not known (gymClock); a time is never filled in.
   */
  readonly times: readonly string[] | null;
}

/** A session whose reports fall on more than one gym day, or on a day its `day:` key does not name, with those days, sorted. */
export interface SplitSession {
  readonly sessionId: string;
  readonly days: readonly string[];
}

/**
 * A session on one gym day whose every attempt is disputed, so it gives no
 * reading: its day, and its reports' clocks and observers in the form a
 * reading carries them. No share and no chances. The lesson path reads these
 * reports for TIMING-4 and the observer rule before it collapses attempts
 * (`evaluateValidatedAthleteLesson` in patterns/lessons.ts), so a caller counts them in the phase their day
 * falls in (App Overwatch 8233516023, item 1).
 */
export interface AllDisputedSession {
  readonly sessionId: string;
  readonly day: string;
  readonly times: readonly string[] | null;
  readonly observers: readonly string[];
}

export const READING_REASONS = [
  /** A report or an answered check-in whose day cannot be read, or whose time cannot be parsed, or a `day:` key that names no day. */
  'UNREADABLE_DAY',
  /** An answer that is not a whole number on the 1-5 scale. */
  'UNREADABLE_VALUE',
  /** Two answers on one gym day: the check-in table allows one. */
  'DUPLICATE_DAY',
] as const;
export type ReadingReason = (typeof READING_REASONS)[number];

/** A report left out: by the evidence rules, with the engine's own reason, or, if it would pass them, because no person made it. */
export type LeftOutReport = { readonly observationId: string; readonly reason: PatternReasonCode | 'NOT_HUMAN_OBSERVED' };

export type ReadingsResult =
  | {
    readonly state: 'read';
    readonly readings: readonly ImprovementReading[];
    /** Reports the evidence rules left out (patterns/evidence.ts), then those no person made. */
    readonly leftOut: readonly LeftOutReport[];
    /** Attempts the coaches disagree on (shown and not shown), by attempt key: counted as neither. */
    readonly disputedAttempts: readonly string[];
    /**
     * Sessions with no one gym day to stand on, by session id. Each gives no
     * reading and is never placed on one of its days. Always present, so a
     * caller cannot miss one: an episode whose span touches a listed day is
     * the caller's to refuse (App Overwatch 8227183934, item 3).
     */
    readonly splitSessions: readonly SplitSession[];
    /** Sessions of disputed attempts only, by session id, in the same order. Always present; empty for energy. */
    readonly allDisputedSessions: readonly AllDisputedSession[];
  }
  | { readonly state: 'unreadable'; readonly reasons: readonly ReadingReason[] };

const unreadable = (reasons: ReadingReason[]): ReadingsResult => Object.freeze({
  state: 'unreadable' as const,
  reasons: Object.freeze([...new Set(reasons)].sort()),
});

/** Every report reaching it is a person's (personsReports); it must also name the coach. */
const named = (report: BehaviourObservation): boolean => typeof report.observerAccountId === 'string'
  && report.observerAccountId.trim().length > 0;

/** The coaches who observed a session, sorted; empty when any report in it names no coach. */
const observersOf = (reports: readonly BehaviourObservation[]): readonly string[] => Object.freeze(reports.every(named)
  ? [...new Set(reports.map((report) => report.observerAccountId as string))].sort()
  : []);

/** By session id in code-point order, whatever the host's locale. */
const bySessionId = (left: { sessionId: string }, right: { sessionId: string }): number => (
  left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0);

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

/**
 * A record's clock at the gym, to the second, as the lesson path reads it for
 * TIMING-4 (lessons.ts seriesTimingBlockers; gymTime.ts formatGymClock24).
 * Null when it is not known: a bare day, which has no time; a time that cannot
 * be placed; or 00:00:00 at the gym, treated as a possible day-only stamp
 * (midnight-only). Never filled in.
 */
function gymClock(observedAt: unknown): string | null {
  if (typeof observedAt !== 'string' || isDay(observedAt) || gymDayOf(observedAt) === null) return null;
  const clock = formatGymClock24(observedAt, { seconds: true });
  return clock !== null && CLOCK.test(clock) && clock !== '00:00:00' ? clock : null;
}

/** Every record's gym clock, sorted, or null when any one is not known. */
function clocksOf(observedAts: readonly unknown[]): readonly string[] | null {
  const clocks = observedAts.map(gymClock);
  return clocks.every((clock): clock is string => clock !== null) ? Object.freeze([...clocks].sort()) : null;
}

/** Throws unless the value is an ISO instant with a zone: it is the caller's clock, not a record (8224441495). */
function requireInstant(value: unknown, name: string): void {
  if (typeof value !== 'string' || isDay(value) || gymDayOf(value) === null) {
    throw new TypeError(`${name} must be an ISO instant with a zone.`);
  }
}

/**
 * The reports that count: a person's, admitted as of `asOf` by the evidence
 * rules. Only a coach's report counts here, as design section 10 draws the
 * line for pose readings; the store holds nothing else today. The others are
 * set aside before the evidence rules run, so none can supersede or shadow a
 * person's report. They go through the rules in a pass of their own, so each
 * is listed with the engine's reason, or NOT_HUMAN_OBSERVED if it would pass.
 */
function personsReports(scope: { organizationId: string; athleteId: string; behaviourKey: string }, reports: readonly BehaviourObservation[], asOf: string) {
  const { admitted: counted, excluded } = admitObservations(scope, reports.filter((report) => report.interpretation === 'human_observed'), asOf);
  const others = admitObservations(scope, reports.filter((report) => report.interpretation !== 'human_observed'), asOf);
  const leftOut: LeftOutReport[] = [
    ...[...excluded, ...others.excluded].map((entry) => Object.freeze({ ...entry })),
    ...others.admitted.map((report) => Object.freeze({ observationId: report.observationId, reason: 'NOT_HUMAN_OBSERVED' as const })),
  ];
  return { counted, excluded, leftOut: Object.freeze(leftOut) };
}

/**
 * A session's gym days: its reports' days, and the day a `day:` session key
 * names (the store keys a session with no run by the gym's calendar day). One
 * day means the session stands on it; null in the set means a day is unreadable.
 */
const keyedDay = (sessionId: string): string | undefined => /^day:(.*)$/.exec(sessionId)?.[1];
function daysOfSession(sessionId: string, reports: readonly BehaviourObservation[]): Set<string | null> {
  const keyed = keyedDay(sessionId);
  return new Set([...reports.map((report) => gymDayOf(report.observedAt)), ...(keyed === undefined ? [] : [isDay(keyed) ? keyed : null])]);
}

/**
 * This athlete's reports of one behaviour as readings, one per session.
 *
 * The reports are admitted as of `asOf` by the evidence rules (a superseded,
 * out-of-scope or failed record is left out and listed; one made after `asOf`
 * is not counted at all), and only a person's count (personsReports). An
 * `asOf` that is not an instant with a zone throws. A chance is one attempt, as the lesson path counts
 * it: the reports of one rep are collapsed into it, and an attempt the coaches
 * disagree on counts for neither side and is listed (patterns/episodes.ts
 * collapseToEpisodes; lessons.ts comparedReadings). Each session's share then
 * comes from buildSessionRateSeries. The day and the observers are read from
 * every admitted person's report of the session, a disputed one included, and
 * so are its clock times. A session on one gym day whose every attempt is
 * disputed gives no share, so no reading: it is listed in
 * `allDisputedSessions` with its day, clocks and observers.
 *
 * A session whose reports fall on more than one gym day, or on a day its
 * `day:` key does not name, gives no reading: it is never placed on one of
 * them, and is listed in `splitSessions` with its days, sorted by session id
 * in code-point order, whatever the host's locale. The lesson path drops a
 * session too when it cannot be placed, one that straddles the work's start
 * (lessons.ts splitSessions); App Overwatch 8225780499 LOW 5, 8227183934 item
 * 3. Such a session is one whose reports were dated either side of midnight,
 * one typed after midnight and dated then included (behaviourObservations.ts
 * dates a report without a time when it is saved), and nothing here can
 * repair one. A report whose time cannot be read, or a `day:` key that names no
 * day, still makes the readings unreadable. Not caught here: a `run:` session
 * whose reports were all misdated alike, and a report saved with no time,
 * whose clock is the time it was saved.
 */
export function behaviourReadings(input: {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  readonly reports: readonly BehaviourObservation[];
  /** An ISO instant. */
  readonly asOf: string;
}): ReadingsResult {
  requireInstant(input.asOf, 'asOf');
  const scope = { organizationId: input.organizationId, athleteId: input.athleteId, behaviourKey: input.behaviourKey };
  const { counted: admitted, excluded, leftOut } = personsReports(scope, input.reports, input.asOf);
  if (excluded.some((entry) => entry.reason === 'INVALID_TIMESTAMP')) return unreadable(['UNREADABLE_DAY']);

  const bySession = new Map<string, BehaviourObservation[]>();
  for (const report of admitted) bySession.set(report.sessionId, [...(bySession.get(report.sessionId) ?? []), report]);
  const dayOf = new Map<string, string>();
  const splitSessions: SplitSession[] = [];
  for (const [sessionId, reports] of bySession) {
    const days = daysOfSession(sessionId, reports);
    if (days.has(null)) return unreadable(['UNREADABLE_DAY']);
    if (days.size === 1) dayOf.set(sessionId, [...days][0] as string);
    else splitSessions.push(Object.freeze({ sessionId, days: Object.freeze(([...days] as string[]).sort()) }));
  }

  const { episodes, disputedEpisodeKeys } = collapseToEpisodes(admitted.filter((report) => dayOf.has(report.sessionId)));
  const readings = buildSessionRateSeries(episodes).map((point) => {
    const reports = bySession.get(point.sessionId) ?? [];
    return Object.freeze({
      day: dayOf.get(point.sessionId) as string,
      value: point.rate,
      observers: observersOf(reports),
      chances: point.trials,
      shown: point.occurrences,
      sessionId: point.sessionId,
      times: clocksOf(reports.map((report) => report.observedAt)),
    });
  });

  return Object.freeze({
    state: 'read' as const,
    readings: Object.freeze(readings),
    leftOut,
    disputedAttempts: Object.freeze([...disputedEpisodeKeys].sort()),
    splitSessions: Object.freeze(splitSessions.sort(bySessionId)),
    allDisputedSessions: Object.freeze([...dayOf]
      .filter(([sessionId]) => !readings.some((reading) => reading.sessionId === sessionId))
      .map(([sessionId, day]) => {
        const reports = bySession.get(sessionId) ?? [];
        return Object.freeze({ sessionId, day, times: clocksOf(reports.map((report) => report.observedAt)), observers: observersOf(reports) });
      })
      .sort(bySessionId)),
  });
}

/**
 * Check-in energy as readings, one per gym day, with the gap verdict's day and
 * scale (gapOutcome.ts gymDayOf and isEnergy). An unanswered check-in is not a
 * reading. An answered one that cannot be placed or read, or two answers on one
 * gym day, makes them all unreadable. That is stricter than the gap verdict,
 * which checks values and days only inside its two phases; the check-in table
 * itself allows only 1-5 and one answer a day. Its time is the check-in's gym
 * clock. A bare day has none (null), and the gap read gives a bare day
 * (gapOutcomeResults.ts reads `checked_in_on`).
 */
export function energyReadings(checkIns: readonly GapOutcomeReading[]): ReadingsResult {
  const reasons: ReadingReason[] = [];
  const answered: { day: string; value: number; observedAt: string }[] = [];
  for (const checkIn of checkIns) {
    if (checkIn.value === null || checkIn.value === undefined) continue;
    const day = typeof checkIn.observedAt === 'string' ? gymDayOf(checkIn.observedAt) : null;
    if (day === null) reasons.push('UNREADABLE_DAY');
    if (typeof checkIn.value !== 'number' || !isEnergy(checkIn.value)) reasons.push('UNREADABLE_VALUE');
    if (day !== null) answered.push({ day, value: checkIn.value, observedAt: checkIn.observedAt as string });
  }
  const days = answered.map((reading) => reading.day);
  if (new Set(days).size < days.length) reasons.push('DUPLICATE_DAY');
  if (reasons.length > 0) return unreadable(reasons);

  answered.sort((left, right) => left.day.localeCompare(right.day));
  return Object.freeze({
    state: 'read' as const,
    readings: Object.freeze(answered.map(({ day, value, observedAt }) => Object.freeze({
      day, value, observers: null, chances: null, shown: null, sessionId: null, times: clocksOf([observedAt]),
    }))),
    leftOut: Object.freeze([]),
    disputedAttempts: Object.freeze([]),
    splitSessions: Object.freeze([]),
    allDisputedSessions: Object.freeze([]),
  });
}

// ------------------------------------------------------------------- costs

export const COST_REASONS = [
  'NO_SESSIONS',
  'UNREADABLE_SESSION_DAY',
  'MINUTES_NOT_RECORDED',
  'MINUTES_ZERO',
  'MINUTES_UNREADABLE',
  'NO_SPAN',
  'UNREADABLE_SPAN',
  /** The span reaches past the five weeks the load read covers. */
  'LONGER_THAN_READ',
  /** The span is not whole weeks, so the read's weeks reach outside the episode's days (4.2). */
  'SPAN_NOT_WHOLE_WEEKS',
  'LOAD_NOT_READ',
  /** The read's asOf is not on the span's last gym day, so its weeks are not the span's. */
  'READ_NOT_ON_SPAN_END',
  /** The read ran before the span's last gym day ended, so a session that day may still be open. */
  'DAY_NOT_ENDED',
  /** The count of sessions still open on the span's last day is missing, unreadable or above zero. */
  'SESSION_OPEN',
  /** A week of the span in which not every attended session has a rating and minutes. */
  'WEEK_NOT_FULLY_RATED',
  /** A week of the span with nothing attended that is not a marked rest week. */
  'WEEK_NOT_LOGGED',
  /** The rows contradict the coverage or themselves: a count, index, date or total that cannot hold (see loadCost). */
  'LOAD_ROWS_DISAGREE',
  'LOAD_ZERO',
] as const;
export type CostReason = (typeof COST_REASONS)[number];

/** A cost is a number, or "not known" with its reason. Missing or zero is never a number. */
export type Cost = { readonly known: true; readonly value: number } | { readonly known: false; readonly reason: CostReason };

/** One week of the load read: its days, its coverage counts and what they make it. */
export interface LoadWeek {
  readonly fromDay: string;
  readonly toDay: string;
  readonly attended: number;
  readonly rated: number;
  readonly status: 'fully_rated' | 'rest_marked' | 'not_fully_rated' | 'not_logged';
}

export interface WorkCosts {
  /** The count of stored delivered sessions, not of days. */
  readonly sessions: Cost;
  /** Recorded minutes only. A planned figure is beside it, labelled, and never used. */
  readonly minutes: Cost & { readonly planned: number | null };
  /**
   * Session effort x minutes over the episode's days: whole weeks of the read,
   * the last ending on the span's last day and the first starting on its first.
   * `fromDay` and `toDay` name them. Null when no week is placed.
   */
  readonly load: Cost & { readonly fromDay: string | null; readonly toDay: string | null; readonly weeks: readonly LoadWeek[] };
}

const known = (value: number): Cost => Object.freeze({ known: true as const, value });
const notKnown = (reason: CostReason): Cost => Object.freeze({ known: false as const, reason });
const DAY_MS = 86_400_000;

function minutesCost(actual: unknown, planned: unknown): WorkCosts['minutes'] {
  const plannedMinutes = typeof planned === 'number' && Number.isFinite(planned) && planned > 0 ? planned : null;
  const cost = actual === undefined || actual === null ? notKnown('MINUTES_NOT_RECORDED')
    : actual === 0 ? notKnown('MINUTES_ZERO')
      : typeof actual === 'number' && Number.isFinite(actual) && actual > 0 ? known(actual)
        : notKnown('MINUTES_UNREADABLE');
  return Object.freeze({ ...cost, planned: plannedMinutes });
}

/** The weekly reads, with the asOf instant both were taken at and when they ran. */
export interface LoadRead {
  readonly asOf: string;
  /** When the reads ran. The coverage leaves out a session still open then on its asOf day. */
  readonly readAt: string;
  /** This athlete's sessions dated on the span's last gym day still open when the reads ran. */
  readonly openSessions: number;
  readonly loads: readonly WeeklyLoadRow[];
  readonly coverage: readonly WeeklyCoverageRow[];
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : Number.NaN);

/**
 * A load read is the weeks ending on `lastDay` only when its asOf is on that gym day, it ran after that day ended, and no
 * session of that day was open, because the coverage leaves an open session out of `attended` (slice 6; slice 7 reads
 * the same checks, App Overwatch 8227183934 item 8).
 */
export function loadReadRefusal(read: Pick<LoadRead, 'asOf' | 'readAt' | 'openSessions'>, lastDay: string)
  : 'READ_NOT_ON_SPAN_END' | 'DAY_NOT_ENDED' | 'SESSION_OPEN' | null {
  if (gymDayIso(read.asOf) !== lastDay) return 'READ_NOT_ON_SPAN_END';
  if (!((gymDayIso(read.readAt) ?? '') > lastDay)) return 'DAY_NOT_ENDED';
  return read.openSessions !== 0 ? 'SESSION_OPEN' : null;
}

/** The read's five weeks, newest first, with asOf on `lastDay`: week 0 is the seven days ending on it, as the read counts them. */
export function loadWeeks(coverage: readonly WeeklyCoverageRow[], athleteId: string, lastDay: string): LoadWeek[] {
  return readLoadWeekCoverage(coverage, athleteId).map((week) => Object.freeze({
    fromDay: daysBefore(lastDay, week.week_index * 7 + 6),
    toDay: daysBefore(lastDay, week.week_index * 7),
    attended: week.attended,
    rated: week.rated,
    status: week.attended > 0
      ? (week.rated === week.attended ? 'fully_rated' as const : 'not_fully_rated' as const)
      : (week.status === 'rest_marked' ? 'rest_marked' as const : 'not_logged' as const),
  }));
}

/**
 * One week's rows, this athlete's only, against its coverage: true when they cannot hold. Counts that differ from the
 * coverage's, a number that is not a count, a week with not one coverage row or with more rated than attended, a load
 * with no session, or a row dated outside its week.
 */
export function loadWeekRowsDisagree(loads: readonly WeeklyLoadRow[], covered: readonly WeeklyCoverageRow[], week: LoadWeek): boolean {
  const outside = (day: string | null | undefined) => typeof day === 'string' && (day < week.fromDay || day > week.toDay);
  const counted = loads.reduce((sum, row) => sum + count(row.session_count), 0);
  const load = loads.reduce((sum, row) => sum + count(row.week_load), 0);
  return counted !== week.rated || !Number.isFinite(load) || covered.length !== 1 || week.rated > week.attended
    || loads.some((row) => count(row.session_count) === 0 && count(row.week_load) !== 0)
    || loads.some((row) => outside(row.newest_day))
    || covered.some((row) => outside(row.newest_day) || [row.attended, row.rated, row.marked_days].some((value) => Number.isNaN(count(value))));
}

function loadCost(
  span: { readonly firstDay: string; readonly lastDay: string } | null,
  athleteId: string,
  read: LoadRead | null,
): WorkCosts['load'] {
  const none = (reason: CostReason, weeks: readonly LoadWeek[] = [], fromDay: string | null = null, toDay: string | null = null) => (
    Object.freeze({ ...notKnown(reason), fromDay, toDay, weeks: Object.freeze(weeks) })
  );
  if (span === null) return none('NO_SPAN');
  if (!isDay(span.firstDay) || !isDay(span.lastDay) || span.firstDay > span.lastDay) return none('UNREADABLE_SPAN');
  const spanDays = (Date.parse(`${span.lastDay}T00:00:00Z`) - Date.parse(`${span.firstDay}T00:00:00Z`)) / DAY_MS + 1;
  const lastWeek = Math.ceil(spanDays / 7) - 1;
  if (lastWeek > LOAD_JUMP_PRIOR_WEEKS) return none('LONGER_THAN_READ');
  // A week total is not the episode's cost unless the first week starts on its first day (8224441495).
  if (spanDays % 7 !== 0) return none('SPAN_NOT_WHOLE_WEEKS');
  if (read === null) return none('LOAD_NOT_READ');
  const readRefusal = loadReadRefusal(read, span.lastDay);
  if (readRefusal !== null) return none(readRefusal);
  const mine = <T extends { athlete_id: string; week_index: number }>(rows: readonly T[]) => rows.filter((row) => row.athlete_id === athleteId);
  if ([...mine(read.loads), ...mine(read.coverage)].some((row) => !(Number.isInteger(row.week_index) && row.week_index >= 0))) {
    return none('LOAD_ROWS_DISAGREE');
  }

  const weeks = loadWeeks(read.coverage, athleteId, span.lastDay).slice(0, lastWeek + 1);
  const fromDay = weeks[weeks.length - 1].fromDay;
  if (weeks.some((week) => week.status === 'not_fully_rated')) return none('WEEK_NOT_FULLY_RATED', weeks, fromDay, span.lastDay);
  if (weeks.some((week) => week.status === 'not_logged')) return none('WEEK_NOT_LOGGED', weeks, fromDay, span.lastDay);

  let total = 0;
  for (const [index, week] of weeks.entries()) {
    const rows = mine(read.loads).filter((row) => row.week_index === index);
    if (loadWeekRowsDisagree(rows, mine(read.coverage).filter((row) => row.week_index === index), week)) {
      return none('LOAD_ROWS_DISAGREE', weeks, fromDay, span.lastDay);
    }
    total += rows.reduce((sum, row) => sum + count(row.week_load), 0);
  }
  if (!Number.isFinite(total)) return none('LOAD_ROWS_DISAGREE', weeks, fromDay, span.lastDay);
  if (!(total > 0)) return none('LOAD_ZERO', weeks, fromDay, span.lastDay);
  return Object.freeze({ ...known(total), fromDay, toDay: span.lastDay, weeks: Object.freeze(weeks) });
}

/**
 * What one piece of work cost (design 4.2). Each cost stands alone, and a
 * missing one is "not known", never zero. The load is the weakest of the
 * three, staff-only, never stored and never a target. It counts only over the
 * episode's days, so only a span of whole weeks (the read sums whole weeks;
 * the exact figure for any other span needs a session-by-session read). In
 * each week, every attended session must have a rating and minutes, or nothing
 * was attended and the week is a marked rest week, because a `logged` week may
 * miss up to a quarter of its ratings (weeklySessionLoad.ts RATED_SHARE_MIN).
 * The read leaves a session still open on its asOf day out of `attended`
 * (getWeeklyLoadCoverage), so the load waits until the span's last gym day has
 * ended with no session of it open. A `loadRead` whose `asOf` or `readAt` is
 * not an instant with a zone throws.
 */
export function workCosts(input: {
  /** One gym day per delivered session; two sessions on one day are two entries. */
  readonly sessionDays: readonly string[];
  /** The execution's recorded exposure (actual_exposure), and its plan (planned_exposure). */
  readonly actualExposure: Readonly<Record<string, unknown>> | null;
  readonly plannedExposure: Readonly<Record<string, unknown>> | null;
  /** The episode's span: its first "before" reading to its fifth "after" reading (slice 2). */
  readonly span: { readonly firstDay: string; readonly lastDay: string } | null;
  readonly athleteId: string;
  /** getWeeklySessionLoads and getWeeklyLoadCoverage for this athlete, both taken at `asOf`, an instant on the span's last gym day. */
  readonly loadRead: LoadRead | null;
}): WorkCosts {
  if (input.loadRead !== null) {
    requireInstant(input.loadRead.asOf, 'loadRead.asOf');
    requireInstant(input.loadRead.readAt, 'loadRead.readAt');
  }
  // Spread, so a hole in the list is read as a missing day and not skipped.
  const sessions = input.sessionDays.length === 0 ? notKnown('NO_SESSIONS')
    : [...input.sessionDays].every(isDay) ? known(input.sessionDays.length)
      : notKnown('UNREADABLE_SESSION_DAY');
  return Object.freeze({
    sessions,
    minutes: minutesCost(input.actualExposure?.minutes, input.plannedExposure?.minutes),
    load: loadCost(input.span, input.athleteId, input.loadRead),
  });
}

// --------------------------------------------------------- setting standing

export const SETTING_REASONS = [
  /** The behaviour has no stored direction, so neither side is the wanted one. */
  'NO_DIRECTION',
  /** The work's trained setting is not one of the nine setting keys. */
  'TRAINED_SETTING_NOT_KNOWN',
  'UNREADABLE_LAST_SESSION_DAY',
  /** A report whose gym day cannot be read and whose written date could be in the window, or is not a date. */
  'UNREADABLE_DAY',
  /**
   * A session in the window, by a report's day or by its `day:` key, has reports on two gym days, one with no
   * gym day, or a `day:` key that names another day than its reports' or no day.
   */
  'SESSION_ON_TWO_DAYS',
  /** A report in the window has no known setting: filed under a drill or a block, or not filed. */
  'SETTING_NOT_KNOWN',
  /** A report in another setting shows the wanted side, but the coaches disagree on its attempt. */
  'DISPUTED_ELSEWHERE',
  /** No attempt in the window shows the wanted side in the trained setting. */
  'NOT_SHOWN',
  /** The window's last gym day has not ended at asOf, so "none in another setting" is not yet so. */
  'WINDOW_OPEN',
] as const;
export type SettingReason = (typeof SETTING_REASONS)[number];

export type SettingStanding = (
  | { readonly standing: 'shown_elsewhere'; readonly sightings: readonly { readonly day: string; readonly setting: string }[] }
  | { readonly standing: 'practice_only' }
  | { readonly standing: 'not_known'; readonly reasons: readonly SettingReason[] }
) & { readonly leftOut: readonly LeftOutReport[] };

/** One of the nine trained-setting keys, but not `context:session`, the whole session (8224441495). */
const knownSetting = (key: unknown): key is string => typeof key === 'string' && key !== 'context:session'
  && trainedSettingError(key) === null;

/**
 * One piece of work's setting standing (3.1; App Overwatch 8191315834), from
 * this athlete's reports of one behaviour, admitted as of `asOf` as the
 * readings are. A chance is one attempt (collapseToEpisodes): a sighting or a
 * wanted side in the trained setting must be an attempt the coaches agree on,
 * and a disputed one in another setting keeps the work from `practice_only`.
 * `practice_only` also waits until the window's last gym day has ended, and
 * is kept back by a session in the window that is not on one gym day, which
 * gives no sighting either, or by a report with no gym day whose written date
 * could be in the window. A `day:` session key that names another day than
 * its reports' is a session not on one day. Every doubt gives `not_known`.
 * Only a person's report counts; the others are listed in `leftOut`, with the
 * evidence rules' exclusions. An `asOf` that is not an instant with a zone throws.
 */
export function settingStanding(input: {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  readonly direction: ImprovementDirection | null;
  /** The execution's trained_task_context_key. */
  readonly trainedSettingKey: string | null;
  /** The gym day of the work's last delivered session. */
  readonly lastSessionDay: string | null;
  readonly reports: readonly BehaviourObservation[];
  /** An ISO instant. */
  readonly asOf: string;
}): SettingStanding {
  requireInstant(input.asOf, 'asOf');
  const scope = { organizationId: input.organizationId, athleteId: input.athleteId, behaviourKey: input.behaviourKey };
  const { counted: admitted, leftOut } = personsReports(scope, input.reports, input.asOf);
  const notKnownFor = (reasons: SettingReason[]): SettingStanding => Object.freeze({
    standing: 'not_known' as const,
    reasons: Object.freeze([...new Set(reasons)].sort()),
    leftOut,
  });
  const wanted = input.direction === 'increase' ? 'occurrence' : input.direction === 'decrease' ? 'counterexample' : null;
  if (wanted === null) return notKnownFor(['NO_DIRECTION']);
  const trained = input.trainedSettingKey;
  if (!knownSetting(trained)) return notKnownFor(['TRAINED_SETTING_NOT_KNOWN']);
  if (!isDay(input.lastSessionDay)) return notKnownFor(['UNREADABLE_LAST_SESSION_DAY']);
  // daysBefore with a negative count counts forward.
  const first = daysBefore(input.lastSessionDay, -2);
  const last = daysBefore(input.lastSessionDay, -6);

  // By id: an attempt two coaches agree on comes back as a copy of its first report (patterns/episodes.ts).
  const days = new Map(admitted.map((report) => [report.observationId, gymDayOf(report.observedAt)]));
  const dayOf = (report: BehaviourObservation) => days.get(report.observationId) ?? null;
  const inWindow = admitted.filter((report) => {
    const day = dayOf(report);
    return day !== null && day >= first && day <= last;
  });
  // A person's report of this athlete and behaviour with no gym day, admitted or not, is in doubt unless the date written
  // on it is a day more than one day outside the window: read in any zone, a written day D is the gym's D-1 to D+1.
  const unplaced = input.reports.some((report) => {
    if (report.interpretation !== 'human_observed' || ![null, 'INVALID_TIMESTAMP'].includes(scopeFailure(scope, report))
      || gymDayOf(String(report.observedAt)) !== null) return false;
    const written = String(report.observedAt).slice(0, 10);
    return !isDay(written) || (written >= daysBefore(first, 1) && written <= daysBefore(last, -1));
  });
  // A session is in the window by a report's day or by the day its `day:` key names; it must be on one day.
  const inWindowDay = (day: string | undefined) => day !== undefined && day >= first && day <= last;
  const windowSessions = new Set([...inWindow, ...admitted.filter((report) => inWindowDay(keyedDay(report.sessionId)))]
    .map((report) => report.sessionId));
  const split = new Set([...windowSessions].filter((sessionId) => (
    daysOfSession(sessionId, admitted.filter((report) => report.sessionId === sessionId)).size !== 1)));
  const placed = inWindow.filter((report) => !split.has(report.sessionId));

  const { episodes } = collapseToEpisodes(placed);
  const elsewhere = (report: BehaviourObservation) => report.polarity === wanted
    && knownSetting(report.taskContextKey) && report.taskContextKey !== trained;
  const sightings = [...new Set(episodes.filter(elsewhere).map((episode) => JSON.stringify([dayOf(episode), episode.taskContextKey])))].sort();
  if (sightings.length > 0) {
    return Object.freeze({
      standing: 'shown_elsewhere' as const,
      sightings: Object.freeze(sightings.map((pair) => {
        const [day, setting] = JSON.parse(pair) as [string, string];
        return Object.freeze({ day, setting });
      })),
      leftOut,
    });
  }

  const reasons: SettingReason[] = [];
  if (unplaced) reasons.push('UNREADABLE_DAY');
  if (split.size > 0) reasons.push('SESSION_ON_TWO_DAYS');
  // Every report in the window, a split session's included, must have a known setting (8191315834).
  if (inWindow.some((report) => !knownSetting(report.taskContextKey))) reasons.push('SETTING_NOT_KNOWN');
  if (placed.some(elsewhere)) reasons.push('DISPUTED_ELSEWHERE');
  if (!episodes.some((episode) => episode.polarity === wanted && episode.taskContextKey === trained)) reasons.push('NOT_SHOWN');
  if (!((gymDayIso(input.asOf) ?? '') > last)) reasons.push('WINDOW_OPEN');
  return reasons.length > 0 ? notKnownFor(reasons) : Object.freeze({ standing: 'practice_only' as const, leftOut });
}
