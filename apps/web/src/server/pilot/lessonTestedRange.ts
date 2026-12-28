import { gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import type { BehaviourObservation } from './patterns/types';

// The range the v2 lesson values were tested in (docs/current/SHADOW_LESSON_BAR_V2.md section 9, points 1 to 3), for the
// lesson evaluator. Pure: no database, no clock. It says which sessions are a lesson's baseline, when its one look is, how
// long after the tier it began, and which of the tested limits it is outside. It judges no lesson: lessonJudgement.ts does.
//
// The answers it is built to are App Overwatch's (#3005 comments 8149460254 and 8150185239): AI calls under
// OD-2026-12-11-005, to be listed for the owner's end-of-build review.
//
// EVERY LIST OF READINGS HERE is one athlete's admitted readings of one behaviour (patterns/evidence.ts), counting or not:
// a change in who counts must move neither the window nor the number of sessions. Days are the gym's, as patterns/tiers.ts
// counts them. A session's day, and its place in the order, are those of its first reading (inference/drift.ts). One reading
// dated early must not take a session out of a count, so it is after the tier when any reading of it is, and in every week it has
// a reading in.

/** The tested limits, each with where it comes from. A lesson outside one abstains; no value here is a verdict's. */
export const LESSON_TESTED_RANGE = Object.freeze({
  /** Section 9 point 1; lesson_series.py CURRENT_WITHIN_DAYS. The day exactly this many before the last session's is in. */
  baselineDays: 84,
  /** The shortest baseline in the runs the values were chosen and confirmed on: "9 to 25 here" (PREREGISTRATION.md). */
  minimumBaselinePoints: 9,
  /** Section 9 point 2, 5 to 10 after points (run_lesson.py AFTER): the look is at the fewest, and past the most nothing is claimed. */
  lookAtAfterPoints: 5,
  maximumAfterPoints: 10,
  /** Section 9 point 3; run_lesson.py LAGS. The session that reached the tier is not one of them. */
  maximumSessionsSinceTier: 8,
  /** Section 9 point 3: "an athlete coded 3 or more times a week" abstains. A week is any 7 gym days in a row. */
  maximumSessionsInAWeek: 2,
});

const MS_PER_DAY = 86_400_000;
const DAYS_PER_WEEK = 7;

/** All that is read of a reading here. */
export type CodedReading = Pick<BehaviourObservation, 'sessionId' | 'observedAt'>;

interface CodedSession {
  readonly sessionId: string;
  readonly first: number;
  readonly last: number;
  readonly day: number;
  /** Every gym day it has a reading on, two when it runs past midnight, with how many. */
  readonly days: ReadonlyMap<number, number>;
}

/** The gym's calendar date of an instant as a whole day number, as patterns/tiers.ts has it. */
function gymDayOf(instant: number): number {
  const day = gymDayIso(instant);
  return day === null ? Number.NaN : Date.parse(`${day}T00:00:00Z`) / MS_PER_DAY;
}

/** The gym's midnight that begins a day. Solved on the gym's clock: a day is not always 24 hours. */
function beginningOf(day: number): number {
  return parseInstantAsGymTime(`${new Date(day * MS_PER_DAY).toISOString().slice(0, 10)}T00:00:00`)?.getTime() ?? Number.NaN;
}

const endOf = (day: number): number => beginningOf(day + 1) - 1;
const iso = (instant: number): string => new Date(instant).toISOString();

/** An instant that has to be readable. Admission has already refused a reading without one, so this is a caller's fault. */
function instant(time: string): number {
  const ms = Date.parse(time);
  if (!Number.isFinite(ms)) throw new TypeError('lessonTestedRange requires readable times.');
  return ms;
}

/** The sessions, in the order of their first readings, then by id. */
function sessionsOf(readings: readonly CodedReading[]): readonly CodedSession[] {
  const times = new Map<string, number[]>();
  for (const { sessionId, observedAt } of readings) times.set(sessionId, [...(times.get(sessionId) ?? []), instant(observedAt)]);
  return [...times].map(([sessionId, at]) => {
    const first = at.reduce((left, right) => Math.min(left, right));
    const days = new Map<number, number>();
    for (const day of at.map(gymDayOf)) days.set(day, (days.get(day) ?? 0) + 1);
    return { sessionId, first, last: at.reduce((left, right) => Math.max(left, right)), day: gymDayOf(first), days };
  }).sort((left, right) => left.first - right.first || left.sessionId.localeCompare(right.sessionId));
}

export interface LessonBaselineWindow {
  /** The gym's midnight that begins the window, as lessonLabelStep.ts and patterns/lessonCalibration.ts are given it. */
  readonly baselineFrom: string;
  /** The whole sessions in it. One with a reading before it, or at or after the lesson's start, is in neither phase. */
  readonly sessionIds: ReadonlySet<string>;
}

/**
 * The days a session may have been held on: the one most of its readings are on, or each of them when several have as many. A
 * session that also has a reading the day before ran past midnight, and is of that day.
 */
function possibleDaysOf({ days }: CodedSession): readonly number[] {
  const most = Math.max(...days.values());
  return [...days].flatMap(([day, readings]) => (readings === most ? [days.has(day - 1) ? day - 1 : day] : []));
}

/**
 * Every session in the 84 gym days counted back from the last session wholly before the lesson, and no older one. None when
 * no session is. It is counted from that session, never from the lesson's start, which can be days later. When a wrong date
 * leaves the day of the last session uncertain there is a window for each day it may be, the latest first: whoever judges the
 * lesson must take the strictest answer (R3155-C06).
 */
export function lessonBaselineWindows(readings: readonly CodedReading[], startedAt: string): readonly LessonBaselineWindow[] {
  const start = instant(startedAt);
  const before = sessionsOf(readings).filter((session) => session.last < start);
  const possible = before.map(possibleDaysOf);
  // Whichever days are right, the last session was held no earlier than this.
  const earliest = Math.max(...possible.map((days) => Math.min(...days)));
  return [...new Set(possible.flat())].filter((day) => day >= earliest).sort((left, right) => right - left).map((day) => {
    const from = beginningOf(day - LESSON_TESTED_RANGE.baselineDays);
    return Object.freeze({
      baselineFrom: iso(from),
      sessionIds: new Set(before.filter((session) => session.first >= from).map((session) => session.sessionId)),
    });
  });
}

export interface LessonLook {
  /** The end of the gym day the look is made at. The engine is run at this time and never at a later one. */
  readonly asOf: string;
  readonly afterPoints: number;
}

/**
 * The one look: the end of the first closed gym day by which enough session points after the lesson count. Null while there
 * is none. `pointsBy` gives the points of the engine's own after series at the end of a day, on that day's own verdicts, so
 * a coach pair that lapses or is calibrated later moves nothing: only a change to the record does. A session still going at
 * midnight is a point of the day it began, on what was coded by then; the caller decides what the engine may do with part of one.
 */
export function lessonLook(input: {
  readonly readings: readonly CodedReading[];
  readonly startedAt: string;
  /** The night's review point: no gym day that ends after it is looked at. */
  readonly until: string;
  readonly pointsBy: (asOf: string) => number;
}): LessonLook | null {
  const until = instant(input.until);
  const start = instant(input.startedAt);
  // Too few coded sessions cannot give enough points, so no day before this one is asked about.
  const enough = sessionsOf(input.readings.filter((reading) => instant(reading.observedAt) >= start))[LESSON_TESTED_RANGE.lookAtAfterPoints - 1];
  if (!enough) return null;
  for (let day = enough.day; endOf(day) <= until; day += 1) {
    const asOf = iso(endOf(day));
    const afterPoints = input.pointsBy(asOf);
    if (afterPoints >= LESSON_TESTED_RANGE.lookAtAfterPoints) return Object.freeze({ asOf, afterPoints });
  }
  return null;
}

/**
 * How many coded sessions came after the one that first reached the tier and before the lesson, or null when the first reach
 * cannot be shown. A lesson that starts right after that session has none.
 *
 * The first reach is the earlier of two (the larger count): what today's record gives, asked at the end of every gym day,
 * and on a day with readings of several sessions at the end of each as well, because a tier can be reached in one and lost in the next;
 * and the day the first `established` snapshot ever saved was evidence for. A later one, after a lapse, resets nothing.
 */
export function sessionsSinceTier(input: {
  readonly readings: readonly CodedReading[];
  readonly startedAt: string;
  /** Whether the record as it now stands gives `established` at a time. */
  readonly establishedAt: (asOf: string) => boolean;
  /**
   * `evidence_cutoff` of the first `established` snapshot ever saved, a replaced one included; never its created_at.
   * It is taken to be the end of a gym day, as every caller saves it today (`lastClosedReviewPoint`): one in the middle of a
   * day would be read as that whole day, and could name a session that began after it.
   */
  readonly firstSavedCutoff: string | null;
}): number | null {
  const start = instant(input.startedAt);
  const sessions = sessionsOf(input.readings).filter((session) => session.first < start);
  if (sessions.length === 0) return null;
  const startDay = gymDayOf(start);
  /**
   * A whole day says only that the tier was reached during it. One session that ended that day is taken as the one that reached
   * it, and every other that ended then or on a later day comes after it, one still going at midnight included.
   */
  const sinceDay = (day: number): number => {
    const ends = sessions.map((session) => gymDayOf(session.last));
    return ends.filter((end) => end >= day).length - (ends.includes(day) ? 1 : 0);
  };

  const recorded = (): number | null => {
    // The lesson's own day has not ended when it starts, and no snapshot of it can stand by then.
    for (let day = sessions[0].day; day < startDay; day += 1) {
      const today = sessions.filter((session) => session.days.has(day));
      if (today.length > 1) {
        // One that runs on past midnight has not ended by this day's end, and is asked about on the next.
        const inOrder = today.filter((session) => gymDayOf(session.last) === day).sort((left, right) => left.last - right.last);
        const reached = inOrder.find((session) => input.establishedAt(iso(session.last)));
        // Every other session that ends then or later, one begun earlier and still under way included. When several end at the
        // same instant nobody can say which reached it, so one of them is left out and the rest count.
        if (reached) return sessions.filter((session) => session !== reached && session.last >= reached.last).length;
      }
      if (input.establishedAt(iso(endOf(day)))) return sinceDay(day);
    }
    return null;
  };
  const saved = (): number | null => {
    if (input.firstSavedCutoff === null) return null;
    const cutoff = instant(input.firstSavedCutoff);
    return cutoff < start ? sinceDay(gymDayOf(cutoff)) : null;
  };
  const counts = [recorded(), saved()].filter((count): count is number => count !== null);
  return counts.length > 0 ? Math.max(...counts) : null;
}

/**
 * The most sessions with any coded reading in any 7 gym days in a row, from the baseline window's start to the look. One that
 * runs past midnight is in the weeks of both its days.
 */
export function busiestWeek(readings: readonly CodedReading[], baselineFrom: string, lookAt: string): number {
  const [from, to] = [instant(baselineFrom), instant(lookAt)];
  const sessions = sessionsOf(readings.filter((reading) => instant(reading.observedAt) >= from && instant(reading.observedAt) <= to));
  const inWeek = (day: number): number => sessions.filter(({ days }) => [...days.keys()].some((other) => other >= day && other < day + DAYS_PER_WEEK)).length;
  return Math.max(0, ...sessions.flatMap(({ days }) => [...days.keys()].map(inWeek)));
}

export type LessonRangeBlocker =
  | 'TIER_FIRST_REACHED_UNKNOWN'
  | 'STARTED_LONGER_AFTER_TIER_THAN_TESTED'
  | 'CODED_MORE_OFTEN_THAN_TESTED'
  | 'BASELINE_SHORTER_THAN_TESTED'
  | 'FEWER_AFTER_POINTS_THAN_TESTED'
  | 'MORE_AFTER_POINTS_THAN_TESTED';

/**
 * Every tested limit a lesson is outside; empty when it is inside all of them. Each says the lesson is not judged, never
 * that it failed. The points are the engine's own series at the look, so they are fixed with it. A number that is none
 * is outside.
 */
export function lessonRangeBlockers(lesson: {
  readonly baselinePoints: number;
  readonly afterPoints: number;
  readonly sessionsSinceTier: number | null;
  readonly busiestWeek: number;
}): readonly LessonRangeBlocker[] {
  const range = LESSON_TESTED_RANGE;
  const blockers: LessonRangeBlocker[] = [];
  if (lesson.sessionsSinceTier === null) blockers.push('TIER_FIRST_REACHED_UNKNOWN');
  else if (!(lesson.sessionsSinceTier <= range.maximumSessionsSinceTier)) blockers.push('STARTED_LONGER_AFTER_TIER_THAN_TESTED');
  if (!(lesson.busiestWeek <= range.maximumSessionsInAWeek)) blockers.push('CODED_MORE_OFTEN_THAN_TESTED');
  if (!(lesson.baselinePoints >= range.minimumBaselinePoints)) blockers.push('BASELINE_SHORTER_THAN_TESTED');
  if (!(lesson.afterPoints >= range.lookAtAfterPoints)) blockers.push('FEWER_AFTER_POINTS_THAN_TESTED');
  if (!(lesson.afterPoints <= range.maximumAfterPoints)) blockers.push('MORE_AFTER_POINTS_THAN_TESTED');
  return Object.freeze(blockers);
}
