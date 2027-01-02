/**
 * Golden vectors for the single-case verdict tests (build item 7, first slice).
 *
 * The simulation lane re-implements these functions in Python
 * (research/sim/ppbf_sim/single_case.py) so it can run them thousands of times
 * on synthetic series. A twin is only useful if it gives the SAME answers, so
 * this suite writes the TypeScript answers for a fixed set of inputs to
 * research/sim/golden/single_case_verdicts.json and fails when the file no
 * longer matches what the TypeScript computes. The Python suite reads the same
 * file. Parity proves the twin is the same function on these inputs; it says
 * nothing about whether the function is a good test -- that is what the
 * simulation runs are for.
 *
 * NO POLICY LIVES HERE. Every policy and rule value below is a parity fixture
 * chosen to land on a branch or a boundary, not a threshold anyone ratified;
 * the file says so in its own `note`. Every series is made up: no athlete data.
 *
 * To regenerate after a deliberate change to singleCase.ts:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/patterns/inference/singleCaseGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  assessRulingC,
  assessSingleCaseDesign,
  binomialUpperTail,
  conservativeDualCriterion,
  exactConditionalMannWhitneyP,
  exactMannWhitneyP,
  kendallTau,
  nonoverlapOfAllPairs,
  tauU,
  type DualCriterionRule,
  type ImprovementDirection,
  type SingleCaseDesignPolicy,
} from './singleCase';

const REPO_ROOT = path.resolve(__dirname, '../../../../../../..');
const GOLDEN_FILE = path.join(REPO_ROOT, 'research/sim/golden/single_case_verdicts.json');

// Parity fixtures, not policy (see header).
const POLICY: SingleCaseDesignPolicy = Object.freeze({
  policyVersion: 'golden-fixture',
  ratifiedByAccountId: 'fixture-account',
  ratifiedAt: '2026-01-01T00:00:00Z',
  minimumBaselineObservations: 3,
  minimumTreatmentObservations: 3,
  minimumNonoverlap: 0.8,
  maximumBaselineTrend: 0.5,
  significanceLevel: 0.05,
});
const RULE: DualCriterionRule = Object.freeze({
  baselinePoints: 5,
  afterPoints: 5,
  shiftSd: 0.25,
  alpha: 0.05,
  immediacyFirstPoints: 3,
  baselineTrendScreenMaxNap: 0.75,
});

type Args = Record<string, unknown>;
interface GoldenCase {
  readonly id: string;
  readonly fn: string;
  readonly covers: string;
  readonly input: Args;
}

const series = (baseline: number[], treatment: number[], direction: ImprovementDirection) =>
  ({ baseline, treatment, direction });

const CASES: readonly GoldenCase[] = [
  // ── primitives ──
  { id: 'tau-empty', fn: 'kendallTau', covers: 'fewer than two values is 0', input: { values: [] } },
  { id: 'tau-one', fn: 'kendallTau', covers: 'one value is 0', input: { values: [5] } },
  { id: 'tau-rising', fn: 'kendallTau', covers: 'all concordant', input: { values: [1, 2, 3, 4] } },
  { id: 'tau-falling', fn: 'kendallTau', covers: 'all discordant', input: { values: [4, 3, 2, 1] } },
  { id: 'tau-flat', fn: 'kendallTau', covers: 'ties stay in the denominator', input: { values: [2, 2, 2, 2] } },
  { id: 'tau-mixed', fn: 'kendallTau', covers: 'mixed with a tie', input: { values: [1, 3, 2, 4, 3] } },
  { id: 'tau-float', fn: 'kendallTau', covers: 'float noise in the values', input: { values: [0.1, 0.2, 0.30000000000000004, 0.3] } },
  { id: 'nap-empty', fn: 'nonoverlapOfAllPairs', covers: 'no pairs is 0.5', input: series([], [1], 'decrease') },
  { id: 'nap-ties', fn: 'nonoverlapOfAllPairs', covers: 'ties count half', input: series([2, 2], [2, 1], 'decrease') },
  { id: 'nap-increase', fn: 'nonoverlapOfAllPairs', covers: 'increase direction', input: series([1, 2, 3], [2, 4, 5], 'increase') },
  { id: 'tauu-clean', fn: 'tauU', covers: 'no baseline drift', input: series([1, 2, 1], [4, 5, 6], 'increase') },
  { id: 'tauu-drift', fn: 'tauU', covers: 'baseline drift is subtracted', input: series([6, 5, 4], [3, 2, 1], 'decrease') },
  { id: 'tauu-empty', fn: 'tauU', covers: 'empty series is 0', input: series([], [], 'increase') },
  { id: 'mw-empty', fn: 'exactMannWhitneyP', covers: 'empty phase is 1', input: { baselineSize: 0, treatmentSize: 5, improvedPairs: 0 } },
  { id: 'mw-3x3-max', fn: 'exactMannWhitneyP', covers: 'm=n=3, U=9 gives exactly 1/20', input: { baselineSize: 3, treatmentSize: 3, improvedPairs: 9 } },
  { id: 'mw-3x3-half', fn: 'exactMannWhitneyP', covers: 'half pair floors down', input: { baselineSize: 3, treatmentSize: 3, improvedPairs: 8.5 } },
  { id: 'mw-5x5-max', fn: 'exactMannWhitneyP', covers: 'm=n=5, U=25', input: { baselineSize: 5, treatmentSize: 5, improvedPairs: 25 } },
  { id: 'mw-5x5-zero', fn: 'exactMannWhitneyP', covers: 'U=0 is 1', input: { baselineSize: 5, treatmentSize: 5, improvedPairs: 0 } },
  { id: 'mw-4x6', fn: 'exactMannWhitneyP', covers: 'unequal phases with a half pair', input: { baselineSize: 4, treatmentSize: 6, improvedPairs: 20.5 } },
  { id: 'mw-5x10', fn: 'exactMannWhitneyP', covers: 'm=5, n=10, U=40', input: { baselineSize: 5, treatmentSize: 10, improvedPairs: 40 } },
  { id: 'mwc-counterexample', fn: 'exactConditionalMannWhitneyP', covers: 'ties: untied null said 12/252, conditional p is 15/252 (reviewed counterexample)', input: series([0.5, 0.5, 1, 0.5, 0.5], [0.5, 0.5, 0, 0, 0], 'decrease') },
  { id: 'mwc-all-tied', fn: 'exactConditionalMannWhitneyP', covers: 'every value tied: p is exactly 1', input: series([2, 2, 2, 2], [2, 2, 2, 2, 2], 'decrease') },
  { id: 'mwc-no-ties', fn: 'exactConditionalMannWhitneyP', covers: 'no ties: equals the untied exact p', input: series([1, 2, 3, 4, 5], [6, 7, 8, 9, 10], 'increase') },
  { id: 'mwc-empty', fn: 'exactConditionalMannWhitneyP', covers: 'empty phase is 1', input: series([], [1, 2], 'decrease') },
  { id: 'binom-all', fn: 'binomialUpperTail', covers: '5 of 5', input: { successes: 5, trials: 5 } },
  { id: 'binom-none', fn: 'binomialUpperTail', covers: '0 of 5 is 1', input: { successes: 0, trials: 5 } },
  { id: 'binom-4of5', fn: 'binomialUpperTail', covers: '4 of 5', input: { successes: 4, trials: 5 } },
  { id: 'binom-7of10', fn: 'binomialUpperTail', covers: '7 of 10', input: { successes: 7, trials: 10 } },

  // ── Mann-Whitney + NAP (assessSingleCaseDesign) ──
  { id: 'scd-short-baseline', fn: 'assessSingleCaseDesign', covers: 'SCD_PHASE_TOO_SHORT, baseline', input: { ...series([3, 3], [1, 1, 1], 'decrease'), policy: POLICY } },
  { id: 'scd-short-treatment', fn: 'assessSingleCaseDesign', covers: 'SCD_PHASE_TOO_SHORT, treatment', input: { ...series([3, 3, 3], [1, 1], 'decrease'), policy: POLICY } },
  { id: 'scd-unstable', fn: 'assessSingleCaseDesign', covers: 'SCD_BASELINE_UNSTABLE', input: { ...series([5, 4, 3, 2], [1, 1, 1], 'decrease'), policy: POLICY } },
  { id: 'scd-trend-at-bound', fn: 'assessSingleCaseDesign', covers: '|tau| exactly at the bound is stable', input: { ...series([2, 1, 3, 3], [0, 0, 0, 0], 'decrease'), policy: POLICY } },
  { id: 'scd-effect', fn: 'assessSingleCaseDesign', covers: 'effect_supported', input: { ...series([5, 6, 5, 6, 5], [1, 2, 1, 2, 1], 'decrease'), policy: POLICY } },
  { id: 'scd-p-at-alpha', fn: 'assessSingleCaseDesign', covers: 'p exactly at alpha counts', input: { ...series([4, 5, 4], [1, 1, 1], 'decrease'), policy: POLICY } },
  { id: 'scd-nap-at-bar', fn: 'assessSingleCaseDesign', covers: 'NAP exactly at the bar counts', input: { ...series([5, 5, 5, 5, 5], [1, 1, 1, 1, 1, 1, 1, 1, 9, 9], 'decrease'), policy: POLICY } },
  { id: 'scd-ties-floor', fn: 'assessSingleCaseDesign', covers: 'tied pairs: conditional p with half-credit U', input: { ...series([3, 3, 3], [3, 1, 1], 'decrease'), policy: POLICY } },
  { id: 'scd-ties-counterexample', fn: 'assessSingleCaseDesign', covers: 'ties: conditional p 15/252 is above alpha, so no effect (the untied null said effect)', input: { ...series([0.5, 0.5, 1, 0.5, 0.5], [0.5, 0.5, 0, 0, 0], 'decrease'), policy: POLICY } },
  { id: 'scd-increase', fn: 'assessSingleCaseDesign', covers: 'increase direction effect', input: { ...series([2, 3, 2, 3], [7, 8, 7, 8], 'increase'), policy: POLICY } },
  { id: 'scd-no-effect', fn: 'assessSingleCaseDesign', covers: 'SCD_NOT_SIGNIFICANT and SCD_NONOVERLAP_BELOW_POLICY', input: { ...series([3, 5, 4, 3], [4, 3, 5, 4], 'decrease'), policy: POLICY } },
  { id: 'scd-nap-below-bar', fn: 'assessSingleCaseDesign', covers: 'significant, but NAP below the bar: that reason alone', input: { ...series([5, 5, 5, 5, 5], [1, 1, 1, 1, 1, 1, 1, 1, 9, 9], 'decrease'), policy: { ...POLICY, minimumNonoverlap: 0.9 } } },
  { id: 'scd-no-policy', fn: 'assessSingleCaseDesign', covers: 'refuses a missing policy', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: null } },
  { id: 'scd-no-version', fn: 'assessSingleCaseDesign', covers: 'refuses a blank policyVersion', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, policyVersion: '  ' } } },
  { id: 'scd-no-ratifier', fn: 'assessSingleCaseDesign', covers: 'refuses a policy nobody ratified', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, ratifiedByAccountId: '' } } },
  { id: 'scd-compact-date', fn: 'assessSingleCaseDesign', covers: 'refuses a compact date both languages read differently', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, ratifiedAt: '20260101' } } },
  { id: 'scd-bad-offset', fn: 'assessSingleCaseDesign', covers: 'refuses an offset with 60 minutes', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, ratifiedAt: '2026-01-01T00:00:00+00:60' } } },
  { id: 'scd-bad-treatment-minimum', fn: 'assessSingleCaseDesign', covers: 'refuses a two-point treatment minimum', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, minimumTreatmentObservations: 2 } } },
  { id: 'scd-bad-nap', fn: 'assessSingleCaseDesign', covers: 'refuses a NAP bar of 1', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, minimumNonoverlap: 1 } } },
  { id: 'scd-bad-trend', fn: 'assessSingleCaseDesign', covers: 'refuses a trend bound of 0', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, maximumBaselineTrend: 0 } } },
  { id: 'scd-bad-series', fn: 'assessSingleCaseDesign', covers: 'refuses a series that is not a list', input: { baseline: 'x', treatment: [1, 1, 1], direction: 'decrease', policy: POLICY } },
  { id: 'scd-bad-policy', fn: 'assessSingleCaseDesign', covers: 'refuses a two-point baseline policy', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, minimumBaselineObservations: 2 } } },
  { id: 'scd-bad-date', fn: 'assessSingleCaseDesign', covers: 'refuses an unreadable ratifiedAt', input: { ...series([3, 3, 3], [1, 1, 1], 'decrease'), policy: { ...POLICY, ratifiedAt: 'not-a-date' } } },
  { id: 'scd-bad-direction', fn: 'assessSingleCaseDesign', covers: 'refuses an unknown direction', input: { baseline: [3, 3, 3], treatment: [1, 1, 1], direction: 'sideways', policy: POLICY } },
  { id: 'scd-nan', fn: 'assessSingleCaseDesign', covers: 'refuses a non-finite value', input: { ...series([3, Number.NaN, 3], [1, 1, 1], 'decrease'), policy: POLICY } },

  // ── conservative dual criterion ──
  { id: 'cdc-short-baseline', fn: 'conservativeDualCriterion', covers: 'too_few_points, below baselinePoints', input: { ...series([5, 5, 5, 5], [1, 1, 1, 1, 1], 'decrease'), rule: RULE } },
  { id: 'cdc-below-four', fn: 'conservativeDualCriterion', covers: 'too_few_points, below the screen floor of 4', input: { ...series([5, 5, 5], [1, 1, 1], 'decrease'), rule: { ...RULE, baselinePoints: 3, afterPoints: 3 } } },
  { id: 'cdc-short-immediacy', fn: 'conservativeDualCriterion', covers: 'too_few_points, after shorter than immediacy', input: { ...series([5, 5, 5, 5, 5], [1, 1], 'decrease'), rule: { ...RULE, afterPoints: 2 } } },
  { id: 'cdc-already-improving', fn: 'conservativeDualCriterion', covers: 'baseline_already_improving', input: { ...series([9, 9, 8, 2, 1, 1], [0, 0, 0, 0, 0], 'decrease'), rule: RULE } },
  { id: 'cdc-flat-screen-at-bound', fn: 'conservativeDualCriterion', covers: 'zero SD; trend NAP exactly at the screen bound', input: { ...series([5, 5, 5, 5, 5], [4, 4, 4, 4, 4], 'decrease'), rule: { ...RULE, baselineTrendScreenMaxNap: 0.5 } } },
  { id: 'cdc-effect', fn: 'conservativeDualCriterion', covers: 'effect', input: { ...series([6, 7, 6, 7, 6, 7], [2, 3, 2, 2, 3], 'decrease'), rule: RULE } },
  { id: 'cdc-p-fails', fn: 'conservativeDualCriterion', covers: 'no_effect, 4 of 5 beyond', input: { ...series([6, 7, 6, 7, 6, 7], [2, 3, 2, 8, 3], 'decrease'), rule: RULE } },
  { id: 'cdc-immediacy-fails', fn: 'conservativeDualCriterion', covers: 'no_effect, p passes but immediacy does not', input: { ...series([10, 10, 10, 0, 10, 10, 10], [9.6, 9.6, 9.6, 9.6, 9.6], 'increase'), rule: RULE } },
  { id: 'cdc-immediacy-last-points', fn: 'conservativeDualCriterion', covers: 'immediacy compares with the LAST baseline points, not the first', input: { ...series([8, 8, 8, 5, 5, 5], [6, 6, 6, 6, 6], 'decrease'), rule: { ...RULE, baselineTrendScreenMaxNap: 1 } } },
  { id: 'cdc-on-the-line', fn: 'conservativeDualCriterion', covers: 'a point on the line is not beyond it', input: { ...series([5, 5, 5, 5, 5], [5, 5, 5, 4, 4], 'decrease'), rule: { ...RULE, shiftSd: 0 } } },
  { id: 'cdc-sample-sd', fn: 'conservativeDualCriterion', covers: 'sample SD (n-1): a point between the sample and population lines is not beyond', input: { ...series([4, 6, 4, 6, 4, 6], [3.95, 3.95, 3.95, 3.95, 3.95], 'decrease'), rule: { ...RULE, shiftSd: 1 } } },
  { id: 'cdc-p-at-alpha', fn: 'conservativeDualCriterion', covers: 'p exactly at alpha counts', input: { ...series([6, 7, 6, 7, 6, 7], [2, 3, 2, 2, 3], 'decrease'), rule: { ...RULE, alpha: 0.03125 } } },
  { id: 'cdc-immediacy-equal', fn: 'conservativeDualCriterion', covers: 'immediacy exactly equal is not an improvement, though p passes', input: { ...series([10, 10, 10, 0, 10, 10, 10], [10, 10, 10, 10, 10], 'increase'), rule: RULE } },
  { id: 'cdc-baseline-below-immediacy', fn: 'conservativeDualCriterion', covers: 'too_few_points from the immediacy requirement alone (baseline)', input: { ...series([5, 5, 5, 5], [1, 1, 1, 1, 1], 'decrease'), rule: { ...RULE, baselinePoints: 4, immediacyFirstPoints: 5 } } },
  { id: 'cdc-after-below-afterpoints', fn: 'conservativeDualCriterion', covers: 'too_few_points from afterPoints alone', input: { ...series([5, 5, 5, 5, 5], [1, 1, 1, 1, 1], 'decrease'), rule: { ...RULE, afterPoints: 6 } } },
  // Squaring parity (ChatGPT review F1): each sits on the criterion line to the last bit, so a twin that rounded a square differently flipped the count.
  // Since the tie band (ALGO-ENGINE-TIE) all three are ties, and no last bit decides one.
  { id: 'cdc-square-rounding-1', fn: 'conservativeDualCriterion', covers: 'a point at the line to the last bit (reported by ChatGPT)', input: { ...series([0.04285627082733434, 0.26956198926946784, 0.5038634760523555, 0.15736640928522416, 0.956649642039193, 0.2828968236855822], [0.04268166879137819, 0.04268166879137819, 0.04268166879137819, 0.04268166879137819, 0.04268166879137819], 'decrease'), rule: { ...RULE, shiftSd: 1 } } },
  { id: 'cdc-square-rounding-2', fn: 'conservativeDualCriterion', covers: 'a point at the line to the last bit, not beyond', input: { ...series([0.07545046155388835, 0.38390668031450104, 0.5157095153189991, 0.5246645168968292, 0.7636409741880719, 0.7910226945686091], [0.24514053907893785, 0.24514053907893785, 0.24514053907893785, 0.24514053907893785, 0.24514053907893785], 'decrease'), rule: { ...RULE, shiftSd: 1 } } },
  { id: 'cdc-square-rounding-3', fn: 'conservativeDualCriterion', covers: 'a point one bit beyond the line: a tie, so not beyond', input: { ...series([0.1384768290821392, 0.3275163346414802, 0.5450607207612442, 0.6254395050569149, 0.8069444101706802, 0.8631065949144672], [0.27230233652806696, 0.27230233652806696, 0.27230233652806696, 0.27230233652806696, 0.27230233652806696], 'decrease'), rule: { ...RULE, shiftSd: 1 } } },
  // The size of the tie band: 1e-9, times the line's size where that is above 1, whatever its sign (tieBand in recurrence.ts).
  { id: 'cdc-flat-mean-rounded-up', fn: 'conservativeDualCriterion', covers: 'ten times 4/6 has a mean one bit above 4/6: only the better class counts', input: { ...series(Array(10).fill(4 / 6), [3 / 6, 4 / 6, 4 / 6, 4 / 6, 4 / 6], 'decrease'), rule: RULE } },
  { id: 'cdc-inside-the-band', fn: 'conservativeDualCriterion', covers: 'half the band past both lines: not beyond', input: { ...series(Array(5).fill(0.25), Array(5).fill(0.25 - 5e-10), 'decrease'), rule: RULE } },
  { id: 'cdc-outside-the-band', fn: 'conservativeDualCriterion', covers: 'twice the band past both lines: beyond', input: { ...series(Array(5).fill(0.25), Array(5).fill(0.25 - 2e-9), 'decrease'), rule: RULE } },
  { id: 'cdc-inside-the-band-of-a-large-line', fn: 'conservativeDualCriterion', covers: 'the band grows with a line above 1: not beyond', input: { ...series(Array(5).fill(8), Array(5).fill(8 + 5e-9), 'increase'), rule: RULE } },
  { id: 'cdc-outside-the-band-of-a-large-line', fn: 'conservativeDualCriterion', covers: 'past the band of a line above 1: beyond', input: { ...series(Array(5).fill(8), Array(5).fill(8 + 1.6e-8), 'increase'), rule: RULE } },
  // Average 5 and slope -1: with no shift the trend line goes on at 2, 1, 0, -1, -2.
  { id: 'cdc-inside-the-band-of-the-trend-line', fn: 'conservativeDualCriterion', covers: 'far past the average, but inside the band of the trend line: not beyond', input: { ...series([8, 4, 6, 4, 3], [2, 1, 0, -1, -2].map((line) => line - 5e-10), 'decrease'), rule: { ...RULE, shiftSd: 0 } } },
  { id: 'cdc-immediacy-rounded', fn: 'conservativeDualCriterion', covers: 'two equal averages of three that differ in the last bit: no immediacy', input: { ...series([0.5, 0.5, 0.5, 0.5, 0.5, 0, 1 / 6, 1], [0, 3 / 6, 4 / 6, 0, 0], 'decrease'), rule: RULE } },
  { id: 'cdc-immediacy-inside-the-band', fn: 'conservativeDualCriterion', covers: 'immediacy by half the band is none, though p passes', input: { ...series([10, 10, 10, 0, 10, 10, 10], Array(5).fill(10 + 5e-9), 'increase'), rule: RULE } },
  { id: 'cdc-immediacy-outside-the-band', fn: 'conservativeDualCriterion', covers: 'immediacy by twice the band', input: { ...series([10, 10, 10, 0, 10, 10, 10], Array(5).fill(10 + 2e-8), 'increase'), rule: RULE } },
  { id: 'cdc-increase', fn: 'conservativeDualCriterion', covers: 'increase direction effect', input: { ...series([2, 3, 2, 3, 2], [7, 8, 7, 8, 7], 'increase'), rule: RULE } },

  // ── ruling C (both tests must agree) ──
  { id: 'c-both-effect', fn: 'assessRulingC', covers: 'both say effect', input: { ...series([6, 7, 6, 7, 6, 7], [2, 3, 2, 2, 3], 'decrease'), policy: POLICY, rule: RULE } },
  { id: 'c-scd-only', fn: 'assessRulingC', covers: 'SCD effect, CDC no_effect: SCD_TESTS_DISAGREE', input: { ...series([6, 7, 6, 7, 6, 7], [2, 3, 2, 8, 3], 'decrease'), policy: { ...POLICY, significanceLevel: 0.07 }, rule: RULE } },
  { id: 'c-cdc-only', fn: 'assessRulingC', covers: 'CDC effect, SCD no effect: SCD_TESTS_DISAGREE', input: { ...series([6, 7, 6, 7, 6, 7], [2, 3, 2, 2, 3], 'decrease'), policy: { ...POLICY, significanceLevel: 0.0001 }, rule: RULE } },
  { id: 'c-scd-short', fn: 'assessRulingC', covers: 'SCD too short: insufficient', input: { ...series([6, 7], [2, 3, 2, 2, 3], 'decrease'), policy: POLICY, rule: RULE } },
  { id: 'c-cdc-short', fn: 'assessRulingC', covers: 'CDC too few, SCD fine: insufficient', input: { ...series([6, 7, 6, 7], [2, 3, 2, 2, 3], 'decrease'), policy: POLICY, rule: RULE } },
  { id: 'c-scd-unstable', fn: 'assessRulingC', covers: 'SCD baseline unstable', input: { ...series([9, 8, 7, 6, 5], [1, 1, 1, 1, 1], 'decrease'), policy: POLICY, rule: { ...RULE, baselineTrendScreenMaxNap: 1 } } },
  { id: 'c-cdc-improving', fn: 'assessRulingC', covers: 'CDC baseline already improving, SCD stable', input: { ...series([9, 9, 8, 2, 1, 1], [0, 0, 0, 0, 0], 'decrease'), policy: { ...POLICY, maximumBaselineTrend: 0.99 }, rule: RULE } },
  { id: 'c-neither', fn: 'assessRulingC', covers: 'neither says effect: no disagreement', input: { ...series([3, 5, 4, 3, 4], [4, 3, 5, 4, 4], 'decrease'), policy: POLICY, rule: RULE } },
  { id: 'c-scd-short-only', fn: 'assessRulingC', covers: 'SCD too short while the CDC says effect: insufficient', input: { ...series([6, 7, 6, 7, 6, 7], [2, 3, 2, 2, 3], 'decrease'), policy: { ...POLICY, minimumBaselineObservations: 7 }, rule: RULE } },
  { id: 'c-scd-short-cdc-improving', fn: 'assessRulingC', covers: 'SCD too short, CDC baseline improving: too few is read first', input: { ...series([9, 9, 8, 2, 1, 1], [0, 0, 0, 0, 0], 'decrease'), policy: { ...POLICY, minimumBaselineObservations: 7 }, rule: RULE } },
  { id: 'c-scd-unstable-cdc-short', fn: 'assessRulingC', covers: 'SCD baseline unstable, CDC too few: too few is read first', input: { ...series([9, 8, 7, 6], [1, 1, 1, 1, 1], 'decrease'), policy: POLICY, rule: RULE } },
  { id: 'c-square-rounding', fn: 'assessRulingC', covers: 'the squaring case through ruling C', input: { ...series([0.04285627082733434, 0.26956198926946784, 0.5038634760523555, 0.15736640928522416, 0.956649642039193, 0.2828968236855822], [0.04268166879137819, 0.04268166879137819, 0.04268166879137819, 0.04268166879137819, 0.04268166879137819], 'decrease'), policy: POLICY, rule: { ...RULE, shiftSd: 1 } } },
  { id: 'c-no-rule', fn: 'assessRulingC', covers: 'refuses a missing rule', input: { ...series([6, 7, 6, 7, 6], [2, 3, 2, 2, 3], 'decrease'), policy: POLICY, rule: null } },
  { id: 'c-bad-shift', fn: 'assessRulingC', covers: 'refuses a negative shift', input: { ...series([6, 7, 6, 7, 6], [2, 3, 2, 2, 3], 'decrease'), policy: POLICY, rule: { ...RULE, shiftSd: -1 } } },
  { id: 'c-bad-screen', fn: 'assessRulingC', covers: 'refuses a screen above 1', input: { ...series([6, 7, 6, 7, 6], [2, 3, 2, 2, 3], 'decrease'), policy: POLICY, rule: { ...RULE, baselineTrendScreenMaxNap: 1.5 } } },
  { id: 'c-fractional-points', fn: 'assessRulingC', covers: 'refuses a fractional point count', input: { ...series([6, 7, 6, 7, 6], [2, 3, 2, 2, 3], 'decrease'), policy: POLICY, rule: { ...RULE, baselinePoints: 2.5 } } },
  { id: 'c-bad-rule', fn: 'assessRulingC', covers: 'refuses a rule with alpha 1', input: { ...series([6, 7, 6, 7, 6], [2, 3, 2, 2, 3], 'decrease'), policy: POLICY, rule: { ...RULE, alpha: 1 } } },
  { id: 'c-bad-both', fn: 'assessRulingC', covers: 'rule is checked before the policy', input: { ...series([6, 7, 6, 7, 6], [2, 3, 2, 2, 3], 'decrease'), policy: { ...POLICY, significanceLevel: 0 }, rule: { ...RULE, immediacyFirstPoints: 0 } } },
];

/** What each case is there to hit; a case that drifts off its branch fails here. */
const INTENDED: Readonly<Record<string, string>> = {
  'scd-short-baseline': 'insufficient_evidence', 'scd-short-treatment': 'insufficient_evidence',
  'scd-unstable': 'baseline_unstable', 'scd-trend-at-bound': 'effect_supported', 'scd-effect': 'effect_supported',
  'scd-p-at-alpha': 'effect_supported', 'scd-nap-at-bar': 'effect_supported', 'scd-increase': 'effect_supported',
  'scd-no-effect': 'no_effect_detected', 'scd-ties-counterexample': 'no_effect_detected', 'scd-nap-below-bar': 'no_effect_detected',
  'cdc-p-at-alpha': 'effect', 'cdc-immediacy-equal': 'no_effect', 'cdc-baseline-below-immediacy': 'too_few_points',
  'cdc-after-below-afterpoints': 'too_few_points', 'cdc-square-rounding-1': 'no_effect', 'cdc-square-rounding-2': 'no_effect',
  'cdc-square-rounding-3': 'no_effect', 'cdc-flat-mean-rounded-up': 'no_effect',
  'cdc-inside-the-band': 'no_effect', 'cdc-outside-the-band': 'effect', 'cdc-inside-the-band-of-a-large-line': 'no_effect',
  'cdc-outside-the-band-of-a-large-line': 'effect', 'cdc-inside-the-band-of-the-trend-line': 'no_effect', 'cdc-immediacy-rounded': 'no_effect', 'cdc-immediacy-inside-the-band': 'no_effect',
  'cdc-immediacy-outside-the-band': 'effect',
  'c-scd-short-only': 'insufficient_evidence', 'c-scd-short-cdc-improving': 'insufficient_evidence',
  'c-scd-unstable-cdc-short': 'insufficient_evidence', 'c-square-rounding': 'no_effect_detected',
  'cdc-short-baseline': 'too_few_points', 'cdc-below-four': 'too_few_points', 'cdc-short-immediacy': 'too_few_points',
  'cdc-already-improving': 'baseline_already_improving', 'cdc-flat-screen-at-bound': 'effect', 'cdc-effect': 'effect',
  'cdc-p-fails': 'no_effect', 'cdc-immediacy-fails': 'no_effect', 'cdc-immediacy-last-points': 'no_effect', 'cdc-on-the-line': 'no_effect', 'cdc-sample-sd': 'no_effect', 'cdc-increase': 'effect',
  'c-both-effect': 'effect_supported', 'c-scd-only': 'no_effect_detected', 'c-cdc-only': 'no_effect_detected',
  'c-scd-short': 'insufficient_evidence', 'c-cdc-short': 'insufficient_evidence', 'c-scd-unstable': 'baseline_unstable',
  'c-cdc-improving': 'baseline_unstable', 'c-neither': 'no_effect_detected',
};
/** For ruling C, each test's own verdict too: the combined word alone cannot show which branch ran. */
const INTENDED_PARTS: Readonly<Record<string, readonly [string, string]>> = {
  'c-both-effect': ['effect_supported', 'effect'], 'c-scd-only': ['effect_supported', 'no_effect'],
  'c-cdc-only': ['no_effect_detected', 'effect'], 'c-scd-short': ['insufficient_evidence', 'too_few_points'],
  'c-cdc-short': ['effect_supported', 'too_few_points'], 'c-scd-unstable': ['baseline_unstable', 'no_effect'],
  'c-cdc-improving': ['effect_supported', 'baseline_already_improving'], 'c-neither': ['no_effect_detected', 'no_effect'],
  'c-scd-short-only': ['insufficient_evidence', 'effect'],
  'c-scd-short-cdc-improving': ['insufficient_evidence', 'baseline_already_improving'],
  'c-scd-unstable-cdc-short': ['baseline_unstable', 'too_few_points'], 'c-square-rounding': ['effect_supported', 'no_effect'],
};
/** The boundary each named case claims, pinned to the number (ChatGPT review F4). */
type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PINNED: Readonly<Record<string, (e: Out) => unknown>> = {
  'scd-trend-at-bound': (e) => e.baselineTrend === POLICY.maximumBaselineTrend,
  'scd-p-at-alpha': (e) => e.exactP === POLICY.significanceLevel,
  'scd-nap-at-bar': (e) => e.nonoverlap.nap === POLICY.minimumNonoverlap,
  'scd-nap-below-bar': (e) => e.exactP <= POLICY.significanceLevel && e.reasons.join() === 'SCD_NONOVERLAP_BELOW_POLICY',
  'scd-ties-floor': (e) => e.nonoverlap.improvedPairs === 7.5,
  'scd-ties-counterexample': (e) => e.nonoverlap.improvedPairs === 21 && Math.abs(e.exactP - 15 / 252) < 1e-15,
  'cdc-flat-screen-at-bound': (e) => e.baselineTrendNap === 0.5,
  'cdc-p-at-alpha': (e) => e.pValue === 0.03125,
  'cdc-immediacy-equal': (e) => e.immediacy === false && e.pointsBeyondBothLines === 5 && e.pValue <= RULE.alpha,
  'cdc-immediacy-fails': (e) => e.immediacy === false && e.pValue <= RULE.alpha,
  'cdc-immediacy-last-points': (e) => e.immediacy === false,
  'cdc-on-the-line': (e) => e.pointsBeyondBothLines === 2,
  'cdc-sample-sd': (e) => e.pointsBeyondBothLines === 0,
  'cdc-square-rounding-1': (e) => e.pointsBeyondBothLines === 0,
  'cdc-square-rounding-2': (e) => e.pointsBeyondBothLines === 0,
  'cdc-square-rounding-3': (e) => e.pointsBeyondBothLines === 0,
  'cdc-flat-mean-rounded-up': (e) => e.pointsBeyondBothLines === 1 && e.immediacy === true,
  'cdc-inside-the-band': (e) => e.pointsBeyondBothLines === 0 && e.immediacy === false,
  'cdc-inside-the-band-of-a-large-line': (e) => e.pointsBeyondBothLines === 0 && e.immediacy === false,
  'cdc-inside-the-band-of-the-trend-line': (e) => e.pointsBeyondBothLines === 0 && e.immediacy === true,
  'cdc-immediacy-rounded': (e) => e.immediacy === false,
  'cdc-immediacy-inside-the-band': (e) => e.immediacy === false && e.pointsBeyondBothLines === 5,
};
/** Each refusal, with the start of the message it must give. */
const REFUSALS: Readonly<Record<string, string>> = {
  'scd-bad-policy': 'minimumBaselineObservations must be at least 3',
  'scd-bad-date': 'Single-case design policy requires a valid ratifiedAt',
  'scd-compact-date': 'Single-case design policy requires a valid ratifiedAt',
  'scd-bad-offset': 'Single-case design policy requires a valid ratifiedAt',
  'scd-bad-direction': 'assessSingleCaseDesign requires an explicit improvement direction',
  'scd-nan': 'Series values must be finite numbers',
  'scd-no-policy': 'SCD_POLICY_MISSING',
  'scd-no-version': 'Single-case design policy requires a policyVersion',
  'scd-no-ratifier': 'Single-case design policy requires ratifiedByAccountId',
  'scd-bad-treatment-minimum': 'minimumTreatmentObservations must be at least 3',
  'scd-bad-nap': 'minimumNonoverlap must be strictly between 0 and 1',
  'scd-bad-trend': 'maximumBaselineTrend must be strictly between 0 and 1',
  'scd-bad-series': 'assessSingleCaseDesign requires baseline and treatment series',
  'c-no-rule': 'CDC_RULE_INVALID: a dual-criterion rule is required',
  'c-bad-rule': 'CDC_RULE_INVALID: alpha',
  'c-bad-both': 'CDC_RULE_INVALID: immediacyFirstPoints',
  'c-bad-shift': 'CDC_RULE_INVALID: shiftSd',
  'c-bad-screen': 'CDC_RULE_INVALID: baselineTrendScreenMaxNap',
  'c-fractional-points': 'CDC_RULE_INVALID: baselinePoints',
};

