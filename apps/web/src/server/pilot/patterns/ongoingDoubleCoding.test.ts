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
function both(prefix: string, count: number, at: string): BehaviourObservation[] {
  const rows: BehaviourObservation[] = [];
  for (let i = 0; i < count; i += 1) {
    const polarity = i % 3 === 0 ? 'counterexample' : 'occurrence';
    rows.push(reading(`${prefix}-${i}`, 'coach-a', at, `${prefix}-k${i}`, polarity), reading(`${prefix}-${i}`, 'coach-b', at, `${prefix}-k${i}`, polarity));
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

const pairOf = (rows: BehaviourObservation[], phases: CalibrationPhase[] | null, bar = BAR) => {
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

  test('a phase the pair coded nothing in, or one not started by asOf, does not fail it', () => {
    const rows = both('p1', 30, '2026-02-01T10:00:00.000Z');
    const future: CalibrationPhase = { from: '2026-09-01T00:00:00.000Z', to: null };
    expect(pairOf(rows, [PHASE_1, { from: '2026-04-01T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' }, future]).calibrated).toBe(true);
  });

  test('no phases passed, or unusable ones: abstains, the pair is not current', () => {
    const rows = both('p1', 30, '2026-02-01T10:00:00.000Z');
    for (const phases of [null, [], [{ from: 'nope', to: null }], [{ from: PHASE_2.from, to: PHASE_1.from }]] as (CalibrationPhase[] | null)[]) {
      const pair = pairOf(rows, phases);
      expect(pair.calibrated).toBe(false);
      expect(pair.ongoing).toMatchObject({ current: false, reason: 'abstained', shares: [] });
    }
  });

  // Three coach-a-only sessions in phase 2; the pair also double-codes enough there.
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
