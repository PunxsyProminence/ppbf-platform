import fs from 'node:fs';
import path from 'node:path';

import {
  type LoadCheckInRead,
  loadWithCheckIns,
  type StoredHeight,
  type StoredTestResult,
  testDayChanges,
} from './improvementTestDayAndLoad';
import type { RetestInput } from './retestTraining';
import type { WeeklyCoverageRow, WeeklyLoadRow } from './weeklySessionLoad';
import type { WellnessWindowRow } from './wellnessTrend';

const ORG = 'org-1';
const ATHLETE = 'athlete-1';
/** Sessions on 2026-05-04, 05-08 and 05-15: before is up to 05-03, after from 05-16. */
const WORK = { organizationId: ORG, athleteId: ATHLETE, sessionDays: ['2026-05-08', '2026-05-04', '2026-05-15'] };
const AS_OF = '2026-06-30T16:00:00Z';

/** A jump result on `day`, recorded at 16:00 that day (EDT), version 1. */
function result(n: number, day: string, value: number, extra: Partial<RetestInput> = {}, row: Partial<StoredTestResult> = {}): StoredTestResult {
  return {
    organizationId: ORG, athleteId: ATHLETE, protocolVersion: 1, ...row,
    result: {
      protocol_id: 'ppbf-jump-cmj-height', test_name: 'Countermovement jump', kind: 'jump', side: 'none', unit: 'cm',
      administered_on: day, value, shuttle: null, method: null, recorded_at: `${day}T20:00:00Z`, order_id: `a-${n}`, ...extra,
    },
  };
}
const cod = (n: number, day: string, value: number, side: 'left' | 'right', extra: Partial<RetestInput> = {}) => result(n, day, value, {
  protocol_id: 'ppbf-cod-505-5m', test_name: '505', kind: 'timed', unit: 's', side, method: 'timing_gates', ...extra,
});
function height(id: string, measuredOn: string, cm: number, extra: Partial<StoredHeight> = {}): StoredHeight {
  return { organizationId: ORG, athleteId: ATHLETE, heightId: id, measuredOn, heightCm: cm, recordedAt: `${measuredOn}T21:00:00Z`, supersedesHeightId: null, ...extra };
}
const changes = (results: StoredTestResult[], heights: StoredHeight[] = [], extra: Partial<Parameters<typeof testDayChanges>[0]> = {}) => (
  testDayChanges({ organizationId: ORG, athleteId: ATHLETE, work: WORK, results, heights, asOf: AS_OF, ...extra }));
function groups(results: StoredTestResult[], heights: StoredHeight[] = [], extra: Partial<Parameters<typeof testDayChanges>[0]> = {}) {
  const answer = changes(results, heights, extra);
  if (answer.state !== 'read') throw new Error(`expected a read, got ${JSON.stringify(answer)}`);
  return answer.groups;
}
const refusalsOf = (answer: { state: string; refusals?: readonly { reason: string }[] }) => (
  answer.state === 'refused' ? answer.refusals?.map((r) => r.reason) : answer.state);

