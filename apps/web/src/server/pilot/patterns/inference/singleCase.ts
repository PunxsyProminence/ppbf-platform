/**
 * Single-case design statistics: did this intervention do anything?
 *
 * WHY n=1 NEEDS ITS OWN STATISTICS. There is no control group and there never
 * will be -- this gym has one of each athlete. The athlete before the
 * intervention is the only honest comparison to the athlete after it, which is
 * the single-case design premise. Group statistics borrowed for n=1 answer a
 * question nobody asked.
 *
 * THE FAILURE MODE THIS EXISTS TO PREVENT. `lessons.ts` currently decides
 * transfer and retention by counting: fewer occurrences after than before.
 * Counting cannot tell the difference between an intervention that worked and
 * a kid who was already improving on their own before anyone intervened. Credit
 * the coaching for a trend that was already underway and the record now says a
 * cue works when it does not -- which is how a drill outlives the evidence for
 * it and gets taught to the next kid. Every method here is chosen to make that
 * specific mistake visible:
 *
 *   * Tau-U subtracts the baseline trend from the phase difference, so an
 *     already-falling baseline cannot be cashed in as an effect.
 *   * The baseline stability check refuses outright when the pre-phase is
 *     trending too hard to serve as a comparison at all.
 *   * The exact Mann-Whitney null distribution is enumerated rather than
 *     approximated, because at five observations a normal approximation is
 *     fiction and this ladder does not ship fiction.
 *
 * NO CAUSAL CLAIM IS AVAILABLE HERE. An AB comparison on an uncontrolled
 * series supports "consistent with an effect" and nothing stronger. The verdict
 * vocabulary says exactly that, and the human authorization gate in
 * `lessons.ts` remains where it is.
 */

import { assertPatternInferencePolicy, type PatternInferencePolicy } from './policy';
import { tieBand } from './recurrence';

/**
 * Which way is better. A fault behaviour improves by becoming LESS frequent,
 * so the caller must say so -- inferring it from the data would mean deciding
 * that whichever direction the numbers moved was the desirable one.
 */
export type ImprovementDirection = 'decrease' | 'increase';

export type SingleCaseVerdict =
  | 'effect_supported'
  | 'no_effect_detected'
  | 'insufficient_evidence'
  | 'baseline_unstable';

export interface SingleCaseDesignPolicy {
  readonly policyVersion: string;
  readonly ratifiedByAccountId: string;
  readonly ratifiedAt: string;
  /** Sessions of pre-intervention record required before comparison is allowed. */
  readonly minimumBaselineObservations: number;
  readonly minimumTreatmentObservations: number;
  /** Nonoverlap (NAP) at or above which an effect is claimable. */
  readonly minimumNonoverlap: number;
  /** |Kendall tau| in the baseline above which the baseline cannot serve as one. */
  readonly maximumBaselineTrend: number;
  /** One-sided alpha for the exact test. */
  readonly significanceLevel: number;
}

export function assertSingleCaseDesignPolicy(policy: SingleCaseDesignPolicy): void {
  if (!policy || typeof policy !== 'object') {
    throw new TypeError('SCD_POLICY_MISSING: a single-case design policy is required.');
  }
  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    throw new TypeError('Single-case design policy requires a policyVersion.');
  }
  if (typeof policy.ratifiedByAccountId !== 'string' || !policy.ratifiedByAccountId.trim()) {
    throw new TypeError(
      'Single-case design policy requires ratifiedByAccountId: an effect bar must be attributable to a person.',
    );
  }
  if (typeof policy.ratifiedAt !== 'string' || !Number.isFinite(Date.parse(policy.ratifiedAt))) {
    throw new TypeError('Single-case design policy requires a valid ratifiedAt timestamp.');
  }
  if (!Number.isInteger(policy.minimumBaselineObservations) || policy.minimumBaselineObservations < 3) {
    throw new TypeError(
      'minimumBaselineObservations must be at least 3: two points cannot show whether a baseline is stable.',
    );
  }
  if (!Number.isInteger(policy.minimumTreatmentObservations) || policy.minimumTreatmentObservations < 3) {
    throw new TypeError('minimumTreatmentObservations must be at least 3.');
  }
  for (const [name, value] of [
    ['minimumNonoverlap', policy.minimumNonoverlap],
    ['maximumBaselineTrend', policy.maximumBaselineTrend],
    ['significanceLevel', policy.significanceLevel],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0 || value >= 1) {
      throw new TypeError(`${name} must be strictly between 0 and 1.`);
    }
  }
}

