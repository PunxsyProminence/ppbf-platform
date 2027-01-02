/**
 * Raw facts around a piece of work (improvementRawFacts.ts; design sections
 * 3.1, 4.1 "A reading" and 4.2). Readings in the shape slice 2 takes, the
 * three costs, each a number or "not known" with its reason, and the setting
 * standing (App Overwatch 8191315834).
 */

import fs from 'node:fs';
import path from 'node:path';

import type { GapOutcomeReading } from './gapOutcome';
import { behaviourReadings, energyReadings, type LoadRead, settingStanding, workCosts } from './improvementRawFacts';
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
      readings: [{
        day: '2026-05-04', value: 2 / 3, observers: ['coach-a'], chances: 3, shown: 2, sessionId: 's1',
        times: ['12:00:00', '12:05:00', '12:10:00'],
      }],
      leftOut: [],
      disputedAttempts: [],
      splitSessions: [],
      allDisputedSessions: [],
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
    expect(result.readings).toEqual([{
      day: '2026-05-04', value: 0, observers: ['coach-a'], chances: 1, shown: 0, sessionId: 's1', times: ['13:00:00'],
    }]);
    expect(result.leftOut.map((entry) => entry.observationId).sort()).toEqual([first.observationId, other.observationId].sort());
    expect(result.leftOut.find((entry) => entry.observationId === first.observationId)?.reason).toBe('SUPERSEDED_OBSERVATION');
  });

  test('a session whose reports fall on two gym days gives no reading and is listed with its days; no chance is moved across the work', () => {
    const result = read([
      report('s1', '2026-05-04T16:00:00.000Z'),
      report('s2', '2026-05-13T16:00:00.000Z'),
      report('s2', '2026-05-11T16:00:00.000Z', { polarity: 'counterexample' }),
      report('s0', '2026-05-12T16:00:00.000Z'),
      report('s0', '2026-05-14T03:30:00.000Z'),
    ]);
    expect(result).toEqual({
      state: 'read',
      readings: [{ day: '2026-05-04', value: 1, observers: ['coach-a'], chances: 1, shown: 1, sessionId: 's1', times: ['12:00:00'] }],
      leftOut: [],
      disputedAttempts: [],
      splitSessions: [
        { sessionId: 's0', days: ['2026-05-12', '2026-05-13'] },
        { sessionId: 's2', days: ['2026-05-11', '2026-05-13'] },
      ],
      allDisputedSessions: [],
    });
  });

  test('a split session gives nothing to the others: the readings beside it are the ones they would be without it', () => {
    const others = [report('s1', '2026-05-04T16:00:00.000Z'), report('s3', '2026-05-18T16:00:00.000Z', { polarity: 'counterexample' })];
    const split = [report('s2', '2026-05-11T16:00:00.000Z'), report('s2', '2026-05-12T16:00:00.000Z', { opportunityKey: others[0].opportunityKey })];
    const without = read(others);
    const withSplit = read([...others, ...split]);
    if (without.state !== 'read' || withSplit.state !== 'read') throw new Error('expected readings');
    expect(withSplit.readings).toEqual(without.readings);
    expect(withSplit.splitSessions).toEqual([{ sessionId: 's2', days: ['2026-05-11', '2026-05-12'] }]);
  });

  test('split sessions are in code-point order of their ids, not a locale\'s: run:B before run:a', () => {
    const twoDays = (sessionId: string) => [report(sessionId, '2026-05-04T16:00:00.000Z'), report(sessionId, '2026-05-06T16:00:00.000Z')];
    const result = read([...twoDays('run:a'), ...twoDays('run:B')]);
    expect(result.state === 'read' && result.splitSessions.map((split) => split.sessionId)).toEqual(['run:B', 'run:a']);
  });

  test('observers are the coaches named, sorted; one report that names no coach empties the list', () => {
    const named = read([
      report('s1', '2026-05-04T16:00:00.000Z', { observerAccountId: 'coach-b' }),
      report('s1', '2026-05-04T16:01:00.000Z'),
      report('s1', '2026-05-04T16:02:00.000Z', { observerAccountId: 'coach-b' }),
    ]);
    expect(named.state === 'read' && named.readings[0].observers).toEqual(['coach-a', 'coach-b']);

    for (const unnamed of [{ observerAccountId: null }, { observerAccountId: '  ' }]) {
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
    expect(result.state === 'read' && result.allDisputedSessions)
      .toEqual([{ sessionId: 's2', day: '2026-05-11', times: ['12:00:00', '12:00:05'], observers: ['coach-a', 'coach-b'] }]);
    expect(read([report('s1', '2026-05-04T16:00:00.000Z'), disputed[0], { ...disputed[1], observedAt: '2026-05-12T16:00:05.000Z' }])).toMatchObject({
      state: 'read', readings: [{ sessionId: 's1' }], disputedAttempts: [], splitSessions: [{ sessionId: 's2', days: ['2026-05-11', '2026-05-12'] }], allDisputedSessions: [],
    });
  });

  test('a session over three gym days is listed with all three', () => {
    const result = read([
      report('s1', '2026-05-04T16:00:00.000Z'),
      report('s2', '2026-05-13T16:00:00.000Z'),
      report('s2', '2026-05-11T16:00:00.000Z'),
      report('s2', '2026-05-12T16:00:00.000Z'),
    ]);
    expect(result.state === 'read' && result.splitSessions).toEqual([{ sessionId: 's2', days: ['2026-05-11', '2026-05-12', '2026-05-13'] }]);
  });

  test('in winter the gym is five hours behind UTC: 04:30Z is still the gym\'s evening before', () => {
    const result = read([report('s1', '2026-01-15T04:30:00.000Z')], '2026-02-01T00:00:00.000Z');
    expect(result.state === 'read' && result.readings[0].day).toBe('2026-01-14');
  });

  test('a report time with no zone cannot be placed on a gym day, so the readings are unreadable', () => {
    expect(read([report('s1', '2026-05-04T16:00:00')])).toEqual({ state: 'unreadable', reasons: ['UNREADABLE_DAY'] });
  });

  test('a report time that cannot be parsed makes them unreadable too, not a smaller share; another athlete\'s or a non-person\'s does not', () => {
    expect(read([report('s1', '2026-05-04T16:00:00.000Z'), report('s1', 'not a time', { polarity: 'counterexample' })]))
      .toEqual({ state: 'unreadable', reasons: ['UNREADABLE_DAY'] });
    expect(read([report('s1', '2026-05-04T16:00:00.000Z'), report('s1', 'not a time', { athleteId: 'athlete-2' })]))
      .toMatchObject({ state: 'read', readings: [{ chances: 1 }] });
    const proposed = report('s1', 'not a time', { interpretation: 'ai_proposed' });
    expect(read([report('s1', '2026-05-04T16:00:00.000Z'), proposed]))
      .toMatchObject({ state: 'read', readings: [{ chances: 1 }], leftOut: [{ observationId: proposed.observationId, reason: 'INVALID_TIMESTAMP' }] });
  });

  test('a `day:` session key names the gym day: a report dated another day puts the session on two days', () => {
    expect(read([report('day:2026-05-04', '2026-05-06T16:00:00.000Z')])).toEqual({
      state: 'read',
      readings: [],
      leftOut: [],
      disputedAttempts: [],
      splitSessions: [{ sessionId: 'day:2026-05-04', days: ['2026-05-04', '2026-05-06'] }],
      allDisputedSessions: [],
    });
    expect(read([report('day:2026-05-04', '2026-05-05T03:30:00.000Z')]))
      .toMatchObject({ state: 'read', readings: [{ day: '2026-05-04', sessionId: 'day:2026-05-04' }] });
    expect(read([report('day:2026-13-40', '2026-05-04T16:00:00.000Z')])).toEqual({ state: 'unreadable', reasons: ['UNREADABLE_DAY'] });
  });

  test('a report no person made cannot replace or shadow a person\'s: the person\'s still counts', () => {
    const miss = report('s1', '2026-05-04T16:01:00.000Z', { polarity: 'counterexample' });
    const replacing = report('s1', '2026-05-04T16:02:00.000Z', { interpretation: 'ai_proposed', supersedesObservationId: miss.observationId });
    const sameId = { ...report('s1', '2026-05-04T15:00:00.000Z', { interpretation: 'ai_proposed' }), observationId: miss.observationId };
    for (const proposed of [replacing, sameId]) {
      expect(read([report('s1', '2026-05-04T16:00:00.000Z'), miss, proposed])).toMatchObject({
        state: 'read', readings: [{ value: 0.5, chances: 2 }], leftOut: [{ observationId: proposed.observationId, reason: 'NOT_HUMAN_OBSERVED' }],
      });
    }
  });

  test('a report no person made is left out and listed: it gives no chance, no observer and no day', () => {
    const proposed = report('s1', '2026-05-06T16:00:00.000Z', { interpretation: 'ai_proposed', observerAccountId: null });
    const alone = report('s2', '2026-05-07T16:00:00.000Z', { interpretation: 'ai_proposed' });
    const afterAsOf = report('s3', '2026-06-02T16:00:00.000Z', { interpretation: 'ai_proposed' });
    expect(read([report('s1', '2026-05-04T16:00:00.000Z', { polarity: 'counterexample' }), proposed, alone, afterAsOf])).toEqual({
      state: 'read',
      readings: [{ day: '2026-05-04', value: 0, observers: ['coach-a'], chances: 1, shown: 0, sessionId: 's1', times: ['12:00:00'] }],
      leftOut: [
        { observationId: proposed.observationId, reason: 'NOT_HUMAN_OBSERVED' },
        { observationId: alone.observationId, reason: 'NOT_HUMAN_OBSERVED' },
      ],
      disputedAttempts: [],
      splitSessions: [],
      allDisputedSessions: [],
    });
  });

  test('no reports, no readings', () => {
    expect(read([])).toEqual({ state: 'read', readings: [], leftOut: [], disputedAttempts: [], splitSessions: [], allDisputedSessions: [] });
  });
});

