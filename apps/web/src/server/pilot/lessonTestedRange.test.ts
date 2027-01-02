import fs from 'node:fs';
import path from 'node:path';

import { formatGymClock24, gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import { APPROVED_ATHLETE_LESSON_V1, APPROVED_PATTERN_FORMATION_V1 } from './learningPolicyApprovedV1';
import {
  busiestWeek, lastDaysTogether, LESSON_TESTED_RANGE, lessonBaselineWindows, lessonLook, lessonRangeBlockers, sessionDatedAcrossStart, sessionDatedDaysApart, sessionsSinceTier, timesOnOneDay,
  timingRestsOnOneReport, type CodedReading,
} from './lessonTestedRange';
import { seriesTimingBlockers } from './patterns/lessons';
import { patternWindowPhase } from './patterns/tiers';
import type { BehaviourObservation } from './patterns/types';

// Made-up times only.

/** A time on the gym's clock. */
const gym = (time: string): string => parseInstantAsGymTime(time)!.toISOString();
/** Day 0 is 1 June 2026, so no clock change falls inside a test that counts days from it. */
const dayOf = (day: number): string => new Date(Date.UTC(2026, 5, 1) + day * 86_400_000).toISOString().slice(0, 10);
const at = (day: number, clock = '18:00:00'): string => gym(`${dayOf(day)}T${clock}`);
const dayEnd = (day: number): string => new Date(Date.parse(at(day + 1, '00:00:00')) - 1).toISOString();
const session = (sessionId: string, ...times: string[]): CodedReading[] => times.map((observedAt) => ({ sessionId, observedAt }));
/** One session on each day, named for it. */
const on = (...days: number[]): CodedReading[] => days.flatMap((day) => session(`day-${day}`, at(day), at(day, '18:30:00')));
/** Numbers from 0 up to 1, the same ones at every run (mulberry32). */
const randomFrom = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
};
/** The one window of a record whose dates leave no doubt. */
const lessonBaselineWindow = (readings: readonly CodedReading[], startedAt: string) => {
  const windows = lessonBaselineWindows(readings, startedAt);
  expect(windows.length).toBeLessThanOrEqual(1);
  return windows[0] ?? null;
};
const inWindow = (readings: readonly CodedReading[], startedAt: string) => [...lessonBaselineWindow(readings, startedAt)!.sessionIds].sort();

describe('the numbers are the ones that were tested', () => {
  const sim = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../../../../research/sim', file), 'utf8');

  test('each is in the simulator\'s source or its pre-registration', () => {
    expect(sim('ppbf_sim/lesson_series.py')).toContain(`\nCURRENT_WITHIN_DAYS = ${LESSON_TESTED_RANGE.baselineDays}\n`);
    expect(sim('ppbf_sim/run_lesson.py')).toContain(`\nAFTER = tuple(range(${LESSON_TESTED_RANGE.lookAtAfterPoints}, ${LESSON_TESTED_RANGE.maximumAfterPoints + 1}))`);
    expect(sim('ppbf_sim/run_lesson.py')).toContain(`\nLAGS = (0, 3, 5, ${LESSON_TESTED_RANGE.maximumSessionsSinceTier})\n`);
    expect(sim('ppbf_sim/run_lesson.py')).toContain(`\nBASE = {"sd": 1.0, "per_week": ${LESSON_TESTED_RANGE.maximumSessionsInAWeek}, "observer": 1}\n`);
    expect(sim('results/lesson_bar_v2/PREREGISTRATION.md')).toContain(`84-day window (${LESSON_TESTED_RANGE.minimumBaselinePoints} to 25 here)`);
  });

  test('the look is at the fewest after points the approved bar takes, and none can be changed at run time', () => {
    expect(LESSON_TESTED_RANGE.lookAtAfterPoints).toBe(APPROVED_ATHLETE_LESSON_V1.afterPoints);
    expect(Object.isFrozen(LESSON_TESTED_RANGE)).toBe(true);
  });
});