// ── nonparametric primitives ────────────────────────────────────────────────

/**
 * Kendall's tau over (index, value): the baseline's own trend.
 *
 * Rank-based rather than a fitted slope, because a slope assumes a functional
 * form that four session rates cannot support, and one outlying session would
 * swing it.
 */
export function kendallTau(values: readonly number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  let concordant = 0;
  let discordant = 0;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const difference = Math.sign(values[j] - values[i]);
      if (difference > 0) concordant += 1;
      else if (difference < 0) discordant += 1;
      // Ties contribute to neither, and stay in the denominator: a flat
      // stretch is evidence of stability, not missing evidence.
    }
  }
  return (concordant - discordant) / ((n * (n - 1)) / 2);
}

export interface NonoverlapResult {
  /** Nonoverlap of All Pairs, in [0,1]. 0.5 is chance. */
  readonly nap: number;
  /** Pairs favouring improvement, ties counted as half. */
  readonly improvedPairs: number;
  readonly totalPairs: number;
}

/**
 * NAP -- the share of baseline/treatment pairs in which the treatment session
 * was better. Equivalent to the AUC and to Mann-Whitney U, which is why the
 * exact test below can reuse the same statistic.
 */
export function nonoverlapOfAllPairs(
  baseline: readonly number[],
  treatment: readonly number[],
  direction: ImprovementDirection,
): NonoverlapResult {
  let improved = 0;
  for (const before of baseline) {
    for (const after of treatment) {
      const delta = direction === 'decrease' ? before - after : after - before;
      if (delta > 0) improved += 1;
      else if (delta === 0) improved += 0.5;
    }
  }
  const totalPairs = baseline.length * treatment.length;
  return Object.freeze({
    nap: totalPairs === 0 ? 0.5 : improved / totalPairs,
    improvedPairs: improved,
    totalPairs,
  });
}

/**
 * Tau-U with baseline-trend correction (Parker et al.).
 *
 * The numerator is the phase contrast MINUS the baseline's own drift, so an
 * athlete who was already improving before anyone intervened does not hand the
 * intervention credit for it. This is the single most important number in the
 * module.
 */
export function tauU(
  baseline: readonly number[],
  treatment: readonly number[],
  direction: ImprovementDirection,
): number {
  const sign = direction === 'decrease' ? -1 : 1;

  let phaseContrast = 0;
  for (const before of baseline) {
    for (const after of treatment) {
      phaseContrast += sign * Math.sign(after - before);
    }
  }

  let baselineDrift = 0;
  for (let i = 0; i < baseline.length; i += 1) {
    for (let j = i + 1; j < baseline.length; j += 1) {
      baselineDrift += sign * Math.sign(baseline[j] - baseline[i]);
    }
  }

  const denominator = (baseline.length * treatment.length)
    + ((baseline.length * (baseline.length - 1)) / 2);
  if (denominator === 0) return 0;
  return (phaseContrast - baselineDrift) / denominator;
}

/**
 * Exact one-sided p-value for Mann-Whitney U by enumerating the null
 * distribution.
 *
 * EXACT, NOT APPROXIMATE. The normal approximation needs roughly twenty per
 * phase to be trustworthy and this module's phases are five. Counting the
 * arrangements is cheap at these sizes and is correct at every size, so there
 * is no reason to approximate and every reason not to: an approximate p-value
 * at n=5 would be a confident-looking number with nothing behind it.
 *
 * VALID ONLY WITHOUT TIES. This is the null distribution of U over untied
 * data; with ties it is NOT reliably conservative (Hothorn, Hornik, van de Wiel
 * & Zeileis 2008; Mann & Whitney 1947 assume continuous data). The assessment
 * therefore uses exactConditionalMannWhitneyP below, which equals this function
 * whenever the pooled values are all distinct.
 */
