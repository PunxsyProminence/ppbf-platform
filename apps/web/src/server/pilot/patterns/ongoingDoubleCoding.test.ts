/**
 * Build item 31: the approved ongoing double-coding share (R3,
 * learningPolicyApprovedV1.ts ongoingDoubleCodedShare / Scope) is enforced. A
 * calibrated pair stays current only while the share of its sessions coded by
 * both meets the bar in every phase; its readings otherwise stay visible and
 * stop counting, like an uncalibrated pair's. Phases are passed in; none
 * passed abstains.
 */

import { APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from '../learningPolicyApprovedV1';
import { applyOngoingDoubleCoding, assessPairCalibration, lessonCalibrationPhases, pairKey, type CalibrationPhase } from './inference/reliability';
import { evaluatePatternTiers, patternWindowPhase } from './tiers';
import type { BehaviourObservation } from './types';

const ORG = 'org-1';
const ATHLETE = 'athlete-1';
const BEHAVIOUR = 'drops_lead_hand_after_jab';
const AS_OF = '2026-07-01T00:00:00.000Z';
const BAR = APPROVED_OBSERVER_CALIBRATION_V1;

let serial = 0;
function reading(sessionId: string, observer: string, observedAt: string, key: string, polarity: 'occurrence' | 'counterexample' = 'occurrence'): BehaviourObservation {
  serial += 1;
  return {
    observationId: `obs-${serial}`, organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR,
    sessionId, opportunityKey: key, taskContextKey: 'task-mitts', taskConstraint: 'controlled', fatigueContext: 'unknown',
    observedAt, source: { type: 'coach_tag', quality: 'moderate', referenceId: `ref-${serial}` },
    observerAccountId: observer, interpretation: 'human_observed', polarity,
    attribution: { target: 'athlete', certainty: 'probable' },
  };
}

/** `count` sessions both coaches coded alike (a mix of present and absent), on day `at`. */
function both(prefix: string, count: number, at: string, coaches: [string, string] = ['coach-a', 'coach-b']): BehaviourObservation[] {
  const rows: BehaviourObservation[] = [];
  for (let i = 0; i < count; i += 1) {
    const polarity = i % 3 === 0 ? 'counterexample' : 'occurrence';
    rows.push(reading(`${prefix}-${i}`, coaches[0], at, `${prefix}-k${i}`, polarity), reading(`${prefix}-${i}`, coaches[1], at, `${prefix}-k${i}`, polarity));
  }
  return rows;
}
/** `count` sessions only coach-a coded. */
function alone(prefix: string, count: number, at: string): BehaviourObservation[] {
  return Array.from({ length: count }, (_, i) => reading(`${prefix}-${i}`, 'coach-a', at, `${prefix}-k${i}`));
}

const KEY = pairKey('coach-a', 'coach-b');
const PHASE_1: CalibrationPhase = { from: '2026-01-01T00:00:00.000Z', to: '2026-04-01T00:00:00.000Z' };
const PHASE_2: CalibrationPhase = { from: '2026-04-01T00:00:00.000Z', to: null };

const pairOf = (rows: BehaviourObservation[], phases: readonly CalibrationPhase[] | null, bar = BAR) => {
  const calibrated = assessPairCalibration(rows, bar);
  return applyOngoingDoubleCoding(calibrated, rows, phases, bar, AS_OF).get(KEY)!;
};

describe('the ongoing double-coding share', () => {
  test('share met in every phase: calibration counts', () => {
    const rows = [...both('p1', 30, '2026-02-01T10:00:00.000Z'), ...alone('p1a', 20, '2026-02-02T10:00:00.000Z'),
      ...both('p2', 10, '2026-05-01T10:00:00.000Z'), ...alone('p2a', 30, '2026-05-02T10:00:00.000Z')];
    const pair = pairOf(rows, [PHASE_1, PHASE_2]);
    expect(pair.calibrated).toBe(true);
    expect(pair.ongoing).toMatchObject({ current: true, reason: 'met' });
    expect(pair.ongoing!.shares).toEqual([30 / 50, 10 / 40]);
  });

  test('share missed in one phase: it does not count, though the whole record is calibrated', () => {
    const rows = [...both('p1', 30, '2026-02-01T10:00:00.000Z'), ...alone('p1a', 20, '2026-02-02T10:00:00.000Z'),
      ...both('p2', 5, '2026-05-01T10:00:00.000Z'), ...alone('p2a', 40, '2026-05-02T10:00:00.000Z')];
    expect(assessPairCalibration(rows, BAR).get(KEY)!.calibrated).toBe(true);
    const pair = pairOf(rows, [PHASE_1, PHASE_2]);
    expect(pair.calibrated).toBe(false);
    expect(pair.ongoing).toMatchObject({ current: false, reason: 'share_missed' });
  });

  test("scope 'overall' pools the phases; 'every_phase' does not", () => {
    const rows = [...both('p1', 30, '2026-02-01T10:00:00.000Z'), ...both('p2', 2, '2026-05-01T10:00:00.000Z'), ...alone('p2a', 40, '2026-05-02T10:00:00.000Z')];
    expect(pairOf(rows, [PHASE_1, PHASE_2]).calibrated).toBe(false);
    expect(pairOf(rows, [PHASE_1, PHASE_2], { ...BAR, ongoingDoubleCodedScope: 'overall' }).calibrated).toBe(true);
  });

  test('a started phase the pair coded nothing in abstains; one not started by asOf is not judged', () => {
    const rows = both('p1', 30, '2026-02-01T10:00:00.000Z');
    const future: CalibrationPhase = { from: '2026-09-01T00:00:00.000Z', to: null };
    expect(pairOf(rows, [PHASE_1, future]).calibrated).toBe(true);
    const empty = pairOf(rows, [PHASE_1, { from: '2026-04-01T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' }, future]);
    expect(empty.calibrated).toBe(false);
    expect(empty.ongoing).toMatchObject({ current: false, reason: 'abstained' });
  });

  test('two coaches on different athletes in one session earn no double-coding credit; on the same athlete they do', () => {
    const at = '2026-02-01T10:00:00.000Z';
    const history = both('h', 30, at);
    const other = (observer: string, session: string): BehaviourObservation => ({
      ...reading(session, observer, at, `${session}-k`), athleteId: 'athlete-2',
    });
    const split: BehaviourObservation[] = [];
    for (let i = 0; i < 20; i += 1) split.push(reading(`s-${i}`, 'coach-a', at, `s-k${i}`), other('coach-b', `s-${i}`));
    // 30 shared sessions + 20 sessions where each coach saw a different athlete: 30 of 50.
    expect(pairOf([...history, ...split], [PHASE_1]).ongoing!.shares).toEqual([30 / 50]);
    const same: BehaviourObservation[] = [];
    for (let i = 0; i < 20; i += 1) same.push(reading(`t-${i}`, 'coach-a', at, `t-k${i}`), reading(`t-${i}`, 'coach-b', at, `t-k${i}`));
    expect(pairOf([...history, ...same], [PHASE_1]).ongoing!.shares).toEqual([1]);
    // Different athletes only, every session: no credit at all.
    const noCredit = [...history.slice(0, 0), ...split];
    expect(applyOngoingDoubleCoding(new Map([[KEY, assessPairCalibration(history, BAR).get(KEY)!]]), noCredit, [PHASE_1], BAR, AS_OF).get(KEY)!.ongoing!.shares).toEqual([0]);
  });

  test('a session straddling the intervention start counts in neither phase (D25)', () => {
    const phases = lessonCalibrationPhases('2026-01-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z');
    const rows = [...both('b', 30, '2026-02-01T10:00:00.000Z'), ...both('t', 30, '2026-05-01T10:00:00.000Z'),
      reading('straddle', 'coach-a', '2026-03-31T23:00:00.000Z', 'x'), reading('straddle', 'coach-b', '2026-04-01T01:00:00.000Z', 'y')];
    expect(pairOf(rows, phases).ongoing!.shares).toEqual([1, 1]);
  });

  test("a third coach's reading on the other side of the intervention start puts the whole session in neither phase (D25, as lessons.ts)", () => {
    const phases = lessonCalibrationPhases('2026-01-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z');
    const base = [...both('b', 30, '2026-02-01T10:00:00.000Z'), ...both('t', 30, '2026-05-01T10:00:00.000Z')];
    // Ten baseline sessions the pair double-coded before the start; coach-c recorded the same session after it.
    const straddled = Array.from({ length: 10 }, (_, i) => [
      reading(`x-${i}`, 'coach-a', '2026-03-30T10:00:00.000Z', `x-k${i}`), reading(`x-${i}`, 'coach-b', '2026-03-30T10:00:00.000Z', `x-k${i}`),
      reading(`x-${i}`, 'coach-c', '2026-04-02T10:00:00.000Z', `x-k${i}`),
    ]).flat();
    // 100 baseline sessions only coach-a coded, so the ten straddling sessions change the baseline share visibly.
    const alone10 = Array.from({ length: 100 }, (_, i) => reading(`y-${i}`, 'coach-a', '2026-03-30T10:00:00.000Z', `y-k${i}`));
    const withoutC = [...base, ...straddled.filter((r) => r.observerAccountId !== 'coach-c'), ...alone10];
    const withC = [...base, ...straddled, ...alone10];
    expect(pairOf(withoutC, phases).ongoing!.shares[0]).toBeCloseTo(40 / 140);
    // With coach-c's later reading the ten sessions are in neither phase: baseline is 30 of 130.
    expect(pairOf(withC, phases).ongoing!.shares[0]).toBeCloseTo(30 / 130);
  });

  test('placementReadings (the lesson path\'s pre-admission readings) place a session by a reading admission would have dropped', () => {
    const phases = lessonCalibrationPhases('2026-01-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z');
    const base = [...both('b', 30, '2026-02-01T10:00:00.000Z'), ...both('t', 30, '2026-05-01T10:00:00.000Z')];
    const pairRows = Array.from({ length: 10 }, (_, i) => [
      reading(`d-${i}`, 'coach-a', '2026-03-30T10:00:00.000Z', `d-k${i}`), reading(`d-${i}`, 'coach-b', '2026-03-30T10:00:00.000Z', `d-k${i}`),
    ]).flat();
    // A duplicate/superseded copy after the start that admission would drop.
    const dropped = pairRows.slice(0, 20).filter((r) => r.observerAccountId === 'coach-a').map((r) => ({ ...r, observationId: `${r.observationId}-dup`, observedAt: '2026-04-02T10:00:00.000Z' }));
    const alone = Array.from({ length: 100 }, (_, i) => reading(`z-${i}`, 'coach-a', '2026-03-30T10:00:00.000Z', `z-k${i}`));
    const admitted = [...base, ...pairRows, ...alone];
    const calibrated = new Map([[KEY, assessPairCalibration(admitted, BAR).get(KEY)!]]);
    const baseline = (placement?: BehaviourObservation[]) => applyOngoingDoubleCoding(calibrated, admitted, phases, BAR, AS_OF, placement).get(KEY)!.ongoing!.shares[0];
    expect(baseline()).toBeCloseTo(40 / 140);
    expect(baseline([...admitted, ...dropped])).toBeCloseTo(30 / 130);
  });

  test("the window agrees with P4's gym-local day filter: 9 p.m. Eastern on the first day is in, the evening before is out", () => {
    const [phase] = patternWindowPhase(APPROVED_PATTERN_FORMATION_V1, AS_OF)!;
    // asOf is 8 p.m. Eastern on 2026-06-30; 84 days back is 2026-04-07 (gym day).
    expect(phase).toMatchObject({ from: '2026-04-07', gymDays: true });
    const inside = both('in', 30, '2026-04-08T01:00:00.000Z'); // 2026-04-07 9 p.m. Eastern
    const outside = both('out', 30, '2026-04-07T01:00:00.000Z'); // 2026-04-06 9 p.m. Eastern
    const phases = patternWindowPhase(APPROVED_PATTERN_FORMATION_V1, AS_OF);
    expect(pairOf(inside, phases).ongoing).toMatchObject({ current: true });
    expect(pairOf(outside, phases).ongoing).toMatchObject({ current: false, reason: 'abstained' });
  });

  test('no sessions at all in the window: it abstains and the pair stops counting', () => {
    const calibrate = evaluatePatternTiers({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, observations: [],
      calibrationReadings: both('old', 30, '2026-01-10T10:00:00.000Z'), bar: APPROVED_PATTERN_FORMATION_V1, calibration: BAR, asOf: AS_OF,
    });
    expect(calibrate.pairCalibrations[0]).toMatchObject({ calibrated: false, ongoing: { reason: 'abstained' } });
  });

  test('consequence of stop_counting: a tier can RISE when a lapsed coach\'s counterexamples drop out', () => {
    const day = '2026-06-10T10:00:00.000Z';
    const a = ['2026-06-01', '2026-06-05', '2026-06-10'].flatMap((d, i) => [
      reading(`ev-${i}`, 'coach-a', `${d}T10:00:00.000Z`, `ev-k${i}`), reading(`ev-${i}`, 'coach-a', `${d}T10:00:00.000Z`, `ev-k${i}b`),
    ]).slice(0, 5);
    const bMisses = [0, 1, 2].map((i) => reading(`evb-${i}`, 'coach-b', `2026-06-0${i + 2}T10:00:00.000Z`, `evb-k${i}`, 'counterexample'));
    const observations = [...a, ...bMisses];
    const history = [...both('ab', 30, day), ...both('ac', 30, day, ['coach-a', 'coach-c'])];
    const run = (extra: BehaviourObservation[]) => evaluatePatternTiers({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, observations,
      calibrationReadings: [...observations, ...history, ...extra], bar: APPROVED_PATTERN_FORMATION_V1, calibration: BAR, asOf: AS_OF,
    });
    // While coach-b counts, 5 of 8 chances showed it: under the emerging share.
    expect(run([]).tier).toBeNull();
    // Coach-b codes many sessions alone and the a-b pair lapses: b's misses stop counting, a's five stand.
    const alone = Array.from({ length: 150 }, (_, i) => ({ ...reading(`bx-${i}`, 'coach-b', day, `bx-k${i}`), athleteId: 'athlete-2' }));
    const lapsed = run(alone);
    expect(lapsed.pairCalibrations.find((pair) => pair.observers.includes('coach-b'))!.ongoing).toMatchObject({ reason: 'share_missed' });
    expect(lapsed.tier).toBe('emerging');
  });

  test('no phases passed, or unusable ones: abstains, the pair is not current', () => {
    const rows = both('p1', 30, '2026-02-01T10:00:00.000Z');
    for (const phases of [null, [], [{ from: 'nope', to: null }], [{ from: PHASE_2.from, to: PHASE_1.from }]] as (CalibrationPhase[] | null)[]) {
      const pair = pairOf(rows, phases);
      expect(pair.calibrated).toBe(false);
      expect(pair.ongoing).toMatchObject({ current: false, reason: 'abstained', shares: [] });
    }
  });

  test('with no phases passed, the one phase is the bar\'s own window (no length invented); null abstains', () => {
    const inWindow = both('w', 10, '2026-06-10T10:00:00.000Z');
    const calibrate = (rows: BehaviourObservation[], phases?: CalibrationPhase[] | null) => evaluatePatternTiers({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR,
      observations: [], calibrationReadings: rows, bar: APPROVED_PATTERN_FORMATION_V1, calibration: BAR,
      ...(phases === undefined ? {} : { calibrationPhases: phases }), asOf: AS_OF,
    }).pairCalibrations[0];
    expect(patternWindowPhase(APPROVED_PATTERN_FORMATION_V1, AS_OF)).toHaveLength(1);
    expect(calibrate([...both('w', 30, '2026-06-10T10:00:00.000Z')]).ongoing).toMatchObject({ current: true, reason: 'met' });
    // Calibrated on old history, then nothing double-coded in the window: not current.
    const stale = [...both('old', 30, '2026-01-10T10:00:00.000Z'), ...alone('new', 9, '2026-06-10T10:00:00.000Z')];
    expect(calibrate(stale).ongoing).toMatchObject({ current: false, reason: 'share_missed' });
    expect(calibrate([...inWindow], null).ongoing).toMatchObject({ reason: 'abstained' });
  });

  test('the lesson path\'s phases are baseline and treatment, split at the intervention start (D25)', () => {
    const phases = lessonCalibrationPhases('2026-01-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z');
    expect(phases).toEqual([PHASE_1, PHASE_2]);
  });

  // Three sessions only coach-a coded; the pair double-codes enough in phase 2 to stay current.
  const evidence = (): BehaviourObservation[] => Array.from({ length: 3 }, (_, i) => reading(
    `ev-${i}`, 'coach-a', `2026-06-0${i + 1}T10:00:00.000Z`, `ev-k${i}`,
  ));
  const tiers = (rows: BehaviourObservation[], calibrationPhases: CalibrationPhase[] | null) => evaluatePatternTiers({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR,
    observations: rows.filter((row) => row.sessionId.startsWith('ev-')), calibrationReadings: rows,
    bar: APPROVED_PATTERN_FORMATION_V1, calibration: BAR, calibrationPhases, asOf: AS_OF,
  });

  test('the tier evidence drops with it: counted when the share is met, unverified when missed or unchecked', () => {
    const met = tiers([...evidence(), ...both('p1', 30, '2026-02-01T10:00:00.000Z'), ...both('p2', 2, '2026-05-01T10:00:00.000Z')], [PHASE_1, PHASE_2]);
    expect(met.counts.codedChances).toBe(3);
    const missed = tiers([...evidence(), ...both('p1', 30, '2026-02-01T10:00:00.000Z'), ...alone('p1a', 200, '2026-02-02T10:00:00.000Z')], [PHASE_1, PHASE_2]);
    expect(missed.counts.codedChances).toBe(0);
    expect(missed.tier).toBeNull();
    expect(missed.unverifiedObservationIds).toHaveLength(3);
    const abstained = tiers([...evidence(), ...both('p1', 30, '2026-02-01T10:00:00.000Z'), ...both('p2', 2, '2026-05-01T10:00:00.000Z')], null);
    expect(abstained.counts.codedChances).toBe(0);
    expect(abstained.pairCalibrations[0].ongoing).toMatchObject({ reason: 'abstained' });
  });
});