describe('the baseline window', () => {
  test('the 84th gym day before the last session is in, the 85th is not', () => {
    const start = at(100, '20:00:00');
    expect(inWindow(on(15, 16, 60, 100), start)).toEqual(['day-100', 'day-16', 'day-60']);
    expect(lessonBaselineWindow(on(15, 16, 60, 100), start)!.baselineFrom).toBe(at(16, '00:00:00'));
    // The first and last moments of that day, whatever the hour of the last session.
    const edge = [...session('first', at(16, '00:00:00')), ...session('late', at(16, '23:59:59')), ...session('before', at(15, '23:59:59')), ...on(100)];
    expect(inWindow(edge, start)).toEqual(['day-100', 'first', 'late']);
  });

  test('it is counted from the last session, not from the lesson, which can start days later', () => {
    const readings = on(16, 60, 100);
    for (const start of [at(100, '20:00:00'), at(103), at(140)]) expect(inWindow(readings, start)).toEqual(['day-100', 'day-16', 'day-60']);
  });

  test('gym days, across both clock changes, where 84 times 24 hours would be an hour out', () => {
    // 2026: the clocks go forward on 8 March and back on 1 November.
    for (const [first, last, midnight] of [['2026-02-01', '2026-04-26', '2026-02-01T05:00:00.000Z'], ['2026-09-20', '2026-12-13', '2026-09-20T04:00:00.000Z']]) {
      const readings = [...session('first', gym(`${first}T00:10:00`)), ...session('last', gym(`${last}T23:50:00`))];
      const window = lessonBaselineWindow(readings, new Date(Date.parse(gym(`${last}T23:50:00`)) + 60_000).toISOString())!;
      expect(window).toMatchObject({ baselineFrom: midnight });
      expect([...window.sessionIds]).toEqual(['first', 'last']);
    }
  });

  test('it begins on the day the pattern engine\'s own window of the same length does', () => {
    expect(APPROVED_PATTERN_FORMATION_V1.currentWithinDays).toBe(LESSON_TESTED_RANGE.baselineDays);
    // Every day of a year, so every way a clock change can fall inside the 84 days, morning and night.
    for (let day = 0; day < 365; day += 1) {
      for (const clock of ['00:05:00', '23:55:00']) {
        const last = at(day, clock);
        const [phase] = patternWindowPhase(APPROVED_PATTERN_FORMATION_V1, last)!;
        expect(lessonBaselineWindow(session('last', last), new Date(Date.parse(last) + 1).toISOString())!.baselineFrom).toBe(gym(`${phase.from}T00:00:00`));
      }
    }
  });

  test('whole sessions only: one across the window\'s start, or across the lesson\'s, is left out', () => {
    const start = at(100, '18:15:00');
    const readings = [...session('edge', at(15, '23:50:00'), at(16, '00:10:00')), ...on(16, 60, 98, 100)];
    // Day 100 reads as under way at the start. It is in neither window: the one counted from its day, or the one from day 98.
    expect(lessonBaselineWindows(readings, start).map(({ baselineFrom, sessionIds }) => [baselineFrom, [...sessionIds].sort()])).toEqual([
      [at(16, '00:00:00'), ['day-16', 'day-60', 'day-98']], [at(14, '00:00:00'), ['day-16', 'day-60', 'day-98', 'edge']],
    ]);
    expect(inWindow(readings, at(100, '20:00:00'))).toEqual(['day-100', 'day-16', 'day-60', 'day-98']);
    // A reading at the very start is after it.
    expect(inWindow([...on(98), ...session('at-start', start)], start)).toEqual(['day-98']);
  });

  test('one wrong date does not move it while more of the last session\'s readings are rightly dated', () => {
    const readings = [...on(12, 13, 16, 60, 97, 100), ...session('day-100', at(100, '18:10:00'))];
    for (const stray of [-200, 14, 90, 98, 101, 102]) {
      expect(lessonBaselineWindow([...readings, ...session('day-100', at(stray))], at(103))!.baselineFrom).toBe(at(16, '00:00:00'));
    }
  });

  test('when as many are on each of two days there is a window for each day the last session may have been held on (R3155-C06)', () => {
    const from = (...times: string[]) => lessonBaselineWindows([...on(12, 13, 16, 60, 97), ...session('two', ...times)], at(103)).map((window) => window.baselineFrom);
    expect(from(at(100), at(102))).toEqual([at(18, '00:00:00'), at(16, '00:00:00')]);
    // Dated early, it may have been held on day 98, or on day 50: then the last session is the one on day 97.
    expect(from(at(98), at(50))).toEqual([at(14, '00:00:00'), at(13, '00:00:00')]);
    // Another session's doubt is nothing when it was over before the last one either way.
    expect(from(at(90), at(50))).toEqual([at(13, '00:00:00')]);
    expect(from(at(98), at(100), at(102))).toHaveLength(3);
  });

  test('a session with readings on two days in a row ran past midnight or has a wrong date: both days are given (R3155-C06)', () => {
    const from = (...times: string[]) => lessonBaselineWindows([...on(16), ...session('last', ...times)], at(103)).map(({ lastDay, baselineFrom }) => [lastDay - Date.parse('2026-01-01') / 86_400_000, baselineFrom]);
    const both = from(at(100), at(101));
    expect(both.map(([, window]) => window)).toEqual([at(17, '00:00:00'), at(16, '00:00:00')]);
    expect(Number(both[0][0]) - Number(both[1][0])).toBe(1);
    // As late at night as it may be: the readings alone do not show that it ran on.
    expect(from(at(100, '23:50:00'), at(101, '00:20:00'))).toEqual(both);
    // Most of them on the second day may be a late start; most of them on the first leave one day, wherever the other one is.
    expect(from(at(100, '23:50:00'), at(101, '00:10:00'), at(101, '00:20:00'))).toEqual(both);
    expect(from(at(100), at(100, '18:10:00'), at(101))).toEqual([both[1]]);
  });

  test('a session that one reading puts past the lesson may still have been the last one: its day is added, and none is lost', () => {
    const from = (readings: readonly CodedReading[], start = at(103)) => lessonBaselineWindows(readings, start).map((window) => window.baselineFrom);
    const stray = (...days: number[]) => [...on(16, 97), ...session('last', at(100), at(100, '18:10:00'), ...days.map((day) => at(day)))];
    expect(from(stray(104))).toEqual([at(16, '00:00:00'), at(13, '00:00:00')]);
    // At the very start is after it too.
    expect(from(stray(103))).toEqual([at(16, '00:00:00'), at(13, '00:00:00')]);
    // As many readings after it as before: it may be of either day, and only the one before the lesson is a day it can be the last on.
    expect(from(stray(104, 104))).toEqual([at(16, '00:00:00'), at(13, '00:00:00')]);
    // A session after the lesson, with one reading dated before it, was not the last one before.
    expect(from(stray(104, 105, 105, 105))).toEqual([at(13, '00:00:00')]);
    // The lesson's own day is one of them, for a session that reads as under way when the lesson was given too.
    expect(from([...on(16, 97), ...session('under-way', at(103), at(103, '18:20:00'))], at(103, '18:10:00'))).toEqual([at(19, '00:00:00'), at(13, '00:00:00')]);
    // Whether the reading after the start is on another day or later on that one (8173066193).
    expect(from([...on(16, 97), ...session('morning', at(103, '10:00:00'), at(103, '10:10:00'), at(104))])).toEqual([at(19, '00:00:00'), at(13, '00:00:00')]);
    expect(from([...on(16, 97), ...session('morning', at(103, '10:00:00'), at(103, '10:10:00'), at(103, '23:59:00'))])).toEqual([at(19, '00:00:00'), at(13, '00:00:00')]);
    // Older than the last one either way, it changes nothing; and alone it makes no window where there was none.
    expect(from([...on(16, 101), ...session('older', at(100), at(100, '18:10:00'), at(104))])).toEqual([at(17, '00:00:00')]);
    expect(from(session('alone', at(100), at(100, '18:10:00'), at(104)))).toEqual([]);
  });

  test('a session with readings on both sides of the start contradicts itself unless it reads as under way then', () => {
    const dated = (...times: string[]) => sessionDatedAcrossStart([...on(16, 97, 110), ...session('one', ...times)], at(103));
    // Wholly before the start, or wholly from it on.
    expect(dated(at(90), at(100))).toBe(false);
    expect(dated(at(103), at(108))).toBe(false);
    expect(dated(at(100), at(100, '18:10:00'), at(104))).toBe(true);
    expect(dated(at(100), at(104), at(104, '18:10:00'))).toBe(true);
    // At the very start is from it on.
    expect(dated(at(100), at(100, '18:10:00'), at(103))).toBe(true);
    // Under way: readings of the lesson's own day on both sides of the start, as many of them as there are of any other.
    expect(dated(at(103, '17:50:00'), at(103, '18:10:00'))).toBe(false);
    expect(dated(at(103, '17:50:00'), at(103, '18:10:00'), at(104, '00:10:00'), at(104, '00:20:00'), at(104, '00:30:00'))).toBe(false);
    expect(dated(at(103, '17:50:00'), at(103, '18:10:00'), at(100), at(100, '18:10:00'), at(100, '18:20:00'))).toBe(true);
    // It may be of that day, and has no reading of it on one side of the start.
    expect(dated(at(100), at(103))).toBe(true);
    expect(dated(at(103, '10:00:00'), at(104), at(104, '18:10:00'))).toBe(true);
    expect(dated(at(103, '15:00:00'), at(103, '15:10:00'), at(104))).toBe(true);
    // From the first moment of that day to its last.
    expect(dated(at(103, '00:00:00'), at(103))).toBe(false);
    expect(dated(at(103, '17:59:00'), new Date(Date.parse(at(104, '00:00:00')) - 1).toISOString())).toBe(false);
  });

  test('a session with readings on two gym days that are not next to each other, one of them from the window\'s start on', () => {
    const dated = (...times: string[]) => sessionDatedDaysApart([...on(16, 97, 110), ...session('one', ...times)], at(90, '00:00:00'));
    expect(dated(at(100))).toBe(false);
    // Two days in a row, by a minute or by nearly two days; then a day between them, by just over one day.
    expect(dated(at(100, '23:59:00'), at(101, '00:00:00'))).toBe(false);
    expect(dated(at(100, '00:00:00'), at(101, '23:59:00'))).toBe(false);
    expect(dated(at(100, '23:59:00'), at(102, '00:00:00'))).toBe(true);
    // Three days in a row: the first and the last are not next to each other. Whatever the order.
    expect(dated(at(102), at(100), at(101))).toBe(true);
    expect(dated(at(100), at(100), at(-300))).toBe(true);
    // A year below 1000 gives a day that cannot be counted, whichever chance has it (8230344996).
    expect(dated(at(100), '0026-09-09T22:00:00.000Z')).toBe(true);
    expect(dated(at(100, '09:00:00'), at(100), '0999-09-09T22:00:00.000Z')).toBe(true);
    // Read from the window's first moment on; a session wholly before it is not.
    expect(dated(at(80), at(90, '00:00:00'))).toBe(true);
    expect(dated(at(80), new Date(Date.parse(at(90, '00:00:00')) - 1).toISOString())).toBe(false);
    // The clocks go back on 1 November 2026: a day of 25 hours is still one day.
    const [saturday, sunday, monday] = ['2026-10-31T23:59:00', '2026-11-01T23:59:00', '2026-11-02T00:00:00'].map((time) => parseInstantAsGymTime(time)!.toISOString());
    const across = (...times: string[]) => sessionDatedDaysApart(session('one', ...times), at(0));
    expect([across(saturday, sunday), across(sunday, monday), across(saturday, monday)]).toEqual([false, false, true]);
  });

  describe('the days several lessons are judged on together', () => {
    const day0 = lessonBaselineWindows(on(0), at(1))[0].lastDay;
    const together = (readings: readonly CodedReading[], starts: string[], most = 64) => (
      lastDaysTogether(readings, starts, most)?.map((way) => way.map((day) => day - day0)).sort((left, right) => left.join().localeCompare(right.join())) ?? null
    );
    const tied = (id: string, ...days: number[]) => session(id, ...days.map((day) => at(day)));

    test('a session two lessons share is of one day for both, and two sessions are of any of theirs', () => {
      expect(together(on(1, 5), [at(6), at(7)])).toEqual([[5, 5]]);
      expect(together(tied('one', 2, 5), [at(6), at(7)])).toEqual([[2, 2], [5, 5]]);
      expect(together([...tied('one', 12, 15), ...tied('two', 22, 25)], [at(16), at(26)])).toEqual([[12, 22], [12, 25], [15, 22], [15, 25]]);
      // Two doubts at once: the later of the days they give is the last one.
      expect(together([...tied('one', 12, 15), ...tied('two', 13, 14)], [at(16)])).toEqual([[13], [14], [15]]);
      // A doubt over before the last session is none of that lesson's; one across a lesson's start may or may not be.
      expect(together([...tied('one', 2, 5), ...on(8)], [at(9)])).toEqual([[8]]);
      expect(together([...on(1), ...tied('one', 2, 5)], [at(3), at(6)])).toEqual([[1, 2], [1, 5], [2, 2]]);
    });

    test('a session across one lesson\'s start and before another\'s is of the same day for both, or not before the first', () => {
      const readings = [...on(5), ...tied('across', 10, 14)];
      // Of day 10 or day 14; before the first lesson only on day 10, and then perhaps.
      expect(together(readings, [at(12), at(16)])).toEqual([[10, 10], [5, 10], [5, 14]]);
      expect(together(readings, [at(12)])).toEqual([[10], [5]]);
    });

    test('on 400 made-up records of three lessons, each lesson has in some way every day it can be judged on alone, and no other (R3155-C10)', () => {
      const random = randomFrom(3155);
      const pick = (among: number) => Math.floor(random() * among);
      let uncertain = 0;
      for (let record = 0; record < 400; record += 1) {
        // Sessions of two to five readings, now and then with one dated up to four days off.
        const readings = Array.from({ length: 8 }, (_, each) => 2 + each * 3 + pick(3)).flatMap((day, each) => session(`s-${each}`,
          ...Array.from({ length: 2 + pick(4) }, (_reading, chance) => at(day + (pick(5) === 0 ? pick(9) - 4 : 0), `18:0${chance}:00`))));
        const starts = [9, 17, 25].map((day) => at(day + pick(3), pick(2) === 0 ? '12:00:00' : '18:02:30'));
        const ways = lastDaysTogether(readings, starts, 10_000)!;
        starts.forEach((startedAt, lesson) => {
          const alone = lessonBaselineWindows(readings, startedAt).map(({ lastDay }) => lastDay);
          if (alone.length > 1) uncertain += 1;
          if (alone.length > 0) expect([...new Set(ways.map((way) => way[lesson]))].sort()).toEqual([...alone].sort());
        });
      }
      expect(uncertain).toBeGreaterThan(100);
    });

    test('past the most it is given it says so', () => {
      const readings = [...tied('one', 12, 15), ...tied('two', 22, 25)];
      expect(together(readings, [at(16), at(26)], 4)).toHaveLength(4);
      expect(together(readings, [at(16), at(26)], 3)).toBeNull();
    });
  });

  test('no session wholly before the lesson, no window', () => {
    expect(lessonBaselineWindow([], at(1))).toBeNull();
    expect(lessonBaselineWindow(on(5), at(5, '18:15:00'))).toBeNull();
  });
});