export function exactMannWhitneyP(
  baselineSize: number,
  treatmentSize: number,
  improvedPairs: number,
): number {
  if (baselineSize === 0 || treatmentSize === 0) return 1;

  // counts[u] = number of arrangements yielding U = u, which is the Gaussian
  // binomial coefficient [m+n choose m]_q. Built as the product over i of
  // (1 - q^(n+i)) / (1 - q^i): the multiplication is a shifted subtraction and
  // the division is a strided prefix sum, both exact in integer arithmetic at
  // these sizes.
  const maximum = baselineSize * treatmentSize;
  const counts = new Float64Array(maximum + 1);
  counts[0] = 1;

  for (let i = 1; i <= baselineSize; i += 1) {
    const shift = treatmentSize + i;
    for (let u = maximum; u >= shift; u -= 1) counts[u] -= counts[u - shift];
    for (let u = i; u <= maximum; u += 1) counts[u] += counts[u - i];
  }

  let total = 0;
  for (let u = 0; u <= maximum; u += 1) total += counts[u];

  // P(U >= observed) under the null of no phase difference.
  //
  // A half-pair is floored; that is only meaningful for a caller that has
  // already ruled ties out. The assessment does not call this with ties.
  const threshold = Math.floor(improvedPairs);
  let atLeastObserved = 0;
  for (let u = threshold; u <= maximum; u += 1) atLeastObserved += counts[u];

  return total === 0 ? 1 : Math.min(1, atLeastObserved / total);
}

/**
 * Exact one-sided CONDITIONAL (permutation) p-value for Mann-Whitney U, ties
 * included.
 *
 * Given the pooled observed values, the null distribution of U is taken over
 * every way of assigning that multiset to the two phases (C(m+n, n) of them,
 * counted exactly, not enumerated one by one). U carries half credit for tied
 * pairs, exactly as in nonoverlapOfAllPairs, and p = P(U >= U_observed) in the
 * improvement direction. No approximation, no flooring: the observed U is
 * compared as a doubled integer, so a half pair is never rounded.
 *
 * Without ties this equals exactMannWhitneyP. With ties the untied null is the
 * wrong reference (it can understate p), so the null must be conditioned on the
 * ties actually present (Hothorn, Hornik, van de Wiel & Zeileis 2008, "Implementing
 * a class of permutation tests: the coin package"; Mann & Whitney 1947 assume
 * continuous data).
 *
 * Counting: walk the distinct pooled values from worst to best. At a value with
 * c copies, a of them going to treatment adds a * (baseline items already
 * placed) treatment-better pairs plus a * (c - a) / 2 tied pairs, and can be
 * chosen C(c, a) ways. State = (treatment items placed, doubled U).
 */
export function exactConditionalMannWhitneyP(
  baseline: readonly number[],
  treatment: readonly number[],
  direction: ImprovementDirection,
): number {
  const m = baseline.length;
  const n = treatment.length;
  if (m === 0 || n === 0) return 1;

  // Score so that larger is always better; -0 and 0 are one value (Map keys).
  const sign = direction === 'decrease' ? -1 : 1;
  const copies = new Map<number, number>();
  for (const value of [...baseline, ...treatment]) {
    const score = sign * value;
    copies.set(score, (copies.get(score) ?? 0) + 1);
  }
  const levels = [...copies.entries()].sort((x, y) => x[0] - y[0]).map(([, count]) => count);

  // Observed doubled U, from the same pair rule as nonoverlapOfAllPairs.
  let observedTwice = 0;
  for (const before of baseline) {
    for (const after of treatment) {
      const delta = sign * (after - before);
      if (delta > 0) observedTwice += 2;
      else if (delta === 0) observedTwice += 1;
    }
  }

  const maximumTwice = 2 * m * n;
  // ways[t][u] = arrangements placing t treatment items with doubled U = u.
  let ways: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(maximumTwice + 1).fill(0));
  ways[0][0] = 1;
  let placed = 0;

  for (const count of levels) {
    const choose: number[] = [1];
    for (let a = 1; a <= count; a += 1) choose.push((choose[a - 1] * (count - a + 1)) / a);

    const next: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(maximumTwice + 1).fill(0));
    for (let t = 0; t <= Math.min(n, placed); t += 1) {
      const baselinePlaced = placed - t;
      for (let u = 0; u <= maximumTwice; u += 1) {
        const here = ways[t][u];
        if (here === 0) continue;
        for (let a = 0; a <= count && t + a <= n; a += 1) {
          const gained = 2 * a * baselinePlaced + a * (count - a);
          const target = u + gained;
          if (target > maximumTwice) continue;
          next[t + a][target] += here * choose[a];
        }
      }
    }
    ways = next;
    placed += count;
  }

  let total = 0;
  let atLeastObserved = 0;
  for (let u = 0; u <= maximumTwice; u += 1) {
    total += ways[n][u];
    if (u >= observedTwice) atLeastObserved += ways[n][u];
  }
  return total === 0 ? 1 : Math.min(1, atLeastObserved / total);
}

