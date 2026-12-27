/**
 * Golden vectors for the recurrence model (SHADOW simulation item 8, run (e)).
 *
 * research/sim/ppbf_sim/recurrence.py copies `assessRecurrence`, `beta.ts` and the policy checks, so the simulation
 * lane can run them on made-up gyms. This suite writes the TypeScript's answers to research/sim/golden/recurrence.json
 * and fails when that file no longer matches; the Python suite reads the same file. Parity says the copy is the same
 * function on these inputs, not that the function is a good test.
 *
 * NO POLICY LIVES HERE. Every number below is chosen to land on a branch or a boundary. No athlete data.
 *
 * After a deliberate change to recurrence.ts, beta.ts or the checks in policy.ts:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/patterns/inference/recurrenceGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  betaCredibleInterval, betaQuantile, betaTailAbove, logBeta, logGamma, regularizedIncompleteBeta,
} from './beta';
import type { PatternInferencePolicy } from './policy';
import { assessRecurrence } from './recurrence';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../../..', 'research/sim/golden/recurrence.json');

const POLICY = {
  policyVersion: 'golden-fixture',
  ratifiedByAccountId: 'fixture-account',
  ratifiedAt: '2026-01-01T00:00:00Z',
  recurrencePrior: { priorOccurrences: 1, priorNonOccurrences: 3 },
  sequentialTest: { nullRate: 0.2, alternativeRate: 0.6, falsePromotionRate: 0.05, missedPatternRate: 0.2 },
  posteriorWidth: { credibleMass: 0.9, maximumCredibleWidth: 0.4 },
  stratifiedAttribution: { concentration: 1, minimumStratumSize: 2 },
  drift: { ewmaLambda: 0.3, cusumSlack: 0.25, cusumThreshold: 1.5, minimumHistorySessions: 3 },
};

/** `change` is laid over POLICY one level deep; null for the whole policy means none was given. */
type Change = Readonly<Record<string, unknown>> | null;
function policyWith(change: Change): PatternInferencePolicy {
  if (change === null) return null as unknown as PatternInferencePolicy;
  const merged: Record<string, unknown> = { ...POLICY };
  for (const [key, value] of Object.entries(change)) {
    const base = (POLICY as Record<string, unknown>)[key];
    merged[key] = value && typeof value === 'object' && base && typeof base === 'object' ? { ...base, ...value } : value;
  }
  return merged as unknown as PatternInferencePolicy;
}

const FUNCTIONS: Readonly<Record<string, (...args: number[]) => unknown>> = {
  logGamma, logBeta, regularizedIncompleteBeta, betaQuantile, betaCredibleInterval, betaTailAbove,
};

interface GoldenCase {
  id: string;
  fn: string;
  args?: unknown[];
  trials?: unknown;
  occurrences?: unknown;
  change?: Change;
}

const NUMERIC: ReadonlyArray<readonly [string, ReadonlyArray<readonly unknown[]>]> = [
  ['logGamma', [[1], [2], [0.5], [1e-3], [5], [6.5], [171.5], [1e6], [0], [-1], [null]]],
  ['logBeta', [[1, 1], [2, 3], [0.2, 0.8], [40.5, 9.5]]],
  ['regularizedIncompleteBeta', [
    [2, 3, 0], [2, 3, 1], [2, 3, 0.5], [3, 2, 0.5], [1.5, 4.5, 0.42], [0.2, 0.8, 0.01], [0.2, 0.8, 0.999],
    // The sides of (a + 1) / (a + b + 2), where the symmetry takes over.
    [3, 3, 0.5], [3, 3, 0.49], [60, 180, 0.24], [60, 180, 0.26],
    [0, 1, 0.5], [1, 0, 0.5], [1, 1, -0.1], [1, 1, 1.1],
    // The last of the 300 steps, and one more than the app takes.
    [190000, 190000, 0.5], [183500, 183500, 0.5],
  ]],
  ['betaQuantile', [[2, 3, 0], [2, 3, 1], [2, 3, 0.05], [2, 3, 0.95], [0.2, 0.8, 0.05], [0.2, 0.8, 0.5], [60, 40, 0.975], [2, 3, -0.1], [2, 3, 1.1]]],
  ['betaCredibleInterval', [[1, 1, 0.9], [2, 3, 0.8], [0.5, 12.5, 0.95], [100, 300, 0.9], [2, 3, 0], [2, 3, 1]]],
  ['betaTailAbove', [[2, 3, 0.2], [30, 2, 0.2], [1, 40, 0.05], [2, 3, 0], [2, 3, 1]]],
];

