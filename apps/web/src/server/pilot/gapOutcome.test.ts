// SHADOW build item 17 (D8): the gap outcome adapter. Every reading here is made up.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { assessGapOutcome, GAP_OUTCOME_TARGETS, type GapOutcomeInput, type GapOutcomeReading } from './gapOutcome';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

const day = (offset: number, from = '2026-03-02'): string => {
  const at = new Date(`${from}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + offset);
  return at.toISOString().slice(0, 10);
};
const at = (d: string, value: number, time = '18:00:00'): GapOutcomeReading => ({ observedAt: `${d}T${time}Z`, value });

// Rule 7: fired 2026-03-20, delivered 2026-03-23; the firing side is 03-14..03-20.
const SUGGESTED = '2026-03-20';
const DELIVERED = '2026-03-23';
const BASE = ['2026-03-05', '2026-03-07', '2026-03-09', '2026-03-11', '2026-03-13'].map((d, i) => at(d, i + 1));
const AFTER = ['2026-03-24', '2026-03-26', '2026-03-28', '2026-03-30', '2026-04-01'].map((d, i) => at(d, i + 11));

const input = (over: Partial<GapOutcomeInput> = {}): GapOutcomeInput => ({
  gapId: 'gap-1',
  detectedFrom: 'deterministic_rule:load_up_wellness_down',
  detectionData: { energy_recent_avg: 2 },
  suggestedDay: SUGGESTED,
  deliveredDay: DELIVERED,
  readings: [...BASE, ...AFTER],
  ...over,
});

describe('assessGapOutcome', () => {
  it('abstains with 5 and 5 points: there is no v2 bar (D2)', () => {
    expect(assessGapOutcome(input())).toEqual({
      gapId: 'gap-1',
      outcome: 'abstains',
      reasons: ['NO_RATIFIED_V2_BAR'],
      measure: 'energy',
      better: 'increase',
      baseline: [1, 2, 3, 4, 5],
      after: [11, 12, 13, 14, 15],
    });
  });

  it('abstains however large the difference, in either direction', () => {
    const worse = input({ readings: [...BASE.map((r) => ({ ...r, value: 5 })), ...AFTER.map((r) => ({ ...r, value: 1 }))] });
    expect(assessGapOutcome(worse).outcome).toBe('abstains');
  });

  it('is unassessed at 4 baseline points, and at 4 after points (D26)', () => {
    const before = assessGapOutcome(input({ readings: [...BASE.slice(1), ...AFTER] }));
    expect(before).toMatchObject({ outcome: 'unassessed', reasons: ['TOO_FEW_BASELINE_POINTS'], baseline: [2, 3, 4, 5] });
    const after = assessGapOutcome(input({ readings: [...BASE, ...AFTER.slice(1)] }));
    expect(after).toMatchObject({ outcome: 'unassessed', reasons: ['TOO_FEW_AFTER_POINTS'] });
    expect(assessGapOutcome(input({ readings: [] })).reasons).toEqual(['TOO_FEW_BASELINE_POINTS', 'TOO_FEW_AFTER_POINTS']);
  });

  it('takes the last 5 before delivery and the first 5 after: no follow-up is read', () => {
    const result = assessGapOutcome(input({
      readings: [at('2026-07-01', 99), ...AFTER.slice().reverse(), at('2026-03-01', 98), ...BASE.slice().reverse()],
    }));
    expect(result.baseline).toEqual([1, 2, 3, 4, 5]);
    expect(result.after).toEqual([11, 12, 13, 14, 15]);
  });

  it('leaves the firing side out of the baseline, at both edges', () => {
    // 03-14 is the first firing day, 03-20 the last; 03-13 and 03-21 are kept.
    const fired = [at('2026-03-14', 91), at('2026-03-20', 92)];
    expect(assessGapOutcome(input({ readings: [...BASE, ...fired, ...AFTER] })).baseline).toEqual([1, 2, 3, 4, 5]);
    const between = assessGapOutcome(input({ readings: [...BASE, ...fired, at('2026-03-21', 6), ...AFTER] }));
    expect(between.baseline).toEqual([2, 3, 4, 5, 6]);
  });

  it('is unassessed when leaving the firing side out leaves fewer than 5', () => {
    const readings = [...BASE.slice(1), at('2026-03-15', 9), at('2026-03-17', 9), at('2026-03-19', 9), ...AFTER];
    expect(assessGapOutcome(input({ readings }))).toMatchObject({
      outcome: 'unassessed', reasons: ['TOO_FEW_BASELINE_POINTS'], baseline: [2, 3, 4, 5],
    });
  });

  it('leaves a delivery-day reading out of both phases (D25)', () => {
    const straddling = at(DELIVERED, 50);
    expect(assessGapOutcome(input({ readings: [...BASE, straddling, ...AFTER] }))).toMatchObject({
      outcome: 'abstains',
      reasons: ['NO_RATIFIED_V2_BAR', 'STRADDLING_POINT_EXCLUDED'],
      baseline: [1, 2, 3, 4, 5],
      after: [11, 12, 13, 14, 15],
    });
    expect(assessGapOutcome(input({ readings: [...BASE, straddling, ...AFTER.slice(1)] }))).toMatchObject({
      outcome: 'unassessed', reasons: ['TOO_FEW_AFTER_POINTS', 'STRADDLING_POINT_EXCLUDED'],
    });
  });

  it('places a reading by its gym day, not its UTC date', () => {
    // 02:00Z on 03-14 is still 03-13 at the gym: baseline, not firing side.
    const late = at('2026-03-14', 7, '02:00:00');
    expect(assessGapOutcome(input({ readings: [...BASE, late, ...AFTER] })).baseline).toEqual([2, 3, 4, 5, 7]);
    // A bare date is that gym day itself.
    const bare = { observedAt: '2026-03-14', value: 8 };
    expect(assessGapOutcome(input({ readings: [...BASE, bare, ...AFTER] })).baseline).toEqual([1, 2, 3, 4, 5]);
  });

  it('uses the newer half of the 28 days as Rule 1 firing side', () => {
    const rule1 = input({ detectedFrom: 'deterministic_rule:readiness_falling', detectionData: { readiness_late_avg: 3 } });
    // Firing side 03-07..03-20: only 03-05 of BASE is left, plus what is older.
    expect(assessGapOutcome(rule1)).toMatchObject({ outcome: 'unassessed', baseline: [1], measure: 'readiness_score' });
    const older = [-4, -3, -2, -1].map((n) => at(day(n, '2026-03-05'), 20 + n));
    expect(assessGapOutcome({ ...rule1, readings: [...older, at('2026-03-07', 77), ...rule1.readings] }))
      .toMatchObject({ outcome: 'abstains', baseline: [16, 17, 18, 19, 1] });
    const lastOlderDay = assessGapOutcome({ ...rule1, readings: [...older.slice(1), at('2026-03-06', 6), ...rule1.readings] });
    expect(lastOlderDay).toMatchObject({ outcome: 'abstains', baseline: [17, 18, 19, 1, 6] });
  });

  it('fixes each rule target and direction; the rest are never assessed', () => {
    const expected = {
      readiness_falling: 'readiness_score increase 14 readiness_late_avg',
      training_days_dropping: 'NO_REPEATED_MEASURE',
      assignments_stalled: 'EVENT_TRIGGERED',
      transfer_check_failed: 'EVENT_TRIGGERED',
      competition_loss_unresolved: 'EVENT_TRIGGERED',
      load_jumped: 'NO_FIXED_DIRECTION',
      load_up_wellness_down: 'energy increase 7 energy_recent_avg',
    } as const;
    expect(Object.fromEntries(Object.entries(GAP_OUTCOME_TARGETS).map(([rule, t]) => [
      rule,
      typeof t === 'string' ? t : `${t.measure} ${t.better} ${t.firingSideDays} ${t.evidenceKey}`,
    ]))).toEqual(expected);
    for (const [rule, reason] of Object.entries(expected).filter(([, value]) => !value.includes(' '))) {
      expect(assessGapOutcome(input({ detectedFrom: `deterministic_rule:${rule}` }))).toEqual({
        gapId: 'gap-1', outcome: 'unassessed', reasons: [reason], measure: null, better: null, baseline: [], after: [],
      });
    }
  });

  it.each([
    ['a coach-recorded gap', { detectedFrom: 'coach_observation' }, 'NOT_A_RULE_GAP'],
    ['no detected_from', { detectedFrom: null }, 'NOT_A_RULE_GAP'],
    ['Rule 7 fired without energy', { detectionData: { soreness_recent_avg: 4 } }, 'TARGET_MEASURE_NOT_IN_TRIGGER'],
    ['no evidence kept', { detectionData: null }, 'TARGET_MEASURE_NOT_IN_TRIGGER'],
    ['not delivered', { deliveredDay: null }, 'NOT_DELIVERED'],
    ['delivered before the rule fired', { deliveredDay: '2026-03-19' }, 'DELIVERY_BEFORE_SUGGESTION'],
    ['an unreadable delivery day', { deliveredDay: '2026-02-30' }, 'UNREADABLE_DATA'],
    ['an unreadable suggestion day', { suggestedDay: '' }, 'UNREADABLE_DATA'],
    ['an unreadable time', { readings: [...BASE, ...AFTER, { observedAt: 'soon', value: 1 }] }, 'UNREADABLE_DATA'],
    ['an unreadable value', { readings: [...BASE, ...AFTER, at('2026-03-01', Number.NaN)] }, 'UNREADABLE_DATA'],
  ] as const)('is unassessed for %s', (_name, over, reason) => {
    expect(assessGapOutcome(input(over))).toMatchObject({ outcome: 'unassessed', reasons: [reason] });
  });

  it('accepts delivery on the day the rule fired', () => {
    expect(assessGapOutcome(input({ deliveredDay: SUGGESTED })).outcome).toBe('abstains');
  });
});

// Parity with the simulation's baseline rule (research/sim, item 8b,
// exclude_trigger): at 3 readings a week the adapter's firing-side days hold
// exactly the twin's firing-side points. CI fails if the file goes stale;
// research/sim/tests/test_gap_outcome_baselines.py checks the twin against it.
describe('golden vectors for the exclude_trigger baseline', () => {
  const GOLDEN = join(process.cwd(), '..', '..', 'research', 'sim', 'golden', 'gap_outcome_baselines.json');
  // Monday, Wednesday, Friday: delivery on the next day falls between readings.
  const readingDay = (index: number): string => day(Math.floor(index / 3) * 7 + (index % 3) * 2);
  const rules = [
    ['R7_energy_decline', 'load_up_wellness_down', { energy_recent_avg: 2 }],
    ['R1_readiness_falling', 'readiness_falling', { readiness_late_avg: 2 }],
  ] as const;

  const cases = rules.flatMap(([trigger, rule, evidence]) => [6, 9, 10, 11, 14, 30].flatMap(
    (firedAt) => [0, 3, 6].map((lag) => {
      const values = Array.from({ length: firedAt + lag + 6 }, (_, i) => i);
      const result = assessGapOutcome({
        gapId: 'gap-golden',
        detectedFrom: `deterministic_rule:${rule}`,
        detectionData: evidence,
        suggestedDay: readingDay(firedAt),
        deliveredDay: day(1, readingDay(firedAt + lag)),
        readings: values.map((value) => at(readingDay(value), value)),
      });
      const full = result.baseline.length === 5;
      return { trigger, fired_at: firedAt, lag, values, baseline: full ? result.baseline : null, after: result.after };
    }),
  ));

  it('matches the committed file', () => {
    const text = `${JSON.stringify({ cases })}\n`;
    if (process.env.PPBF_WRITE_GOLDEN === '1') writeFileSync(GOLDEN, text);
    expect(JSON.parse(readFileSync(GOLDEN, 'utf8'))).toEqual(JSON.parse(text));
    expect(cases.some((c) => c.baseline === null)).toBe(true);
    expect(cases.some((c) => c.baseline !== null)).toBe(true);
  });
});
