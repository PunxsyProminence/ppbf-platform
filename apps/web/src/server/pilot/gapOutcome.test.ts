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
const at = (d: string, value: number | null, time = '18:00:00'): GapOutcomeReading => ({ observedAt: `${d}T${time}Z`, value });

// Rule 7: evaluated 2026-03-20, delivered 2026-03-23; the firing side is 03-14..03-20.
const EVALUATED = '2026-03-20';
const DELIVERED = '2026-03-23';
const BASE = ['2026-03-05', '2026-03-07', '2026-03-09', '2026-03-11', '2026-03-13'].map((d, i) => at(d, i + 1));
const AFTER = ['2026-03-24', '2026-03-26', '2026-03-28', '2026-03-30', '2026-04-01'].map((d, i) => at(d, 5 - i));
const BASE_VALUES = [1, 2, 3, 4, 5];
const AFTER_VALUES = [5, 4, 3, 2, 1];

const input = (over: Partial<GapOutcomeInput> = {}): GapOutcomeInput => ({
  gapId: 'gap-1',
  detectedFrom: 'deterministic_rule:load_up_wellness_down',
  detectionData: { energy_recent_avg: 2 },
  evaluationDay: EVALUATED,
  deliveredDay: DELIVERED,
  readings: [...BASE, ...AFTER],
  ...over,
});

const COMPLETE = {
  gapId: 'gap-1',
  outcome: 'unassessed',
  reasons: ['NO_RATIFIED_V2_BAR'],
  rulingC: 'abstains',
  measure: 'energy',
  better: 'increase',
  baseline: BASE_VALUES,
  after: AFTER_VALUES,
};