// ── assessment ──────────────────────────────────────────────────────────────

export interface SingleCaseAssessment {
  readonly baselineSize: number;
  readonly treatmentSize: number;
  readonly baselineTrend: number;
  readonly baselineStable: boolean;
  readonly nonoverlap: NonoverlapResult;
  readonly tauU: number;
  readonly exactP: number;
  readonly verdict: SingleCaseVerdict;
  readonly reasons: readonly string[];
  readonly policyVersion: string;
}

/**
 * Compares a pre-intervention series against a post-intervention series.
 *
 * Both series are per-session rates the caller has already derived from
 * observations it admitted; nothing here reads storage or a clock.
 */
export function assessSingleCaseDesign(
  input: {
    readonly baseline: readonly number[];
    readonly treatment: readonly number[];
    readonly direction: ImprovementDirection;
  },
  policy: SingleCaseDesignPolicy,
): SingleCaseAssessment {
  assertSingleCaseDesignPolicy(policy);

  const { baseline, treatment, direction } = input;
  if (!Array.isArray(baseline) || !Array.isArray(treatment)) {
    throw new TypeError('assessSingleCaseDesign requires baseline and treatment series.');
  }
  if (direction !== 'decrease' && direction !== 'increase') {
    throw new TypeError(
      'assessSingleCaseDesign requires an explicit improvement direction: which way is better is not inferable from the data.',
    );
  }
  for (const value of [...baseline, ...treatment]) {
    if (!Number.isFinite(value)) {
      throw new TypeError('Series values must be finite numbers; absence is not a value.');
    }
  }

  const baselineTrend = kendallTau(baseline);
  const nonoverlap = nonoverlapOfAllPairs(baseline, treatment, direction);
  const effect = tauU(baseline, treatment, direction);
  const exactP = exactConditionalMannWhitneyP(baseline, treatment, direction);

  const reasons: string[] = [];
  let verdict: SingleCaseVerdict;

  if (baseline.length < policy.minimumBaselineObservations
    || treatment.length < policy.minimumTreatmentObservations) {
    reasons.push('SCD_PHASE_TOO_SHORT');
    verdict = 'insufficient_evidence';
  } else if (Math.abs(baselineTrend) > policy.maximumBaselineTrend) {
    // The athlete was already moving. Nothing after the intervention can be
    // separated from what was happening before it.
    reasons.push('SCD_BASELINE_UNSTABLE');
    verdict = 'baseline_unstable';
  } else if (exactP <= policy.significanceLevel && nonoverlap.nap >= policy.minimumNonoverlap) {
    verdict = 'effect_supported';
  } else {
    if (exactP > policy.significanceLevel) reasons.push('SCD_NOT_SIGNIFICANT');
    if (nonoverlap.nap < policy.minimumNonoverlap) reasons.push('SCD_NONOVERLAP_BELOW_POLICY');
    verdict = 'no_effect_detected';
  }

  return Object.freeze({
    baselineSize: baseline.length,
    treatmentSize: treatment.length,
    baselineTrend,
    baselineStable: Math.abs(baselineTrend) <= policy.maximumBaselineTrend,
    nonoverlap,
    tauU: effect,
    exactP,
    verdict,
    reasons: Object.freeze(reasons),
    policyVersion: policy.policyVersion,
  });
}