describe('test-day change', () => {
  test('the latest day before the first session and the first day after the last, with buildRetestPairs\' difference', () => {
    const answer = changes([result(1, '2026-04-10', 29), result(2, '2026-04-20', 30.5), result(3, '2026-05-20', 32)]);
    expect(answer).toEqual({
      state: 'read', firstSessionDay: '2026-05-04', lastSessionDay: '2026-05-15',
      groups: [{
        protocolId: 'ppbf-jump-cmj-height', side: 'none', kind: 'jump', duringDays: [], laterDays: [], reasons: [],
        before: [{ assessmentId: 'a-2', day: '2026-04-20', value: 30.5, shuttle: null, unit: 'cm', method: null, protocolVersion: 1, height: null }],
        after: [{ assessmentId: 'a-3', day: '2026-05-20', value: 32, shuttle: null, unit: 'cm', method: null, protocolVersion: 1, height: null }],
        difference: { kind: 'more', amount: 1.5 },
      }],
    });
    expect(Object.isFrozen(answer)).toBe(true);
    expect(groups([result(1, '2026-04-20', 32), result(2, '2026-05-20', 31.25)])[0].difference).toEqual({ kind: 'less', amount: 0.75 });
    expect(groups([result(1, '2026-04-20', 32), result(2, '2026-05-20', 32)])[0].difference).toEqual({ kind: 'same' });
  });

  test('"after" is the first test day after the work; a later result changes nothing but the list of later days (8252343788)', () => {
    const two = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31)]);
    const three = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31), result(3, '2026-06-20', 35), result(4, '2026-06-25', 36)]);
    expect(three).toEqual([{ ...two[0], laterDays: ['2026-06-20', '2026-06-25'] }]);
  });

  test('a first day after that cannot be compared is named, and a later day is not searched for a better one', () => {
    const [group] = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31), result(3, '2026-05-20', 32), result(4, '2026-06-20', 33)]);
    expect(group).toMatchObject({ reasons: ['TWO_ON_ONE_DAY'], difference: null, laterDays: ['2026-06-20'] });
    expect(group.after.map((r) => r.assessmentId)).toEqual(['a-2', 'a-3']);
  });

  test('a result on or between the session days is on neither side and its day is listed; one recorded after asOf is not seen', () => {
    expect(groups([result(1, '2026-05-04', 30), result(2, '2026-05-10', 31), result(3, '2026-05-15', 32)])).toEqual([expect.objectContaining({
      before: [], after: [], duringDays: ['2026-05-04', '2026-05-10', '2026-05-15'], reasons: ['NO_RESULT_BEFORE', 'NO_RESULT_AFTER'] })]);
    const late = result(2, '2026-05-20', 31, { recorded_at: '2026-07-01T12:00:00Z' });
    expect(groups([result(1, '2026-04-20', 30), late])[0].reasons).toEqual(['NO_RESULT_AFTER']);
    expect(groups([result(1, '2026-05-20', 30)])[0].reasons).toEqual(['NO_RESULT_BEFORE']);
  });

  test('the 505 is read by side: two results on one day are named only for the same side (8227183934 item 7)', () => {
    const read = groups([cod(1, '2026-04-20', 2.61, 'left'), cod(2, '2026-04-20', 2.58, 'right'), cod(3, '2026-05-20', 2.55, 'left'),
      cod(4, '2026-05-20', 2.6, 'right'), cod(5, '2026-05-20', 2.57, 'right')]);
    expect(read.map((g) => [g.side, g.reasons, g.difference])).toEqual([
      ['left', [], { kind: 'less', amount: 0.06 }],
      ['right', ['TWO_ON_ONE_DAY'], null],
    ]);
  });

  test('the shuttle and a change of method keep their dated results, with no amount', () => {
    const shuttle = (n: number, day: string, level: number, at: number) => result(n, day, level, {
      protocol_id: 'ppbf-shuttle-20m', test_name: '20-m shuttle run', kind: 'shuttle', unit: 'level', shuttle: at });
    const [run] = groups([shuttle(1, '2026-04-20', 6, 3), shuttle(2, '2026-05-20', 7, 1)]);
    expect(run).toMatchObject({ difference: { kind: 'not_computed' }, reasons: [] });
    expect(run.before[0]).toMatchObject({ value: 6, shuttle: 3, unit: 'level' });
    const [timed] = groups([cod(1, '2026-04-20', 2.6, 'left'), cod(2, '2026-05-20', 2.5, 'left', { method: 'stopwatch' })]);
    expect(timed).toMatchObject({ difference: { kind: 'not_compared' }, reasons: [] });
    expect(groups([cod(1, '2026-04-20', 2.6, 'left', { method: null }), cod(2, '2026-05-20', 2.5, 'left', { method: null })])[0].difference)
      .toEqual({ kind: 'not_compared' });
  });

  test.each([
    ['a version not stored', { protocolVersion: null }, {}, ['VERSION_NOT_KNOWN']],
    ['another version', { protocolVersion: 2 }, {}, ['VERSIONS_DIFFER']],
    ['another unit', {}, { unit: 'in' }, ['UNITS_DIFFER']],
    ['no version and another unit', { protocolVersion: null }, { unit: 'in' }, ['VERSION_NOT_KNOWN', 'UNITS_DIFFER']],
  ])('%s is named, never compared', (_label, row, extra, reasons) => {
    const [group] = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31, extra, row)]);
    expect(group).toMatchObject({ reasons, difference: null });
    expect(group.after).toHaveLength(1);
  });

  test('two results on one day hide no other cause', () => {
    const [group] = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 12.1, { unit: 'in' }), result(3, '2026-05-20', 12.2, { unit: 'in' }, { protocolVersion: 2 })]);
    expect(group.reasons).toEqual(['TWO_ON_ONE_DAY', 'VERSIONS_DIFFER', 'UNITS_DIFFER']);
  });

  test('known versions that differ are named beside one not known; known versions that agree are not (8253935435)', () => {
    const after = (version: number) => [result(2, '2026-05-20', 31, {}, { protocolVersion: version }), result(3, '2026-05-20', 32, {}, { protocolVersion: null })];
    expect(groups([result(1, '2026-04-20', 30), ...after(2)])[0].reasons).toEqual(['TWO_ON_ONE_DAY', 'VERSION_NOT_KNOWN', 'VERSIONS_DIFFER']);
    expect(groups([result(1, '2026-04-20', 30), ...after(1)])[0].reasons).toEqual(['TWO_ON_ONE_DAY', 'VERSION_NOT_KNOWN']);
  });

  test('two results on the before day only', () => {
    const [group] = groups([result(1, '2026-04-20', 30), result(2, '2026-04-20', 30.5), result(3, '2026-05-20', 31)]);
    expect(group).toMatchObject({ reasons: ['TWO_ON_ONE_DAY'], difference: null });
    expect([group.before.map((r) => r.assessmentId), group.after.map((r) => r.assessmentId)]).toEqual([['a-1', 'a-2'], ['a-3']]);
  });

  test('a test on asOf\'s own day is seen; a result recorded in asOf\'s millisecond is seen, one a millisecond later is not', () => {
    // asOf is 12:00 on 06-30 (EDT); a test that morning is that day's.
    expect(groups([result(1, '2026-04-20', 30), result(2, '2026-06-30', 31, { recorded_at: '2026-06-30T15:00:00Z' })])[0])
      .toMatchObject({ reasons: [], difference: { kind: 'more', amount: 1 } });
    const recordedAt = (at: string) => groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31, { recorded_at: at })])[0].reasons;
    expect(recordedAt('2026-06-30T16:00:00.000Z')).toEqual([]);
    expect(recordedAt('2026-06-30T16:00:00.001Z')).toEqual(['NO_RESULT_AFTER']);
  });

  describe('height beside each result', () => {
    const at = (heights: StoredHeight[], extra = {}) => {
      const [group] = groups([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31)], heights, extra);
      return [group.before[0].height, group.after[0].height];
    };

    test('the latest measured on or before the day, with its own date; none before the first', () => {
      expect(at([height('h1', '2026-04-25', 150.5), height('h2', '2026-05-20', 151), height('h3', '2026-06-01', 152)]))
        .toEqual([null, { heightCm: 151, measuredOn: '2026-05-20' }]);
      expect(at([height('h1', '2026-03-01', 149), height('h2', '2026-04-25', 150.5)]))
        .toEqual([{ heightCm: 149, measuredOn: '2026-03-01' }, { heightCm: 150.5, measuredOn: '2026-04-25' }]);
    });

    test('a reading replaced by a correction recorded by asOf is not used; one corrected after asOf still is', () => {
      const wrong = height('h1', '2026-04-01', 160);
      const fixed = height('h2', '2026-04-01', 150, { supersedesHeightId: 'h1', recordedAt: '2026-04-02T12:00:00Z' });
      expect(at([wrong, fixed])).toEqual([{ heightCm: 150, measuredOn: '2026-04-01' }, { heightCm: 150, measuredOn: '2026-04-01' }]);
      expect(at([wrong, { ...fixed, recordedAt: '2026-07-01T12:00:00Z' }])[0]).toEqual({ heightCm: 160, measuredOn: '2026-04-01' });
      // A correction carries its own measured day (athleteHeights.ts), so it can move a reading earlier: the one replaced is still not used.
      expect(at([{ ...wrong, measuredOn: '2026-04-10' }, fixed])[0]).toEqual({ heightCm: 150, measuredOn: '2026-04-01' });
    });

    test('two saved in the same millisecond: the one given first, as the app\'s reader keeps them; never the id (8253935435)', () => {
      expect(at([height('h1', '2026-04-01', 150), height('h2', '2026-04-01', 151)])[0]).toEqual({ heightCm: 150, measuredOn: '2026-04-01' });
      expect(at([height('h2', '2026-04-01', 151), height('h1', '2026-04-01', 150)])[0]).toEqual({ heightCm: 151, measuredOn: '2026-04-01' });
    });

    test('two readings on one day: the one recorded last; a reading recorded after asOf is not known', () => {
      expect(at([height('h1', '2026-04-01', 150), height('h2', '2026-04-01', 151, { recordedAt: '2026-04-01T22:00:00Z' })])[0])
        .toEqual({ heightCm: 151, measuredOn: '2026-04-01' });
      expect(at([height('h1', '2026-04-01', 150, { recordedAt: '2026-07-01T00:00:00Z' })])).toEqual([null, null]);
    });
  });

  test('a work with no session day says nothing', () => {
    expect(changes([result(1, '2026-04-20', 30)], [], { work: { ...WORK, sessionDays: [] } }))
      .toEqual({ state: 'not_stated', reasons: ['NO_SESSION_DAYS'] });
  });

  describe('refused by name, the whole answer', () => {
    test('rows of another gym or athlete, and a work of another', () => {
      const answer = changes([result(1, '2026-04-20', 30, {}, { organizationId: 'org-2' }), result(2, '2026-05-20', 31, {}, { athleteId: 'athlete-2' })],
        [height('h1', '2026-04-01', 150, { athleteId: 'athlete-2' })], { work: { ...WORK, organizationId: 'org-2' } });
      expect(answer).toEqual({
        state: 'refused',
        refusals: [
          { input: 'height', id: 'h1', reason: 'OTHER_ATHLETE' },
          { input: 'result', id: 'a-1', reason: 'OTHER_GYM' },
          { input: 'result', id: 'a-2', reason: 'OTHER_ATHLETE' },
          { input: 'work', id: null, reason: 'OTHER_GYM' },
        ],
      });
    });

    test.each([
      ['a day that is not a calendar day', { administered_on: '2026-02-30' }],
      ['a value that is not a number', { value: '31' as unknown as number }],
      ['a value that is not finite', { value: Number.NaN }],
      ['a shuttle with no shuttle number', { kind: 'shuttle' as const, protocol_id: 'ppbf-shuttle-20m', unit: 'level', shuttle: null }],
      ['a jump with a shuttle number', { shuttle: 3 }],
      ['a skill rating, which the loader leaves out', { kind: 'skill_rating' as unknown as 'jump', protocol_id: 'ppbf-skill-rubric-jab' }],
      ['an unknown side', { side: 'both' as unknown as 'none' }],
      ['no unit', { unit: ' ' }],
      ['a method that is not text', { method: 7 as unknown as string }],
      ['a recorded time with no zone', { recorded_at: '2026-05-20T20:00:00' }],
      ['no assessment id', { order_id: '' }],
      ['no protocol', { protocol_id: '' }],
    ])('%s', (_label, extra) => {
      expect(refusalsOf(changes([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31, extra)]))).toEqual(['UNREADABLE_RESULT']);
    });

    test('a version that is not a whole number above zero, a kind other than its protocol\'s, a day after asOf\'s', () => {
      expect(refusalsOf(changes([result(1, '2026-04-20', 30, {}, { protocolVersion: 0 })]))).toEqual(['UNREADABLE_RESULT']);
      expect(refusalsOf(changes([result(1, '2026-04-20', 30), result(2, '2026-05-20', 31, { kind: 'mobility' })]))).toEqual(['UNREADABLE_RESULT']);
      expect(refusalsOf(changes([result(1, '2026-07-02', 30, { recorded_at: '2026-06-30T12:00:00Z' })]))).toEqual(['UNREADABLE_RESULT']);
      // Recorded after asOf, the same row is only not yet seen.
      expect(changes([result(1, '2026-07-02', 30)]).state).toBe('read');
    });

    test('two rows with one id, a height that cannot be read, a session day that cannot be read', () => {
      expect(refusalsOf(changes([result(1, '2026-04-20', 30), result(1, '2026-05-20', 31)]))).toEqual(['DUPLICATE_RESULT']);
      expect(refusalsOf(changes([], [height('h1', '2026-04-01', 150), height('h1', '2026-04-02', 151)]))).toEqual(['DUPLICATE_HEIGHT']);
      for (const bad of [{ heightCm: 0 }, { heightCm: '150.5' as unknown as number }, { measuredOn: '2026-13-01' }, { recordedAt: '2026-04-01' },
        { supersedesHeightId: '' }, { heightId: '' }]) {
        expect(refusalsOf(changes([], [height('h1', '2026-04-01', 150, bad)]))).toEqual(['UNREADABLE_HEIGHT']);
      }
      expect(refusalsOf(changes([], [], { work: { ...WORK, sessionDays: ['2026-05-04', '05/08/2026'] } }))).toEqual(['UNREADABLE_SESSION_DAY']);
      expect(refusalsOf(changes([], [], { work: { ...WORK, sessionDays: ['2026-05-04', , '2026-05-15'] as string[] } }))).toEqual(['UNREADABLE_SESSION_DAY']);
    });

    test('a subject or asOf that cannot be read throws', () => {
      expect(() => changes([], [], { organizationId: '' })).toThrow(TypeError);
      expect(() => changes([], [], { asOf: '2026-06-30' })).toThrow(TypeError);
    });
  });
});