describe('assessGapOutcome', () => {
  it('is unassessed with ruling C abstaining at 5 and 5 points: there is no v2 bar (D2, D26)', () => {
    expect(assessGapOutcome(input())).toEqual(COMPLETE);
  });

  it('says the same however large the difference, in either direction', () => {
    const worse = input({ readings: [...BASE.map((r) => ({ ...r, value: 5 })), ...AFTER.map((r) => ({ ...r, value: 1 }))] });
    expect(assessGapOutcome(worse)).toMatchObject({ outcome: 'unassessed', rulingC: 'abstains' });
  });

  it('has nothing to judge at 4 baseline points, or 4 after points', () => {
    const before = assessGapOutcome(input({ readings: [...BASE.slice(1), ...AFTER] }));
    expect(before).toMatchObject({ rulingC: null, reasons: ['TOO_FEW_BASELINE_POINTS'], baseline: [2, 3, 4, 5] });
    const after = assessGapOutcome(input({ readings: [...BASE, ...AFTER.slice(1)] }));
    expect(after).toMatchObject({ rulingC: null, reasons: ['TOO_FEW_AFTER_POINTS'] });
    expect(assessGapOutcome(input({ readings: [] })).reasons).toEqual(['TOO_FEW_BASELINE_POINTS', 'TOO_FEW_AFTER_POINTS']);
  });

  it('takes the last 5 before delivery and the first 5 after: no follow-up changes it', () => {
    const readings = [at('2026-07-01', 5), ...AFTER.slice().reverse(), at('2026-03-01', 5), ...BASE.slice().reverse()];
    expect(assessGapOutcome(input({ readings }))).toEqual(COMPLETE);
  });

  it.each([
    ['above the scale', 6],
    ['below the scale', 0],
    ['a fraction', 2.5],
    ['not a number', Number.NaN],
  ])('refuses a value %s inside a phase, and ignores it outside', (_name, bad) => {
    for (const inside of [at('2026-03-13', bad, '19:00:00'), at('2026-03-24', bad, '13:00:00'), at('2026-03-24', bad, '19:00:00')]) {
      expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER, inside] })))
        .toMatchObject({ rulingC: null, reasons: ['UNREADABLE_DATA'], baseline: [], after: [] });
    }
    // A sixth after-point, a sixth-newest baseline point and a firing-side reading.
    for (const outside of [at('2026-04-03', bad), at('2026-03-01', bad), at('2026-03-18', bad)]) {
      expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER, outside] }))).toEqual(COMPLETE);
    }
  });

  it.each([
    ['an unanswered value', at('2026-03-25', null)],
    ['an impossible date', { observedAt: '2026-02-30', value: 3 }],
    ['an impossible instant date', { observedAt: '2026-03-32T10:00:00Z', value: 3 }],
    ['a date that would roll over', { observedAt: '2026-02-30T10:00:00Z', value: 3 }],
    ['an impossible time', { observedAt: '2026-03-25T25:00:00Z', value: 3 }],
    ['an instant with no zone', { observedAt: '2026-03-25T10:00:00', value: 3 }],
    ['words', { observedAt: 'March 25 2026', value: 3 }],
  ] as const)('does not count %s as a point', (_name, reading) => {
    expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER, reading] }))).toEqual(COMPLETE);
    expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER.slice(1), reading] })).reasons)
      .toEqual(['TOO_FEW_AFTER_POINTS']);
  });

  it('leaves the firing side out of the baseline, at both edges', () => {
    // 03-14 is the first firing day, 03-20 the last; 03-13 and 03-21 are kept.
    const fired = [at('2026-03-14', 1), at('2026-03-20', 1)];
    expect(assessGapOutcome(input({ readings: [...BASE, ...fired, ...AFTER] })).baseline).toEqual(BASE_VALUES);
    const between = assessGapOutcome(input({ readings: [...BASE, ...fired, at('2026-03-21', 1), ...AFTER] }));
    expect(between.baseline).toEqual([2, 3, 4, 5, 1]);
  });

  it('is incomplete when leaving the firing side out leaves fewer than 5', () => {
    const readings = [...BASE.slice(1), at('2026-03-15', 1), at('2026-03-17', 1), at('2026-03-19', 1), ...AFTER];
    expect(assessGapOutcome(input({ readings }))).toMatchObject({
      reasons: ['TOO_FEW_BASELINE_POINTS'], baseline: [2, 3, 4, 5],
    });
  });

  it('leaves a delivery-day reading out of both phases (D25)', () => {
    const straddling = at(DELIVERED, 3);
    expect(assessGapOutcome(input({ readings: [...BASE, straddling, ...AFTER] }))).toEqual({
      ...COMPLETE, reasons: ['NO_RATIFIED_V2_BAR', 'STRADDLING_POINT_EXCLUDED'],
    });
    expect(assessGapOutcome(input({ readings: [...BASE, straddling, ...AFTER.slice(1)] }))).toMatchObject({
      rulingC: null, reasons: ['TOO_FEW_AFTER_POINTS', 'STRADDLING_POINT_EXCLUDED'],
    });
  });

  it('places a reading by its gym day, not its UTC date', () => {
    // 02:00Z on 03-14 is still 03-13 at the gym: baseline, not firing side.
    const late = at('2026-03-14', 1, '02:00:00');
    expect(assessGapOutcome(input({ readings: [...BASE, late, ...AFTER] })).baseline).toEqual([2, 3, 4, 5, 1]);
    // A bare date is that gym day itself.
    const bare = { observedAt: '2026-03-14', value: 1 };
    expect(assessGapOutcome(input({ readings: [...BASE, bare, ...AFTER] })).baseline).toEqual(BASE_VALUES);
  });

  it('orders bare dates and instants by gym day before instant', () => {
    // 03:00Z on 03-06 is the evening of 03-05, so the bare 03-06 is the later one.
    const readings = [
      { observedAt: '2026-03-06', value: 4 },
      at('2026-03-06', 5, '03:00:00'),
      at('2026-03-07', 1), at('2026-03-09', 2), at('2026-03-11', 3), at('2026-03-13', 1),
      ...AFTER,
    ];
    expect(assessGapOutcome(input({ readings })).baseline).toEqual([4, 1, 2, 3, 1]);
  });

  it('orders readings of one gym day by instant, not by the caller\'s order', () => {
    const sameDay = [at('2026-04-01', 2, '22:00:00'), at('2026-04-01', 5, '14:00:00')];
    expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER.slice(0, 4), ...sameDay] })).after).toEqual([5, 4, 3, 2, 5]);
  });

  it('declares Rule 1 but never assesses it: item 8b supports no baseline for it', () => {
    expect(assessGapOutcome(input({
      detectedFrom: 'deterministic_rule:readiness_falling', detectionData: { readiness_late_avg: 3 },
    }))).toEqual({
      gapId: 'gap-1', outcome: 'unassessed', reasons: ['NO_SUPPORTED_BASELINE_VARIANT'], rulingC: null,
      measure: 'readiness_score', better: 'increase', baseline: [], after: [],
    });
  });

  it('fixes each rule target and direction; only Rule 7 has a baseline', () => {
    expect(GAP_OUTCOME_TARGETS).toEqual({
      readiness_falling: { measure: 'readiness_score', better: 'increase', baseline: null },
      training_days_dropping: 'NO_REPEATED_MEASURE',
      assignments_stalled: 'EVENT_TRIGGERED',
      transfer_check_failed: 'EVENT_TRIGGERED',
      competition_loss_unresolved: 'EVENT_TRIGGERED',
      load_jumped: 'NO_FIXED_DIRECTION',
      load_up_wellness_down: {
        measure: 'energy', better: 'increase', baseline: { firingSideDays: 7, evidenceKey: 'energy_recent_avg' },
      },
    });
    for (const [rule, reason] of Object.entries(GAP_OUTCOME_TARGETS)) {
      if (typeof reason !== 'string') continue;
      expect(assessGapOutcome(input({ detectedFrom: `deterministic_rule:${rule}` }))).toEqual({
        gapId: 'gap-1', outcome: 'unassessed', reasons: [reason], rulingC: null,
        measure: null, better: null, baseline: [], after: [],
      });
    }
  });

  it.each(['toString', 'constructor', 'hasOwnProperty', '__proto__', 'no_such_rule'])(
    'reads deterministic_rule:%s as no rule, without throwing',
    (name) => {
      const forged = input({ detectedFrom: `deterministic_rule:${name}`, detectionData: { undefined: 1 } });
      expect(assessGapOutcome(forged)).toMatchObject({ reasons: ['NOT_A_RULE_GAP'], measure: null, better: null });
    },
  );

  it.each([
    ['a coach-recorded gap', { detectedFrom: 'coach_observation' }, 'NOT_A_RULE_GAP'],
    ['no detected_from', { detectedFrom: null }, 'NOT_A_RULE_GAP'],
    ['Rule 7 fired without energy', { detectionData: { soreness_recent_avg: 4 } }, 'TARGET_MEASURE_NOT_IN_TRIGGER'],
    ['no evidence kept', { detectionData: null }, 'TARGET_MEASURE_NOT_IN_TRIGGER'],
    ['no evaluation day', { evaluationDay: null }, 'EVALUATION_DAY_UNKNOWN'],
    ['a missing evaluation day', { evaluationDay: undefined }, 'EVALUATION_DAY_UNKNOWN'],
    ['an unreadable evaluation day', { evaluationDay: '2026-02-30' }, 'EVALUATION_DAY_UNKNOWN'],
    ['not delivered', { deliveredDay: null }, 'NOT_DELIVERED'],
    ['delivered before the rule was evaluated', { deliveredDay: '2026-03-19' }, 'DELIVERY_BEFORE_EVALUATION'],
    ['an unreadable delivery day', { deliveredDay: '2026-02-30' }, 'UNREADABLE_DATA'],
  ] as const)('is unassessed for %s', (_name, over, reason) => {
    expect(assessGapOutcome(input(over as Partial<GapOutcomeInput>)))
      .toMatchObject({ outcome: 'unassessed', rulingC: null, reasons: [reason] });
  });

  it('accepts delivery on the evaluation day', () => {
    expect(assessGapOutcome(input({ deliveredDay: EVALUATED })).rulingC).toBe('abstains');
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
  // Made-up 1-5 energy answers with no short period, so a shifted pick shows.
  const series = (length: number): number[] => {
    let seed = 17;
    return Array.from({ length }, () => {
      seed = (seed * 48271) % 2147483647;
      return 1 + (seed % 5);
    });
  };

  const cases = [6, 9, 10, 11, 14, 30].flatMap((firedAt) => [0, 3, 6].map((lag) => {
    const values = series(firedAt + lag + 6);
    const result = assessGapOutcome(input({
      evaluationDay: readingDay(firedAt),
      deliveredDay: day(1, readingDay(firedAt + lag)),
      readings: values.map((value, index) => at(readingDay(index), value)),
    }));
    const full = result.baseline.length === 5;
    return { trigger: 'R7_energy_decline', fired_at: firedAt, lag, values, baseline: full ? result.baseline : null, after: result.after };
  }));

  it('matches the committed file', () => {
    const text = `${JSON.stringify({ cases })}\n`;
    if (process.env.PPBF_WRITE_GOLDEN === '1') writeFileSync(GOLDEN, text);
    expect(JSON.parse(readFileSync(GOLDEN, 'utf8'))).toEqual(JSON.parse(text));
    expect(cases.some((c) => c.baseline === null)).toBe(true);
    expect(cases.some((c) => c.baseline !== null)).toBe(true);
  });
});
