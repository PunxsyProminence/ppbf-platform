import { formatGymClock24, gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import { seriesTimingBlockers } from './patterns/lessons';
import type { BehaviourObservation } from './patterns/types';

// The range the v2 lesson values were tested in (docs/current/SHADOW_LESSON_BAR_V2.md section 9, points 1 to 3), for the
// lesson evaluator. Pure: no database, no clock. It says which sessions are a lesson's baseline, when its one look is, how
// long after the tier it began, which of the tested limits it is outside, and whether a session's dates contradict it. It
// judges no lesson: lessonJudgement.ts does.
//
// The answers it is built to are App Overwatch's (#3005 comments 8149460254 and 8150185239): AI calls under
// OD-2026-12-11-005, to be listed for the owner's end-of-build review.
//
// EVERY LIST OF READINGS HERE is one athlete's admitted readings of one behaviour (patterns/evidence.ts), counting or not:
// a change in who counts must move neither the window nor the number of sessions. Days are the gym's, as patterns/tiers.ts
// counts them. A session's place in the order is that of its first reading (inference/drift.ts). The baseline window is counted
// from the day most of the last session's readings are on, under every day that leaves open. One reading dated early must not
// take a session out of a count, so it is after the tier when any reading of it is, and in every week it has a reading in.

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
/** A session with more than this between its first and last reading was not held in one sitting: one of its dates or times is wrong. */
const LONGEST_SITTING_MS = MS_PER_DAY / 2;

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

/** A time of day on a gym day. Solved on the gym's clock: a day is not always 24 hours. */
function onDay(day: number, clock: string): number {
  return parseInstantAsGymTime(`${new Date(day * MS_PER_DAY).toISOString().slice(0, 10)}T${clock}`)?.getTime() ?? Number.NaN;
}
/** The gym's midnight that begins a day. */
const beginningOf = (day: number): number => onDay(day, '00:00:00');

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
  /** The gym day the last session is taken to have been held on. */
  readonly lastDay: number;
  /** The gym's midnight that begins the window, as lessonLabelStep.ts and patterns/lessonCalibration.ts are given it. */
  readonly baselineFrom: string;
  /** The whole sessions in it. One with a reading before it, or at or after the lesson's start, is in neither phase. */
  readonly sessionIds: ReadonlySet<string>;
}

/**
 * The days a session may have been held on: the one most of its readings are on, or each of them when several have as many. With
 * a reading the day before as well it ran past midnight or has a wrong date, and the readings alone do not say which, so it may
 * be of either day.
 */
function possibleDaysOf({ days }: CodedSession): readonly number[] {
  const most = Math.max(...days.values());
  return [...new Set([...days].flatMap(([day, readings]) => (readings === most ? [day, ...(days.has(day - 1) ? [day - 1] : [])] : [])))];
}

const isAcross = (session: CodedSession, start: number): boolean => session.first < start && session.last >= start;

/**
 * The days on which a session with readings on both sides of the lesson's start may have been the last one before it: any up to
 * the lesson's own. One that was under way when the lesson was given is among them, because a wrong time on one that was over by
 * then reads the same (8173066193).
 */
function daysIfBefore(session: CodedSession, start: number): readonly number[] {
  if (!isAcross(session, start)) return [];
  const startDay = gymDayOf(start);
  return possibleDaysOf(session).filter((day) => day <= startDay);
}

const whollyBefore = (sessions: readonly CodedSession[], start: number): readonly CodedSession[] => sessions.filter((session) => session.last < start);
/** Whichever days are right, the last of these sessions was held no earlier than this. */
const earliestLastDay = (sessions: readonly CodedSession[]): number => Math.max(...sessions.map((session) => Math.min(...possibleDaysOf(session))));