describe('the one look', () => {
  const start = at(0, '20:00:00');
  /** Points: the sessions after the start that some coach's verdict counts, on the day asked about. */
  const pointsOf = (readings: readonly CodedReading[], counts: (sessionId: string, asOf: string) => boolean = () => true) => jest.fn((asOf: string) => (
    new Set(readings.filter((each) => each.observedAt > start && each.observedAt <= asOf && counts(each.sessionId, asOf)).map((each) => each.sessionId)).size
  ));
  const look = (readings: readonly CodedReading[], pointsBy: (asOf: string) => number, until = dayEnd(60)) => lessonLook({ readings, startedAt: start, until, pointsBy });

  test('it is the end of the gym day the fifth session counts, and later sessions do not move it', () => {
    const five = on(2, 5, 9, 12, 16);
    expect(look(five, pointsOf(five))).toEqual({ asOf: dayEnd(16), afterPoints: 5 });
    const more = [...five, ...on(19, 23, 26)];
    expect(look(more, pointsOf(more))).toEqual({ asOf: dayEnd(16), afterPoints: 5 });
    expect(look(on(2, 5, 9, 12), pointsOf(on(2, 5, 9, 12)))).toBeNull();
    // Five coded, of which four count, are not enough: the sixth is the one.
    const six = on(2, 5, 9, 12, 16, 19);
    expect(look(six, pointsOf(six, (id) => id !== 'day-5'))).toEqual({ asOf: dayEnd(19), afterPoints: 5 });
  });

  test('two sessions on that day are both in it', () => {
    const readings = [...on(2, 5, 9, 12, 16), ...session('second', at(16, '20:00:00'))];
    expect(look(readings, pointsOf(readings))).toEqual({ asOf: dayEnd(16), afterPoints: 6 });
  });

  test('only a day that has ended by the review point', () => {
    const five = on(2, 5, 9, 12, 16);
    expect(look(five, pointsOf(five), dayEnd(15))).toBeNull();
    expect(look(five, pointsOf(five), new Date(Date.parse(dayEnd(16)) - 1).toISOString())).toBeNull();
    expect(look(five, pointsOf(five), dayEnd(16))).not.toBeNull();
  });

  test('F1: each day is asked on its own verdicts, so a pair that stops counting later leaves the look where it was', () => {
    const readings = on(2, 5, 9, 12, 16, 19, 23);
    const lapsed = pointsOf(readings, (_id, asOf) => asOf <= dayEnd(16));
    expect(look(readings, lapsed)).toEqual({ asOf: dayEnd(16), afterPoints: 5 });
  });

  test('a pair calibrated later is seen on the day it is, though that day has no session of the athlete\'s', () => {
    const readings = on(2, 5, 9, 12, 16, 19);
    expect(look(readings, pointsOf(readings, (_id, asOf) => asOf >= dayEnd(21)))).toEqual({ asOf: dayEnd(21), afterPoints: 6 });
  });

  test('a session coded late moves it: that is a change to the record', () => {
    const readings = on(2, 5, 7, 9, 12, 16);
    expect(look(readings, pointsOf(readings))).toEqual({ asOf: dayEnd(12), afterPoints: 5 });
  });

  test('no day is asked about before there are five coded sessions, and none without them', () => {
    const readings = on(2, 5, 9, 12, 16);
    const points = pointsOf(readings);
    look([...on(-9, -6, -2), ...readings], points);
    expect(points.mock.calls).toEqual([[dayEnd(16)]]);
    const none = pointsOf(readings);
    expect(look(on(-9, -6, -2, 2, 5, 9), none)).toBeNull();
    expect(none).not.toHaveBeenCalled();
  });

  test('a session at the very start of the lesson is after it', () => {
    const readings = [...session('at-start', start), ...on(2, 5, 9, 12)];
    expect(look(readings, () => 5)).toEqual({ asOf: dayEnd(12), afterPoints: 5 });
  });

  test('a day end is the gym\'s, on the short and the long day too', () => {
    for (const [day, end] of [['2026-03-08', '2026-03-09T03:59:59.999Z'], ['2026-11-01', '2026-11-02T04:59:59.999Z']]) {
      const readings = [1, 2, 3, 4, 5].flatMap((hour) => session(`s${hour}`, gym(`${day}T1${hour}:00:00`)));
      expect(lessonLook({ readings, startedAt: gym(`${day}T06:00:00`), until: end, pointsBy: () => 5 })).toEqual({ asOf: end, afterPoints: 5 });
    }
  });
});