/** Re-exported so callers can hold one import for the inference lane. */
export type { PatternInferencePolicy };
export { assertPatternInferencePolicy };

// ── Conservative dual-criterion (lane L49; approved bar W4, W6) ─────────────
//
// Fisher, Kelley & Lomas (2003), as the approved research report describes it
// (W4): draw the baseline's mean line and its least-squares trend line, shift
// both by `shiftSd` baseline standard deviations in the direction of
// improvement, and count the after-lesson points beyond BOTH lines; the effect
// holds when that count is improbable for a coin flip (one-tailed binomial at
// `alpha`). Plus immediacy: the first `immediacyFirstPoints` after-points sit,
// on average, beyond the last as many baseline points (the report's "visible
// jump in the first 3 points", read as WWC's last-3-against-first-3
// comparison). The baseline trend screen (W6): the last three baseline points
// against the earlier ones by NAP; above the bar, the athlete was already
// improving and the lesson cannot take the credit.
//
// PPBF ADAPTATION, NOT A REPRODUCTION. Fisher, Kelley & Lomas (2003) Table 1
// (p. 399) needs 8 of 10 treatment points beyond both lines. PPBF instead uses
// the exact one-tailed binomial tail at the injected alpha, which at alpha
// 0.05 needs 9 of 10 (8 of 10 gives p = 0.0546875). The values come only from
// the injected policy. Fisher et al. computed the split-middle-style trend by
// least squares in their computerized study (pp. 394-395), so least squares
// here is not a departure from them.

export interface DualCriterionRule {
  readonly baselinePoints: number;
  readonly afterPoints: number;
  readonly shiftSd: number;
  readonly alpha: number;
  readonly immediacyFirstPoints: number;
  readonly baselineTrendScreenMaxNap: number;
}

export type DualCriterionVerdict = 'effect' | 'no_effect' | 'too_few_points' | 'baseline_already_improving';

export interface DualCriterionResult {
  readonly verdict: DualCriterionVerdict;
  readonly pointsBeyondBothLines: number;
  readonly afterPoints: number;
  /** One-tailed P(X >= pointsBeyondBothLines) for X ~ Binomial(afterPoints, 0.5). */
  readonly pValue: number | null;
  readonly immediacy: boolean | null;
  /** NAP of the last three baseline points against the earlier ones, toward improvement. */
  readonly baselineTrendNap: number | null;
}

/** P(X >= successes) for X ~ Binomial(trials, 0.5), exactly. */
export function binomialUpperTail(successes: number, trials: number): number {
  let tail = 0;
  let coefficient = 1;
  for (let k = 0; k <= trials; k += 1) {
    if (k > 0) coefficient = (coefficient * (trials - k + 1)) / k;
    if (k >= successes) tail += coefficient;
  }
  return tail / 2 ** trials;
}

