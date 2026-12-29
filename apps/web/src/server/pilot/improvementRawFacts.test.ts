/**
 * Raw facts around a piece of work (improvementRawFacts.ts; design sections
 * 3.1, 4.1 "A reading" and 4.2). Readings in the shape slice 2 takes, and the
 * three costs, each a number or "not known" with its reason.
 */

import fs from 'node:fs';
import path from 'node:path';

import type { GapOutcomeReading } from './gapOutcome';
import { behaviourReadings, energyReadings, workCosts } from './improvementRawFacts';
import type { BehaviourObservation } from './patterns/types';
import type { WeeklyCoverageRow, WeeklyLoadRow } from './weeklySessionLoad';

const ORG = 'org-1';
const ATHLETE = 'athlete-1';
const BEHAVIOUR = 'steps_out_after_the_cross';
const AS_OF = '2026-06-01T00:00:00.000Z';

let serial = 0;
/** One report. `at` is an ISO instant; 16:00Z is noon at the gym in summer. */
function report(sessionId: string, at: string, overrides: Partial<BehaviourObservation> = {}): BehaviourObservation {
  serial += 1;
  return {
    observationId: `obs-${String(serial).padStart(5, '0')}`,
    organizationId: ORG,
    athleteId: ATHLETE,
    behaviourKey: BEHAVIOUR,
    sessionId,
    taskContextKey: 'context:session',
    taskConstraint: 'controlled',
    fatigueContext: 'unknown',
    observedAt: at,
    opportunityKey: `attempt-${serial}`,
    source: { type: 'coach_tag', quality: 'moderate', referenceId: `ref-${serial}` },
    observerAccountId: 'coach-a',
    interpretation: 'human_observed',
    polarity: 'occurrence',
    attribution: { target: 'athlete', certainty: 'probable' },
    ...overrides,
  };
}

const read = (reports: BehaviourObservation[], asOf = AS_OF) => behaviourReadings({
  organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, reports, asOf,
});