describe('sessions since the tier was first reached', () => {
  const start = at(100, '20:00:00');
  const never = () => false;
  /** Established between these times, both included. */
  const between = (...spans: [string, string][]) => (asOf: string) => spans.some(([from, to]) => asOf >= from && asOf <= to);
  const since = (readings: readonly CodedReading[], establishedAt: (asOf: string) => boolean, firstSavedCutoff: string | null = null, startedAt = start) => (
    sessionsSinceTier({ readings, startedAt, establishedAt, firstSavedCutoff })
  );
  const outside = (sessions: number | null) => lessonRangeBlockers({ baselinePoints: 9, afterPoints: 5, busiestWeek: 2, sessionsSinceTier: sessions });

  test('8 sessions after the one that reached it pass, 9 abstain', () => {
    const eight = on(60, 63, 67, 70, 74, 77, 81, 84, 88);
    const reached = between([at(60), dayEnd(200)]);
    expect(since(eight, reached)).toBe(8);
    expect(outside(since(eight, reached))).toEqual([]);
    expect(outside(since([...eight, ...on(91)], reached))).toEqual(['STARTED_LONGER_AFTER_TIER_THAN_TESTED']);
    // Right after the session that reached it.
    expect(since(on(50, 60), reached)).toBe(0);
  });

  test('reached and lost on the same day: the end of each session is asked, so the day still counts', () => {
    const readings = [...on(50, 55), ...session('morning', at(60, '10:00:00'), at(60, '10:30:00')), ...session('evening', at(60, '18:00:00'), at(60, '18:30:00')), ...on(63, 67)];
    // Established at the end of the morning only, then again from day 67.
    const lapsed = between([at(60, '10:30:00'), at(60, '10:30:00')], [at(67), dayEnd(200)]);
    expect(since(readings, lapsed)).toBe(3);
    // Reached in the evening one, with the morning asked first.
    expect(since(readings, between([at(60, '18:30:00'), dayEnd(200)]))).toBe(2);
  });

  test('two sessions that end at the same instant: one reached it, and the other counts as after it', () => {
    const tied = [...session('long', at(60, '10:00:00'), at(60, '11:00:00')), ...session('short', at(60, '10:30:00'), at(60, '11:00:00'))];
    const reached = between([at(60, '11:00:00'), dayEnd(200)]);
    expect(since([...on(50), ...tied], reached)).toBe(1);
    // A third with the same end counts too, and one that ended before does not.
    expect(since([...tied, ...session('third', at(60, '10:45:00'), at(60, '11:00:00')), ...session('before', at(60, '08:00:00'))], reached)).toBe(2);
    // The tie decides: 7 sessions later is 8 in all and passes, 8 later is 9 and abstains.
    const later = on(63, 67, 70, 74, 77, 81, 84);
    expect(outside(since([...tied, ...later], reached))).toEqual([]);
    const nine = [...tied, ...later, ...on(88)];
    expect(since(nine, reached)).toBe(9);
    expect(outside(since(nine, reached))).toEqual(['STARTED_LONGER_AFTER_TIER_THAN_TESTED']);
    // Lost that evening and reached again later: neither the later reach nor a later saved snapshot hides the first.
    const lapsed = between([at(60, '11:00:00'), at(60, '11:00:00')], [dayEnd(84), dayEnd(200)]);
    expect(since(nine, lapsed, dayEnd(84))).toBe(9);
  });

  test('on a day with one session only its end is asked, as the nightly save asks', () => {
    const asked = jest.fn((asOf: string) => asOf === 'never');
    since([...on(50), ...session('one', at(52, '10:00:00')), ...session('two', at(52, '19:00:00'))], asked, null, at(53));
    expect(asked.mock.calls.map(([asOf]) => asOf)).toEqual([dayEnd(50), dayEnd(51), at(52, '10:00:00'), at(52, '19:00:00'), dayEnd(52)]);
  });

  test('a session that runs past midnight is a session of the next day too', () => {
    const past = session('past', at(60, '23:50:00'), at(61, '00:20:00'));
    const readings = [...on(50), ...past, ...on(61, 64, 68, 71, 75, 78, 82, 85, 89)];
    // Reached at its end, and held; or lost by that evening and reached again later; or known only from that day's snapshot.
    expect(since(readings, between([at(61, '00:20:00'), dayEnd(200)]))).toBe(9);
    expect(since(readings, between([at(61, '00:20:00'), at(61, '00:20:00')], [dayEnd(85), dayEnd(200)]))).toBe(9);
    expect(since(readings, never, dayEnd(61))).toBe(9);
    // On the day it began it had not ended, so nothing is asked at its end there.
    const asked = jest.fn((asOf: string) => asOf === 'never');
    since([...session('early', at(60, '10:00:00')), ...past], asked, null, at(62));
    expect(asked.mock.calls.map(([asOf]) => asOf)).toEqual([at(60, '10:00:00'), dayEnd(60), dayEnd(61)]);
  });

  test('two that overlap are asked in the order they end', () => {
    const readings = [...session('long', at(60, '10:00:00'), at(60, '12:00:00')), ...session('short', at(60, '10:30:00'), at(60, '11:00:00')), ...on(63)];
    const asked = jest.fn((asOf: string) => asOf === 'never');
    since(readings, asked, null, at(61));
    expect(asked.mock.calls.map(([asOf]) => asOf)).toEqual([at(60, '11:00:00'), at(60, '12:00:00'), dayEnd(60)]);
    // Reached at the end of the short one: the long one, begun before it, is still going, so it came after too.
    expect(since(readings, between([at(60, '11:00:00'), dayEnd(200)]))).toBe(2);
    expect(since(readings, between([at(60, '12:00:00'), dayEnd(200)]))).toBe(1);
  });

  test('a session that begins or ends exactly at the start', () => {
    const reached = between([at(60), dayEnd(200)]);
    expect(since(on(60, 63, 100), reached, null, at(100))).toBe(1);
    // It ends at the start: it is counted, and the tier is not asked for then.
    const asked = jest.fn((asOf: string) => asOf === 'never');
    const midnight = at(100, '00:00:00');
    since([...session('one', at(99, '12:00:00')), ...session('two', at(99, '23:00:00'), midnight)], asked, null, midnight);
    expect(asked.mock.calls.map(([asOf]) => asOf)).toEqual([at(99, '12:00:00'), dayEnd(99)]);
  });

  test('a later re-establishment does not reset the count', () => {
    const readings = on(50, 55, 60, 63, 67, 70, 74, 77, 81, 84, 88);
    const twice = between([dayEnd(55), dayEnd(62)], [dayEnd(84), dayEnd(200)]);
    expect(since(readings, twice)).toBe(9);
    expect(since(readings, twice, dayEnd(84))).toBe(9);
  });

  test('a first reach nobody can show is unknown, never zero, and abstains', () => {
    expect(since(on(60, 63), never)).toBeNull();
    expect(since([], () => true)).toBeNull();
    expect(since([], never, dayEnd(60))).toBeNull();
    expect(outside(null)).toEqual(['TIER_FIRST_REACHED_UNKNOWN']);
    // Reached on the lesson's own day, or after it, is not before the lesson.
    expect(since(on(60, 100), between([at(100), dayEnd(200)]))).toBeNull();
    expect(since(on(60, 63), never, dayEnd(100))).toBeNull();
  });

  test('the earlier of the record and the first saved snapshot, whichever it is', () => {
    const readings = on(60, 63, 67, 70, 74);
    const from67 = between([dayEnd(67), dayEnd(200)]);
    expect(since(readings, from67)).toBe(2);
    expect(since(readings, from67, dayEnd(60))).toBe(4);
    expect(since(readings, from67, dayEnd(74))).toBe(2);
    expect(since(readings, never, dayEnd(63))).toBe(3);
    // As the ladder stores it, to the microsecond.
    expect(since(readings, never, dayEnd(63).replace('Z', '999Z'))).toBe(3);
  });

  test('a day with several sessions that only its end shows is taken from its first one', () => {
    const readings = [...on(55), ...session('morning', at(60, '10:00:00')), ...session('evening', at(60, '19:00:00')), ...on(63)];
    expect(since(readings, between([dayEnd(60), dayEnd(200)]))).toBe(2);
    expect(since(readings, never, dayEnd(60))).toBe(2);
  });

  test('reached on a day with no session of the athlete\'s: every later session is after it', () => {
    const readings = on(55, 60, 63, 67);
    expect(since(readings, between([dayEnd(61), dayEnd(200)]))).toBe(2);
    expect(since(readings, never, dayEnd(61))).toBe(2);
    expect(since(readings, never, dayEnd(40))).toBe(4);
  });

  test('a session after it with one reading dated long before is still after it', () => {
    const readings = [...on(60, 63, 67, 70), ...session('day-63', at(5))];
    // By the record, at the day's end, and by the first saved snapshot.
    expect(since(readings, between([dayEnd(60), dayEnd(200)]))).toBe(3);
    expect(since(readings, never, dayEnd(60))).toBe(3);
    // One wholly before is not, nor is the one that reached it.
    expect(since([...on(50), ...readings], never, dayEnd(60))).toBe(3);
    // Nothing was coded on the day it was reached, or on the day before: a stray reading there makes no later session the one.
    const none = on(50, 63, 67, 70);
    for (const stray of [59, 60, 61]) expect(since([...none, ...session('day-67', at(stray))], never, dayEnd(60))).toBe(3);
    // One still going at midnight has readings after the day, so it is after it.
    expect(since([...session('past', at(60, '23:50:00'), at(61, '00:20:00')), ...on(63)], never, dayEnd(60))).toBe(2);
    // Two that overlap and are both over by the day before it is reached are neither of them after it.
    const overlap = [...session('long', at(59, '10:00:00'), at(59, '12:00:00')), ...session('short', at(59, '10:30:00'), at(59, '11:00:00'))];
    expect(since([...overlap, ...on(63)], never, dayEnd(60))).toBe(1);
  });

  test('sessions after the lesson began are not counted, and one under way at its start is', () => {
    const reached = between([at(60), dayEnd(200)]);
    expect(since(on(60, 63, 105, 110), reached)).toBe(1);
    expect(since(on(60, 63, 100), reached, null, at(100, '18:15:00'))).toBe(2);
  });

  test('nothing past the lesson\'s start is asked about', () => {
    const asked = jest.fn((asOf: string) => asOf === 'never');
    since([...on(60, 98), ...session('late', at(99, '23:00:00'), at(100, '00:30:00')), ...session('two', at(99, '12:00:00'))], asked, null, at(100, '00:20:00'));
    expect(asked.mock.calls.every(([asOf]) => asOf < at(100, '00:20:00'))).toBe(true);
    expect(asked).toHaveBeenCalledWith(at(99, '12:00:00'));
  });
});

