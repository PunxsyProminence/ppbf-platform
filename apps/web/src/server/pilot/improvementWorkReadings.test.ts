/**
 * Readings around each piece of work (improvementWorkReadings.ts): whose reports count for each piece, one run for each, rule 3
 * across the runs, and what a piece shows. Every id and reading is made up.
 */

import { gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import { APPROVED_OBSERVER_CALIBRATION_V1 } from './learningPolicyApprovedV1';
import { pieceOfWork, workEpisodes, workSetting, type KeptPiece, type WorkExecution, type WorkRecord } from './improvementWorkReadings';
import { settingStanding, type WorkCosts } from './improvementRawFacts';
import type { BehaviourObservation } from './patterns/types';

const ORG = 'org-1';
const ATHLETE = 'athlete-1';
const KEY = 'steps_out_after_the_cross';
const AS_OF = '2026-06-30T23:00:00.000Z';

let serial = 0;
/** One report of one chance, at 15:00 on the gym's clock on `day`. */
function report(day: string, overrides: Partial<BehaviourObservation> = {}): BehaviourObservation {
  serial += 1;
  return {
    observationId: `obs-${String(serial).padStart(5, '0')}`, organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY,
    sessionId: `s-${day}`, taskContextKey: 'task-mitts', taskConstraint: 'controlled', fatigueContext: 'unknown',
    observedAt: parseInstantAsGymTime(`${day}T15:00:00`)!.toISOString(), opportunityKey: `chance-${serial}`,
    source: { type: 'coach_tag', quality: 'moderate', referenceId: `ref-${serial}` },
    observerAccountId: 'coach-a', interpretation: 'human_observed', polarity: serial % 2 ? 'occurrence' : 'counterexample',
    attribution: { target: 'athlete', certainty: 'probable' }, ...overrides,
  };
}

let pairs = 0;
/** Another athlete's session that both coaches coded alike, `chances` chances. */
function paired(day: string, first: string, second: string, chances = 1): BehaviourObservation[] {
  return Array.from({ length: chances }, (_, index) => {
    pairs += 1;
    // Both read it alike; a third of the chances go the other way, so agreement beyond chance can be measured (kappa).
    const polarity = pairs % 3 === 0 ? 'counterexample' as const : 'occurrence' as const;
    const shared = { athleteId: 'athlete-2', sessionId: `pair-${first}-${second}-${day}`, opportunityKey: `pair-${day}-${index}`, polarity };
    return [report(day, { ...shared, observerAccountId: first }), report(day, { ...shared, observerAccountId: second })];
  }).flat();
}

const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Coach-a and coach-b code one session of another athlete together every week: always checked. */
const weeklyPair = (): BehaviourObservation[] => Array.from({ length: 40 }, (_, week) => paired(addDays('2025-10-06', week * 7), 'coach-a', 'coach-b', 1)).flat();

function work(id: string, sessionDays: string[], recordedDay: string, overrides: Partial<WorkExecution> = {}): WorkExecution {
  return {
    id, adherence: 'delivered_as_planned', startDay: sessionDays[0] ?? null, recordedDay, acceptance: null, confounded: false,
    option: { kind: 'drill', lineage: `drill-${id}`, version: 1, demandLevel: 'B' }, sessionDays,
    trainedSettingKey: null, actualExposure: null, plannedExposure: null, ...overrides,
  };
}

function record(reports: BehaviourObservation[], executions: WorkExecution[], overrides: Partial<WorkRecord> = {}): WorkRecord {
  const own = reports.filter((each) => each.athleteId === ATHLETE);
  return {
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, asOf: AS_OF,
    target: { kind: 'behaviour', better: 'decrease', chosenDay: null, askDays: [], trigger: null },
    reports: own, gymReports: reports, calibration: APPROVED_OBSERVER_CALIBRATION_V1, executions, ...overrides,
  };
}

const read = (input: WorkRecord) => {
  const result = workEpisodes(input);
  if (result.state !== 'read') throw new Error(`unreadable: ${result.reasons.join(', ')}`);
  return result;
};
const days = (piece: KeptPiece, phase: 'before' | 'after') => piece.episode[phase].map((i) => piece.readings[i].day);

/** Five readings before one piece of work (sessions on 03-12 and 03-14) and five after, all by coach-a. */
const BEFORE = ['2026-03-02', '2026-03-04', '2026-03-06', '2026-03-08', '2026-03-10'];
const AFTER = ['2026-03-16', '2026-03-18', '2026-03-20', '2026-03-22', '2026-03-24'];
const onePiece = () => [...weeklyPair(), ...[...BEFORE, ...AFTER].map((day) => report(day))];
const ONE = work('w1', ['2026-03-12', '2026-03-14'], '2026-03-01');

describe('whose reports count: the lesson path\'s rule, for each piece of work', () => {
  test('a checked coach\'s readings give a usable piece, five before and five after', () => {
    const [piece] = read(record(onePiece(), [ONE])).pieces;
    expect(piece.episode).toMatchObject({ usable: true, reasons: [] });
    expect(days(piece, 'before')).toEqual(BEFORE);
    expect(days(piece, 'after')).toEqual(AFTER);
    expect(piece.uncounted).toEqual([]);
  });

  test('with no bar in force nothing counts, and each session says why', () => {
    const [piece] = read(record(onePiece(), [ONE], { calibration: null })).pieces;
    expect(piece.episode.usable).toBe(false);
    expect(piece.readings).toEqual([]);
    expect(piece.uncounted).toHaveLength(10);
    expect(new Set(piece.uncounted.flatMap((session) => session.reasons))).toEqual(new Set(['NO_CHECK_IN_FORCE']));
  });

  test('a coach in no checked pair adds to no share: the session is listed, and the piece is short', () => {
    const reports = onePiece().map((each) => (gymDayIso(each.observedAt) === '2026-03-10' ? { ...each, observerAccountId: 'coach-c' } : each));
    const [piece] = read(record(reports, [ONE])).pieces;
    expect(piece.episode.reasons).toContain('TOO_FEW_BEFORE');
    expect(piece.uncounted).toEqual([{ sessionId: 's-2026-03-10', days: ['2026-03-10'], reasons: ['COACHES_NOT_CHECKED'] }]);
  });

  test('a report that does not count still blocks: on another day it puts its session on two days', () => {
    const reports = [...onePiece(), report('2026-03-05', { sessionId: 's-2026-03-04', observerAccountId: 'coach-c' })];
    const [piece] = read(record(reports, [ONE])).pieces;
    expect(piece.episode.reasons).toContain('SESSION_ON_TWO_DAYS');
    expect(piece.uncounted).toContainEqual({ sessionId: 's-2026-03-04', days: ['2026-03-04', '2026-03-05'], reasons: ['ON_TWO_DAYS'] });
  });

  test('a held attempt adds to no share', () => {
    // Coach-c, in no checked pair, reads coach-a's chance the other way: the attempt is held.
    const reports = onePiece();
    const chance = reports.find((each) => gymDayIso(each.observedAt) === '2026-03-08')!;
    const other = report('2026-03-08', { opportunityKey: chance.opportunityKey, observerAccountId: 'coach-c', polarity: chance.polarity === 'occurrence' ? 'counterexample' : 'occurrence' });
    const [piece] = read(record([...reports, other], [ONE])).pieces;
    expect(days(piece, 'before')).not.toContain('2026-03-08');
    expect(piece.uncounted).toEqual([{ sessionId: 's-2026-03-08', days: ['2026-03-08'], reasons: ['ATTEMPT_HELD', 'COACHES_NOT_CHECKED'] }]);
  });

  test('a report older than the check\'s 84 days is listed with its day and that reason, not as too old', () => {
    const shown = (piece: KeptPiece) => pieceOfWork(piece, { optionName: null, costs: {} as WorkCosts, setting: null, holds: [], restrictions: [] });
    // The last session before the work is 03-10, so the check reaches back to 2025-12-16.
    const [behind] = read(record([...onePiece(), report('2025-11-20')], [ONE])).pieces;
    expect(behind.uncounted).toEqual([{ sessionId: 's-2025-11-20', days: ['2025-11-20'], reasons: ['BEFORE_CHECK_WINDOW'] }]);
    expect(behind.episode.usable).toBe(true);
    // Five counted sessions lie between it and the work, so it is past where a reading would reach, and is not listed.
    expect(shown(behind).sessions_without_reading).toEqual([]);
    // Among the five nearest, it is listed with its day and that reason.
    const [near] = read(record([...weeklyPair(), ...['2025-11-20', ...BEFORE.slice(2), ...AFTER].map((day) => report(day))], [ONE])).pieces;
    expect(shown(near).sessions_without_reading).toEqual([{ days: ['2025-11-20'], phase: 'before', reasons: ['BEFORE_CHECK_WINDOW'] }]);
  });

  test('with no session before the work the coaches cannot be checked for it', () => {
    const reports = [...weeklyPair(), ...AFTER.map((day) => report(day))];
    const [piece] = read(record(reports, [ONE])).pieces;
    expect(new Set(piece.uncounted.flatMap((session) => session.reasons))).toEqual(new Set(['NO_SESSION_BEFORE_WORK']));
  });
});

describe('one run for each piece, and rule 3 across the runs (8281437526)', () => {
  // P: five readings in January by coach-a, a session on 01-15, five after. Q: recorded 01-18, a session on 04-12. Q's five
  // before are P's last four after and one on 04-10 by coach-e, who is checked for Q but not for P. Q's start is so late that
  // its check reaches back only to 01-16, so P's January readings do not count for Q.
  const P_BEFORE = ['2026-01-05', '2026-01-07', '2026-01-09', '2026-01-11', '2026-01-13'];
  const P_AFTER = ['2026-01-17', '2026-01-19', '2026-01-21', '2026-01-23', '2026-01-25'];
  const Q_AFTER = ['2026-04-14', '2026-04-16', '2026-04-18', '2026-04-20', '2026-04-22'];
  const P = work('p', ['2026-01-15'], '2026-01-04');
  const Q = work('q', ['2026-04-12'], '2026-01-18');
  const reports = () => [
    ...weeklyPair(),
    // Coach-e with coach-f: checked together in February and May, and alone once in December, inside P's check.
    report('2025-12-10', { athleteId: 'athlete-3', sessionId: 'e-alone', observerAccountId: 'coach-e' }),
    ...['2026-02-02', '2026-02-09', '2026-02-16'].flatMap((day) => paired(day, 'coach-e', 'coach-f', 10)),
    ...['2026-05-04', '2026-05-11'].flatMap((day) => paired(day, 'coach-e', 'coach-f', 2)),
    ...[...P_BEFORE, ...P_AFTER].map((day) => report(day)),
    report('2026-04-10', { observerAccountId: 'coach-e' }),
    report(Q_AFTER[0], { observerAccountId: 'coach-e' }),
    ...Q_AFTER.slice(1).map((day) => report(day)),
  ];

  test('no run sees the shared readings twice, and the kept episodes are compared: both are unusable', () => {
    const result = read(record(reports(), [P, Q]));
    const [p, q] = result.pieces;
    expect(days(p, 'after')).toEqual(P_AFTER);
    expect(days(q, 'before')).toEqual([...P_AFTER.slice(1), '2026-04-10']);
    expect(p.episode).toMatchObject({ usable: false, reasons: ['READING_SHARED'] });
    expect(q.episode).toMatchObject({ usable: false, reasons: ['READING_SHARED'] });
  });

  test('each run alone: P is usable in its own, Q in its own', () => {
    const result = read(record(reports(), [P]));
    expect(result.pieces[0].episode.usable).toBe(true);
    const alone = read(record(reports(), [Q]));
    expect(alone.pieces[0].episode.usable).toBe(true);
  });

});

describe('rule 4 across the runs', () => {
  test('rule 4\'s count is read from the kept episodes, not summed over the runs', () => {
    // Two pieces apart in time, each complete in both runs: a sum over the runs would count the confounded one twice.
    const later = ['2026-04-02', '2026-04-04', '2026-04-06', '2026-04-08', '2026-04-10', '2026-04-16', '2026-04-18', '2026-04-20', '2026-04-22', '2026-04-24'];
    const two = work('w2', ['2026-04-12', '2026-04-14'], '2026-04-01');
    const result = read(record([...onePiece(), ...later.map((day) => report(day))], [{ ...ONE, confounded: true }, two]));
    expect(result.pieces.map((piece) => piece.episode.reasons)).toEqual([['CONFOUNDED'], []]);
    expect(result.removedByRule4).toBe(1);
  });
});

describe('rule 3 is judged across the kept episodes only (8281437526)', () => {
  test('a piece is not shared with work that is not usable in its own run, though its own run alone would say so', () => {
    const P_BEFORE = ['2026-01-05', '2026-01-07', '2026-01-09', '2026-01-11', '2026-01-13'];
    const P_AFTER = ['2026-01-17', '2026-01-19', '2026-01-21', '2026-01-23', '2026-01-25'];
    const Q_AFTER = ['2026-04-14', '2026-04-16', '2026-04-18', '2026-04-20', '2026-04-22'];
    const p = work('p', ['2026-01-15'], '2026-01-04');
    const q = work('q', ['2026-04-12'], '2026-01-18');
    // Coach-g is checked in December, so it counts for p; in May too few chances are paired, so it does not for q. In p's run,
    // q's episode takes p's last four readings after it and coach-g's on 04-10, and is usable; in q's own run it is short.
    const reports = [
      ...weeklyPair(),
      ...['2025-12-01', '2025-12-08', '2025-12-15'].flatMap((day) => paired(day, 'coach-g', 'coach-h', 10)),
      ...['2026-05-04', '2026-05-11'].flatMap((day) => paired(day, 'coach-g', 'coach-h', 2)),
      ...[...P_BEFORE, ...P_AFTER].map((day) => report(day)),
      report('2026-04-10', { observerAccountId: 'coach-g' }), report(Q_AFTER[0], { observerAccountId: 'coach-g' }),
      ...Q_AFTER.slice(1).map((day) => report(day)),
    ];
    const [withP, withQ] = read(record(reports, [p, q])).pieces;
    expect(withQ.episode).toMatchObject({ usable: false, reasons: expect.not.arrayContaining(['READING_SHARED']) });
    expect(withP.episode).toMatchObject({ usable: true, reasons: [], startingLevel: null, change: null });
    expect(read(record(reports, [p])).pieces[0].episode.usable).toBe(true);
  });
});

describe('what a piece shows', () => {
  const costs = { sessions: { known: true, value: 2 } } as unknown as WorkCosts;
  const facts = (overrides = {}) => ({ optionName: 'Slip line', costs, setting: null, holds: [], restrictions: [], ...overrides });

  test('no change, average or rate; dates, values and chances only', () => {
    const [piece] = read(record(onePiece(), [ONE])).pieces;
    const shown = pieceOfWork(piece, facts());
    expect(JSON.stringify(shown)).not.toMatch(/change|startingLevel|average|rate/i);
    expect(shown.before[0]).toEqual({ day: BEFORE[0], value: expect.any(Number), chances: 1, shown: expect.any(Number), left_out_by_rule_2: false });
    expect(shown).toMatchObject({ execution_id: 'w1', usable: true, session_days: ['2026-03-12', '2026-03-14'], option: { name: 'Slip line', version: 1, demand_level: 'B' } });
  });

  test('holds by kind and days and restrictions by days, only those that overlap the days read around', () => {
    const [piece] = read(record(onePiece(), [ONE])).pieces;
    const shown = pieceOfWork(piece, facts({
      holds: [
        { kind: 'contact_only', fromDay: '2026-03-20', toDay: null },
        { kind: 'all_training', fromDay: '2026-01-01', toDay: '2026-03-01' },
      ],
      restrictions: [{ fromDay: '2026-03-24', toDay: '2026-04-30' }, { fromDay: '2026-03-25', toDay: null }],
    }));
    expect(shown.holds).toEqual([{ kind: 'contact_only', from_day: '2026-03-20', to_day: null }]);
    expect(shown.restrictions).toEqual([{ from_day: '2026-03-24', to_day: '2026-04-30' }]);
  });

  test.each([
    ['with no bar in force', () => record([...onePiece(), report('2026-02-20')], [ONE], { calibration: null }), 'NO_CHECK_IN_FORCE'],
    ['with no checked pair', () => record([...BEFORE, ...AFTER, '2026-02-20'].map((day) => report(day)), [ONE]), 'COACHES_NOT_CHECKED'],
  ] as const)('%s, each session a full reading would reach is listed with its reason, and so are the holds and restrictions of those days', (_name, make, reason) => {
    const [piece] = read(make()).pieces;
    expect(piece.counted).toEqual([]);
    const shown = pieceOfWork(piece, facts({
      holds: [{ kind: 'all_training', fromDay: '2026-03-03', toDay: '2026-03-05' }, { kind: 'all_training', fromDay: '2026-02-19', toDay: '2026-02-21' }],
      restrictions: [{ fromDay: '2026-03-20', toDay: null }],
    }));
    expect(shown).toMatchObject({ before: [], after: [], holds: [{ from_day: '2026-03-03' }], restrictions: [{ from_day: '2026-03-20', to_day: null }] });
    expect(shown.holds).toHaveLength(1);
    // The five nearest on each side: 02-20, a sixth before, is past where a full reading would reach.
    expect(shown.sessions_without_reading).toEqual([
      ...BEFORE.map((day) => ({ days: [day], phase: 'before', reasons: [reason] })),
      ...AFTER.map((day) => ({ days: [day], phase: 'after', reasons: [reason] })),
    ]);
  });

  test('the last five readings before the first session are listed even where rule 2 leaves some out, each flagged (4.2)', () => {
    const [piece] = read(record(onePiece(), [work('w1', ['2026-03-12', '2026-03-14'], '2026-03-07')])).pieces;
    expect(piece.episode.reasons).toContain('TOO_FEW_BEFORE');
    expect(pieceOfWork(piece, facts()).before.map((each) => [each.day, each.left_out_by_rule_2])).toEqual(BEFORE.map((day) => [day, day < '2026-03-07']));
    expect(piece.counted).toHaveLength(10);
    // With no day for rule 2 to apply it left nothing out, and kept nothing: the flag is null, not "left out".
    const [none] = read(record(onePiece(), [work('w1', ['2026-03-12', '2026-03-14'], '2026-03-01', { recordedDay: null })])).pieces;
    expect(none.episode.reasons).toEqual(expect.arrayContaining(['OPTION_NOT_RECORDED', 'NO_START_DAY']));
    expect(pieceOfWork(none, facts()).before.map((each) => [each.day, each.left_out_by_rule_2])).toEqual(BEFORE.map((day) => [day, null]));
  });

  test('a session with reports but no reading is listed in its phase', () => {
    const unchecked = new Set(['2026-03-04', '2026-03-18']);
    const reports = onePiece().map((each) => (unchecked.has(gymDayIso(each.observedAt) ?? '') ? { ...each, observerAccountId: 'coach-c' } : each));
    const [piece] = read(record([...reports, report('2026-03-13', { observerAccountId: 'coach-c' })], [ONE])).pieces;
    expect(pieceOfWork(piece, facts()).sessions_without_reading).toEqual([
      { days: ['2026-03-04'], phase: 'before', reasons: ['COACHES_NOT_CHECKED'] },
      { days: ['2026-03-13'], phase: 'during', reasons: ['COACHES_NOT_CHECKED'] },
      { days: ['2026-03-18'], phase: 'after', reasons: ['COACHES_NOT_CHECKED'] },
    ]);
  });

  test('an acceptance counts only for its own option, accepted no later than the first session (rule 2 of 4.1)', () => {
    const option = ONE.option!;
    const at = (day: string, version = 1) => read(record(onePiece(), [{ ...ONE, acceptance: { option: { ...option, version }, day } }])).pieces[0];
    expect(pieceOfWork(at('2026-03-01'), facts()).chosen_through_options).toBe(true);
    expect(pieceOfWork(at('2026-03-13'), facts()).chosen_through_options).toBe(false);
    expect(pieceOfWork(at('2026-03-01', 2), facts()).chosen_through_options).toBe(false);
  });
});

describe('the answer is true about the sessions it leaves out (8284867659)', () => {
  const facts = { optionName: null, costs: {} as WorkCosts, setting: null, holds: [], restrictions: [] };

  test('1. a session on two days gives no setting sighting, and its absence does not make the work practice only', () => {
    // Every reading is in the trained setting, and the window after the work (03-16 to 03-20) shows the wanted side there.
    const trained = 'context:drill_assignment';
    const base = onePiece().map((each) => (each.athleteId === ATHLETE ? { ...each, taskContextKey: trained, polarity: 'counterexample' as const } : each));
    const piece = (reports: BehaviourObservation[]) => read(record(reports, [{ ...ONE, trainedSettingKey: trained }])).pieces[0];
    const standing = (kept: KeptPiece, from: 'settingReports' | 'counted') => settingStanding({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, direction: 'decrease', trainedSettingKey: trained,
      lastSessionDay: kept.episode.lastSessionDay, reports: kept[from], asOf: AS_OF,
    });
    expect(standing(piece(base), 'settingReports').standing).toBe('practice_only');
    // A checked coach sees it in Open floor on 03-17; a coach in no checked pair files the same session on 03-21.
    const split = [
      report('2026-03-17', { sessionId: 's-split', taskContextKey: 'context:open_floor', polarity: 'counterexample' }),
      report('2026-03-21', { sessionId: 's-split', taskContextKey: trained, observerAccountId: 'coach-c' }),
    ];
    const kept = piece([...base, ...split]);
    expect(kept.counted.map((each) => each.observationId)).toContain(split[0].observationId);
    // The counted reports alone would see the session on one day, and a sighting in it.
    expect(standing(kept, 'counted')).toMatchObject({ standing: 'shown_elsewhere', sightings: [{ day: '2026-03-17', setting: 'context:open_floor' }] });
    expect(standing(kept, 'settingReports')).toMatchObject({ standing: 'not_known', reasons: ['SESSION_ON_TWO_DAYS'] });
  });

  test('2. a session with only failed captures is listed with its day and its own code, and adds nothing', () => {
    const failed = report('2026-03-09', { sessionId: 's-failed', source: { type: 'coach_tag', quality: 'failed', referenceId: 'ref-failed' } });
    const [piece] = read(record([...onePiece(), failed], [ONE])).pieces;
    expect(piece.episode).toMatchObject({ usable: true, reasons: [] });
    expect(days(piece, 'before')).toEqual(BEFORE);
    expect(piece.counted.map((each) => each.observationId)).not.toContain(failed.observationId);
    expect(piece.uncounted).toEqual([{ sessionId: 's-failed', days: ['2026-03-09'], reasons: ['CAPTURE_FAILED'] }]);
    expect(pieceOfWork(piece, facts).sessions_without_reading).toEqual([{ days: ['2026-03-09'], phase: 'before', reasons: ['CAPTURE_FAILED'] }]);
    // A failed capture in a session that has a reading is not a session of its own.
    const [same] = read(record([...onePiece(), report('2026-03-08', { sessionId: 's-2026-03-08', source: { type: 'coach_tag', quality: 'failed', referenceId: 'r' } })], [ONE])).pieces;
    expect(same.uncounted).toEqual([]);
  });

  test('3. a session on two days that refuses the piece is listed with both days, wherever it falls', () => {
    // Four readings after the work, then a coach in no checked pair on 03-23: the fifth session after the work. "After" is
    // short, so a session on two days any later refuses the piece, though it is past the days read around.
    const reports = [...onePiece().filter((each) => gymDayIso(each.observedAt) !== '2026-03-24'), report('2026-03-23', { observerAccountId: 'coach-c' })];
    const far = [report('2026-04-20', { sessionId: 's-far' }), report('2026-04-21', { sessionId: 's-far' })];
    const [piece] = read(record([...reports, ...far], [ONE])).pieces;
    expect(piece.episode.reasons).toEqual(expect.arrayContaining(['TOO_FEW_AFTER', 'SESSION_ON_TWO_DAYS']));
    expect(pieceOfWork(piece, facts).sessions_without_reading).toEqual([
      { days: ['2026-04-20', '2026-04-21'], phase: 'after', reasons: ['ON_TWO_DAYS'] },
      { days: ['2026-03-23'], phase: 'after', reasons: ['COACHES_NOT_CHECKED'] },
    ]);
    // With five readings after, the same session is past the last of them, refuses nothing, and is past the days read around.
    const [full] = read(record([...onePiece(), ...far], [ONE])).pieces;
    expect(full.episode).toMatchObject({ usable: true, reasons: [] });
    expect(pieceOfWork(full, facts).sessions_without_reading).toEqual([]);
  });

  test('4. whether a check is in force is said whatever the sessions say', () => {
    expect(read(record(onePiece(), [ONE])).checkInForce).toBe(true);
    // No bar in force and every session on two days: no session says NO_CHECK_IN_FORCE, and the field still does.
    const everySplit = onePiece().flatMap((each) => (each.athleteId === ATHLETE
      ? [each, report(addDays(gymDayIso(each.observedAt)!, 1), { sessionId: each.sessionId })] : [each]));
    const result = read(record(everySplit, [ONE], { calibration: null }));
    expect(new Set(result.pieces[0].uncounted.flatMap((session) => session.reasons))).toEqual(new Set(['ON_TWO_DAYS']));
    expect(result.checkInForce).toBe(false);
    // And on a target whose readings cannot be read at all.
    const unreadable = (calibration: WorkRecord['calibration']) => workEpisodes(record([...onePiece(), report('2026-03-09', { sessionId: 'day:2026-02-30' })], [ONE], { calibration }));
    expect(unreadable(null)).toMatchObject({ state: 'unreadable', checkInForce: false });
    expect(unreadable(APPROVED_OBSERVER_CALIBRATION_V1)).toMatchObject({ state: 'unreadable', checkInForce: true });
  });

  test('2. a session of failed captures only is listed inside the days read around and never narrows them', () => {
    // Coach-c's sessions on 03-02 and 03-04 leave "before" short; a full reading would reach back to 03-02, and a hold on 03-03.
    const reports = onePiece().map((each) => (['2026-03-02', '2026-03-04'].includes(gymDayIso(each.observedAt) ?? '') ? { ...each, observerAccountId: 'coach-c' } : each));
    const failed = (day: string) => report(day, { sessionId: `s-failed-${day}`, source: { type: 'coach_tag', quality: 'failed', referenceId: `ref-${day}` } });
    const [piece] = read(record([...reports, failed('2026-03-07'), failed('2026-03-09')], [ONE])).pieces;
    const shown = pieceOfWork(piece, { ...facts, holds: [{ kind: 'all_training', fromDay: '2026-03-03', toDay: '2026-03-03' }] });
    expect(shown.sessions_without_reading).toEqual([
      { days: ['2026-03-02'], phase: 'before', reasons: ['COACHES_NOT_CHECKED'] },
      { days: ['2026-03-04'], phase: 'before', reasons: ['COACHES_NOT_CHECKED'] },
      { days: ['2026-03-07'], phase: 'before', reasons: ['CAPTURE_FAILED'] },
      { days: ['2026-03-09'], phase: 'before', reasons: ['CAPTURE_FAILED'] },
    ]);
    expect(shown.holds).toEqual([{ kind: 'all_training', from_day: '2026-03-03', to_day: '2026-03-03' }]);
  });
});

describe('practice only is said only where no report, counted or not, shows the wanted side elsewhere (8285340808)', () => {
  const trained = 'context:drill_assignment';
  // Every reading in the trained setting, and the window after the work (03-16 to 03-20) shows the wanted side there.
  const base = () => onePiece().map((each) => (each.athleteId === ATHLETE ? { ...each, taskContextKey: trained, polarity: 'counterexample' as const } : each));
  const setting = (reports: BehaviourObservation[]) => {
    const input = record(reports, [{ ...ONE, trainedSettingKey: trained }]);
    const [piece] = read(input).pieces;
    const standing = (from: readonly BehaviourObservation[]) => settingStanding({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, direction: 'decrease', trainedSettingKey: trained,
      lastSessionDay: piece.episode.lastSessionDay, reports: from, asOf: AS_OF,
    });
    return { piece, counted: standing(piece.settingReports), setting: workSetting(standing(piece.settingReports), () => standing(input.reports)) };
  };
  const elsewhere = (overrides: Partial<BehaviourObservation>) => report('2026-03-17', {
    sessionId: 's-elsewhere', opportunityKey: 'elsewhere-1', taskContextKey: 'context:open_floor', polarity: 'counterexample', ...overrides,
  });

  test('with no such report the work is practice only', () => {
    expect(setting(base()).setting).toMatchObject({ standing: 'practice_only' });
  });

  test('a checked coach and a new coach both see it in Open floor on one chance: the attempt is held, and the standing is not known', () => {
    const both = [elsewhere({}), elsewhere({ observerAccountId: 'coach-c' })];
    const { piece, counted, setting: shown } = setting([...base(), ...both]);
    expect(piece.counted.map((each) => each.observationId)).not.toContain(both[0].observationId);
    expect(piece.uncounted).toContainEqual({ sessionId: 's-elsewhere', days: ['2026-03-17'], reasons: ['ATTEMPT_HELD', 'COACHES_NOT_CHECKED'] });
    expect(counted.standing).toBe('practice_only');
    expect(shown).toEqual({ standing: 'not_known', reasons: ['NOT_COUNTED_DIFFER'] });
  });

  test('only a coach in no checked pair sees it there: the standing is not known', () => {
    const { counted, setting: shown } = setting([...base(), elsewhere({ observerAccountId: 'coach-c' })]);
    expect(counted.standing).toBe('practice_only');
    expect(shown).toEqual({ standing: 'not_known', reasons: ['NOT_COUNTED_DIFFER'] });
  });

  test('a sighting still comes from the reports that count only, and every other answer stands as read', () => {
    const sighted = setting([...base(), elsewhere({})]).setting;
    expect(sighted).toMatchObject({ standing: 'shown_elsewhere', sightings: [{ day: '2026-03-17', setting: 'context:open_floor' }] });
    const never = () => { throw new Error('asked again'); };
    const notKnown = { standing: 'not_known' as const, reasons: ['NOT_SHOWN' as const], leftOut: [] };
    expect(workSetting(notKnown, never)).toBe(notKnown);
  });
});

describe('the planted faults the outside reviews found missed (8285340808)', () => {
  const facts = { optionName: null, costs: {} as WorkCosts, setting: null, holds: [], restrictions: [] };
  const failed = (day: string, sessionId: string) => report(day, { sessionId, source: { type: 'coach_tag', quality: 'failed', referenceId: `ref-${sessionId}-${day}` } });

  test('a report its coach replaced is not a failed capture', () => {
    // Coach-a's 03-09 report is replaced by a revision filed in the 03-10 session: 03-09's session has no report left.
    const replaced = report('2026-03-09', { sessionId: 's-replaced' });
    const revision = report('2026-03-10', { sessionId: 's-2026-03-10', supersedesObservationId: replaced.observationId });
    const [piece] = read(record([...onePiece(), replaced, revision], [ONE])).pieces;
    expect(piece.uncounted).toEqual([]);
  });

  test('a session of failed captures only on two days is listed with both days', () => {
    const [piece] = read(record([...onePiece(), failed('2026-03-07', 's-failed-two'), failed('2026-03-09', 's-failed-two')], [ONE])).pieces;
    expect(pieceOfWork(piece, facts).sessions_without_reading).toEqual([{ days: ['2026-03-07', '2026-03-09'], phase: 'before', reasons: ['CAPTURE_FAILED'] }]);
  });

  test('with "before" short, a session on two days long before it refuses the piece and is listed', () => {
    // Four readings before the work and a coach in no checked pair on 03-01: the fifth session before the work.
    const reports = [...onePiece().filter((each) => gymDayIso(each.observedAt) !== '2026-03-02'), report('2026-03-01', { observerAccountId: 'coach-c' })];
    const far = [report('2026-02-01', { sessionId: 's-far' }), report('2026-02-02', { sessionId: 's-far' })];
    const [piece] = read(record([...reports, ...far], [ONE])).pieces;
    expect(piece.episode.reasons).toEqual(expect.arrayContaining(['TOO_FEW_BEFORE', 'SESSION_ON_TWO_DAYS']));
    expect(pieceOfWork(piece, facts).sessions_without_reading).toEqual([
      { days: ['2026-02-01', '2026-02-02'], phase: 'before', reasons: ['ON_TWO_DAYS'] },
      { days: ['2026-03-01'], phase: 'before', reasons: ['COACHES_NOT_CHECKED'] },
    ]);
  });

  test('with five readings before, the same session is before the span, refuses nothing, and is not listed', () => {
    const [piece] = read(record([...onePiece(), report('2026-02-01', { sessionId: 's-far' }), report('2026-02-02', { sessionId: 's-far' })], [ONE])).pieces;
    expect(piece.episode).toMatchObject({ usable: true, reasons: [] });
    expect(pieceOfWork(piece, facts).sessions_without_reading).toEqual([]);
  });
});