describe('behaviour readings: one per session, its share of chances shown', () => {
  test('three chances in one session, shown in two, is one reading of 2/3 on its gym day, with the raw counts', () => {
    const result = read([
      report('s1', '2026-05-04T16:00:00.000Z'),
      report('s1', '2026-05-04T16:05:00.000Z', { polarity: 'counterexample' }),
      report('s1', '2026-05-04T16:10:00.000Z'),
    ]);
    expect(result).toEqual({
      state: 'read',
      readings: [{ day: '2026-05-04', value: 2 / 3, observers: ['coach-a'], chances: 3, shown: 2, sessionId: 's1' }],
      leftOut: [],
      disputedAttempts: [],
    });
  });

  test('sessions come oldest first, whatever order the reports arrive in', () => {
    const result = read([report('late', '2026-05-11T16:00:00.000Z'), report('early', '2026-05-04T16:00:00.000Z')]);
    expect(result.state === 'read' && result.readings.map((reading) => [reading.sessionId, reading.day])).toEqual([
      ['early', '2026-05-04'], ['late', '2026-05-11'],
    ]);
  });

  test('the day is the gym\'s: 23:30 at the gym is the next day in UTC and stays on the gym\'s day', () => {
    const result = read([report('s1', '2026-05-05T03:30:00.000Z')]);
    expect(result.state === 'read' && result.readings[0].day).toBe('2026-05-04');
  });

  test('a superseded report and another athlete\'s are left out and listed; a report made after asOf is not counted at all', () => {
    const first = report('s1', '2026-05-04T16:00:00.000Z');
    const revision = report('s1', '2026-05-04T17:00:00.000Z', { polarity: 'counterexample', supersedesObservationId: first.observationId });
    const other = report('s1', '2026-05-04T16:00:00.000Z', { athleteId: 'athlete-2' });
    const later = report('s9', '2026-06-02T16:00:00.000Z');
    const result = read([first, revision, other, later]);
    if (result.state !== 'read') throw new Error('expected readings');
    expect(result.readings).toEqual([{ day: '2026-05-04', value: 0, observers: ['coach-a'], chances: 1, shown: 0, sessionId: 's1' }]);
    expect(result.leftOut.map((entry) => entry.observationId).sort()).toEqual([first.observationId, other.observationId].sort());
    expect(result.leftOut.find((entry) => entry.observationId === first.observationId)?.reason).toBe('SUPERSEDED_OBSERVATION');
  });

  test('a session whose reports fall on two gym days makes the readings unreadable, so no chance is moved across the work', () => {
    const result = read([
      report('s1', '2026-05-04T16:00:00.000Z'),
      report('s2', '2026-05-11T16:00:00.000Z'),
      report('s2', '2026-05-13T16:00:00.000Z'),
    ]);
    expect(result).toEqual({ state: 'unreadable', reasons: ['SESSION_ON_TWO_DAYS'] });
  });

  test('observers are the coaches named, sorted; one report that names no coach empties the list', () => {
    const named = read([
      report('s1', '2026-05-04T16:00:00.000Z', { observerAccountId: 'coach-b' }),
      report('s1', '2026-05-04T16:01:00.000Z'),
      report('s1', '2026-05-04T16:02:00.000Z', { observerAccountId: 'coach-b' }),
    ]);
    expect(named.state === 'read' && named.readings[0].observers).toEqual(['coach-a', 'coach-b']);

    for (const unnamed of [
      { observerAccountId: null },
      { observerAccountId: '  ' },
      { interpretation: 'ai_proposed' as const },
    ]) {
      const result = read([report('s1', '2026-05-04T16:00:00.000Z'), report('s1', '2026-05-04T16:01:00.000Z', unnamed)]);
      expect(result.state === 'read' && result.readings[0].observers).toEqual([]);
    }
  });

  test('a chance is one attempt: two coaches scoring one rep count it once, as the lesson path does', () => {
    const result = read([
      report('s1', '2026-05-04T16:00:00.000Z', { opportunityKey: 'rep-a' }),
      report('s1', '2026-05-04T16:00:05.000Z', { opportunityKey: 'rep-a', observerAccountId: 'coach-b' }),
      report('s1', '2026-05-04T16:01:00.000Z', { opportunityKey: 'rep-b', polarity: 'counterexample' }),
    ]);
    expect(result).toMatchObject({
      state: 'read',
      readings: [{ value: 0.5, chances: 2, shown: 1, observers: ['coach-a', 'coach-b'] }],
      disputedAttempts: [],
    });
  });

  test('an attempt the coaches disagree on counts for neither side and is listed; its coach still counts as an observer', () => {
    const result = read([
      report('s1', '2026-05-04T16:00:00.000Z', { opportunityKey: 'rep-x' }),
      report('s1', '2026-05-04T16:00:05.000Z', { opportunityKey: 'rep-x', observerAccountId: 'coach-b', polarity: 'counterexample' }),
      report('s1', '2026-05-04T16:01:00.000Z', { opportunityKey: 'rep-y', polarity: 'counterexample' }),
    ]);
    expect(result).toMatchObject({
      state: 'read',
      readings: [{ value: 0, chances: 1, shown: 0, observers: ['coach-a', 'coach-b'] }],
      disputedAttempts: [JSON.stringify(['attempt', 's1', 'context:session', 'rep-x'])],
    });
  });

  test('a session of disputed attempts only gives no reading, and is still held to one gym day', () => {
    const disputed = [
      report('s2', '2026-05-11T16:00:00.000Z', { opportunityKey: 'rep-z' }),
      report('s2', '2026-05-11T16:00:05.000Z', { opportunityKey: 'rep-z', observerAccountId: 'coach-b', polarity: 'counterexample' }),
    ];
    const result = read([report('s1', '2026-05-04T16:00:00.000Z'), ...disputed]);
    expect(result.state === 'read' && result.readings.map((reading) => reading.sessionId)).toEqual(['s1']);
    expect(read([report('s1', '2026-05-04T16:00:00.000Z'), disputed[0], { ...disputed[1], observedAt: '2026-05-12T16:00:05.000Z' }]))
      .toEqual({ state: 'unreadable', reasons: ['SESSION_ON_TWO_DAYS'] });
  });

  test('in winter the gym is five hours behind UTC: 04:30Z is still the gym\'s evening before', () => {
    const result = read([report('s1', '2026-01-15T04:30:00.000Z')], '2026-02-01T00:00:00.000Z');
    expect(result.state === 'read' && result.readings[0].day).toBe('2026-01-14');
  });

  test('a report time with no zone cannot be placed on a gym day, so the readings are unreadable', () => {
    expect(read([report('s1', '2026-05-04T16:00:00')])).toEqual({ state: 'unreadable', reasons: ['UNREADABLE_DAY'] });
  });

  test('no reports, no readings', () => {
    expect(read([])).toEqual({ state: 'read', readings: [], leftOut: [], disputedAttempts: [] });
  });
});