describe('sessions in a week', () => {
  const whole = (readings: readonly CodedReading[]) => busiestWeek(readings, at(0, '00:00:00'), dayEnd(60));

  test('any 7 gym days in a row: the 7th day is in, the 8th is not', () => {
    expect(whole(on(0, 3, 6))).toBe(3);
    expect(whole(on(0, 3, 7))).toBe(2);
    // Twice a week, held, as tested.
    expect(whole(on(0, 3, 7, 10, 14, 17, 21))).toBe(2);
    expect(whole([])).toBe(0);
  });

  test('two sessions on one day are two', () => {
    expect(whole([...on(0, 3), ...session('second', at(3, '20:00:00'))])).toBe(3);
  });

  test('from the window\'s start to the look, on either side of the lesson', () => {
    const readings = on(0, 3, 5, 20, 40, 42, 44);
    expect(busiestWeek(readings, at(4, '00:00:00'), dayEnd(42))).toBe(2);
    expect(busiestWeek(readings, at(0, '00:00:00'), dayEnd(42))).toBe(3);
    expect(busiestWeek(readings, at(4, '00:00:00'), dayEnd(44))).toBe(3);
    // Both ends are in.
    const single = (day: number) => session(`day-${day}`, at(day));
    expect(busiestWeek([...single(0), ...single(3), ...single(6)], at(0), at(6))).toBe(3);
  });

  test('a session is in every week it has a reading in, so one wrong date takes it out of none', () => {
    const busy = (...readings: CodedReading[][]) => busiestWeek(readings.flat(), at(-60), dayEnd(60));
    expect(busy(on(38, 40, 42))).toBe(3);
    for (const stray of [-50, 10, 37, 39, 55]) expect(busy(on(38, 40, 42), session('day-40', at(stray)))).toBe(3);
    // One past midnight is in the weeks of both its days, and is one session in a week with both.
    const past = session('past', at(0, '23:50:00'), at(1, '00:20:00'));
    expect(busy(past, on(4, 7))).toBe(3);
    expect(busy(past, on(4, 8))).toBe(2);
  });
});

