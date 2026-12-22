/**
 * Ruling C (Jason, 2026-12-20): an effect is claimed only when the
 * conservative dual criterion AND the Mann-Whitney + NAP test both find one;
 * if they disagree, no effect is claimed. assessRulingC composes the two
 * existing tests; these cases pin each branch against hand-worked numbers, and
 * a seeded sweep pins the rule itself on 2,000 random series.
 *
 * Fixture numbers are test values, not ratified policy. The dual-criterion
 * rule mirrors the approved-but-unratified v1 bar's shape (W1, W2, W4, W6).
 */

import {
  assertDualCriterionRule,
  assessRulingC,
  assessSingleCaseDesign,
  conservativeDualCriterion,
  type DualCriterionRule,
  type ImprovementDirection,
  type SingleCaseDesignPolicy,
} from './singleCase';

const scd: SingleCaseDesignPolicy = {
  policyVersion: 'scd-test-not-ratified',
  ratifiedByAccountId: 'account-owner-1',
  ratifiedAt: '2026-01-01T00:00:00.000Z',
  minimumBaselineObservations: 5,
  minimumTreatmentObservations: 5,
  minimumNonoverlap: 0.7,
  maximumBaselineTrend: 0.5,
  significanceLevel: 0.05,
};

const cdc: DualCriterionRule = {
  baselinePoints: 5,
  afterPoints: 5,
  shiftSd: 0.25,
  alpha: 0.05,
  immediacyFirstPoints: 3,
  baselineTrendScreenMaxNap: 0.85,
};

// A steady baseline (no trend; Kendall tau 0) and a clean drop after it.
const baseline = [0.75, 1, 0.75, 1, 0.75];
const dropped = [0, 0.25, 0, 0.25, 0];