describe('energy readings: one gym day\'s answer, by the gap verdict\'s own rules', () => {
  const checkIn = (observedAt: string, value: number | null): GapOutcomeReading => ({ observedAt, value });

  test('answers come oldest first, a bare day and an instant alike; an unanswered check-in is not a reading', () => {
    expect(energyReadings([checkIn('2026-05-06', 4), checkIn('2026-05-04T16:00:00Z', 2), checkIn('2026-05-05', null)])).toEqual({
      state: 'read',
      readings: [
        { day: '2026-05-04', value: 2, observers: null, chances: null, shown: null, sessionId: null },
        { day: '2026-05-06', value: 4, observers: null, chances: null, shown: null, sessionId: null },
      ],
      leftOut: [],
      disputedAttempts: [],
    });
  });

  test.each([
    ['a day that cannot be read', [checkIn('2026-02-30', 3)], ['UNREADABLE_DAY']],
    ['an instant without a zone', [checkIn('2026-05-04T16:00:00', 3)], ['UNREADABLE_DAY']],
    ['0', [checkIn('2026-05-04', 0)], ['UNREADABLE_VALUE']],
    ['6', [checkIn('2026-05-04', 6)], ['UNREADABLE_VALUE']],
    ['2.5', [checkIn('2026-05-04', 2.5)], ['UNREADABLE_VALUE']],
    ['two answers on one gym day', [checkIn('2026-05-04', 3), checkIn('2026-05-04T22:00:00Z', 4)], ['DUPLICATE_DAY']],
  ])('%s makes them all unreadable', (_label, checkIns, reasons) => {
    expect(energyReadings([checkIn('2026-05-01', 3), ...checkIns])).toEqual({ state: 'unreadable', reasons });
  });
});

describe('costs: sessions and minutes', () => {
  const base = { sessionDays: ['2026-05-05'], actualExposure: null, plannedExposure: null, span: null, athleteId: ATHLETE, loadRead: null };

  test('sessions are counted, two on one day as two; none, or one that cannot be read, is not known', () => {
    expect(workCosts({ ...base, sessionDays: ['2026-05-05', '2026-05-05', '2026-05-07'] }).sessions).toEqual({ known: true, value: 3 });
    expect(workCosts({ ...base, sessionDays: [] }).sessions).toEqual({ known: false, reason: 'NO_SESSIONS' });
    expect(workCosts({ ...base, sessionDays: ['2026-05-05', '5 May'] }).sessions).toEqual({ known: false, reason: 'UNREADABLE_SESSION_DAY' });
  });

  test('recorded minutes are the cost; planned minutes are beside them and never used', () => {
    expect(workCosts({ ...base, actualExposure: { minutes: 30 }, plannedExposure: { minutes: 45 } }).minutes)
      .toEqual({ known: true, value: 30, planned: 45 });
    expect(workCosts({ ...base, actualExposure: { rounds: 6 }, plannedExposure: { minutes: 45 } }).minutes)
      .toEqual({ known: false, reason: 'MINUTES_NOT_RECORDED', planned: 45 });
  });

  test.each([
    [null, 'MINUTES_NOT_RECORDED'],
    [{}, 'MINUTES_NOT_RECORDED'],
    [{ minutes: 0 }, 'MINUTES_ZERO'],
    [{ minutes: -10 }, 'MINUTES_UNREADABLE'],
    [{ minutes: Number.NaN }, 'MINUTES_UNREADABLE'],
    [{ minutes: '30' }, 'MINUTES_UNREADABLE'],
  ])('recorded exposure %p is not known (%s), and is never zero', (actualExposure, reason) => {
    expect(workCosts({ ...base, actualExposure, plannedExposure: { minutes: 0 } }).minutes).toEqual({ known: false, reason, planned: null });
  });
});

