// SHADOW build item 17 (D8): the gap outcome adapter. Every reading here is made up.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  assessGapOutcome,
  GAP_OUTCOME_REASONS,
  GAP_OUTCOME_TARGETS,
  GAP_OUTCOMES,
  type GapOutcomeInput,
  type GapOutcomeReading,
} from './gapOutcome';
import { APPROVED_GAP_OUTCOME_VERDICT_V2, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS } from './gapOutcomeVerdictApprovedV2';
import * as verdictModule from './gapOutcomeVerdictPolicy';
import type { RatifiedGapOutcomeVerdictBar } from './gapOutcomeVerdictPolicy';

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
  thresholds: null,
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
    for (const inside of [at('2026-03-12', bad), at('2026-03-25', bad), at('2026-03-29', bad)]) {
      expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER, inside] })))
        .toMatchObject({ rulingC: null, reasons: ['UNREADABLE_DATA'], baseline: [], after: [] });
    }
    // A sixth after-point, a sixth-newest baseline point and a firing-side reading.
    for (const outside of [at('2026-04-03', bad), at('2026-03-01', bad), at('2026-03-18', bad)]) {
      expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER, outside] }))).toEqual(COMPLETE);
    }
  });

  it('does not count an unanswered reading as a point, even on a day that has one', () => {
    const skipped = [at('2026-03-13', null), at('2026-03-25', null), { observedAt: 'no day', value: null }];
    expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER, ...skipped] }))).toEqual(COMPLETE);
    expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER.slice(1), at('2026-03-25', null)] })).reasons)
      .toEqual(['TOO_FEW_AFTER_POINTS']);
  });

  it.each([
    ['an impossible date', '2026-02-30'],
    ['an impossible instant date', '2026-03-32T10:00:00Z'],
    ['a date that would roll over', '2026-02-30T10:00:00Z'],
    ['an impossible time', '2026-03-25T25:00:00Z'],
    ['an instant with no zone', '2026-03-13T18:00:00'],
    ['Postgres text', '2026-03-05 18:00:00+00'],
    ['words', 'March 25 2026'],
  ])('refuses the gap for an answered reading dated with %s', (_name, observedAt) => {
    expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER, { observedAt, value: 3 }] })))
      .toMatchObject({ rulingC: null, reasons: ['UNREADABLE_DATA'], baseline: [], after: [] });
  });

  it('says a whole series in Postgres text is unreadable, not too short', () => {
    const readings = [...BASE, ...AFTER].map((r) => ({ ...r, observedAt: r.observedAt.replace('T', ' ').replace('Z', '+00') }));
    expect(assessGapOutcome(input({ readings })).reasons).toEqual(['UNREADABLE_DATA']);
  });

  it.each([
    ['inside the baseline', at('2026-03-09', 3)],
    ['on the oldest baseline day', at('2026-03-05', 1)],
    ['inside the after phase', at('2026-03-28', 3, '13:00:00')],
    ['on the newest after day', at('2026-04-01', 1)],
    ['as a bare date beside an instant', { observedAt: '2026-03-24', value: 5 }],
    ['late in the evening, by its gym day', at('2026-03-14', 3, '02:00:00')],
  ])('never picks between two readings of one day %s', (_name, second) => {
    expect(assessGapOutcome(input({ readings: [...BASE, ...AFTER, second] })))
      .toMatchObject({ rulingC: null, reasons: ['DUPLICATE_DAY'], baseline: [], after: [] });
  });

  it.each([
    ['older than the five before', '2026-03-01'],
    ['later than the five after', '2026-04-03'],
    ['on the firing side', '2026-03-16'],
  ])('ignores two readings of one day %s', (_name, d) => {
    const readings = [...BASE, ...AFTER, at(d, 3), at(d, 4, '19:00:00')];
    // Older and later pairs need the phases to be full already, which they are.
    expect(assessGapOutcome(input({ readings }))).toEqual(COMPLETE);
  });

  it('refuses a day with two readings when the five would cut between them', () => {
    const readings = [at('2026-03-03', 2), at('2026-03-03', 3, '19:00:00'), ...BASE.slice(1), ...AFTER];
    expect(assessGapOutcome(input({ readings })).reasons).toEqual(['DUPLICATE_DAY']);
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
    expect(assessGapOutcome(input({ readings: [...BASE.slice(0, 4), late, ...AFTER] })).baseline).toEqual([1, 2, 3, 4, 1]);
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

  it('declares Rule 1 but never assesses it: item 8b supports no baseline for it', () => {
    expect(assessGapOutcome(input({
      detectedFrom: 'deterministic_rule:readiness_falling', detectionData: { readiness_late_avg: 3 },
    }))).toEqual({
      gapId: 'gap-1', outcome: 'unassessed', reasons: ['NO_SUPPORTED_BASELINE_VARIANT'], rulingC: null, thresholds: null,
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
        measure: 'energy', better: 'increase', baseline: { variant: 'exclude_trigger', firingSideDays: 7, evidenceKey: 'energy_recent_avg' },
      },
    });
    for (const [rule, reason] of Object.entries(GAP_OUTCOME_TARGETS)) {
      if (typeof reason !== 'string') continue;
      expect(assessGapOutcome(input({ detectedFrom: `deterministic_rule:${rule}` }))).toEqual({
        gapId: 'gap-1', outcome: 'unassessed', reasons: [reason], rulingC: null, thresholds: null,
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

// OD-2026-12-23-001: with a ratified v2 bar, ruling C runs for an in-scope gap only.
describe('assessGapOutcome with a ratified v2 gap-outcome bar', () => {
  const RATIFIED: RatifiedGapOutcomeVerdictBar = {
    policyVersion: APPROVED_GAP_OUTCOME_VERDICT_V2.version,
    ratifiedByAccountId: 'account-fixture',
    ratifiedByRole: 'organization_admin',
    ratifiedAt: '2026-12-24T00:00:00.000Z',
    bar: APPROVED_GAP_OUTCOME_VERDICT_V2,
    citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
  };
  // Values in reading order; the days are BASE's and AFTER's.
  const series = (before: number[], after: number[]): GapOutcomeInput => input({
    readings: [...BASE.map((r, i) => ({ ...r, value: before[i] })), ...AFTER.map((r, i) => ({ ...r, value: after[i] }))],
  });

  it('is improvement_supported when both tests find an effect at NAP 0.96', () => {
    const result = assessGapOutcome(series([3, 1, 1, 1, 1], [2, 4, 4, 4, 4]), RATIFIED);
    expect(result).toMatchObject({ outcome: 'improvement_supported', reasons: [], baseline: [3, 1, 1, 1, 1], after: [2, 4, 4, 4, 4] });
    expect(result.rulingC).toMatchObject({ verdict: 'effect_supported' });
  });

  it('claims nothing when the tests disagree (NAP 0.94 under the 0.96 floor)', () => {
    const result = assessGapOutcome(series([3, 1, 1, 1, 1], [2, 3, 4, 4, 4]), RATIFIED);
    expect(result).toMatchObject({ outcome: 'no_improvement_shown', reasons: ['SCD_TESTS_DISAGREE'] });
    expect(result.rulingC).toMatchObject({ verdict: 'no_effect_detected', reasons: ['SCD_NONOVERLAP_BELOW_POLICY', 'SCD_TESTS_DISAGREE'] });
  });

  it('stays unassessed when |tau| is above 0.9: ruling C abstains', () => {
    const result = assessGapOutcome(series([5, 4, 3, 2, 1], [5, 5, 5, 5, 5]), RATIFIED);
    expect(result).toMatchObject({ outcome: 'unassessed', reasons: ['RULING_C_ABSTAINED', 'SCD_BASELINE_UNSTABLE'] });
    expect(result.rulingC).toMatchObject({ verdict: 'baseline_unstable' });
  });

  it('stays unassessed with fewer than 5 eligible points, and never runs ruling C', () => {
    const short = assessGapOutcome(input({ readings: [...BASE.slice(1), ...AFTER] }), RATIFIED);
    expect(short).toMatchObject({ outcome: 'unassessed', rulingC: null, reasons: ['TOO_FEW_BASELINE_POINTS'] });
    const fired = assessGapOutcome(input({ readings: [...BASE.slice(1), at('2026-03-15', 1), ...AFTER] }), RATIFIED);
    expect(fired).toMatchObject({ outcome: 'unassessed', rulingC: null, reasons: ['TOO_FEW_BASELINE_POINTS'] });
  });

  it('keeps D25: a delivery-day reading is in neither phase and is reported', () => {
    const result = assessGapOutcome(input({
      readings: [...series([3, 1, 1, 1, 1], [2, 4, 4, 4, 4]).readings, at(DELIVERED, 1)],
    }), RATIFIED);
    expect(result).toMatchObject({ outcome: 'improvement_supported', reasons: ['STRADDLING_POINT_EXCLUDED'] });
  });

  it.each([
    ['ratified by a platform owner', { ratifiedByRole: 'platform_owner' }],
    ['with no provenance', { citations: [] }],
    ['at the pre-registered 0.94', { bar: { ...APPROVED_GAP_OUTCOME_VERDICT_V2, mannWhitneyNap: { ...APPROVED_GAP_OUTCOME_VERDICT_V2.mannWhitneyNap, minimumNonoverlap: 0.94 } } }],
    ['under another version', { policyVersion: 'gap-outcome-verdict-v3' }],
  ])('a bar %s is refused, and nothing is judged', (_name, over) => {
    const result = assessGapOutcome(series([3, 1, 1, 1, 1], [2, 4, 4, 4, 4]), { ...RATIFIED, ...over });
    expect(result).toMatchObject({ outcome: 'unassessed', rulingC: 'abstains', reasons: ['V2_BAR_REFUSED'] });
  });

  it('no other rule can get the policy: each keeps its own reason', () => {
    for (const rule of Object.keys(GAP_OUTCOME_TARGETS).filter((r) => r !== 'load_up_wellness_down')) {
      const result = assessGapOutcome(input({ detectedFrom: `deterministic_rule:${rule}` }), RATIFIED);
      expect(result).toMatchObject({ outcome: 'unassessed', rulingC: null });
      expect(result.reasons).not.toContain('V2_BAR_REFUSED');
    }
    expect(assessGapOutcome(input({ detectionData: { soreness_recent_avg: 4 } }), RATIFIED).reasons).toEqual(['TARGET_MEASURE_NOT_IN_TRIGGER']);
  });

  it('is no_improvement_shown, with no split, when both tests find nothing; the CDC baseline screen abstains', () => {
    const flat = assessGapOutcome(series([3, 3, 3, 3, 3], [3, 3, 3, 3, 3]), RATIFIED);
    expect(flat).toMatchObject({ outcome: 'no_improvement_shown', reasons: [] });
    expect(flat.rulingC).toMatchObject({ verdict: 'no_effect_detected' });
    const rising = assessGapOutcome(series([1, 1, 3, 3, 3], [5, 5, 5, 5, 5]), RATIFIED);
    expect(rising).toMatchObject({ outcome: 'unassessed', reasons: ['RULING_C_ABSTAINED', 'CDC_BASELINE_ALREADY_IMPROVING'] });
  });

  it('no outcome or reason word says failed, regressed or worked', () => {
    expect(GAP_OUTCOMES).toEqual(['unassessed', 'improvement_supported', 'no_improvement_shown']);
    for (const word of [...GAP_OUTCOMES, ...GAP_OUTCOME_REASONS]) expect(word).not.toMatch(/fail|regress|worked|work/i);
    const seen = [
      series([3, 1, 1, 1, 1], [2, 4, 4, 4, 4]), series([3, 1, 1, 1, 1], [2, 3, 4, 4, 4]), series([5, 4, 3, 2, 1], [5, 5, 5, 5, 5]),
      series([3, 3, 3, 3, 3], [1, 1, 1, 1, 1]), input(),
    ].map((gap) => assessGapOutcome(gap, RATIFIED));
    for (const result of seen) {
      expect(GAP_OUTCOMES).toContain(result.outcome);
      for (const reason of result.reasons) expect(GAP_OUTCOME_REASONS).toContain(reason);
    }
    // Every after reading far below every baseline reading is still only "nothing shown".
    expect(seen[3].outcome).toBe('no_improvement_shown');
  });

  it('carries the frozen thresholds object the judge returned, beside the verdict, for every verdict (U5, #2984)', () => {
    const spy = jest.spyOn(verdictModule, 'judgeGapOutcome');
    try {
      for (const [before, after] of [
        [[3, 1, 1, 1, 1], [2, 4, 4, 4, 4]], [[3, 1, 1, 1, 1], [2, 3, 4, 4, 4]], [[5, 4, 3, 2, 1], [5, 5, 5, 5, 5]],
      ]) {
        spy.mockClear();
        const result = assessGapOutcome(series(before, after), RATIFIED);
        expect(spy).toHaveBeenCalledTimes(1);
        const judged = spy.mock.results[0].value as ReturnType<typeof verdictModule.judgeGapOutcome>;
        if (judged.state !== 'judged') throw new Error(JSON.stringify(judged));
        expect(result.thresholds).toBe(judged.thresholds);
        expect(result.thresholds).toEqual({
          policyVersion: APPROVED_GAP_OUTCOME_VERDICT_V2.version,
          ...APPROVED_GAP_OUTCOME_VERDICT_V2.mannWhitneyNap,
          dualCriterion: { baselinePoints: 5, afterPoints: 5, ...APPROVED_GAP_OUTCOME_VERDICT_V2.dualCriterion },
        });
        expect(Object.isFrozen(result.thresholds)).toBe(true);
        expect(Object.isFrozen(result.thresholds?.dualCriterion)).toBe(true);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('has no thresholds when ruling C did not run', () => {
    expect(assessGapOutcome(series([3, 1, 1, 1, 1], [2, 4, 4, 4, 4]), { ...RATIFIED, ratifiedByRole: 'platform_owner' }).thresholds).toBeNull();
    expect(assessGapOutcome(series([3, 1, 1, 1, 1], [2, 4, 4, 4, 4])).thresholds).toBeNull();
    expect(assessGapOutcome(input({ readings: [...BASE.slice(1), ...AFTER] }), RATIFIED).thresholds).toBeNull();
  });

  it('without a bar it is exactly as before', () => {
    expect(assessGapOutcome(input(), null)).toEqual(COMPLETE);
    expect(assessGapOutcome(series([3, 1, 1, 1, 1], [2, 4, 4, 4, 4]))).toMatchObject({ outcome: 'unassessed', rulingC: 'abstains', reasons: ['NO_RATIFIED_V2_BAR'] });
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