const EVEN = { nullRate: 0.25, alternativeRate: 0.5, falsePromotionRate: 0.25, missedPatternRate: 0.5 };
const rates = (nullRate: number, alternativeRate: number, falsePromotionRate: number, missedPatternRate: number) => (
  { nullRate, alternativeRate, falsePromotionRate, missedPatternRate });
const FLAT_WIDTH = betaCredibleInterval(1, 1, POLICY.posteriorWidth.credibleMass).width;
const LOW = { nullRate: 0.5, alternativeRate: 0.75, falsePromotionRate: 0.5, missedPatternRate: 0.25 };

/** [id, trials, occurrences, change, verdict] */
const ASSESSED: ReadonlyArray<readonly [string, number, number, Change, string]> = [
  ['no-trials', 0, 0, {}, 'continue_observing'],
  ['one-hit', 1, 1, {}, 'continue_observing'],
  ['one-miss', 1, 0, {}, 'continue_observing'],
  ['promote', 10, 8, {}, 'promote'],
  ['reject', 10, 0, {}, 'reject'],
  ['keep-watching', 4, 2, {}, 'continue_observing'],
  ['all-hits', 12, 12, {}, 'promote'],
  ['long-record', 400, 300, {}, 'promote'],
  // One hit is exactly the upper boundary (log 2 on both sides); one miss is exactly the lower one (log 0.5).
  ['at-the-upper-boundary', 1, 1, { sequentialTest: EVEN }, 'promote'],
  ['just-under-the-upper-boundary', 1, 1, { sequentialTest: { ...EVEN, falsePromotionRate: 0.2499 } }, 'continue_observing'],
  ['at-the-lower-boundary', 1, 0, { sequentialTest: LOW }, 'reject'],
  ['just-over-the-lower-boundary', 1, 0, { sequentialTest: { ...LOW, missedPatternRate: 0.2499 } }, 'continue_observing'],
  // Exact ties: the likelihood ratio equals the boundary, and a rounded logarithm can fall just short of it. Without
  // the tie band Node 22 or Python gets each of these wrong (relay's grid, #3107), so removing it fails here.
  ['tie-the-reviewed-case', 20, 11, { sequentialTest: rates(0.25, 0.75, 0.1, 0.1) }, 'promote'],
  ['tie-lower', 22, 10, { sequentialTest: rates(0.25, 0.75, 0.1, 0.1) }, 'reject'],
  ['tie-quarter-errors', 3, 2, { sequentialTest: rates(0.25, 0.75, 0.25, 0.25) }, 'promote'],
  ['tie-quarter-errors-lower', 5, 2, { sequentialTest: rates(0.25, 0.75, 0.25, 0.25) }, 'reject'],
  ['tie-0.05-0.15', 1, 1, { sequentialTest: rates(0.05, 0.15, 0.25, 0.25) }, 'promote'],
  ['tie-0.1-0.3', 1, 1, { sequentialTest: rates(0.1, 0.3, 0.25, 0.25) }, 'promote'],
  ['tie-0.15-0.45', 2, 2, { sequentialTest: rates(0.15, 0.45, 0.1, 0.1) }, 'promote'],
  ['tie-0.2-0.4', 3, 2, { sequentialTest: rates(0.2, 0.4, 0.25, 0.25) }, 'promote'],
  ['tie-0.2-0.6', 1, 1, { sequentialTest: rates(0.2, 0.6, 0.25, 0.25) }, 'promote'],
  ['tie-0.3-0.9', 2, 2, { sequentialTest: rates(0.3, 0.9, 0.1, 0.1) }, 'promote'],
  ['tie-lower-wrong-on-both-sides', 1, 0, { sequentialTest: rates(0.1, 0.7, 0.25, 0.25) }, 'reject'],
  // The size of the band: 1e-9, times the boundary where that is above 1.
  ['inside-the-band', 1, 1, { sequentialTest: rates(0.25, 0.75, 0.25 * (1 - 5e-10), 0.25) }, 'promote'],
  ['outside-the-band', 1, 1, { sequentialTest: rates(0.25, 0.75, 0.25 * (1 - 2e-9), 0.25) }, 'continue_observing'],
  ['inside-the-band-of-a-small-boundary', 1, 1, { sequentialTest: rates(0.4, 0.6, 0.4 * (1 - 7e-10), 0.4) }, 'promote'],
  ['inside-the-band-of-a-large-boundary', 1, 1, { sequentialTest: rates(0.01, 0.99, 0.01 * (1 - 3e-9), 0.01) }, 'promote'],
  ['inside-the-lower-band', 1, 0, { sequentialTest: rates(0.25, 0.75, 0.25, 0.25 * (1 - 5e-10)) }, 'reject'],
  ['inside-the-lower-band-of-a-large-boundary', 1, 0, { sequentialTest: rates(0.01, 0.99, 0.01, 0.01 * (1 - 3e-9)) }, 'reject'],
  ['outside-the-lower-band', 1, 0, { sequentialTest: rates(0.25, 0.75, 0.25, 0.25 * (1 - 2e-9)) }, 'continue_observing'],
  // With no trials the posterior is the flat prior, Beta(1, 1): exactly as wide as allowed is not too wide.
  ['just-too-wide', 0, 0, { recurrencePrior: { priorOccurrences: 1, priorNonOccurrences: 1 }, posteriorWidth: { maximumCredibleWidth: FLAT_WIDTH - 1e-6 } }, 'continue_observing'],
  ['exactly-as-wide-as-allowed', 0, 0, { recurrencePrior: { priorOccurrences: 1, priorNonOccurrences: 1 }, posteriorWidth: { maximumCredibleWidth: FLAT_WIDTH } }, 'continue_observing'],
  ['tiny-prior', 6, 6, { recurrencePrior: { priorOccurrences: 0.001, priorNonOccurrences: 0.003 } }, 'promote'],
  ['heavy-prior', 6, 6, { recurrencePrior: { priorOccurrences: 100, priorNonOccurrences: 300 } }, 'promote'],
  // So small a prior that logGamma divides by zero: the app answers with an interval of no width.
  ['vanishing-prior', 5, 0, { recurrencePrior: { priorOccurrences: 5e-17 } }, 'reject'],
  ['smallest-allowed-values', 3, 1, { stratifiedAttribution: { minimumStratumSize: 1 }, drift: { ewmaLambda: 1, cusumSlack: 0, minimumHistorySessions: 2 } }, 'continue_observing'],
];