function run(fn: string, a: Args): unknown {
  const s = a as { baseline: number[]; treatment: number[]; direction: ImprovementDirection };
  switch (fn) {
    case 'kendallTau': return kendallTau(a.values as number[]);
    case 'nonoverlapOfAllPairs': return nonoverlapOfAllPairs(s.baseline, s.treatment, s.direction);
    case 'tauU': return tauU(s.baseline, s.treatment, s.direction);
    case 'exactMannWhitneyP': return exactMannWhitneyP(a.baselineSize as number, a.treatmentSize as number, a.improvedPairs as number);
    case 'exactConditionalMannWhitneyP': return exactConditionalMannWhitneyP(s.baseline, s.treatment, s.direction);
    case 'binomialUpperTail': return binomialUpperTail(a.successes as number, a.trials as number);
    case 'assessSingleCaseDesign': return assessSingleCaseDesign(s, a.policy as SingleCaseDesignPolicy);
    case 'conservativeDualCriterion': return conservativeDualCriterion(s.baseline, s.treatment, s.direction, a.rule as DualCriterionRule);
    case 'assessRulingC': return assessRulingC(s, a.policy as SingleCaseDesignPolicy, a.rule as DualCriterionRule);
    default: throw new Error(`unknown golden function ${fn}`);
  }
}