describe('ruling C: both tests must agree', () => {
  test('both find an effect: effect supported, with both results kept', () => {
    const result = assessRulingC({ baseline, treatment: dropped, direction: 'decrease' }, scd, cdc);
    expect(result.singleCase.verdict).toBe('effect_supported');
    expect(result.singleCase.exactP).toBeCloseTo(1 / 252, 12);
    expect(result.dualCriterion.verdict).toBe('effect');
    expect(result.dualCriterion.pValue).toBe(1 / 32);
    expect(result.verdict).toBe('effect_supported');
    expect(result.reasons).toEqual([]);
  });

  test('the dual criterion alone finds an effect: no effect is claimed, and the split is named', () => {
    // A stricter alpha for the exact test (p = 1/252 = 0.00397 > 0.001).
    const strict = { ...scd, significanceLevel: 0.001 };
    const result = assessRulingC({ baseline, treatment: dropped, direction: 'decrease' }, strict, cdc);
    expect(result.dualCriterion.verdict).toBe('effect');
    expect(result.singleCase.verdict).toBe('no_effect_detected');
    expect(result.verdict).toBe('no_effect_detected');
    expect(result.reasons).toEqual(['SCD_NOT_SIGNIFICANT', 'SCD_TESTS_DISAGREE']);
  });

  test('Mann-Whitney + NAP alone finds an effect: no effect is claimed, and the split is named', () => {
    // One after-point back above the shifted mean line: 4 of 5 beyond both
    // lines gives a binomial tail of 6/32 = 0.1875, so the dual criterion
    // says no. The exact test still passes: 22 of 25 pairs improved,
    // NAP 0.88. The series has ties, so the p-value is the exact conditional
    // (permutation) one: 4/252 = 0.0159 (the untied null gave 7/252 = 0.0278).
    const treatment = [0, 0.25, 0, 0.25, 0.9];
    const result = assessRulingC({ baseline, treatment, direction: 'decrease' }, scd, cdc);
    expect(result.dualCriterion.pointsBeyondBothLines).toBe(4);
    expect(result.dualCriterion.pValue).toBe(6 / 32);
    expect(result.dualCriterion.verdict).toBe('no_effect');
    expect(result.singleCase.nonoverlap.nap).toBeCloseTo(0.88, 12);
    expect(result.singleCase.exactP).toBeCloseTo(4 / 252, 12);
    expect(result.singleCase.verdict).toBe('effect_supported');
    expect(result.verdict).toBe('no_effect_detected');
    expect(result.reasons).toEqual(['CDC_NO_EFFECT', 'SCD_TESTS_DISAGREE']);
  });

  test('the dual criterion has too few points: the combination abstains, even though the exact test passes', () => {
    const treatment = [0, 0.25, 0, 0.25];
    const result = assessRulingC({ baseline, treatment, direction: 'decrease' }, { ...scd, minimumTreatmentObservations: 4 }, cdc);
    expect(result.singleCase.verdict).toBe('effect_supported');
    expect(result.dualCriterion.verdict).toBe('too_few_points');
    expect(result.verdict).toBe('insufficient_evidence');
    expect(result.reasons).toEqual(['CDC_TOO_FEW_POINTS']);
  });

  test('the exact test has too few points: the combination abstains, even though the dual criterion passes', () => {
    const result = assessRulingC({ baseline, treatment: dropped, direction: 'decrease' }, { ...scd, minimumBaselineObservations: 6 }, cdc);
    expect(result.dualCriterion.verdict).toBe('effect');
    expect(result.singleCase.verdict).toBe('insufficient_evidence');
    expect(result.verdict).toBe('insufficient_evidence');
    expect(result.reasons).toEqual(['SCD_PHASE_TOO_SHORT']);
  });

  test('a baseline already on its way down: the combination abstains, with both tests\' reasons', () => {
    const improving = [1, 1, 0.5, 0.25, 0];
    const result = assessRulingC({ baseline: improving, treatment: dropped, direction: 'decrease' }, scd, cdc);
    expect(result.singleCase.verdict).toBe('baseline_unstable');
    expect(result.dualCriterion.verdict).toBe('baseline_already_improving');
    expect(result.verdict).toBe('baseline_unstable');
    expect(result.reasons).toEqual(['SCD_BASELINE_UNSTABLE', 'CDC_BASELINE_ALREADY_IMPROVING']);
  });

  test('a baseline the exact test cannot use, and too few points for the dual criterion: too few wins, both reasons kept (review F5)', () => {
    const improving = [1, 1, 0.5, 0.25, 0];
    const result = assessRulingC(
      { baseline: improving, treatment: [0, 0.25, 0, 0.25], direction: 'decrease' },
      { ...scd, minimumTreatmentObservations: 4 },
      cdc,
    );
    expect(result.singleCase.verdict).toBe('baseline_unstable');
    expect(result.dualCriterion.verdict).toBe('too_few_points');
    expect(result.verdict).toBe('insufficient_evidence');
    expect(result.reasons).toEqual(['SCD_BASELINE_UNSTABLE', 'CDC_TOO_FEW_POINTS']);
  });

  test('too few points for the exact test, and a baseline already improving for the dual criterion: too few wins, both reasons kept (review F5)', () => {
    const improving = [1, 1, 0.5, 0.25, 0];
    const result = assessRulingC(
      { baseline: improving, treatment: dropped, direction: 'decrease' },
      { ...scd, minimumBaselineObservations: 6 },
      cdc,
    );
    expect(result.singleCase.verdict).toBe('insufficient_evidence');
    expect(result.dualCriterion.verdict).toBe('baseline_already_improving');
    expect(result.verdict).toBe('insufficient_evidence');
    expect(result.reasons).toEqual(['SCD_PHASE_TOO_SHORT', 'CDC_BASELINE_ALREADY_IMPROVING']);
  });

  test('neither test finds an effect: no effect detected, and no split is claimed (review F5)', () => {
    const result = assessRulingC({ baseline, treatment: baseline, direction: 'decrease' }, scd, cdc);
    expect(result.singleCase.verdict).toBe('no_effect_detected');
    expect(result.dualCriterion.verdict).toBe('no_effect');
    expect(result.verdict).toBe('no_effect_detected');
    expect(result.reasons).toContain('CDC_NO_EFFECT');
    expect(result.reasons).not.toContain('SCD_TESTS_DISAGREE');
  });

  test('a dual-criterion rule that is missing or makes no sense is refused, never scored (review F4)', () => {
    // Reproduction: with alpha 1 every binomial tail passes, and the split in
    // the case above would come back as an effect.
    const split = { baseline, treatment: [0, 0.25, 0, 0.25, 0.9], direction: 'decrease' as const };
    expect(() => assessRulingC(split, scd, { ...cdc, alpha: 1 })).toThrow(/CDC_RULE_INVALID/);

    const broken: [string, unknown][] = [
      ['missing rule', undefined],
      ['alpha 0', { ...cdc, alpha: 0 }],
      ['alpha not a number', { ...cdc, alpha: Number.NaN }],
      ['negative shift', { ...cdc, shiftSd: -0.25 }],
      ['infinite shift', { ...cdc, shiftSd: Number.POSITIVE_INFINITY }],
      ['fractional baseline points', { ...cdc, baselinePoints: 4.5 }],
      ['no after points', { ...cdc, afterPoints: 0 }],
      ['no immediacy points (divides by zero)', { ...cdc, immediacyFirstPoints: 0 }],
      ['NAP screen above 1', { ...cdc, baselineTrendScreenMaxNap: 1.5 }],
      ['NAP screen missing', { ...cdc, baselineTrendScreenMaxNap: undefined }],
    ];
    for (const [label, rule] of broken) {
      const outcome = (run: () => unknown): string => {
        try {
          run();
          return 'accepted';
        } catch (error) {
          return /^CDC_RULE_INVALID/.test((error as Error).message) ? 'refused' : String(error);
        }
      };
      expect([label, outcome(() => assertDualCriterionRule(rule as DualCriterionRule))]).toEqual([label, 'refused']);
      expect([label, outcome(() => assessRulingC({ baseline, treatment: dropped, direction: 'decrease' }, scd, rule as DualCriterionRule))])
        .toEqual([label, 'refused']);
    }
    expect(() => assertDualCriterionRule(cdc)).not.toThrow();
  });

  test('a rule asking for more immediacy points than a phase has is too few points, not a smaller check (review F8)', () => {
    // Six immediacy points asked for, five on each side: the check must not
    // quietly shrink to five.
    const wantsSix = { ...cdc, immediacyFirstPoints: 6 };
    const result = assessRulingC({ baseline, treatment: dropped, direction: 'decrease' }, scd, wantsSix);
    expect(result.singleCase.verdict).toBe('effect_supported');
    expect(result.dualCriterion.verdict).toBe('too_few_points');
    expect(result.verdict).toBe('insufficient_evidence');
    expect(result.reasons).toEqual(['CDC_TOO_FEW_POINTS']);
    // With six points a side the same rule can run.
    const six = assessRulingC(
      { baseline: [...baseline, 1], treatment: [...dropped, 0.25], direction: 'decrease' },
      scd,
      wantsSix,
    );
    expect(six.dualCriterion.verdict).not.toBe('too_few_points');
    // Enough after the lesson is not enough: the baseline side needs them too.
    const shortBaseline = assessRulingC(
      { baseline, treatment: [...dropped, 0.25], direction: 'decrease' },
      scd,
      wantsSix,
    );
    expect(shortBaseline.dualCriterion.verdict).toBe('too_few_points');
    expect(shortBaseline.verdict).toBe('insufficient_evidence');
  });

  test('on 2,000 seeded random series, an effect is claimed exactly when both tests claim one', () => {
    // A small deterministic generator, so a failure names a reproducible case.
    let state = 20261220;
    const next = () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
    const levels = [0, 0.25, 0.5, 0.75, 1];
    const series = (length: number) => Array.from({ length }, () => levels[Math.floor(next() * levels.length)]);
    const counts = { effect: 0, disagree: 0, abstain: 0, none: 0 };

    for (let run = 0; run < 2000; run += 1) {
      const pre = series(3 + Math.floor(next() * 6));
      const post = series(3 + Math.floor(next() * 6));
      const direction: ImprovementDirection = next() < 0.5 ? 'decrease' : 'increase';
      const joint = assessRulingC({ baseline: pre, treatment: post, direction }, scd, cdc);
      const mw = assessSingleCaseDesign({ baseline: pre, treatment: post, direction }, scd);
      const dc = conservativeDualCriterion(pre, post, direction, cdc);
      const label = `run ${run}: ${JSON.stringify({ pre, post, direction })}`;

      // Both components are carried exactly as computed on their own.
      expect([label, joint.singleCase]).toEqual([label, mw]);
      expect([label, joint.dualCriterion]).toEqual([label, dc]);

      const mwEffect = mw.verdict === 'effect_supported';
      const dcEffect = dc.verdict === 'effect';
      const abstained = mw.verdict === 'insufficient_evidence' || mw.verdict === 'baseline_unstable'
        || dc.verdict === 'too_few_points' || dc.verdict === 'baseline_already_improving';

      // The rule, stated independently of the code under test (review F5):
      // too few points from either, then a baseline either cannot use, then
      // an effect only when both say so.
      const expected = mw.verdict === 'insufficient_evidence' || dc.verdict === 'too_few_points'
        ? 'insufficient_evidence'
        : mw.verdict === 'baseline_unstable' || dc.verdict === 'baseline_already_improving'
          ? 'baseline_unstable'
          : mwEffect && dcEffect ? 'effect_supported' : 'no_effect_detected';
      expect([label, joint.verdict]).toEqual([label, expected]);
      expect([label, joint.verdict === 'effect_supported']).toEqual([label, mwEffect && dcEffect]);
      expect([label, joint.reasons.includes('SCD_TESTS_DISAGREE')])
        .toEqual([label, !abstained && mwEffect !== dcEffect]);

      if (joint.verdict === 'effect_supported') counts.effect += 1;
      else if (joint.reasons.includes('SCD_TESTS_DISAGREE')) counts.disagree += 1;
      else if (abstained) counts.abstain += 1;
      else counts.none += 1;
    }

    // The sweep reaches every branch, so the assertions above are not vacuous.
    expect(counts.effect).toBeGreaterThan(0);
    expect(counts.disagree).toBeGreaterThan(0);
    expect(counts.abstain).toBeGreaterThan(0);
    expect(counts.none).toBeGreaterThan(0);
  });
});