// ------------------------------------------------------------------ load and check-ins

/** Read at 18:00 on 05-15 (EDT), the last session day; the reads ran at 08:00 the next day. */
const READ_AS_OF = '2026-05-15T22:00:00Z';
const cover = (week: number, attended: number, rated: number, marked = 0): WeeklyCoverageRow => (
  { athlete_id: ATHLETE, week_index: week, attended, rated, marked_days: marked });
const load = (week: number, sessions: number, value: number): WeeklyLoadRow => (
  { athlete_id: ATHLETE, week_index: week, week_load: value, session_count: sessions, week_minutes: sessions * 60 });
const wellness = (extra: Partial<WellnessWindowRow> = {}): WellnessWindowRow => ({
  athlete_id: ATHLETE, energy_recent_avg: 3, energy_recent_count: 3, energy_prior_avg: 4.25, energy_prior_count: 8,
  soreness_recent_avg: 2, soreness_recent_count: 3, soreness_prior_avg: 2.5, soreness_prior_count: 8, ...extra,
});
/** Week 0 fully rated, week 1 three of four rated (`logged` to the board), 2 a marked rest week, 3 nothing, 4 fully rated. */
function read(extra: Partial<LoadCheckInRead> = {}): LoadCheckInRead {
  return {
    organizationId: ORG, asOf: READ_AS_OF, readAt: '2026-05-16T12:00:00Z', openSessions: 0,
    loads: [load(0, 3, 1200), load(1, 3, 900), load(4, 2, 600)],
    coverage: [cover(0, 3, 3), cover(1, 4, 3), cover(2, 0, 0, 5), cover(3, 0, 0), cover(4, 2, 2)],
    wellness: [wellness()],
    ...extra,
  };
}
const loadAnswer = (extra: Partial<LoadCheckInRead> = {}, work = WORK) => loadWithCheckIns({ organizationId: ORG, athleteId: ATHLETE, work, read: read(extra) });