export function conservativeDualCriterion(
  baseline: readonly number[],
  after: readonly number[],
  direction: ImprovementDirection,
  rule: DualCriterionRule,
): DualCriterionResult {
  const none = { pointsBeyondBothLines: 0, afterPoints: after.length, pValue: null, immediacy: null };
  // The screen compares the last three baseline points with the earlier ones,
  // so a baseline shorter than four cannot be screened at all.
  // The immediacy rule compares the last and first `immediacyFirstPoints`
  // points: a phase with fewer is too few, never a quietly smaller check
  // (ChatGPT review F8, 2026-12-20).
  if (
    baseline.length < Math.max(rule.baselinePoints, 4, rule.immediacyFirstPoints)
    || after.length < Math.max(rule.afterPoints, rule.immediacyFirstPoints)
  ) {
    return Object.freeze({ verdict: 'too_few_points' as const, ...none, baselineTrendNap: null });
  }
  const trendNap = nonoverlapOfAllPairs(baseline.slice(0, -3), baseline.slice(-3), direction).nap;
  if (trendNap > rule.baselineTrendScreenMaxNap) {
    return Object.freeze({ verdict: 'baseline_already_improving' as const, ...none, baselineTrendNap: trendNap });
  }

  const n = baseline.length;
  const mean = baseline.reduce((sum, value) => sum + value, 0) / n;
  const sd = Math.sqrt(baseline.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1));
  const xMean = (n - 1) / 2;
  const sxx = baseline.reduce((sum, _value, x) => sum + (x - xMean) ** 2, 0);
  const slope = baseline.reduce((sum, value, x) => sum + (x - xMean) * (value - mean), 0) / sxx;
  const shift = (direction === 'decrease' ? -1 : 1) * rule.shiftSd * sd;
  // A point on a line is not beyond it. The lines are averages of rounded rates, so an exact tie can come out a last bit to
  // either side: within tieBand of a line a point is on it. On 8.5 million made-up comparisons (5 to 18 classes before, 3 to 20
  // chances each) rounding was at most 6.2e-16, and no point truly off its line came nearer than 2e-7. Two averages of three
  // classes of up to 20 chances are equal or at least 3.0e-8 apart (worked out exactly).
  const beyond = (value: number, line: number) => (
    direction === 'decrease' ? value < line - tieBand(line) : value > line + tieBand(line));

  const pointsBeyondBothLines = after.filter((value, index) => {
    const trendLine = mean + slope * (n + index - xMean) + shift;
    return beyond(value, mean + shift) && beyond(value, trendLine);
  }).length;
  const pValue = binomialUpperTail(pointsBeyondBothLines, after.length);

  const k = Math.min(rule.immediacyFirstPoints, after.length, n);
  const lastBaseline = baseline.slice(-k).reduce((sum, value) => sum + value, 0) / k;
  const firstAfter = after.slice(0, k).reduce((sum, value) => sum + value, 0) / k;
  const immediacy = beyond(firstAfter, lastBaseline);

  return Object.freeze({
    verdict: pValue <= rule.alpha && immediacy ? ('effect' as const) : ('no_effect' as const),
    pointsBeyondBothLines,
    afterPoints: after.length,
    pValue,
    immediacy,
    baselineTrendNap: trendNap,
  });
}

// ── Ruling C: both tests must agree (Jason, 2026-12-20) ─────────────────────
//
// Owner ruling C, 2026-12-20 ("i choose C", relayed from the SHADOW
// algorithm-lane chat; to be recorded in docs/current/OWNER_DECISIONS.md):
// a suggestion or lesson "worked" only when the conservative dual criterion
// AND the Mann-Whitney + NAP test both say so. If they disagree, no effect is
// claimed.
//
// WHAT THIS IS. A composition of the two existing tests over the SAME series.
// It adds no new number and no new verdict word: the combined verdict is one
// of the existing SingleCaseVerdict values, and both tests' full results are
// kept beside it so a reviewer sees each one's answer and why.
//
//   - Either test abstains -> the combination abstains. "Too few points"
//     from either is insufficient_evidence; a baseline either test cannot use
//     (unstable trend, or already improving) is baseline_unstable. Too few
//     points is read first, as in assessSingleCaseDesign.
//   - Both say effect -> effect_supported. Nothing else is.
//   - Otherwise -> no_effect_detected. When exactly one of them said effect,
//     the reasons say SCD_TESTS_DISAGREE: no effect is CLAIMED, which is not
//     the same as one being ruled out.
//
// WHAT THIS IS NOT. A calibrated error rate. Requiring both to agree cannot
// raise the false-positive rate above either test's own on these inputs, and
// cannot add power (an intersection-union test); because both read the same
// points, the joint rate is NOT the product of the two. What the joint rate
// actually is on PPBF-style data, including under autocorrelation, is for the
// simulation lane to measure. The CDC here is the PPBF adaptation of Fisher,
// Kelley & Lomas (2003): least-squares trend (as in their computerized study,
// pp. 394-395), a baseline NAP screen and an exact binomial tail that needs 9
// of 10 at alpha 0.05 where their Table 1 (p. 399) needs 8 of 10; see the note
// above conservativeDualCriterion.