describe('costs: load, only over fully rated or marked-rest weeks', () => {
  const LAST = '2026-05-31';
  /** Coverage of one week of the read, week 0 ending on LAST. */
  const cover = (week: number, attended: number, rated: number, marked = 0, athlete = ATHLETE): WeeklyCoverageRow => (
    { athlete_id: athlete, week_index: week, attended, rated, marked_days: marked }
  );
  const load = (week: number, sessions: number, value: number, athlete = ATHLETE): WeeklyLoadRow => (
    { athlete_id: athlete, week_index: week, week_load: value, session_count: sessions, week_minutes: 0 }
  );
  /** Noon at the gym on LAST. */
  const READ_AT = '2026-05-31T16:00:00.000Z';
  const costsOf = (firstDay: string, coverage: WeeklyCoverageRow[], loads: WeeklyLoadRow[], asOf = READ_AT) => workCosts({
    sessionDays: [], actualExposure: null, plannedExposure: null, athleteId: ATHLETE,
    span: { firstDay, lastDay: LAST }, loadRead: { asOf, coverage, loads },
  }).load;

  test('two fully rated weeks: their load is summed, and the days it covers are named', () => {
    const result = costsOf('2026-05-20', [cover(0, 3, 3), cover(1, 2, 2)], [load(0, 3, 900), load(1, 2, 500)]);
    expect(result).toEqual({
      known: true,
      value: 1400,
      fromDay: '2026-05-18',
      toDay: LAST,
      weeks: [
        { fromDay: '2026-05-25', toDay: LAST, attended: 3, rated: 3, status: 'fully_rated' },
        { fromDay: '2026-05-18', toDay: '2026-05-24', attended: 2, rated: 2, status: 'fully_rated' },
      ],
    });
  });

  test('a span inside one week reads week 0 alone; weeks beyond the span are not read', () => {
    const result = costsOf('2026-05-26', [cover(0, 2, 2), cover(1, 4, 1)], [load(0, 2, 600), load(1, 1, 300)]);
    expect(result).toMatchObject({ known: true, value: 600, fromDay: '2026-05-25', toDay: LAST });
  });

  test('a week with 3 of 4 sessions rated counts as logged for Rule 6 and is still not enough here', () => {
    const result = costsOf('2026-05-20', [cover(0, 3, 3), cover(1, 4, 3)], [load(0, 3, 900), load(1, 3, 700)]);
    expect(result).toMatchObject({ known: false, reason: 'WEEK_NOT_FULLY_RATED', fromDay: '2026-05-18' });
    expect(result.weeks[1].status).toBe('not_fully_rated');
  });

  test('a marked rest week counts as nothing; a week with nothing attended and no mark is not known', () => {
    expect(costsOf('2026-05-20', [cover(0, 3, 3), cover(1, 0, 0, 4)], [load(0, 3, 900)])).toMatchObject({ known: true, value: 900 });
    expect(costsOf('2026-05-20', [cover(0, 3, 3), cover(1, 0, 0, 3)], [load(0, 3, 900)])).toMatchObject({ known: false, reason: 'WEEK_NOT_LOGGED' });
    expect(costsOf('2026-05-20', [cover(0, 3, 3)], [load(0, 3, 900)])).toMatchObject({ known: false, reason: 'WEEK_NOT_LOGGED' });
  });

  test('only rest weeks make a load of zero, which is not known', () => {
    expect(costsOf('2026-05-20', [cover(0, 0, 0, 7), cover(1, 0, 0, 7)], [])).toMatchObject({ known: false, reason: 'LOAD_ZERO' });
  });

  test('35 days is inside the five-week read; 36 is not', () => {
    const fullRead = [0, 1, 2, 3, 4].map((week) => cover(week, 1, 1));
    const fullLoads = [0, 1, 2, 3, 4].map((week) => load(week, 1, 100));
    expect(costsOf('2026-04-27', fullRead, fullLoads)).toMatchObject({ known: true, value: 500, fromDay: '2026-04-27' });
    expect(costsOf('2026-04-26', fullRead, fullLoads)).toEqual({ known: false, reason: 'LONGER_THAN_READ', fromDay: null, toDay: null, weeks: [] });
  });

  test('load rows that do not count the rated sessions the coverage counts make the load not known', () => {
    expect(costsOf('2026-05-26', [cover(0, 2, 2)], [load(0, 3, 600)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-26', [cover(0, 2, 2)], [])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
  });

  test('a read not taken on the span\'s last gym day is refused: UTC midnight of that date is the gym\'s day before', () => {
    expect(costsOf('2026-05-26', [cover(0, 2, 2)], [load(0, 2, 600)], '2026-05-31T00:00:00.000Z'))
      .toMatchObject({ known: false, reason: 'READ_NOT_ON_SPAN_END', fromDay: null });
    expect(costsOf('2026-05-26', [cover(0, 2, 2)], [load(0, 2, 600)], '2026-06-01T03:59:00.000Z')).toMatchObject({ known: true, value: 600 });
  });

  test('a row dated outside its week, an unreadable number, rated above attended, or a load in a rest week is not known', () => {
    expect(costsOf('2026-05-26', [cover(0, 2, 2)], [{ ...load(0, 2, 600), newest_day: '2026-06-03' }])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-26', [{ ...cover(0, 2, 2), newest_day: '2026-05-24' }], [load(0, 2, 600)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-26', [cover(0, 2, 2)], [{ ...load(0, 2, 0), week_load: null as unknown as number }])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-26', [{ ...cover(0, 0, 0, 7), attended: null as unknown as number }], [])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-26', [cover(0, 2, 3)], [load(0, 3, 900)])).toMatchObject({ known: false, reason: 'WEEK_NOT_FULLY_RATED' });
    expect(costsOf('2026-05-20', [cover(0, 2, 2), cover(1, 0, 0, 7)], [load(0, 2, 600), load(1, 1, 300)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
  });

  test('another athlete\'s rows are not this athlete\'s', () => {
    const result = costsOf('2026-05-26', [cover(0, 2, 2), cover(0, 5, 1, 0, 'athlete-2')], [load(0, 2, 600), load(0, 9, 5000, 'athlete-2')]);
    expect(result).toMatchObject({ known: true, value: 600 });
  });

  test('no span, an unreadable or backwards span, or no read is not known', () => {
    const costs = (span: { firstDay: string; lastDay: string } | null, loadRead: { asOf: string; coverage: WeeklyCoverageRow[]; loads: WeeklyLoadRow[] } | null) => workCosts({
      sessionDays: [], actualExposure: null, plannedExposure: null, athleteId: ATHLETE, span, loadRead,
    }).load;
    const loadRead = { asOf: READ_AT, coverage: [cover(0, 1, 1)], loads: [load(0, 1, 100)] };
    expect(costs(null, loadRead)).toMatchObject({ known: false, reason: 'NO_SPAN' });
    expect(costs({ firstDay: '2026-05-31', lastDay: '2026-05-30' }, loadRead)).toMatchObject({ known: false, reason: 'UNREADABLE_SPAN' });
    expect(costs({ firstDay: '2026-05-3', lastDay: LAST }, loadRead)).toMatchObject({ known: false, reason: 'UNREADABLE_SPAN' });
    expect(costs({ firstDay: '2026-05-30', lastDay: LAST }, null)).toMatchObject({ known: false, reason: 'LOAD_NOT_READ' });
  });
});

describe('nothing in the app calls it yet', () => {
  test('no file under apps/web but this test imports the module', () => {
    const webRoot = path.resolve(__dirname, '../../..');
    const found: string[] = [];
    const walk = (folder: string) => {
      for (const entry of fs.readdirSync(path.join(webRoot, folder), { withFileTypes: true })) {
        const relative = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!['node_modules', '.next', 'coverage'].includes(entry.name)) walk(relative);
        } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && /improvementRawFacts['"]/.test(fs.readFileSync(path.join(webRoot, relative), 'utf8'))) {
          found.push(relative);
        }
      }
    };
    walk('');
    expect(found).toEqual(['src/server/pilot/improvementRawFacts.test.ts']);
  });
});
