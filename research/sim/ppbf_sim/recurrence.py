"""Python twin of the recurrence model: the Beta posterior with a gym prior, and Wald's sequential test.

Source of truth, in apps/web/src/server/pilot/patterns/inference/: ``recurrence.ts`` (``assessRecurrence``),
``beta.ts`` (all of it) and ``policy.ts`` (``assertPatternInferencePolicy``). This module copies them line for
line; when the TypeScript changes, this changes to match. ``golden/recurrence.json`` proves the two agree.

In the app only tests pass an inference policy today, so nothing live uses this model.

Parity details that matter:

* Field names are the TypeScript's (camelCase), so the golden comparison is a plain structural compare.
* ``TypeError`` is raised as ``TypeError`` and ``RangeError`` as ``ValueError``, with the TypeScript's message.
* ``log``, ``exp`` and ``log1p`` come from each platform's own library and can differ in the last bit (``log(3)``
  does between Node 22 and Python). So numbers agree within the golden file's tolerance, not to the bit. The verdict
  does not hang on that bit: both sides count a boundary as reached within ``TIE_BAND``, times the boundary where that
  is above 1. ``posteriorTooWide`` has no such band. The credible interval and ``beta_quantile`` have a wider
  tolerance, because bisection stops at 1e-12: a last bit can move an end by about that much.
* Where JavaScript gives Infinity and Python would raise (a division by zero in ``log_gamma``, a too large ``exp``),
  ``_divide`` and ``_exp`` give Infinity too. ``exp`` was seen to overflow only at prior masses above 1e17, and no
  golden case reaches that.
* A last bit in a log grows with the shape parameters, prior and record together. Against the TypeScript, ``probabilityAboveNullRate`` was once
  1e-11 off at a prior mass of 10,000, and above about 1e14 one side can answer where the other refuses.
* The continued fraction gives up after 300 steps, as in the app, and the model then raises instead of answering.
  For Beta(a, a) at 0.5 the app refuses no whole a up to 100,000; from 104,265 some, from 200,000 almost all.
* A prior pseudo-count below about 5.5e-17 makes ``log_gamma`` infinite when it is the whole shape parameter. The
  app then answers with an interval of no width, and so does the twin: such a K must not be read as an answer.

Not copied: ``attribution.ts``, ``drift.ts`` and ``inferencePolicyParameters``, which the recurrence model does not
use. ``ratifiedAt`` is read as ``js_compat.parse_ms`` reads it, which refuses some dates JavaScript accepts. Counts
and policy must be dicts, and counts stay far below 2**53.
"""

from __future__ import annotations

import math

from .js_compat import _JS_WHITESPACE, is_integer, parse_ms

LANCZOS_G = 7
LANCZOS_COEFFICIENTS = (
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
)

CONTINUED_FRACTION_MAX_ITERATIONS = 300
CONTINUED_FRACTION_EPSILON = 3e-16
TINY = 1e-300
BISECTION_MAX_ITERATIONS = 200
BISECTION_TOLERANCE = 1e-12


def _is_finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _divide(numerator: float, denominator: float) -> float:
    """``/`` for a numerator that is not zero: JavaScript gives Infinity where Python raises."""
    if denominator == 0:
        return math.copysign(math.inf, numerator) * math.copysign(1, denominator)
    return numerator / denominator


def _exp(value: float) -> float:
    try:
        return math.exp(value)
    except OverflowError:
        return math.inf


# ---- beta.ts ----


def log_gamma(value) -> float:
    if not _is_finite(value) or value <= 0:
        raise ValueError("logGamma requires a positive finite argument.")
    x = value - 1
    series = LANCZOS_COEFFICIENTS[0]
    for index in range(1, len(LANCZOS_COEFFICIENTS)):
        series += _divide(LANCZOS_COEFFICIENTS[index], x + index)
    t = x + LANCZOS_G + 0.5
    return (0.5 * math.log(2 * math.pi)) + ((x + 0.5) * math.log(t)) - t + math.log(series)


def log_beta(a, b) -> float:
    return log_gamma(a) + log_gamma(b) - log_gamma(a + b)