/**
 * Every session in the 84 gym days counted back from the last session wholly before the lesson, and no older one. None when
 * no session is. It is counted from that session, never from the lesson's start, which can be days later. When the day of the
 * last session is uncertain there is a window for each day it may be, the latest first: whoever judges the lesson must take the
 * strictest answer (R3155-C06). A session that one reading puts past the lesson's start may still have been the last one, so its
 * days are added (8170746325). They are only ever added: with no session wholly before the lesson there is still no window.
 */
export function lessonBaselineWindows(readings: readonly CodedReading[], startedAt: string): readonly LessonBaselineWindow[] {
  const start = instant(startedAt);
  const sessions = sessionsOf(readings);
  const before = whollyBefore(sessions, start);
  if (before.length === 0) return [];
  const earliest = earliestLastDay(before);
  return [...new Set([...before.flatMap(possibleDaysOf), ...sessions.flatMap((session) => daysIfBefore(session, start))])].filter((day) => day >= earliest).sort((left, right) => right - left).map((lastDay) => {
    const from = beginningOf(lastDay - LESSON_TESTED_RANGE.baselineDays);
    return Object.freeze({
      lastDay,
      baselineFrom: iso(from),
      sessionIds: new Set(before.filter((session) => session.first >= from).map((session) => session.sessionId)),
    });
  });
}

/**
 * Every way the `lastDay` of several lessons can fall together, one day for each start given. A session was held on one day, so
 * one that is the last before several lessons is taken to be of the same day for all of them. One across a lesson's start is taken
 * both as before that lesson and as not, on each of its days. Null past `most` ways.
 */