test('a saved day ends the search for the recorded one, and the count is the one the whole search gives (8163720885)', () => {
  const random = randomFrom(20270102);
  const upTo = (most: number) => Math.floor(random() * (most + 1));
  const two = (number: number) => String(number).padStart(2, '0');
  const time = (day: number) => at(day, `${two(upTo(23))}:${two(upTo(59))}:00`);
  let [asked, askedWhole, different] = [0, 0, 0];
  for (let record = 0; record < 1_000; record += 1) {
    // Up to eight sessions in twenty days, some on the same day and some on two.
    const dated = Array.from({ length: 1 + upTo(7) }, (_, index) => ({ sessionId: `s${index}`, day: upTo(20) })).flatMap(({ sessionId, day }) => (
      Array.from({ length: 1 + upTo(2) }, () => ({ sessionId, observedAt: time(random() < 0.2 ? day + 1 : day) }))));
    const startedAt = time(5 + upTo(16));
    const firstSavedCutoff = random() < 0.1 ? null : dayEnd(upTo(22));
    // Reached on some days and not on others, and then not at the end of each of the day's sessions.
    const days = new Set(Array.from({ length: upTo(6) }, () => dayOf(upTo(21))));
    const answers = new Map<string, boolean>();
    for (const readings of [dated, ...timesOnOneDay(dated).map((timeOf) => dated.map((reading) => ({ ...reading, observedAt: timeOf(reading) })))]) {
      const count = (cutoff: string | null, recorded: boolean) => {
        let asks = 0;
        const sessions = sessionsSinceTier({ readings, startedAt, firstSavedCutoff: cutoff, establishedAt: (asOf) => {
          asks += 1;
          if (!answers.has(asOf)) answers.set(asOf, days.has(gymDayIso(asOf)!) && random() < 0.7);
          return recorded && answers.get(asOf)!;
        } });
        return { sessions, asks };
      };
      const [whole, savedAlone, both] = [count(null, true), count(firstSavedCutoff, false), count(firstSavedCutoff, true)];
      const larger = [whole.sessions, savedAlone.sessions].filter((sessions) => sessions !== null);
      expect(both.sessions).toBe(larger.length > 0 ? Math.max(...larger) : null);
      expect(both.asks).toBeLessThanOrEqual(whole.asks);
      [asked, askedWhole] = [asked + both.asks, askedWhole + whole.asks];
      if (larger.length === 2 && larger[0] !== larger[1]) different += 1;
    }
  }
  // The two counts were both there and differed often enough to tell, and the saved day did shorten the search.
  expect(different).toBeGreaterThan(200);
  expect(asked).toBeLessThan(askedWhole * 0.8);
});