describe('load with check-in flags', () => {
  test('five weeks ending on the last session day; a load only for a fully rated week or a marked rest week', () => {
    const answer = loadAnswer();
    expect(answer).toMatchObject({ state: 'read', lastSessionDay: '2026-05-15', workBeganBeforeWeeks: null });
    if (answer.state !== 'read') throw new Error('expected a read');
    expect(answer.weeks.map((w) => [w.fromDay, w.toDay, w.attended, w.rated, w.markedDays, w.status, w.load])).toEqual([
      ['2026-05-09', '2026-05-15', 3, 3, 0, 'fully_rated', 1200],
      // classifyLoadWeek calls 3 of 4 `logged`; the load needs every attended session rated (8227183934 item 8).
      ['2026-05-02', '2026-05-08', 4, 3, 0, 'not_fully_rated', null],
      ['2026-04-25', '2026-05-01', 0, 0, 5, 'rest_marked', 0],
      ['2026-04-18', '2026-04-24', 0, 0, 0, 'not_logged', null],
      ['2026-04-11', '2026-04-17', 2, 2, 0, 'fully_rated', 600],
    ]);
    expect(Object.isFrozen(answer.weeks[0])).toBe(true);
  });

  test('a week with nothing attended is a rest week from four marked days: three are not, four and seven are', () => {
    const week2 = (marked: number) => {
      const answer = loadAnswer({ coverage: [...read().coverage.slice(0, 2), cover(2, 0, 0, marked), ...read().coverage.slice(3)] });
      if (answer.state !== 'read') throw new Error(`expected a read, got ${JSON.stringify(answer)}`);
      return [answer.weeks[2].markedDays, answer.weeks[2].status, answer.weeks[2].load];
    };
    expect([week2(3), week2(4), week2(7)]).toEqual([[3, 'not_logged', null], [4, 'rest_marked', 0], [7, 'rest_marked', 0]]);
  });

  test('work that began before the first of the five weeks is named with the two dates (8252343788)', () => {
    expect(loadAnswer({}, { ...WORK, sessionDays: ['2026-04-10', '2026-05-15'] }))
      .toMatchObject({ workBeganBeforeWeeks: { firstSessionDay: '2026-04-10', firstWeekDay: '2026-04-11' } });
    expect(loadAnswer({}, { ...WORK, sessionDays: ['2026-04-11', '2026-05-15'] })).toMatchObject({ workBeganBeforeWeeks: null });
  });

  test('energy and soreness each: a decline flagged or not, with both windows\' dates, averages and counts', () => {
    const answer = loadAnswer();
    if (answer.state !== 'read') throw new Error('expected a read');
    expect(answer.checkIns).toEqual([
      { item: 'energy', state: 'decline_flagged', reason: null,
        recent: { fromDay: '2026-05-09', toDay: '2026-05-15', average: 3, count: 3 },
        prior: { fromDay: '2026-04-11', toDay: '2026-05-08', average: 4.25, count: 8 } },
      { item: 'soreness', state: 'no_decline_flagged', reason: null,
        recent: { fromDay: '2026-05-09', toDay: '2026-05-15', average: 2, count: 3 },
        prior: { fromDay: '2026-04-11', toDay: '2026-05-08', average: 2.5, count: 8 } },
    ]);
  });

  test.each([
    ['too few answers on one side', { soreness_recent_count: 1 }, 'TOO_FEW_CHECK_INS'],
    ['one answer in the earlier window', { soreness_prior_count: 1 }, 'TOO_FEW_CHECK_INS'],
    ['enough answers and no average', { soreness_recent_avg: null }, 'FIGURES_UNREADABLE'],
    ['enough answers and an average off the scale', { soreness_prior_avg: 5.5 }, 'FIGURES_UNREADABLE'],
    ['an average that is not a number', { soreness_prior_avg: '2.5' as unknown as number }, 'FIGURES_UNREADABLE'],
    ['a count that is not a count', { soreness_recent_count: 2.5 }, 'FIGURES_UNREADABLE'],
    ['an average beside no answers', { soreness_recent_count: 0, soreness_recent_avg: 4.5 }, 'FIGURES_UNREADABLE'],
    ['one answer and no average', { soreness_recent_count: 1, soreness_recent_avg: null }, 'FIGURES_UNREADABLE'],
  ])('%s is not known, never "no decline flagged"', (_label, extra, reason) => {
    const answer = loadAnswer({ wellness: [wellness(extra)] });
    if (answer.state !== 'read') throw new Error('expected a read');
    expect(answer.checkIns.map((flag) => [flag.item, flag.state, flag.reason])).toEqual([
      ['energy', 'decline_flagged', null], ['soreness', 'not_known', reason]]);
  });

  test('no check-in row is no answers on either side', () => {
    const answer = loadAnswer({ wellness: [] });
    if (answer.state !== 'read') throw new Error('expected a read');
    expect(answer.checkIns.map((flag) => [flag.state, flag.reason, flag.recent.count, flag.prior.average]))
      .toEqual([['not_known', 'TOO_FEW_CHECK_INS', 0, null], ['not_known', 'TOO_FEW_CHECK_INS', 0, null]]);
  });

  test('slice 6\'s read checks: asOf on the last session day, read after it ended, no session of it open', () => {
    expect(loadAnswer({ asOf: '2026-05-16T22:00:00Z', readAt: '2026-05-17T12:00:00Z' })).toEqual({ state: 'not_stated', reasons: ['READ_NOT_ON_SPAN_END'] });
    expect(loadAnswer({ readAt: '2026-05-16T03:00:00Z' })).toEqual({ state: 'not_stated', reasons: ['DAY_NOT_ENDED'] });
    expect(loadAnswer({ openSessions: 1 })).toEqual({ state: 'not_stated', reasons: ['SESSION_OPEN'] });
    expect(loadAnswer({}, { ...WORK, sessionDays: [] })).toEqual({ state: 'not_stated', reasons: ['NO_SESSION_DAYS'] });
  });

  test('a session still open on the last day, already rated, is a wait: the loads count it and the coverage does not', () => {
    const open = { loads: [load(0, 4, 1500), ...read().loads.slice(1)] };
    expect(loadAnswer({ ...open, openSessions: 1 })).toEqual({ state: 'not_stated', reasons: ['SESSION_OPEN'] });
    expect(loadAnswer({ ...open, readAt: '2026-05-16T03:00:00Z' })).toEqual({ state: 'not_stated', reasons: ['DAY_NOT_ENDED'] });
  });

  describe('refused by name, the whole answer', () => {
    test('a read of another gym, rows of another athlete, a work of another', () => {
      const other = { athlete_id: 'athlete-2' };
      expect(loadAnswer({ organizationId: 'org-2', loads: [...read().loads, { ...load(0, 0, 0), ...other }],
        coverage: [...read().coverage, { ...cover(0, 0, 0), ...other }], wellness: [wellness(other)] }, { ...WORK, athleteId: 'athlete-2' }))
        .toEqual({
          state: 'refused',
          refusals: ['check_ins', 'coverage', 'load'].map((input) => ({ input, id: null, reason: 'OTHER_ATHLETE' }))
            .concat([{ input: 'read', id: null, reason: 'OTHER_GYM' }, { input: 'work', id: null, reason: 'OTHER_ATHLETE' }]),
        });
      expect(refusalsOf(loadAnswer({}, { ...WORK, sessionDays: ['2026-5-15'] }))).toEqual(['UNREADABLE_SESSION_DAY']);
    });

    test.each([
      ['a load row of a sixth week', { loads: [...read().loads, load(5, 1, 100)] }, [['load', 'ROW_OUTSIDE_WEEKS']]],
      ['a coverage row of no week', { coverage: [...read().coverage, cover(1.5, 0, 0)] }, [['coverage', 'ROW_OUTSIDE_WEEKS']]],
      ['two load rows for one week', { loads: [...read().loads, load(0, 0, 0)] }, [['load', 'DUPLICATE_ROW']]],
      ['two coverage rows for one week', { coverage: [...read().coverage, cover(3, 0, 0)] }, [['coverage', 'DUPLICATE_ROW']]],
      ['two check-in rows', { wellness: [wellness(), wellness()] }, [['check_ins', 'DUPLICATE_ROW']]],
      ['a week with no coverage row', { coverage: read().coverage.filter((row) => row.week_index !== 3) }, [['coverage', 'MISSING_ROW']]],
      ['rated sessions and no load row', { loads: read().loads.filter((row) => row.week_index !== 4) }, [['load', 'MISSING_ROW']]],
      ['a count that differs from the coverage\'s', { loads: [load(0, 2, 1200), load(1, 3, 900), load(4, 2, 600)] }, [['week', 'TOTALS_DISAGREE']]],
      ['more rated than attended', { coverage: [cover(0, 2, 3), ...read().coverage.slice(1)], loads: read().loads }, [['week', 'TOTALS_DISAGREE']]],
      ['a load row dated outside its week', { loads: [{ ...load(0, 3, 1200), newest_day: '2026-05-08' }, ...read().loads.slice(1)] }, [['week', 'TOTALS_DISAGREE']]],
      ['a coverage row dated outside its week', { coverage: [{ ...cover(0, 3, 3), newest_day: '2026-05-08' }, ...read().coverage.slice(1)] }, [['week', 'TOTALS_DISAGREE']]],
      ['a coverage count that is not a number', { coverage: [cover(0, 3, 3, Number.NaN), ...read().coverage.slice(1)] }, [['coverage', 'UNREADABLE_ROW']]],
      ['a coverage count that is not whole', { coverage: [cover(0, 2.5, 2.5), ...read().coverage.slice(1)], loads: [load(0, 2.5, 1200), ...read().loads.slice(1)] },
        [['coverage', 'UNREADABLE_ROW'], ['load', 'UNREADABLE_ROW']]],
      ['more marked days than a week has', { coverage: [...read().coverage.slice(0, 2), cover(2, 0, 0, 9), ...read().coverage.slice(3)] }, [['coverage', 'UNREADABLE_ROW']]],
      ['a load below 0', { loads: [load(0, 3, -5), ...read().loads.slice(1)] }, [['load', 'UNREADABLE_ROW']]],
      ['a load that is not a figure', { loads: [load(0, 3, Number.NaN), ...read().loads.slice(1)] }, [['load', 'UNREADABLE_ROW']]],
      ['rows that cannot hold, on a read of another day: refused, not only "not stated"',
        { asOf: '2026-05-16T22:00:00Z', readAt: '2026-05-17T12:00:00Z', loads: [...read().loads, load(0, 0, 0)] }, [['load', 'DUPLICATE_ROW']]],
    ])('%s', (_label, extra, expected) => {
      const answer = loadAnswer(extra as Partial<LoadCheckInRead>);
      expect(answer.state === 'refused' ? answer.refusals.map((r) => [r.input, r.reason]) : answer).toEqual(expected);
    });

    test('an asOf or readAt that cannot be read throws', () => {
      expect(() => loadAnswer({ asOf: '2026-05-15' })).toThrow(TypeError);
      expect(() => loadAnswer({ readAt: 'soon' })).toThrow(TypeError);
    });
  });
});

describe('who calls it', () => {
  test('no file under apps/web but the loader of its route and its two tests imports the module', () => {
    const webRoot = path.resolve(__dirname, '../../..');
    const found: string[] = [];
    const walk = (folder: string) => {
      for (const entry of fs.readdirSync(path.join(webRoot, folder), { withFileTypes: true })) {
        const relative = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!['node_modules', '.next', 'coverage'].includes(entry.name)) walk(relative);
        } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && /improvementTestDayAndLoad['"`]/.test(fs.readFileSync(path.join(webRoot, relative), 'utf8'))) {
          found.push(relative);
        }
      }
    };
    walk('');
    expect(found.sort()).toEqual([
      'src/server/pilot/improvementOtherRawFacts.ts', 'src/server/pilot/improvementTestDayAndLoad.test.ts', 'src/server/pilot/improvementTestDayAndLoadGolden.test.ts',
    ]);
  });
});