/** [id, change, start of the message, trials, occurrences] */
const REFUSED: ReadonlyArray<readonly [string, Change, string, unknown?, unknown?]> = [
  ['no-policy', null, 'INFERENCE_POLICY_MISSING'],
  ['no-version', { policyVersion: null }, 'Pattern inference policy requires a policyVersion'],
  // U+FEFF is white space to JavaScript's trim and not to Python's strip.
  ['blank-version', { policyVersion: ' \ufeff' }, 'Pattern inference policy requires a policyVersion'],
  ['no-ratifier', { ratifiedByAccountId: ' ' }, 'Pattern inference policy requires ratifiedByAccountId'],
  ['bad-date', { ratifiedAt: 'soon' }, 'Pattern inference policy requires a valid ratifiedAt'],
  ['no-prior', { recurrencePrior: null }, 'recurrencePrior requires positive'],
  ['zero-prior-hits', { recurrencePrior: { priorOccurrences: 0 } }, 'recurrencePrior requires positive'],
  ['zero-prior-misses', { recurrencePrior: { priorNonOccurrences: 0 } }, 'recurrencePrior requires positive'],
  ['flag-as-prior', { recurrencePrior: { priorOccurrences: true } }, 'recurrencePrior requires positive'],
  ['no-test', { sequentialTest: null }, 'sequentialTest rates'],
  ['zero-null-rate', { sequentialTest: { nullRate: 0 } }, 'sequentialTest rates'],
  ['alternative-rate-one', { sequentialTest: { alternativeRate: 1 } }, 'sequentialTest rates'],
  ['zero-false-promotion', { sequentialTest: { falsePromotionRate: 0 } }, 'sequentialTest rates'],
  ['missed-pattern-one', { sequentialTest: { missedPatternRate: 1 } }, 'sequentialTest rates'],
  ['equal-rates', { sequentialTest: { alternativeRate: 0.2 } }, 'sequentialTest is incoherent'],
  ['errors-sum-to-one', { sequentialTest: { falsePromotionRate: 0.5, missedPatternRate: 0.5 } }, 'sequentialTest error rates'],
  ['no-width', { posteriorWidth: null }, 'posteriorWidth.credibleMass'],
  ['mass-one', { posteriorWidth: { credibleMass: 1 } }, 'posteriorWidth.credibleMass'],
  ['width-one', { posteriorWidth: { maximumCredibleWidth: 1 } }, 'posteriorWidth.maximumCredibleWidth'],
  ['no-strata', { stratifiedAttribution: null }, 'stratifiedAttribution.concentration'],
  ['zero-concentration', { stratifiedAttribution: { concentration: 0 } }, 'stratifiedAttribution.concentration'],
  ['zero-stratum', { stratifiedAttribution: { minimumStratumSize: 0 } }, 'stratifiedAttribution.minimumStratumSize'],
  ['half-a-stratum', { stratifiedAttribution: { minimumStratumSize: 1.5 } }, 'stratifiedAttribution.minimumStratumSize'],
  ['no-drift', { drift: null }, 'drift.ewmaLambda'],
  ['zero-lambda', { drift: { ewmaLambda: 0 } }, 'drift.ewmaLambda'],
  ['lambda-over-one', { drift: { ewmaLambda: 1.1 } }, 'drift.ewmaLambda'],
  ['negative-slack', { drift: { cusumSlack: -0.1 } }, 'drift.cusumSlack'],
  ['zero-threshold', { drift: { cusumThreshold: 0 } }, 'drift.cusumThreshold'],
  ['one-session', { drift: { minimumHistorySessions: 1 } }, 'drift.minimumHistorySessions'],
  ['half-a-session', { drift: { minimumHistorySessions: 2.5 } }, 'drift.minimumHistorySessions'],
  ['policy-before-counts', { drift: { minimumHistorySessions: 1 } }, 'drift.minimumHistorySessions', -1, 0],
  ['negative-trials', {}, 'assessRecurrence requires a non-negative integer trial', -1, 0],
  ['half-a-trial', {}, 'assessRecurrence requires a non-negative integer trial', 2.5, 1],
  ['no-trial-count', {}, 'assessRecurrence requires a non-negative integer trial', null, 0],
  ['negative-hits', {}, 'assessRecurrence requires 0 <= occurrences', 3, -1],
  ['half-a-hit', {}, 'assessRecurrence requires 0 <= occurrences', 3, 0.5],
  ['more-hits-than-trials', {}, 'assessRecurrence requires 0 <= occurrences', 3, 4],
];