describe('behaviour readings: every report\'s gym clock, for TIMING-4 (App Overwatch 8227183934, item 1)', () => {
  const timesOf = (reports: BehaviourObservation[], asOf = AS_OF) => {
    const result = read(reports, asOf);
    if (result.state !== 'read') throw new Error('expected readings');
    return result.readings.map((reading) => reading.times);
  };

  test('every report\'s clock, not the earliest: 09:00 and 11:00 at the gym are both kept, sorted', () => {
    expect(timesOf([report('s1', '2026-05-04T15:00:00.000Z'), report('s1', '2026-05-04T13:00:00.000Z')])).toEqual([['09:00:00', '11:00:00']]);
  });

  test('two reports of one rep, a disputed rep included, each give their clock, to the second', () => {
    expect(timesOf([
      report('s1', '2026-05-04T16:00:07.000Z', { opportunityKey: 'rep-x' }),
      report('s1', '2026-05-04T16:00:07.000Z', { opportunityKey: 'rep-x', observerAccountId: 'coach-b' }),
      report('s1', '2026-05-04T16:01:00.000Z', { opportunityKey: 'rep-y' }),
      report('s1', '2026-05-04T16:02:00.000Z', { opportunityKey: 'rep-y', observerAccountId: 'coach-b', polarity: 'counterexample' }),
    ])).toEqual([['12:00:07', '12:00:07', '12:01:00', '12:02:00']]);
  });

  test('the clock is the gym\'s, in summer and in winter, whatever offset the time is written in', () => {
    expect(timesOf([report('s1', '2026-05-04T12:30:00-04:00'), report('s2', '2026-05-05T03:30:00.000Z')]))
      .toEqual([['12:30:00'], ['23:30:00']]);
    expect(timesOf([report('s1', '2026-01-15T04:30:00.000Z')], '2026-02-01T00:00:00.000Z')).toEqual([['23:30:00']]);
  });

  test('clocks are sorted by the gym\'s clock, not by how the times are written: 12:30 in the gym\'s offset is after 16:00Z', () => {
    expect(timesOf([report('s1', '2026-05-04T12:30:00-04:00'), report('s1', '2026-05-04T16:00:00.000Z')])).toEqual([['12:00:00', '12:30:00']]);
  });

  test.each([
    ['a bare day, which has no time (not 20:00, the gym\'s clock at UTC midnight)', '2026-05-04'],
    ['midnight at the gym in summer', '2026-05-04T04:00:00.000Z'],
    ['midnight at the gym, written in the gym\'s offset', '2026-05-04T00:00:00-04:00'],
  ])('%s is not known, and one such report makes the whole session\'s times null', (_label, at) => {
    expect(timesOf([report('s1', at)])).toEqual([null]);
    expect(timesOf([report('s1', '2026-05-04T16:00:00.000Z'), report('s1', at)])).toEqual([null]);
  });

  test('midnight at the gym in winter is not known; a second after midnight is a time', () => {
    expect(timesOf([report('s1', '2026-01-15T05:00:00.000Z')], '2026-02-01T00:00:00.000Z')).toEqual([null]);
    expect(timesOf([report('s1', '2026-01-15T05:00:01.000Z')], '2026-02-01T00:00:00.000Z')).toEqual([['00:00:01']]);
  });

  test('a session of disputed attempts only keeps its day, clocks and observers for TIMING-4 (outside reviews C-01, R3207-01)', () => {
    const result = read([
      report('s1', '2026-05-04T13:00:00Z'),
      report('x', '2026-05-05T21:00:00Z', { opportunityKey: 'rep-1' }),
      report('x', '2026-05-05T21:00:00Z', { opportunityKey: 'rep-1', observerAccountId: 'coach-b', polarity: 'counterexample' }),
      report('s2', '2026-05-11T13:00:00Z'),
    ]);
    if (result.state !== 'read') throw new Error('expected readings');
    expect(result.readings.map((reading) => [reading.sessionId, reading.times])).toEqual([['s1', ['09:00:00']], ['s2', ['09:00:00']]]);
    expect(result.allDisputedSessions).toEqual([{ sessionId: 'x', day: '2026-05-05', times: ['17:00:00', '17:00:00'], observers: ['coach-a', 'coach-b'] }]);
    expect(result.splitSessions).toEqual([]);
  });

  test('such a session with an unknown clock has null times and keeps its named coaches (R2-01)', () => {
    const rep = { opportunityKey: 'rep-1' };
    const result = read([
      report('z', '2026-05-05T04:00:00.000Z', rep),
      report('z', '2026-05-05T21:00:00.000Z', { ...rep, observerAccountId: 'coach-b', polarity: 'counterexample' }),
      report('y', '2026-05-07T21:00:00.000Z', rep),
      report('y', '2026-05-07T21:00:00.000Z', { ...rep, polarity: 'counterexample' }),
    ]);
    // Listed by session id, not by day: y (May 7) before z (May 5).
    expect(result.state === 'read' && result.allDisputedSessions).toEqual([
      { sessionId: 'y', day: '2026-05-07', times: ['17:00:00', '17:00:00'], observers: ['coach-a'] },
      { sessionId: 'z', day: '2026-05-05', times: null, observers: ['coach-a', 'coach-b'] },
    ]);
  });

  test('such a session with a report naming no coach has no observers and keeps its known clocks (R2-01)', () => {
    const rep = { opportunityKey: 'rep-1' };
    const result = read([
      report('z', '2026-05-05T13:00:00.000Z', rep),
      report('z', '2026-05-05T21:00:00.000Z', { ...rep, observerAccountId: null, polarity: 'counterexample' }),
    ]);
    expect(result.state === 'read' && result.allDisputedSessions).toEqual([
      { sessionId: 'z', day: '2026-05-05', times: ['09:00:00', '17:00:00'], observers: [] },
    ]);
  });

  test('UTC midnight is a time: 2026-05-05T00:00:00Z is May 4 at 20:00:00 at the gym (R3207-02)', () => {
    const result = read([report('s1', '2026-05-05T00:00:00Z')]);
    expect(result.state === 'read' && result.readings.map((reading) => [reading.day, reading.times])).toEqual([['2026-05-04', ['20:00:00']]]);
  });

  test('a report no person made gives no clock, so it cannot make a person\'s session unknown', () => {
    expect(timesOf([report('s1', '2026-05-04T16:00:00.000Z'), report('s1', '2026-05-04T04:00:00.000Z', { interpretation: 'ai_proposed' })]))
      .toEqual([['12:00:00']]);
  });
});