describe('the limits', () => {
  const inside = { baselinePoints: 9, afterPoints: 5, sessionsSinceTier: 8, busiestWeek: 2 };

  test('at every edge a lesson is inside, and one past it is named', () => {
    expect(lessonRangeBlockers(inside)).toEqual([]);
    expect(lessonRangeBlockers({ ...inside, afterPoints: 10, sessionsSinceTier: 0, busiestWeek: 1, baselinePoints: 25 })).toEqual([]);
    expect(lessonRangeBlockers({ ...inside, baselinePoints: 8 })).toEqual(['BASELINE_SHORTER_THAN_TESTED']);
    expect(lessonRangeBlockers({ ...inside, afterPoints: 4 })).toEqual(['FEWER_AFTER_POINTS_THAN_TESTED']);
    expect(lessonRangeBlockers({ ...inside, afterPoints: 11 })).toEqual(['MORE_AFTER_POINTS_THAN_TESTED']);
    expect(lessonRangeBlockers({ ...inside, sessionsSinceTier: 9 })).toEqual(['STARTED_LONGER_AFTER_TIER_THAN_TESTED']);
    expect(lessonRangeBlockers({ ...inside, busiestWeek: 3 })).toEqual(['CODED_MORE_OFTEN_THAN_TESTED']);
  });

  test('all that apply are named, and a number that is none is outside', () => {
    const all = lessonRangeBlockers({ baselinePoints: Number.NaN, afterPoints: Number.NaN, sessionsSinceTier: Number.NaN, busiestWeek: Number.NaN });
    expect(all).toHaveLength(5);
    expect(lessonRangeBlockers({ baselinePoints: 1, afterPoints: 20, sessionsSinceTier: null, busiestWeek: 9 })).toHaveLength(4);
  });

  test('a time that cannot be read is refused, not passed over', () => {
    expect(() => lessonBaselineWindow(session('s', 'not a time'), at(1))).toThrow('readable times');
    expect(() => lessonBaselineWindow(on(0), 'not a time')).toThrow('readable times');
  });
});