/** One fault for each check, in the order the checks run. Each is also tried together with the next: the first speaks. */
const IN_ORDER = [
  'no-version', 'no-ratifier', 'bad-date', 'zero-prior-hits', 'zero-false-promotion', 'equal-rates', 'errors-sum-to-one',
  'mass-one', 'width-one', 'zero-concentration', 'zero-stratum', 'zero-lambda', 'negative-slack', 'zero-threshold', 'one-session',
];
const TWO_FAULTS = IN_ORDER.slice(1).map((second, index): readonly [string, Change, string] => {
  const [a, b] = [IN_ORDER[index], second].map((id) => REFUSED.find((r) => r[0] === id)!);
  const change: Record<string, unknown> = { ...a[1] };
  for (const [key, value] of Object.entries(b[1]!)) {
    change[key] = value && typeof value === 'object' ? { ...(change[key] as object), ...value } : value;
  }
  return [`${a[0]}, then ${b[0]}`, change, a[2]];
});
const ALL_REFUSED = [...REFUSED, ...TWO_FAULTS];

/** The gym priors and record lengths run (e) plans to use: K = 1 to 50, gym rate 0.2 to 0.8, 5 and 20 chances. */
const GRID: GoldenCase[] = [1, 2, 5, 10, 20, 50].flatMap((k) => [0.2, 0.5, 0.8].flatMap((rate) => [5, 20].flatMap(
  (trials) => [0, Math.round(trials * rate), trials].map((occurrences) => ({
    id: `grid-K${k}-rate${rate}-${occurrences}of${trials}`, fn: 'assessRecurrence', trials, occurrences,
    change: { recurrencePrior: { priorOccurrences: k * rate, priorNonOccurrences: k * (1 - rate) } },
  })))));