export interface RulingCAssessment {
  /** The combined verdict, in the existing single-case vocabulary. */
  readonly verdict: SingleCaseVerdict;
  /** Every reason either test gave, plus SCD_TESTS_DISAGREE when they split. */
  readonly reasons: readonly string[];
  /** Mann-Whitney + NAP, exactly as assessSingleCaseDesign returned it. */
  readonly singleCase: SingleCaseAssessment;
  /** The conservative dual criterion, exactly as conservativeDualCriterion returned it. */
  readonly dualCriterion: DualCriterionResult;
}

/**
 * Refuses a dual-criterion rule that is missing or cannot mean anything
 * (ChatGPT review F4). These are the bounds of the arithmetic, not policy:
 * which values to use is the ratified bar's to say, and nothing here supplies
 * one. alpha outside (0, 1) passes every tail or none; a negative or infinite
 * shift moves the criterion lines the wrong way or off the chart; point
 * counts must be whole and positive (immediacy averages over its first points,
 * so none divides by zero); NAP is a proportion, so its screen lies in [0, 1].
 */
export function assertDualCriterionRule(rule: DualCriterionRule): void {
  if (!rule || typeof rule !== 'object') {
    throw new TypeError('CDC_RULE_INVALID: a dual-criterion rule is required.');
  }
  for (const [name, value] of [
    ['baselinePoints', rule.baselinePoints],
    ['afterPoints', rule.afterPoints],
    ['immediacyFirstPoints', rule.immediacyFirstPoints],
  ] as const) {
    if (!Number.isInteger(value) || value < 1) {
      throw new TypeError(`CDC_RULE_INVALID: ${name} must be a whole number of points, at least 1.`);
    }
  }
  if (!Number.isFinite(rule.alpha) || rule.alpha <= 0 || rule.alpha >= 1) {
    throw new TypeError('CDC_RULE_INVALID: alpha must be strictly between 0 and 1.');
  }
  if (!Number.isFinite(rule.shiftSd) || rule.shiftSd < 0) {
    throw new TypeError('CDC_RULE_INVALID: shiftSd must be a finite number of standard deviations, not negative.');
  }
  if (!Number.isFinite(rule.baselineTrendScreenMaxNap) || rule.baselineTrendScreenMaxNap < 0 || rule.baselineTrendScreenMaxNap > 1) {
    throw new TypeError('CDC_RULE_INVALID: baselineTrendScreenMaxNap is a NAP, so it must lie between 0 and 1.');
  }
}

export function assessRulingC(
  input: { baseline: readonly number[]; treatment: readonly number[]; direction: ImprovementDirection },
  singleCasePolicy: SingleCaseDesignPolicy,
  dualCriterionRule: DualCriterionRule,
): RulingCAssessment {
  // A verdict from a rule that cannot mean anything is not half of an effect.
  assertDualCriterionRule(dualCriterionRule);
  const singleCase = assessSingleCaseDesign(input, singleCasePolicy);
  const dualCriterion = conservativeDualCriterion(input.baseline, input.treatment, input.direction, dualCriterionRule);

  const reasons: string[] = [...singleCase.reasons];
  if (dualCriterion.verdict === 'too_few_points') reasons.push('CDC_TOO_FEW_POINTS');
  if (dualCriterion.verdict === 'baseline_already_improving') reasons.push('CDC_BASELINE_ALREADY_IMPROVING');
  if (dualCriterion.verdict === 'no_effect') reasons.push('CDC_NO_EFFECT');

  let verdict: SingleCaseVerdict;
  if (singleCase.verdict === 'insufficient_evidence' || dualCriterion.verdict === 'too_few_points') {
    verdict = 'insufficient_evidence';
  } else if (singleCase.verdict === 'baseline_unstable' || dualCriterion.verdict === 'baseline_already_improving') {
    verdict = 'baseline_unstable';
  } else if (singleCase.verdict === 'effect_supported' && dualCriterion.verdict === 'effect') {
    verdict = 'effect_supported';
  } else {
    verdict = 'no_effect_detected';
    if (singleCase.verdict === 'effect_supported' || dualCriterion.verdict === 'effect') {
      reasons.push('SCD_TESTS_DISAGREE');
    }
  }

  return Object.freeze({
    verdict,
    reasons: Object.freeze(reasons),
    singleCase,
    dualCriterion,
  });
}