describe('every session on one day', () => {
  /** The readings' times under each middle, in the order given. */
  const put = (readings: readonly CodedReading[]) => timesOnOneDay(readings).map((timeOf) => readings.map(timeOf));
  const inYear = (year: string, time: string) => `${year}${time.slice(4)}`;

  test('a reading on another day than the middle one is put on that day, at its own time', () => {
    const rest = [at(10), at(10, '18:01:00'), at(10, '18:02:00')];
    for (const stray of [at(9, '18:03:00'), at(11, '18:03:00'), at(40, '18:03:00'), at(-400, '18:03:00')]) {
      expect(put([...session('s', stray, ...rest), ...on(12)])).toEqual([[at(10, '18:03:00'), ...rest, at(12), at(12, '18:30:00')]]);
    }
    expect(put(session('s', at(11, '00:00:00'), ...rest))).toEqual([[at(10, '00:00:00'), ...rest]]);
    // Nothing smaller than a second is lost: a revision is told by its moment.
    expect(put(session('s', at(11, '18:00:07').replace('.000Z', '.250Z'), ...rest))).toEqual([[at(10, '18:00:07').replace('.000Z', '.250Z'), ...rest]]);
  });

  test('however near it is: a session past midnight too, but not the classes of one day', () => {
    expect(put(session('late', at(3, '23:50:00'), at(3, '23:55:00'), at(4, '00:20:00')))).toEqual([[at(3, '23:50:00'), at(3, '23:55:00'), at(3, '00:20:00')]]);
    expect(put(session('early', at(6, '06:00:00'), at(6, '06:02:00'), at(5, '19:00:00')))).toEqual([[at(6, '06:00:00'), at(6, '06:02:00'), at(6, '19:00:00')]]);
    expect(put(session('a day', at(6, '00:05:00'), at(6, '05:30:00'), at(6, '18:00:00'), at(6, '23:55:00')))).toEqual([]);
  });

  test('with as many readings on two days each is tried, and sessions are told apart by their id', () => {
    const [here, there] = [at(5), at(9, '18:01:00')];
    expect(put(session('s', here, there))).toEqual([[here, at(5, '18:01:00')], [at(9), there]]);
    expect(put([...session('one', here), ...session('other', there)])).toEqual([]);
  });

  test('a year below 1000 is never the middle, however many readings have it', () => {
    // The gym's clock was 56 minutes off today's then, so the time of day is only near.
    const far = [at(10), at(10, '18:01:00'), at(10, '18:02:00')].map((time) => inYear('0026', time));
    const [[first, ...others]] = put(session('s', ...far, at(10, '18:03:00')));
    expect(first.slice(0, 10)).toBe('2026-06-11');
    expect(Math.abs(Date.parse(first) - Date.parse(at(10)))).toBeLessThan(3_600_000);
    expect(others.at(-1)).toBe(at(10, '18:03:00'));
    expect(put(session('s', ...far))).toEqual([]);
  });

  test('across a clock change the time of day stays', () => {
    const [before, after] = ['2026-10-30', '2026-11-03'].map((day) => (clock: string) => gym(`${day}T${clock}`));
    expect(put(session('s', before('18:00:00'), before('18:01:00'), after('18:02:00')))).toEqual([[before('18:00:00'), before('18:01:00'), before('18:02:00')]]);
    expect(put(session('s', after('00:10:00'), after('00:11:00'), before('00:12:00')))).toEqual([[after('00:10:00'), after('00:11:00'), after('00:12:00')]]);
  });
});

describe('the hour the clocks skip or repeat', () => {
  const put = (...times: string[]) => timesOnOneDay(session('s', ...times)).map((timeOf) => session('s', ...times).map(timeOf));

  test('a time in the hour that is skipped comes out an hour earlier, on the right day (R3235-03)', () => {
    // Half past two on 7 March, put on 8 March, when the clocks went from two to three.
    const rest = ['2026-03-08T07:30:00.000Z', '2026-03-08T07:31:00.000Z'];
    const [[moved]] = put('2026-03-07T07:30:00.250Z', ...rest);
    expect([moved, gymDayIso(moved), formatGymClock24(moved)]).toEqual(['2026-03-08T06:30:00.250Z', '2026-03-08', '01:30']);
  });

  test('a time in the hour that comes twice is taken as the first', () => {
    const rest = ['2026-11-01T16:00:00.000Z', '2026-11-01T16:01:00.000Z'];
    const [[moved]] = put('2026-10-31T05:30:00.250Z', ...rest);
    expect([moved, gymDayIso(moved), formatGymClock24(moved)]).toEqual(['2026-11-01T05:30:00.250Z', '2026-11-01', '01:30']);
  });
});

describe('a timing rule that rests on one report', () => {
  const reports = (...clocks: string[]) => clocks.map((clock, index) => ({ observationId: `${clock}/${index}`, observedAt: at(index, clock) }) as BehaviourObservation);

  test('leaving out the earliest and the latest of each side says the same as leaving out each one in turn', () => {
    let seed = 5;
    const next = (below: number): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((seed / 2_147_483_648) * below); };
    const side = () => reports(...Array.from({ length: 2 + next(7) }, () => `${16 + next(3)}:${10 + next(50)}:${10 + next(50)}`));
    const seen = { holds: 0, rests: 0 };
    for (let tried = 0; tried < 500; tried += 1) {
      const [before, after] = [side(), side()];
      if (seriesTimingBlockers(before, after).length > 0) continue;
      const rests = before.some((one) => seriesTimingBlockers(before.filter((each) => each !== one), after).length > 0)
        || after.some((one) => seriesTimingBlockers(before, after.filter((each) => each !== one)).length > 0);
      expect(timingRestsOnOneReport(before, after)).toBe(rests);
      seen[rests ? 'rests' : 'holds'] += 1;
    }
    expect(Math.min(seen.holds, seen.rests)).toBeGreaterThan(20);
  });

  test('a side with one report rests on it', () => {
    expect(timingRestsOnOneReport(reports('18:00:00'), reports('18:00:00', '18:00:00'))).toBe(true);
    expect(timingRestsOnOneReport(reports('18:00:00', '18:00:00'), reports('18:00:00', '18:00:00'))).toBe(false);
  });
});