describe('energy readings: one gym day\'s answer, by the gap verdict\'s own rules', () => {
  const checkIn = (observedAt: string, value: number | null): GapOutcomeReading => ({ observedAt, value });

  test('answers come oldest first, a bare day and an instant alike; an unanswered check-in is not a reading', () => {
    expect(energyReadings([checkIn('2026-05-06', 4), checkIn('2026-05-04T16:00:00Z', 2), checkIn('2026-05-05', null)])).toEqual({
      state: 'read',
      readings: [
        { day: '2026-05-04', value: 2, observers: null, chances: null, shown: null, sessionId: null, times: ['12:00:00'] },
        { day: '2026-05-06', value: 4, observers: null, chances: null, shown: null, sessionId: null, times: null },
      ],
      leftOut: [],
      disputedAttempts: [],
      splitSessions: [],
      allDisputedSessions: [],
    });
  });

  test('a check-in\'s time is its gym clock; a bare day or midnight at the gym is not known', () => {
    const times = (observedAt: string) => {
      const result = energyReadings([checkIn(observedAt, 3)]);
      return result.state === 'read' ? result.readings.map((reading) => reading.times) : result;
    };
    expect(times('2026-05-04T22:15:30Z')).toEqual([['18:15:30']]);
    expect(times('2026-05-04')).toEqual([null]);
    expect(times('2026-05-04T04:00:00Z')).toEqual([null]);
    expect(energyReadings([checkIn('2026-05-05T00:00:00Z', 3)])).toMatchObject({ state: 'read', readings: [{ day: '2026-05-04', times: ['20:00:00'] }] });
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
    const holed: string[] = [];
    holed[0] = '2026-05-05';
    holed[2] = '2026-05-07';
    expect(workCosts({ ...base, sessionDays: holed }).sessions).toEqual({ known: false, reason: 'UNREADABLE_SESSION_DAY' });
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
  /** Noon at the gym on LAST: the read's asOf. */
  const READ_AS_OF = '2026-05-31T16:00:00.000Z';
  /** Noon at the gym the day after LAST: when the read ran, so LAST has ended. */
  const RAN_AT = '2026-06-01T16:00:00.000Z';
  const costsOf = (firstDay: string, coverage: WeeklyCoverageRow[], loads: WeeklyLoadRow[], extra: Partial<LoadRead> = {}) => workCosts({
    sessionDays: [], actualExposure: null, plannedExposure: null, athleteId: ATHLETE,
    span: { firstDay, lastDay: LAST }, loadRead: { asOf: READ_AS_OF, readAt: RAN_AT, openSessions: 0, coverage, loads, ...extra },
  }).load;

  test('two fully rated weeks: their load is summed, and the days it covers are named', () => {
    const result = costsOf('2026-05-18', [cover(0, 3, 3), cover(1, 2, 2)], [load(0, 3, 900), load(1, 2, 500)]);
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

  test('a one-week span reads week 0 alone; weeks beyond the span are not read', () => {
    const result = costsOf('2026-05-25', [cover(0, 2, 2), cover(1, 4, 1)], [load(0, 2, 600), load(1, 1, 300)]);
    expect(result).toMatchObject({ known: true, value: 600, fromDay: '2026-05-25', toDay: LAST });
  });

  test('a span that is not whole weeks is not known: a week total would reach outside the episode\'s days', () => {
    for (const firstDay of ['2026-05-31', '2026-05-26', '2026-05-24', '2026-05-19']) {
      expect(costsOf(firstDay, [cover(0, 2, 2), cover(1, 2, 2)], [load(0, 2, 600), load(1, 2, 600)]))
        .toEqual({ known: false, reason: 'SPAN_NOT_WHOLE_WEEKS', fromDay: null, toDay: null, weeks: [] });
    }
  });

  test('the load waits until the span\'s last gym day has ended, with no session of it still open', () => {
    const week = (extra: Partial<LoadRead>) => costsOf('2026-05-25', [cover(0, 2, 2)], [load(0, 2, 600)], extra);
    expect(week({ readAt: '2026-05-31T23:00:00.000Z' })).toMatchObject({ known: false, reason: 'DAY_NOT_ENDED' });
    expect(week({ readAt: '2026-06-01T03:59:59.000Z' })).toMatchObject({ known: false, reason: 'DAY_NOT_ENDED' });
    expect(week({ readAt: '2026-06-01T04:00:00.000Z' })).toMatchObject({ known: true, value: 600 });
    // Two closed, rated sessions and one still open: the read counts two, and the open one makes it not known.
    for (const openSessions of [1, -1, 0.5, Number.NaN, undefined]) {
      expect(week({ openSessions: openSessions as number })).toMatchObject({ known: false, reason: 'SESSION_OPEN' });
    }
  });

  test('a week with 3 of 4 sessions rated counts as logged for Rule 6 and is still not enough here', () => {
    const result = costsOf('2026-05-18', [cover(0, 3, 3), cover(1, 4, 3)], [load(0, 3, 900), load(1, 3, 700)]);
    expect(result).toMatchObject({ known: false, reason: 'WEEK_NOT_FULLY_RATED', fromDay: '2026-05-18' });
    expect(result.weeks[1].status).toBe('not_fully_rated');
  });

  test('a marked rest week counts as nothing; a week with nothing attended and no mark is not known', () => {
    expect(costsOf('2026-05-18', [cover(0, 3, 3), cover(1, 0, 0, 4)], [load(0, 3, 900)])).toMatchObject({ known: true, value: 900 });
    expect(costsOf('2026-05-18', [cover(0, 3, 3), cover(1, 0, 0, 3)], [load(0, 3, 900)])).toMatchObject({ known: false, reason: 'WEEK_NOT_LOGGED' });
    expect(costsOf('2026-05-18', [cover(0, 3, 3)], [load(0, 3, 900)])).toMatchObject({ known: false, reason: 'WEEK_NOT_LOGGED' });
  });

  test('only rest weeks make a load of zero, which is not known', () => {
    expect(costsOf('2026-05-18', [cover(0, 0, 0, 7), cover(1, 0, 0, 7)], [])).toMatchObject({ known: false, reason: 'LOAD_ZERO' });
  });

  test('35 days is inside the five-week read; 36 is not', () => {
    const fullRead = [0, 1, 2, 3, 4].map((week) => cover(week, 1, 1));
    const fullLoads = [0, 1, 2, 3, 4].map((week) => load(week, 1, 100));
    expect(costsOf('2026-04-27', fullRead, fullLoads)).toMatchObject({ known: true, value: 500, fromDay: '2026-04-27' });
    expect(costsOf('2026-04-26', fullRead, fullLoads)).toEqual({ known: false, reason: 'LONGER_THAN_READ', fromDay: null, toDay: null, weeks: [] });
  });

  test('load rows that do not count the rated sessions the coverage counts make the load not known', () => {
    expect(costsOf('2026-05-25', [cover(0, 2, 2)], [load(0, 3, 600)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-25', [cover(0, 2, 2)], [])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
  });

  test('a read not taken on the span\'s last gym day is refused: UTC midnight of that date is the gym\'s day before', () => {
    expect(costsOf('2026-05-25', [cover(0, 2, 2)], [load(0, 2, 600)], { asOf: '2026-05-31T00:00:00.000Z' }))
      .toMatchObject({ known: false, reason: 'READ_NOT_ON_SPAN_END', fromDay: null });
    expect(costsOf('2026-05-25', [cover(0, 2, 2)], [load(0, 2, 600)], { asOf: '2026-06-01T03:59:00.000Z' })).toMatchObject({ known: true, value: 600 });
  });

  test('a row dated outside its week, an unreadable number, rated above attended, or a load in a rest week is not known', () => {
    expect(costsOf('2026-05-25', [cover(0, 2, 2)], [{ ...load(0, 2, 600), newest_day: '2026-06-03' }])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-25', [{ ...cover(0, 2, 2), newest_day: '2026-05-24' }], [load(0, 2, 600)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-25', [cover(0, 2, 2)], [{ ...load(0, 2, 0), week_load: null as unknown as number }])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-25', [{ ...cover(0, 0, 0, 7), attended: null as unknown as number }], [])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-25', [cover(0, 2, 3)], [load(0, 3, 900)])).toMatchObject({ known: false, reason: 'WEEK_NOT_FULLY_RATED' });
    expect(costsOf('2026-05-18', [cover(0, 2, 2), cover(1, 0, 0, 7)], [load(0, 2, 600), load(1, 1, 300)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-18', [cover(0, 2, 2), cover(1, 0, 1, 7)], [load(0, 2, 600), load(1, 1, 300)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-25', [cover(0, 0, 0), cover(0, 2, 2)], [load(0, 2, 600)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
  });

  test('rows that contradict themselves are not known: a week index that is not a count, a load with no session, a total past any number', () => {
    for (const week_index of [null, '0', -1, 0.5]) {
      const bad = week_index as unknown as number;
      expect(costsOf('2026-05-25', [cover(0, 2, 2)], [load(0, 2, 600), { ...load(0, 0, 0), week_index: bad }])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
      expect(costsOf('2026-05-25', [cover(0, 2, 2), { ...cover(0, 0, 0), week_index: bad }], [load(0, 2, 600)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    }
    expect(costsOf('2026-05-18', [cover(0, 2, 2), cover(1, 0, 0, 7)], [load(0, 2, 600), load(1, 0, 100)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-18', [cover(0, 1, 1), cover(1, 1, 1)], [load(0, 1, 1e308), load(1, 1, 1e308)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
    expect(costsOf('2026-05-25', [cover(0, 2, 2)], [load(0, 1, 1e308), load(0, 1, 1e308)])).toMatchObject({ known: false, reason: 'LOAD_ROWS_DISAGREE' });
  });

  test('another athlete\'s rows are not this athlete\'s', () => {
    const result = costsOf('2026-05-25', [cover(0, 2, 2), cover(0, 5, 1, 0, 'athlete-2')], [load(0, 2, 600), load(0, 9, 5000, 'athlete-2')]);
    expect(result).toMatchObject({ known: true, value: 600 });
  });

  test('no span, an unreadable or backwards span, or no read is not known', () => {
    const costs = (span: { firstDay: string; lastDay: string } | null, loadRead: LoadRead | null) => workCosts({
      sessionDays: [], actualExposure: null, plannedExposure: null, athleteId: ATHLETE, span, loadRead,
    }).load;
    const loadRead = { asOf: READ_AS_OF, readAt: RAN_AT, openSessions: 0, coverage: [cover(0, 1, 1)], loads: [load(0, 1, 100)] };
    expect(costs(null, loadRead)).toMatchObject({ known: false, reason: 'NO_SPAN' });
    expect(costs({ firstDay: '2026-05-31', lastDay: '2026-05-30' }, loadRead)).toMatchObject({ known: false, reason: 'UNREADABLE_SPAN' });
    expect(costs({ firstDay: '2026-05-3', lastDay: LAST }, loadRead)).toMatchObject({ known: false, reason: 'UNREADABLE_SPAN' });
    expect(costs({ firstDay: '2026-05-25', lastDay: LAST }, null)).toMatchObject({ known: false, reason: 'LOAD_NOT_READ' });
  });
});

describe('setting standing: 3.1\'s window, the 2nd to the 6th gym day after the last delivered session', () => {
  const TRAINED = 'context:sparring_drills';
  const LAST_SESSION = '2026-05-10';
  /** The window is 2026-05-12 to 2026-05-16; 05-17 at the gym is after it. */
  const CLOSED = '2026-05-18T00:00:00.000Z';
  const on = (day: string) => `${day}T16:00:00.000Z`;
  const full = (reports: BehaviourObservation[], overrides: Partial<Parameters<typeof settingStanding>[0]> = {}) => settingStanding({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, direction: 'increase',
    trainedSettingKey: TRAINED, lastSessionDay: LAST_SESSION, reports, asOf: CLOSED, ...overrides,
  });
  /** The standing without `leftOut`, which its own test reads. */
  const standing = (...args: Parameters<typeof full>) => Object.fromEntries(Object.entries(full(...args)).filter(([key]) => key !== 'leftOut'));
  const inTrained = (sessionId: string, day: string, extra: Partial<BehaviourObservation> = {}) => report(sessionId, on(day), { taskContextKey: TRAINED, ...extra });

  test('shown in another known setting in the window is shown_elsewhere, each day and setting once, oldest first', () => {
    expect(standing([
      inTrained('s1', '2026-05-12'),
      report('s2', on('2026-05-14'), { taskContextKey: 'context:open_sparring' }),
      report('s2', '2026-05-14T16:05:00.000Z', { taskContextKey: 'context:open_sparring' }),
      report('s3', on('2026-05-13'), { taskContextKey: 'context:technical_sparring' }),
      report('s4', on('2026-05-13'), { taskContextKey: 'drill:jab-cross' }),
    ])).toEqual({
      standing: 'shown_elsewhere',
      sightings: [
        { day: '2026-05-13', setting: 'context:technical_sparring' },
        { day: '2026-05-14', setting: 'context:open_sparring' },
      ],
    });
  });

  test('for decrease the wanted side is a chance without the behaviour', () => {
    const elsewhere = (polarity: BehaviourObservation['polarity']) => report('s2', on('2026-05-13'), { taskContextKey: 'context:open_sparring', polarity });
    expect(standing([elsewhere('counterexample')], { direction: 'decrease' }))
      .toEqual({ standing: 'shown_elsewhere', sightings: [{ day: '2026-05-13', setting: 'context:open_sparring' }] });
    expect(standing([elsewhere('occurrence')], { direction: 'decrease' })).toEqual({ standing: 'not_known', reasons: ['NOT_SHOWN'] });
    expect(standing([inTrained('s1', '2026-05-12', { polarity: 'counterexample' }), elsewhere('occurrence')], { direction: 'decrease' }))
      .toEqual({ standing: 'practice_only' });
  });

  test('shown only in the trained setting, every report in the window in a known setting, is practice_only', () => {
    expect(standing([
      inTrained('s1', '2026-05-12'),
      report('s1', '2026-05-12T16:05:00.000Z', { taskContextKey: TRAINED, polarity: 'counterexample' }),
      report('s2', on('2026-05-16'), { taskContextKey: 'context:open_sparring', polarity: 'counterexample' }),
      report('s0', on('2026-05-11'), { taskContextKey: 'drill:jab-cross' }),
      report('s9', on('2026-05-17'), { taskContextKey: 'drill:jab-cross' }),
    ])).toEqual({ standing: 'practice_only' });
  });

  test('the window is the 2nd to the 6th day: a sighting on the 1st or the 7th is not one', () => {
    const elsewhere = (sessionId: string, day: string) => report(sessionId, on(day), { taskContextKey: 'context:open_sparring' });
    expect(standing([elsewhere('s1', '2026-05-11'), elsewhere('s2', '2026-05-17')])).toEqual({ standing: 'not_known', reasons: ['NOT_SHOWN'] });
    expect(standing([elsewhere('s1', '2026-05-12')])).toMatchObject({ standing: 'shown_elsewhere' });
    expect(standing([elsewhere('s1', '2026-05-16')])).toMatchObject({ standing: 'shown_elsewhere' });
  });

  test('a report in the window with no known setting keeps it from practice_only, not from shown_elsewhere', () => {
    for (const key of ['drill:jab-cross', 'block:b1', 'context:garage', 'context:session']) {
      expect(standing([inTrained('s1', '2026-05-12'), report('s2', on('2026-05-13'), { taskContextKey: key, polarity: 'counterexample' })]))
        .toEqual({ standing: 'not_known', reasons: ['SETTING_NOT_KNOWN'] });
    }
  });

  test('context:session names the whole session, so a wanted side filed under it is no sighting (8224441495)', () => {
    expect(standing([inTrained('s1', '2026-05-12'), report('s2', on('2026-05-13'), { taskContextKey: 'context:session' })]))
      .toEqual({ standing: 'not_known', reasons: ['SETTING_NOT_KNOWN'] });
    expect(standing([report('s2', on('2026-05-13'), { taskContextKey: 'context:open_sparring' })], { trainedSettingKey: 'context:session' }))
      .toEqual({ standing: 'not_known', reasons: ['TRAINED_SETTING_NOT_KNOWN'] });
  });

  test('an attempt the coaches disagree on is no sighting, and in another setting it keeps the work from practice_only', () => {
    const disputed = (key: string) => [
      report('s2', on('2026-05-13'), { taskContextKey: key, opportunityKey: 'rep-x' }),
      report('s2', '2026-05-13T16:00:05.000Z', { taskContextKey: key, opportunityKey: 'rep-x', observerAccountId: 'coach-b', polarity: 'counterexample' }),
    ];
    expect(standing([inTrained('s1', '2026-05-12'), ...disputed('context:open_sparring')])).toEqual({ standing: 'not_known', reasons: ['DISPUTED_ELSEWHERE'] });
    expect(standing(disputed(TRAINED))).toEqual({ standing: 'not_known', reasons: ['NOT_SHOWN'] });
  });

  test('practice_only waits for the window\'s last gym day to end; a sighting does not', () => {
    const trainedOnly = [inTrained('s1', '2026-05-12')];
    expect(standing(trainedOnly, { asOf: '2026-05-17T03:59:00.000Z' })).toEqual({ standing: 'not_known', reasons: ['WINDOW_OPEN'] });
    expect(standing(trainedOnly, { asOf: '2026-05-17T04:00:00.000Z' })).toEqual({ standing: 'practice_only' });
    expect(standing([report('s2', on('2026-05-12'), { taskContextKey: 'context:open_sparring' })], { asOf: '2026-05-13T00:00:00.000Z' }))
      .toMatchObject({ standing: 'shown_elsewhere' });
  });

  test('a report made after asOf, another athlete\'s, or a superseded one is not counted', () => {
    const elsewhere = report('s2', on('2026-05-13'), { taskContextKey: 'context:open_sparring' });
    expect(standing([elsewhere], { asOf: '2026-05-13T15:00:00.000Z' })).toEqual({ standing: 'not_known', reasons: ['NOT_SHOWN', 'WINDOW_OPEN'] });
    expect(standing([{ ...elsewhere, athleteId: 'athlete-2' }])).toEqual({ standing: 'not_known', reasons: ['NOT_SHOWN'] });
    const correction = report('s2', '2026-05-13T16:10:00.000Z', { taskContextKey: 'context:open_sparring', supersedesObservationId: elsewhere.observationId, polarity: 'counterexample', opportunityKey: elsewhere.opportunityKey });
    expect(standing([inTrained('s1', '2026-05-12'), elsewhere, correction])).toEqual({ standing: 'practice_only' });
  });

  test('no direction, no known trained setting or no readable last session day is not known', () => {
    const reports = [report('s2', on('2026-05-13'), { taskContextKey: 'context:open_sparring' })];
    expect(standing(reports, { direction: null })).toEqual({ standing: 'not_known', reasons: ['NO_DIRECTION'] });
    for (const key of [null, 'drill:jab-cross', 'context:garage', '', 'context:session']) {
      expect(standing(reports, { trainedSettingKey: key })).toEqual({ standing: 'not_known', reasons: ['TRAINED_SETTING_NOT_KNOWN'] });
    }
    for (const day of [null, '2026-02-30', '2026-5-10']) {
      expect(standing(reports, { lastSessionDay: day })).toEqual({ standing: 'not_known', reasons: ['UNREADABLE_LAST_SESSION_DAY'] });
    }
  });

  test('a rep two coaches agree on in another setting is one sighting, with its day', () => {
    expect(standing([
      report('s2', on('2026-05-13'), { taskContextKey: 'context:open_sparring', opportunityKey: 'rep' }),
      report('s2', '2026-05-13T16:00:05.000Z', { taskContextKey: 'context:open_sparring', opportunityKey: 'rep', observerAccountId: 'coach-b' }),
    ])).toEqual({ standing: 'shown_elsewhere', sightings: [{ day: '2026-05-13', setting: 'context:open_sparring' }] });
  });

  test('the window is by gym day: 23:30 at the gym on the 1st day is outside it, 23:30 on the 6th inside', () => {
    const late = (at: string) => report('s2', at, { taskContextKey: 'context:open_sparring' });
    expect(standing([late('2026-05-12T03:30:00.000Z')])).toEqual({ standing: 'not_known', reasons: ['NOT_SHOWN'] });
    expect(standing([late('2026-05-17T03:30:00.000Z')])).toEqual({ standing: 'shown_elsewhere', sightings: [{ day: '2026-05-16', setting: 'context:open_sparring' }] });
  });

  test('a report with no gym day keeps the work from practice_only only when it could fall in the window', () => {
    const trainedOnly = inTrained('s1', '2026-05-12');
    const sighting = report('s2', on('2026-05-13'), { taskContextKey: 'context:open_sparring' });
    expect(standing([trainedOnly, report('s3', '2026-05-14T16:00:00')])).toEqual({ standing: 'not_known', reasons: ['UNREADABLE_DAY'] });
    // A written day D is the gym's D-1 to D+1 in some zone, so 05-11 and 05-17 are in doubt; 05-10 and 05-18 are not.
    for (const at of ['2026-05-11T23:30:00', '2026-05-17T05:00:00', '2026-05-14T25:00:00Z', '2026-05', 'not a time']) {
      // 00:30 at the gym on 05-17: the window has ended, and the report is after asOf if read as UTC.
      expect(standing([trainedOnly, report('s3', at, { taskContextKey: 'drill:jab-cross' })], { asOf: '2026-05-17T04:30:00.000Z' }))
        .toEqual({ standing: 'not_known', reasons: ['UNREADABLE_DAY'] });
    }
    for (const at of ['2026-05-10T12:00:00', '2026-05-18T12:00:00', '2025-05-13T16:00:00']) {
      expect(standing([trainedOnly, report('s3', at, { taskContextKey: 'drill:jab-cross' })])).toEqual({ standing: 'practice_only' });
    }
    expect(standing([trainedOnly, report('s3', '2026-05-14T16:00:00', { athleteId: 'athlete-2' })])).toEqual({ standing: 'practice_only' });
    expect(standing([sighting, report('s3', '2026-05-14T16:00:00')])).toMatchObject({ standing: 'shown_elsewhere' });
  });

  test('a `day:` session key that names another day than its report is a session not on one day', () => {
    // The last delivered session, filed by day and saved two days later with no time.
    const filedLate = (taskContextKey: string) => report('day:2026-05-10', on('2026-05-12'), { taskContextKey });
    expect(standing([inTrained('s1', '2026-05-13'), filedLate('context:open_sparring')]))
      .toEqual({ standing: 'not_known', reasons: ['SESSION_ON_TWO_DAYS'] });
    expect(standing([filedLate(TRAINED)])).toEqual({ standing: 'not_known', reasons: ['NOT_SHOWN', 'SESSION_ON_TWO_DAYS'] });
    // A key in the window whose report is dated after it, and a key that names no day, are in doubt the same way.
    expect(standing([inTrained('s1', '2026-05-13'), report('day:2026-05-14', on('2026-05-17'))]))
      .toEqual({ standing: 'not_known', reasons: ['SESSION_ON_TWO_DAYS'] });
    expect(standing([inTrained('s1', '2026-05-13'), report('day:2026-05-99', on('2026-05-14'), { taskContextKey: 'context:open_sparring' })]))
      .toEqual({ standing: 'not_known', reasons: ['SESSION_ON_TWO_DAYS'] });
    expect(standing([report('day:2026-05-14', '2026-05-15T03:30:00.000Z', { taskContextKey: 'context:open_sparring' })]))
      .toEqual({ standing: 'shown_elsewhere', sightings: [{ day: '2026-05-14', setting: 'context:open_sparring' }] });
    expect(standing([inTrained('s1', '2026-05-13'), report('day:2026-05-01', on('2026-05-03'))])).toEqual({ standing: 'practice_only' });
  });

  test('a report no person made cannot replace a person\'s sighting or unknown setting', () => {
    const sighting = report('s2', on('2026-05-13'), { taskContextKey: 'context:open_sparring' });
    const filedUnderDrill = report('s3', on('2026-05-14'), { taskContextKey: 'drill:jab-cross' });
    const replacing = (target: BehaviourObservation) => report(target.sessionId, '2026-05-14T18:00:00.000Z', {
      taskContextKey: target.taskContextKey, interpretation: 'ai_proposed', supersedesObservationId: target.observationId, polarity: 'counterexample',
    });
    expect(standing([inTrained('s1', '2026-05-12'), sighting, replacing(sighting)]))
      .toEqual({ standing: 'shown_elsewhere', sightings: [{ day: '2026-05-13', setting: 'context:open_sparring' }] });
    expect(standing([inTrained('s1', '2026-05-12'), filedUnderDrill, replacing(filedUnderDrill)]))
      .toEqual({ standing: 'not_known', reasons: ['SETTING_NOT_KNOWN'] });
  });

  test('the other eight setting keys stay known, as the trained setting and as a report\'s', () => {
    const eight = ['context:drill_assignment', 'context:assessment', 'context:film_study', 'context:open_floor',
      'context:technical_sparring', 'context:sparring_games', 'context:sparring_drills', 'context:open_sparring'];
    for (const key of eight) {
      const other = key === 'context:open_floor' ? 'context:assessment' : 'context:open_floor';
      expect(standing([report('s2', on('2026-05-13'), { taskContextKey: other })], { trainedSettingKey: key }))
        .toEqual({ standing: 'shown_elsewhere', sightings: [{ day: '2026-05-13', setting: other }] });
      if (key !== TRAINED) {
        expect(standing([report('s2', on('2026-05-13'), { taskContextKey: key })]))
          .toEqual({ standing: 'shown_elsewhere', sightings: [{ day: '2026-05-13', setting: key }] });
      }
      expect(standing([report('s1', on('2026-05-12'), { taskContextKey: key })], { trainedSettingKey: key })).toEqual({ standing: 'practice_only' });
    }
  });

  test('only a person\'s report counts; the others, with the evidence rules\' exclusions, are listed in leftOut', () => {
    const proposed = report('s2', on('2026-05-13'), { taskContextKey: 'context:open_sparring', interpretation: 'ai_proposed' });
    const undated = report('s3', '2026-05-14T16:00:00', { taskContextKey: 'drill:jab-cross', interpretation: 'ai_proposed' });
    const other = report('s4', on('2026-05-13'), { taskContextKey: 'context:open_sparring', athleteId: 'athlete-2' });
    expect(full([inTrained('s1', '2026-05-12'), proposed, undated, other])).toEqual({
      standing: 'practice_only',
      leftOut: [
        { observationId: other.observationId, reason: 'ATHLETE_SCOPE_MISMATCH' },
        { observationId: proposed.observationId, reason: 'NOT_HUMAN_OBSERVED' },
        { observationId: undated.observationId, reason: 'NOT_HUMAN_OBSERVED' },
      ],
    });
    // One no person made that also fails the evidence rules is listed with the engine's reason, not as NOT_HUMAN_OBSERVED.
    const foreign = report('s6', on('2026-05-13'), { interpretation: 'ai_proposed', athleteId: 'athlete-2' });
    const failed = report('s7', on('2026-05-13'), { interpretation: 'ai_proposed', source: { type: 'coach_tag', quality: 'failed', referenceId: 'ref-f' } });
    expect(full([inTrained('s1', '2026-05-12'), foreign, failed]).leftOut).toEqual([
      { observationId: foreign.observationId, reason: 'ATHLETE_SCOPE_MISMATCH' },
      { observationId: failed.observationId, reason: 'SOURCE_QUALITY_FAIL' },
    ]);
    expect(full([proposed], { direction: null })).toEqual({
      standing: 'not_known', reasons: ['NO_DIRECTION'], leftOut: [{ observationId: proposed.observationId, reason: 'NOT_HUMAN_OBSERVED' }],
    });
    expect(full([proposed, report('s5', on('2026-05-14'), { taskContextKey: 'context:open_sparring' })])).toMatchObject({ standing: 'shown_elsewhere', leftOut: [{ reason: 'NOT_HUMAN_OBSERVED' }] });
  });

  test('a session in the window not on one gym day gives no sighting and keeps the work from practice_only', () => {
    const split = [
      report('s2', on('2026-05-12'), { taskContextKey: 'context:open_sparring' }),
      report('s2', on('2026-05-11'), { taskContextKey: 'context:open_sparring' }),
    ];
    expect(standing([inTrained('s1', '2026-05-12'), ...split])).toEqual({ standing: 'not_known', reasons: ['SESSION_ON_TWO_DAYS'] });
    expect(standing([inTrained('s1', '2026-05-12'), report('s1', '2026-05-12T16:00:00')]))
      .toEqual({ standing: 'not_known', reasons: ['NOT_SHOWN', 'SESSION_ON_TWO_DAYS', 'UNREADABLE_DAY'] });
    expect(standing([...split, report('s3', on('2026-05-14'), { taskContextKey: 'context:technical_sparring' })]))
      .toEqual({ standing: 'shown_elsewhere', sightings: [{ day: '2026-05-14', setting: 'context:technical_sparring' }] });
    expect(standing([inTrained('s1', '2026-05-12'), report('s8', on('2026-04-01')), report('s8', on('2026-04-02'))])).toEqual({ standing: 'practice_only' });
  });
});

describe('asOf is the caller\'s clock: one that is missing or not an instant with a zone throws before anything is read', () => {
  const late = report('s1', '2099-05-04T16:00:00.000Z');
  const loadRead = (asOf: unknown, readAt: unknown) => ({ asOf, readAt, openSessions: 0, loads: [], coverage: [] }) as unknown as LoadRead;
  test.each([undefined, null, '', '2026-06-01', '2026-06-01T00:00:00', '2026-06-01T25:00:00Z', 'not a time', 1_780_000_000_000])('%p', (asOf) => {
    const at = asOf as string;
    expect(() => behaviourReadings({ organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, reports: [late], asOf: at })).toThrow(TypeError);
    expect(() => settingStanding({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, direction: null, trainedSettingKey: null, lastSessionDay: null, reports: [late], asOf: at,
    })).toThrow(TypeError);
    const costs = (read: LoadRead) => workCosts({ sessionDays: [], actualExposure: null, plannedExposure: null, span: null, athleteId: ATHLETE, loadRead: read });
    expect(() => costs(loadRead(at, '2026-06-01T16:00:00.000Z'))).toThrow(TypeError);
    expect(() => costs(loadRead('2026-05-31T16:00:00.000Z', at))).toThrow(TypeError);
  });
});

describe('only its named callers import it', () => {
  test('no file under apps/web but its tests and its named callers imports the module', () => {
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
    expect(found.sort()).toEqual([
      'src/server/pilot/improvementRawFacts.test.ts', 'src/server/pilot/improvementRawFactsGolden.test.ts',
      // Slice 7's second part reads the load checks (App Overwatch 8252343788, call 2).
      'src/server/pilot/improvementTestDayAndLoad.ts',
      // Slice 8 reads the readings around each piece of work: the pure read, its loader and the read's tests (8281330162).
      'src/server/pilot/improvementWorkReadings.test.ts', 'src/server/pilot/improvementWorkReadings.ts',
      'src/server/pilot/improvementWorkReadingsLoader.ts',
    ]);
  });
});