function outcome(c: GoldenCase): { expected: unknown } | { error: string } {
  try {
    return { expected: run(c.fn, c.input) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** JSON has no NaN or Infinity; inputs that need one carry a marker both sides decode. */
const replacer = (_key: string, value: unknown) =>
  (typeof value === 'number' && !Number.isFinite(value) ? { $nonFinite: String(value) } : value);

function buildGolden(): string {
  const doc = {
    schema: 1,
    source: 'apps/web/src/server/pilot/patterns/inference/singleCase.ts',
    generatedBy: 'apps/web/src/server/pilot/patterns/inference/singleCaseGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up series, and policy/rule values chosen to hit branches and boundaries. None is a ratified threshold. Parity proves equivalence on these inputs, not validity.',
    tolerance: { relative: 1e-12, absolute: 1e-12 },
    cases: CASES.map((c) => ({ id: c.id, fn: c.fn, covers: c.covers, input: c.input, ...outcome(c) })),
  };
  return `${JSON.stringify(doc, replacer, 2)}\n`;
}

describe('single-case verdict golden vectors', () => {
  const text = buildGolden();
  const cases = (JSON.parse(text) as { cases: Array<{ id: string; fn: string; expected?: Record<string, unknown>; error?: string }> }).cases;

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // On a deliberate change to singleCase.ts, regenerate (see header) and re-run the Python twins. The committed file is read BEFORE anything is written, so the comparison below
    // is always made against what was committed, and regeneration is off whenever CI is set: a stray PPBF_WRITE_GOLDEN there cannot make this test pass by rewriting its own answer.
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique', () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it('every case lands on the branch it is there to cover', () => {
    for (const [id, verdict] of Object.entries(INTENDED)) {
      const found = cases.find((c) => c.id === id);
      expect({ id, verdict: found?.expected?.verdict }).toEqual({ id, verdict });
    }
    for (const [id, parts] of Object.entries(INTENDED_PARTS)) {
      const e = cases.find((c) => c.id === id)?.expected as
        | { singleCase?: { verdict: string }; dualCriterion?: { verdict: string } }
        | undefined;
      expect({ id, parts: [e?.singleCase?.verdict, e?.dualCriterion?.verdict] }).toEqual({ id, parts: [...parts] });
    }
    for (const [id, pin] of Object.entries(PINNED)) {
      const e = cases.find((c) => c.id === id)?.expected as Out | undefined;
      expect({ id, pinned: e ? pin(e) : 'missing' }).toEqual({ id, pinned: true });
    }
    for (const c of cases) {
      const prefix = REFUSALS[c.id];
      // A refusal is listed with its message; nothing else may throw.
      expect({ id: c.id, refusal: typeof c.error === 'string' ? c.error.startsWith(prefix ?? '\u0000') : 'none' })
        .toEqual({ id: c.id, refusal: prefix ? true : 'none' });
    }
  });

  it('covers every verdict and every reason code at least once', () => {
    const seen = new Set<string>();
    for (const c of cases) {
      const e = c.expected;
      if (!e || typeof e !== 'object') continue;
      if (typeof e.verdict === 'string') seen.add(e.verdict);
      for (const r of (e.reasons as string[] | undefined) ?? []) seen.add(r);
    }
    for (const word of [
      'effect_supported', 'no_effect_detected', 'insufficient_evidence', 'baseline_unstable',
      'effect', 'no_effect', 'too_few_points', 'baseline_already_improving',
      'SCD_PHASE_TOO_SHORT', 'SCD_BASELINE_UNSTABLE', 'SCD_NOT_SIGNIFICANT', 'SCD_NONOVERLAP_BELOW_POLICY',
      'CDC_TOO_FEW_POINTS', 'CDC_BASELINE_ALREADY_IMPROVING', 'CDC_NO_EFFECT', 'SCD_TESTS_DISAGREE',
    ]) {
      expect({ word, seen: seen.has(word) }).toEqual({ word, seen: true });
    }
  });
});