export function lastDaysTogether(readings: readonly CodedReading[], starts: readonly string[], most: number): readonly (readonly number[])[] | null {
  const sessions = sessionsOf(readings);
  const before = starts.map((startedAt) => new Set(whollyBefore(sessions, instant(startedAt))));
  let ways: readonly (readonly number[])[] = [before.map((each) => earliestLastDay([...each]))];
  for (const session of sessions) {
    const across = starts.map((startedAt) => new Set(daysIfBefore(session, instant(startedAt))));
    const last = (held: number, counted: boolean) => (way: readonly number[]): readonly number[] => (
      way.map((day, index) => (before[index].has(session) || (counted && across[index].has(held)) ? Math.max(day, held) : day))
    );
    // A session's earliest day moves no lesson past where it is already, so the ways only grow and the count can stop here.
    const next = possibleDaysOf(session).flatMap((held) => [...ways.map(last(held, false)), ...ways.map(last(held, true))]);
    ways = [...new Map(next.map((way) => [way.join(), way])).values()];
    if (ways.length > most) return null;
  }
  return ways;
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

/**
 * Whether a session has readings on both sides of the lesson's start and nothing shows it was under way when the lesson was
 * given: it cannot have been held on the lesson's own day, or it has no reading of that day on one side of the start. Then one
 * of its dates is wrong, or it ran past midnight on that side of the lesson, which its readings do not show. The engine leaves
 * such a session out whole (D25), and with it whatever it showed against the lesson, so the lesson is given no label
 * (8173586176).
 */
export function sessionDatedAcrossStart(readings: readonly CodedReading[], startedAt: string): boolean {
  const start = instant(startedAt);
  const startDay = gymDayOf(start);
  const [opens, closes] = [beginningOf(startDay), endOf(startDay)];
  const heldIn = (from: number, to: number) => new Set(
    readings.filter(({ observedAt }) => instant(observedAt) >= from && instant(observedAt) <= to).map(({ sessionId }) => sessionId),
  );
  const [before, after] = [heldIn(opens, start - 1), heldIn(start, closes)];
  return sessionsOf(readings).some((session) => isAcross(session, start) && !(
    possibleDaysOf(session).includes(startDay) && before.has(session.sessionId) && after.has(session.sessionId)
  ));
}

/**
 * Whether a session the lesson reads has readings on two gym days that are not next to each other. One session was not held on
 * both, so one of its dates is wrong, and nothing shows which. Two days in a row are no contradiction: it can have run past
 * midnight. The lesson reads every session with a reading from its baseline window's start on: in the window, up to its look, or
 * any session coded after it. A session wholly before the window does not count against it (8187870826). A day that cannot be
 * told from the next, as in a year below 1000, is a contradiction too (8230344996).
 */
export function sessionDatedDaysApart(readings: readonly CodedReading[], baselineFrom: string): boolean {
  const from = instant(baselineFrom);
  return sessionsOf(readings).some(({ last, day }) => last >= from && !(gymDayOf(last) - day <= 1));
}

/**
 * The readings' times if every session had been held in one sitting. In a session that was not, each reading more than half a day
 * from the session's middle reading is put on the date that brings it nearest, at its own time of day. That date is not known to be
 * the right one, so whoever judges the record judges it as it is dated as well, and takes the stricter answer (8243876119). There is
 * one answer for each middle: two when half of a session is on another date, and none when nothing moves. A reading on the middle
 * one's own day stays (a day's classes can share a session), and so does a session past midnight.
 */
export function timesInOneSitting(readings: readonly CodedReading[]): readonly ((reading: CodedReading) => string)[] {
  const times = new Map<string, number[]>();
  for (const { sessionId, observedAt } of readings) times.set(sessionId, [...(times.get(sessionId) ?? []), instant(observedAt)]);
  const long = [...times].map(([sessionId, at]) => [sessionId, at.sort((left, right) => left - right)] as const)
    .filter(([, at]) => at[at.length - 1] - at[0] > LONGEST_SITTING_MS);
  const around = (middleOf: (count: number) => number) => {
    const middles = new Map(long.map(([sessionId, at]) => [sessionId, at[middleOf(at.length)]]));
    return ({ sessionId, observedAt }: CodedReading): string => {
      const [time, middle] = [instant(observedAt), middles.get(sessionId)];
      if (middle === undefined || Math.abs(time - middle) <= LONGEST_SITTING_MS || gymDayOf(time) === gymDayOf(middle)) return observedAt;
      const clock = formatGymClock24(observedAt, { seconds: true })!;
      const [nearest] = [-1, 0, 1].map((by) => onDay(gymDayOf(middle) + by, clock)).sort((left, right) => Math.abs(left - middle) - Math.abs(right - middle));
      return iso(nearest + new Date(time).getUTCMilliseconds());
    };
  };
  const [lower, upper] = [around((count) => (count - 1) >> 1), around((count) => count >> 1)];
  const moved = [lower, upper].filter((timeOf) => readings.some((reading) => timeOf(reading) !== reading.observedAt));
  return moved.length === 2 && readings.every((reading) => lower(reading) === upper(reading)) ? [lower] : moved;
}

/**
 * Whether the timing rule (patterns/lessons.ts) holds only because of one coach's report: with it left out, the rule fails. The
 * earliest and the latest report of each side are enough to ask about. Leaving out any other moves a side's middle no further,
 * and its range not at all.
 */
export function timingRestsOnOneReport(before: readonly BehaviourObservation[], after: readonly BehaviourObservation[]): boolean {
  const withoutAnEnd = (side: readonly BehaviourObservation[]): readonly (readonly BehaviourObservation[])[] => {
    const inOrder = side.map((reading) => ({ reading, clock: formatGymClock24(reading.observedAt, { seconds: true }) ?? '' }))
      .sort((left, right) => left.clock.localeCompare(right.clock)).map(({ reading }) => reading);
    return [inOrder.slice(1), inOrder.slice(0, -1)];
  };
  return withoutAnEnd(before).some((side) => seriesTimingBlockers(side, after).length > 0)
    || withoutAnEnd(after).some((side) => seriesTimingBlockers(before, side).length > 0);
}

/** Why the judging gives a lesson no label whatever its numbers are: the record contradicts itself. */
export type LessonRecordBlocker = 'SESSION_DATED_ACROSS_START' | 'SESSION_DATED_DAYS_APART';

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