const CASES: GoldenCase[] = [
  ...NUMERIC.flatMap(([fn, list]) => list.map((args) => ({ id: `${fn}(${args.join(', ')})`, fn, args: [...args] }))),
  ...ASSESSED.map(([id, trials, occurrences, change]) => ({ id, fn: 'assessRecurrence', trials, occurrences, change })),
  ...ALL_REFUSED.map(([id, change, , trials = 4, occurrences = 2]) => ({ id, fn: 'assessRecurrence', trials, occurrences, change })),
  ...GRID,
];

function outcome(c: GoldenCase): { expected: unknown } | { error: string; kind: string } {
  try {
    if (c.args) return { expected: FUNCTIONS[c.fn](...(c.args as number[])) };
    return {
      expected: assessRecurrence(
        { trials: c.trials as number, occurrences: c.occurrences as number }, policyWith(c.change as Change),
      ),
    };
  } catch (error) {
    return { error: (error as Error).message, kind: (error as Error).name };
  }
}

const RESULTS = CASES.map((c) => ({ ...c, ...outcome(c) }));

function buildGolden(): string {
  const head = JSON.stringify({
    schema: 1,
    source: ['recurrence.ts', 'beta.ts', 'policy.ts'].map((name) => `apps/web/src/server/pilot/patterns/inference/${name}`),
    generatedBy: 'apps/web/src/server/pilot/patterns/inference/recurrenceGolden.test.ts',
    note: 'Parity fixtures: made-up counts, and policy values chosen to hit branches and boundaries. None is a ratified threshold. Parity proves equivalence on these inputs, not validity.',
    tolerance: { relative: 1e-12, absolute: 1e-12 },
    intervalTolerance: { relative: 1e-11, absolute: 1e-11 },
    largeTolerance: { relative: 1e-7, absolute: 1e-7 },
    policy: POLICY,
  }, null, 1);
  return `${head.slice(0, -2)},\n "cases": [\n${RESULTS.map((r) => `  ${JSON.stringify(r)}`).join(',\n')}\n ]\n}\n`;
}

describe('recurrence golden vectors', () => {
  const found = (id: string) => RESULTS.find((r) => r.id === id) as Record<string, unknown> | undefined;

  it('the committed golden file matches what the TypeScript computes', () => {
    const text = buildGolden();
    // Read before anything is written, and never written in CI, so this cannot pass by rewriting its own answer.
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it.each(ASSESSED.map(([id, , , , verdict]) => [id, verdict]))('%s: %s', (id, verdict) => {
    expect(found(id)?.expected).toMatchObject({ verdict });
  });

  it('the boundary cases sit on their boundary, on the side they claim', () => {
    const at = (id: string) => found(id)?.expected as Record<string, number | boolean>;
    expect(at('at-the-upper-boundary').logLikelihoodRatio).toBe(at('at-the-upper-boundary').upperBoundary);
    expect(at('at-the-lower-boundary').logLikelihoodRatio).toBe(at('at-the-lower-boundary').lowerBoundary);
    expect([at('just-too-wide').posteriorTooWide, at('exactly-as-wide-as-allowed').posteriorTooWide]).toEqual([true, false]);
    expect(found('regularizedIncompleteBeta(183500, 183500, 0.5)'))
      .toMatchObject({ kind: 'RangeError', error: 'Incomplete beta continued fraction failed to converge.' });
  });

  it('refuses exactly the cases that are there to be refused, with their message', () => {
    for (const [id, , message] of ALL_REFUSED) {
      expect({ id, error: String(found(id)?.error).slice(0, message.length) }).toEqual({ id, error: message });
    }
    const refused = RESULTS.filter((r) => 'error' in r && r.fn === 'assessRecurrence').map((r) => r.id);
    expect(refused).toEqual(ALL_REFUSED.map(([id]) => id));
    // Of the plain functions, only a wrong argument or the 301st step is refused.
    expect(RESULTS.filter((r) => 'error' in r && r.args).map((r) => r.id)).toEqual([
      'logGamma(0)', 'logGamma(-1)', 'logGamma()',
      'regularizedIncompleteBeta(0, 1, 0.5)', 'regularizedIncompleteBeta(1, 0, 0.5)', 'regularizedIncompleteBeta(1, 1, -0.1)',
      'regularizedIncompleteBeta(1, 1, 1.1)', 'regularizedIncompleteBeta(183500, 183500, 0.5)',
      'betaQuantile(2, 3, -0.1)', 'betaQuantile(2, 3, 1.1)', 'betaCredibleInterval(2, 3, 0)', 'betaCredibleInterval(2, 3, 1)',
    ]);
  });
});