def _beta_continued_fraction(a, b, x) -> float:
    qab = a + b
    qap = a + 1
    qam = a - 1

    c = 1
    d = 1 - ((qab * x) / qap)
    if abs(d) < TINY:
        d = TINY
    d = 1 / d
    result = d

    for m in range(1, CONTINUED_FRACTION_MAX_ITERATIONS + 1):
        m2 = 2 * m

        # Even step.
        numerator = (m * (b - m) * x) / ((qam + m2) * (a + m2))
        d = 1 + (numerator * d)
        if abs(d) < TINY:
            d = TINY
        c = 1 + (numerator / c)
        if abs(c) < TINY:
            c = TINY
        d = 1 / d
        result *= d * c

        # Odd step.
        numerator = -((a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
        d = 1 + (numerator * d)
        if abs(d) < TINY:
            d = TINY
        c = 1 + (numerator / c)
        if abs(c) < TINY:
            c = TINY
        d = 1 / d
        delta = d * c
        result *= delta

        if abs(delta - 1) < CONTINUED_FRACTION_EPSILON:
            return result

    raise ValueError("Incomplete beta continued fraction failed to converge.")


def regularized_incomplete_beta(a, b, x) -> float:
    if not _is_finite(a) or not _is_finite(b) or a <= 0 or b <= 0:
        raise ValueError("regularizedIncompleteBeta requires positive finite shape parameters.")
    if not _is_finite(x) or x < 0 or x > 1:
        raise ValueError("regularizedIncompleteBeta requires x in [0, 1].")
    if x == 0:
        return 0
    if x == 1:
        return 1

    front = _exp((a * math.log(x)) + (b * math.log1p(-x)) - log_beta(a, b))

    if x < (a + 1) / (a + b + 2):
        return (front * _beta_continued_fraction(a, b, x)) / a
    return 1 - ((_exp((b * math.log1p(-x)) + (a * math.log(x)) - log_beta(b, a))
                 * _beta_continued_fraction(b, a, 1 - x)) / b)


def beta_quantile(a, b, probability) -> float:
    if not _is_finite(probability) or probability < 0 or probability > 1:
        raise ValueError("betaQuantile requires a probability in [0, 1].")
    if probability == 0:
        return 0
    if probability == 1:
        return 1

    low = 0
    high = 1
    for _ in range(BISECTION_MAX_ITERATIONS):
        middle = (low + high) / 2
        if regularized_incomplete_beta(a, b, middle) < probability:
            low = middle
        else:
            high = middle
        if high - low < BISECTION_TOLERANCE:
            break
    return (low + high) / 2


def beta_credible_interval(a, b, mass) -> dict:
    if not _is_finite(mass) or mass <= 0 or mass >= 1:
        raise ValueError("betaCredibleInterval requires mass strictly between 0 and 1.")
    tail = (1 - mass) / 2
    lower = beta_quantile(a, b, tail)
    upper = beta_quantile(a, b, 1 - tail)
    return {"lower": lower, "upper": upper, "width": upper - lower, "mass": mass}


def beta_tail_above(a, b, threshold) -> float:
    return 1 - regularized_incomplete_beta(a, b, threshold)


# ---- policy.ts ----


def _is_positive_finite(value) -> bool:
    return _is_finite(value) and value > 0


def _is_strict_probability(value) -> bool:
    return _is_finite(value) and 0 < value < 1


def _has_text(value) -> bool:
    return isinstance(value, str) and bool(value.strip(_JS_WHITESPACE))


def assert_pattern_inference_policy(policy) -> None:
    if not isinstance(policy, dict):
        raise TypeError("INFERENCE_POLICY_MISSING: a pattern inference policy is required.")

    def part(name: str) -> dict:
        return policy[name] if isinstance(policy.get(name), dict) else {}

    if not _has_text(policy.get("policyVersion")):
        raise TypeError("Pattern inference policy requires a policyVersion.")
    if not _has_text(policy.get("ratifiedByAccountId")):
        raise TypeError("Pattern inference policy requires ratifiedByAccountId: an inference bar must be "
                        "attributable to a person.")
    if not math.isfinite(parse_ms(policy.get("ratifiedAt"))):
        raise TypeError("Pattern inference policy requires a valid ratifiedAt timestamp.")

    prior = part("recurrencePrior")
    if not _is_positive_finite(prior.get("priorOccurrences")) or not _is_positive_finite(prior.get("priorNonOccurrences")):
        raise TypeError("recurrencePrior requires positive pseudo-counts for both outcomes.")

    test = part("sequentialTest")
    if not all(_is_strict_probability(test.get(name))
               for name in ("nullRate", "alternativeRate", "falsePromotionRate", "missedPatternRate")):
        raise TypeError("sequentialTest rates must all be strictly between 0 and 1.")
    if test["alternativeRate"] <= test["nullRate"]:
        raise TypeError("sequentialTest is incoherent: alternativeRate must exceed nullRate, or the test has "
                        "nothing to discriminate.")
    if test["falsePromotionRate"] + test["missedPatternRate"] >= 1:
        raise TypeError("sequentialTest error rates must sum to less than 1.")

    width = part("posteriorWidth")
    if not _is_strict_probability(width.get("credibleMass")):
        raise TypeError("posteriorWidth.credibleMass must be strictly between 0 and 1.")
    if not _is_strict_probability(width.get("maximumCredibleWidth")):
        raise TypeError("posteriorWidth.maximumCredibleWidth must be strictly between 0 and 1.")

    strata = part("stratifiedAttribution")
    if not _is_positive_finite(strata.get("concentration")):
        raise TypeError("stratifiedAttribution.concentration must be positive.")
    if not is_integer(strata.get("minimumStratumSize")) or strata["minimumStratumSize"] < 1:
        raise TypeError("stratifiedAttribution.minimumStratumSize must be an integer of at least 1.")

    drift = part("drift")
    if not _is_finite(drift.get("ewmaLambda")) or drift["ewmaLambda"] <= 0 or drift["ewmaLambda"] > 1:
        raise TypeError("drift.ewmaLambda must be in (0, 1].")
    if not _is_finite(drift.get("cusumSlack")) or drift["cusumSlack"] < 0:
        raise TypeError("drift.cusumSlack must be zero or positive.")
    if not _is_positive_finite(drift.get("cusumThreshold")):
        raise TypeError("drift.cusumThreshold must be positive.")
    if not is_integer(drift.get("minimumHistorySessions")) or drift["minimumHistorySessions"] < 2:
        raise TypeError("drift.minimumHistorySessions must be at least 2: a single session cannot show a trend.")


# ---- recurrence.ts ----

TIE_BAND = 1e-9


def _tie_band(boundary: float) -> float:
    return TIE_BAND * max(1, abs(boundary))



def assess_recurrence(counts: dict, policy: dict) -> dict:
    assert_pattern_inference_policy(policy)

    trials, occurrences = counts.get("trials"), counts.get("occurrences")
    if not is_integer(trials) or trials < 0:
        raise TypeError("assessRecurrence requires a non-negative integer trial count.")
    if not is_integer(occurrences) or occurrences < 0 or occurrences > trials:
        raise TypeError("assessRecurrence requires 0 <= occurrences <= trials.")

    prior_occurrences = policy["recurrencePrior"]["priorOccurrences"]
    prior_non_occurrences = policy["recurrencePrior"]["priorNonOccurrences"]
    prior_mass = prior_occurrences + prior_non_occurrences

    posterior_alpha = prior_occurrences + occurrences
    posterior_beta = prior_non_occurrences + (trials - occurrences)
    posterior_mean = posterior_alpha / (posterior_alpha + posterior_beta)

    interval = beta_credible_interval(posterior_alpha, posterior_beta, policy["posteriorWidth"]["credibleMass"])

    test = policy["sequentialTest"]
    null_rate, alternative_rate = test["nullRate"], test["alternativeRate"]
    false_promotion_rate, missed_pattern_rate = test["falsePromotionRate"], test["missedPatternRate"]

    log_likelihood_ratio = 0 if trials == 0 else (
        (occurrences * math.log(alternative_rate / null_rate))
        + ((trials - occurrences) * math.log((1 - alternative_rate) / (1 - null_rate))))

    upper_boundary = math.log((1 - missed_pattern_rate) / false_promotion_rate)
    lower_boundary = math.log(missed_pattern_rate / (1 - false_promotion_rate))

    if trials == 0:
        verdict = "continue_observing"
    elif log_likelihood_ratio >= upper_boundary - _tie_band(upper_boundary):
        verdict = "promote"
    elif log_likelihood_ratio <= lower_boundary + _tie_band(lower_boundary):
        verdict = "reject"
    else:
        verdict = "continue_observing"

    return {
        "trials": trials,
        "occurrences": occurrences,
        "observedRate": None if trials == 0 else occurrences / trials,
        "priorRate": prior_occurrences / prior_mass,
        "posteriorMean": posterior_mean,
        "posteriorAlpha": posterior_alpha,
        "posteriorBeta": posterior_beta,
        "credibleInterval": interval,
        "shrinkageWeight": prior_mass / (prior_mass + trials),
        "probabilityAboveNullRate": beta_tail_above(posterior_alpha, posterior_beta, null_rate),
        "logLikelihoodRatio": log_likelihood_ratio,
        "upperBoundary": upper_boundary,
        "lowerBoundary": lower_boundary,
        "verdict": verdict,
        "posteriorTooWide": interval["width"] > policy["posteriorWidth"]["maximumCredibleWidth"],
    }
