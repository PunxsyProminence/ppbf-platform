"""Python twins of the single-case verdict tests.

Source of truth: apps/web/src/server/pilot/patterns/inference/singleCase.ts.
This module copies it line for line so the simulation lane can run the same
verdicts on synthetic series. It is not a second implementation to improve
on: when the TypeScript changes, this changes to match, and the golden vectors
in research/sim/golden/single_case_verdicts.json prove the two agree.

Parity details that matter:

* Sums are plain left-to-right loops. Python 3.12+ ``sum()`` on floats uses
  compensated summation, which JavaScript's ``reduce`` does not, so ``sum()``
  would drift from the TypeScript in the last bits.
* Return values are dicts with the TypeScript field names (camelCase), so the
  golden comparison is a plain structural compare.
* Squares are written ``d * d``. V8 computes ``d ** 2`` as ``d * d``;
  CPython's ``d ** 2`` can differ from that in the last bit (ChatGPT review F1).
* A point within ``_tie_band`` of a criterion line, or two averages of three
  that near, are a tie, as in the TypeScript: no last bit decides one (pinned
  by the ``*-square-rounding*`` and ``*-the-band*`` vectors).
* Point counts that arrive as whole floats (3.0) are used as integers, as
  JavaScript does; Python refuses a float slice index or range bound.
* Refusals raise ``TypeError`` with the TypeScript message, word for word.

Known difference: ``ratifiedAt`` must be a full ECMAScript date-time string
(``YYYY-MM-DDTHH:MM:SS[.sss](Z|+HH:MM)``) naming a real calendar time.
JavaScript's ``Date.parse`` accepts every such string and also others (a date
alone, ``2026-02-30``, ``24:00``, free text), so the twin refuses some dates
the TypeScript accepts and never accepts one it refuses. Policies in this lane
use full UTC timestamps.
"""

from __future__ import annotations

import math
import re
from datetime import datetime

from .recurrence import _tie_band

# The offset is range-checked here: fromisoformat would read "+00:60" as an hour,
# where JavaScript refuses it (ChatGPT review F5).
_ES_DATE_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)")


def _is_finite_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _is_integer(value) -> bool:
    return _is_finite_number(value) and float(value).is_integer()


def _count(value):
    # JavaScript has one number type: 3.0 is 3. Python needs an int to index or loop.
    return int(value) if isinstance(value, float) and value.is_integer() else value


def _sign(value: float) -> int:
    return (value > 0) - (value < 0)


def _total(values) -> float:
    total = 0
    for value in values:
        total = total + value
    return total


def _non_empty_string(value) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _readable_timestamp(value) -> bool:
    if not isinstance(value, str) or not _ES_DATE_TIME.fullmatch(value):
        return False
    try:
        datetime.fromisoformat(value)
    except ValueError:
        return False
    return True


def assert_single_case_design_policy(policy) -> None:
    if not isinstance(policy, dict):
        raise TypeError("SCD_POLICY_MISSING: a single-case design policy is required.")
    if not _non_empty_string(policy.get("policyVersion")):
        raise TypeError("Single-case design policy requires a policyVersion.")
    if not _non_empty_string(policy.get("ratifiedByAccountId")):
        raise TypeError(
            "Single-case design policy requires ratifiedByAccountId: an effect bar must be attributable to a person."
        )
    if not _readable_timestamp(policy.get("ratifiedAt")):
        raise TypeError("Single-case design policy requires a valid ratifiedAt timestamp.")
    baseline_minimum = policy.get("minimumBaselineObservations")
    if not _is_integer(baseline_minimum) or baseline_minimum < 3:
        raise TypeError(
            "minimumBaselineObservations must be at least 3: two points cannot show whether a baseline is stable."
        )
    treatment_minimum = policy.get("minimumTreatmentObservations")
    if not _is_integer(treatment_minimum) or treatment_minimum < 3:
        raise TypeError("minimumTreatmentObservations must be at least 3.")
    for name in ("minimumNonoverlap", "maximumBaselineTrend", "significanceLevel"):
        value = policy.get(name)
        if not _is_finite_number(value) or value <= 0 or value >= 1:
            raise TypeError(f"{name} must be strictly between 0 and 1.")


def kendall_tau(values) -> float:
    n = len(values)
    if n < 2:
        return 0
    concordant = 0
    discordant = 0
    for i in range(n):
        for j in range(i + 1, n):
            difference = _sign(values[j] - values[i])
            if difference > 0:
                concordant += 1
            elif difference < 0:
                discordant += 1
    return (concordant - discordant) / ((n * (n - 1)) / 2)


def nonoverlap_of_all_pairs(baseline, treatment, direction) -> dict:
    improved = 0
    for before in baseline:
        for after in treatment:
            delta = before - after if direction == "decrease" else after - before
            if delta > 0:
                improved += 1
            elif delta == 0:
                improved += 0.5
    total_pairs = len(baseline) * len(treatment)
    return {
        "nap": 0.5 if total_pairs == 0 else improved / total_pairs,
        "improvedPairs": improved,
        "totalPairs": total_pairs,
    }


def tau_u(baseline, treatment, direction) -> float:
    sign = -1 if direction == "decrease" else 1
    phase_contrast = 0
    for before in baseline:
        for after in treatment:
            phase_contrast += sign * _sign(after - before)
    baseline_drift = 0
    for i in range(len(baseline)):
        for j in range(i + 1, len(baseline)):
            baseline_drift += sign * _sign(baseline[j] - baseline[i])
    denominator = (len(baseline) * len(treatment)) + ((len(baseline) * (len(baseline) - 1)) / 2)
    if denominator == 0:
        return 0
    return (phase_contrast - baseline_drift) / denominator


def exact_mann_whitney_p(baseline_size, treatment_size, improved_pairs) -> float:
    baseline_size, treatment_size = _count(baseline_size), _count(treatment_size)
    if baseline_size == 0 or treatment_size == 0:
        return 1
    maximum = baseline_size * treatment_size
    counts = [0.0] * (maximum + 1)
    counts[0] = 1.0
    for i in range(1, baseline_size + 1):
        shift = treatment_size + i
        for u in range(maximum, shift - 1, -1):
            counts[u] -= counts[u - shift]
        for u in range(i, maximum + 1):
            counts[u] += counts[u - i]
    total = _total(counts)
    threshold = math.floor(improved_pairs)
    at_least_observed = _total(counts[u] for u in range(threshold, maximum + 1))
    return 1 if total == 0 else min(1, at_least_observed / total)


def exact_conditional_mann_whitney_p(baseline, treatment, direction) -> float:
    """Exact one-sided conditional (permutation) p for U, ties included.

    Null = every assignment of the pooled values to the two phases; U gives half
    credit to tied pairs; p = P(U >= observed) in the improvement direction.
    Counted exactly over distinct values (state: treatment items placed, doubled
    U); the observed doubled U is compared as an integer, never rounded.
    """
    m, n = len(baseline), len(treatment)
    if m == 0 or n == 0:
        return 1
    sign = -1 if direction == "decrease" else 1
    copies: dict = {}
    for value in [*baseline, *treatment]:
        score = sign * value
        copies[score] = copies.get(score, 0) + 1
    levels = [copies[score] for score in sorted(copies)]

    observed_twice = 0
    for before in baseline:
        for after in treatment:
            delta = sign * (after - before)
            if delta > 0:
                observed_twice += 2
            elif delta == 0:
                observed_twice += 1

    maximum_twice = 2 * m * n
    ways = [[0] * (maximum_twice + 1) for _ in range(n + 1)]
    ways[0][0] = 1
    placed = 0
    for count in levels:
        choose = [1]
        for a in range(1, count + 1):
            choose.append(choose[a - 1] * (count - a + 1) // a)
        following = [[0] * (maximum_twice + 1) for _ in range(n + 1)]
        for t in range(min(n, placed) + 1):
            baseline_placed = placed - t
            for u in range(maximum_twice + 1):
                here = ways[t][u]
                if here == 0:
                    continue
                for a in range(count + 1):
                    if t + a > n:
                        break
                    target = u + 2 * a * baseline_placed + a * (count - a)
                    if target > maximum_twice:
                        continue
                    following[t + a][target] += here * choose[a]
        ways = following
        placed += count

    total = 0
    at_least_observed = 0
    for u in range(maximum_twice + 1):
        total += ways[n][u]
        if u >= observed_twice:
            at_least_observed += ways[n][u]
    return 1 if total == 0 else min(1, at_least_observed / total)


def assess_single_case_design(inputs: dict, policy: dict) -> dict:
    assert_single_case_design_policy(policy)
    baseline = inputs.get("baseline")
    treatment = inputs.get("treatment")
    direction = inputs.get("direction")
    if not isinstance(baseline, list) or not isinstance(treatment, list):
        raise TypeError("assessSingleCaseDesign requires baseline and treatment series.")
    if direction not in ("decrease", "increase"):
        raise TypeError(
            "assessSingleCaseDesign requires an explicit improvement direction: "
            "which way is better is not inferable from the data."
        )
    for value in [*baseline, *treatment]:
        if not _is_finite_number(value):
            raise TypeError("Series values must be finite numbers; absence is not a value.")

    baseline_trend = kendall_tau(baseline)
    nonoverlap = nonoverlap_of_all_pairs(baseline, treatment, direction)
    effect = tau_u(baseline, treatment, direction)
    exact_p = exact_conditional_mann_whitney_p(baseline, treatment, direction)

    reasons: list[str] = []
    if (len(baseline) < policy["minimumBaselineObservations"]
            or len(treatment) < policy["minimumTreatmentObservations"]):
        reasons.append("SCD_PHASE_TOO_SHORT")
        verdict = "insufficient_evidence"
    elif abs(baseline_trend) > policy["maximumBaselineTrend"]:
        reasons.append("SCD_BASELINE_UNSTABLE")
        verdict = "baseline_unstable"
    elif exact_p <= policy["significanceLevel"] and nonoverlap["nap"] >= policy["minimumNonoverlap"]:
        verdict = "effect_supported"
    else:
        if exact_p > policy["significanceLevel"]:
            reasons.append("SCD_NOT_SIGNIFICANT")
        if nonoverlap["nap"] < policy["minimumNonoverlap"]:
            reasons.append("SCD_NONOVERLAP_BELOW_POLICY")
        verdict = "no_effect_detected"

    return {
        "baselineSize": len(baseline),
        "treatmentSize": len(treatment),
        "baselineTrend": baseline_trend,
        "baselineStable": abs(baseline_trend) <= policy["maximumBaselineTrend"],
        "nonoverlap": nonoverlap,
        "tauU": effect,
        "exactP": exact_p,
        "verdict": verdict,
        "reasons": reasons,
        "policyVersion": policy["policyVersion"],
    }


def binomial_upper_tail(successes, trials) -> float:
    trials = _count(trials)
    tail = 0
    coefficient = 1
    for k in range(trials + 1):
        if k > 0:
            coefficient = (coefficient * (trials - k + 1)) / k
        if k >= successes:
            tail += coefficient
    return tail / 2 ** trials


def _mean(values) -> float:
    return _total(values) / len(values)


def conservative_dual_criterion(baseline, after, direction, rule: dict) -> dict:
    none = {"pointsBeyondBothLines": 0, "afterPoints": len(after), "pValue": None, "immediacy": None}
    if (len(baseline) < max(rule["baselinePoints"], 4, rule["immediacyFirstPoints"])
            or len(after) < max(rule["afterPoints"], rule["immediacyFirstPoints"])):
        return {"verdict": "too_few_points", **none, "baselineTrendNap": None}
    trend_nap = nonoverlap_of_all_pairs(baseline[:-3], baseline[-3:], direction)["nap"]
    if trend_nap > rule["baselineTrendScreenMaxNap"]:
        return {"verdict": "baseline_already_improving", **none, "baselineTrendNap": trend_nap}

    n = len(baseline)
    mean = _total(baseline) / n
    sd = math.sqrt(_total((value - mean) * (value - mean) for value in baseline) / (n - 1))
    x_mean = (n - 1) / 2
    sxx = _total((x - x_mean) * (x - x_mean) for x in range(n))
    slope = _total((x - x_mean) * (value - mean) for x, value in enumerate(baseline)) / sxx
    shift = (-1 if direction == "decrease" else 1) * rule["shiftSd"] * sd

    def beyond(value, line):
        return value < line - _tie_band(line) if direction == "decrease" else value > line + _tie_band(line)

    points_beyond_both_lines = 0
    for index, value in enumerate(after):
        trend_line = mean + slope * (n + index - x_mean) + shift
        if beyond(value, mean + shift) and beyond(value, trend_line):
            points_beyond_both_lines += 1
    p_value = binomial_upper_tail(points_beyond_both_lines, len(after))

    k = _count(min(rule["immediacyFirstPoints"], len(after), n))
    last_baseline = _mean(baseline[-k:])
    first_after = _mean(after[:k])
    immediacy = beyond(first_after, last_baseline)

    return {
        "verdict": "effect" if p_value <= rule["alpha"] and immediacy else "no_effect",
        "pointsBeyondBothLines": points_beyond_both_lines,
        "afterPoints": len(after),
        "pValue": p_value,
        "immediacy": immediacy,
        "baselineTrendNap": trend_nap,
    }


def assert_dual_criterion_rule(rule) -> None:
    if not isinstance(rule, dict):
        raise TypeError("CDC_RULE_INVALID: a dual-criterion rule is required.")
    for name in ("baselinePoints", "afterPoints", "immediacyFirstPoints"):
        value = rule.get(name)
        if not _is_integer(value) or value < 1:
            raise TypeError(f"CDC_RULE_INVALID: {name} must be a whole number of points, at least 1.")
    alpha = rule.get("alpha")
    if not _is_finite_number(alpha) or alpha <= 0 or alpha >= 1:
        raise TypeError("CDC_RULE_INVALID: alpha must be strictly between 0 and 1.")
    shift_sd = rule.get("shiftSd")
    if not _is_finite_number(shift_sd) or shift_sd < 0:
        raise TypeError("CDC_RULE_INVALID: shiftSd must be a finite number of standard deviations, not negative.")
    screen = rule.get("baselineTrendScreenMaxNap")
    if not _is_finite_number(screen) or screen < 0 or screen > 1:
        raise TypeError("CDC_RULE_INVALID: baselineTrendScreenMaxNap is a NAP, so it must lie between 0 and 1.")


def assess_ruling_c(inputs: dict, single_case_policy: dict, dual_criterion_rule: dict) -> dict:
    assert_dual_criterion_rule(dual_criterion_rule)
    single_case = assess_single_case_design(inputs, single_case_policy)
    dual = conservative_dual_criterion(inputs["baseline"], inputs["treatment"], inputs["direction"], dual_criterion_rule)

    reasons = list(single_case["reasons"])
    if dual["verdict"] == "too_few_points":
        reasons.append("CDC_TOO_FEW_POINTS")
    if dual["verdict"] == "baseline_already_improving":
        reasons.append("CDC_BASELINE_ALREADY_IMPROVING")
    if dual["verdict"] == "no_effect":
        reasons.append("CDC_NO_EFFECT")

    if single_case["verdict"] == "insufficient_evidence" or dual["verdict"] == "too_few_points":
        verdict = "insufficient_evidence"
    elif single_case["verdict"] == "baseline_unstable" or dual["verdict"] == "baseline_already_improving":
        verdict = "baseline_unstable"
    elif single_case["verdict"] == "effect_supported" and dual["verdict"] == "effect":
        verdict = "effect_supported"
    else:
        verdict = "no_effect_detected"
        if single_case["verdict"] == "effect_supported" or dual["verdict"] == "effect":
            reasons.append("SCD_TESTS_DISAGREE")

    return {"verdict": verdict, "reasons": reasons, "singleCase": single_case, "dualCriterion": dual}
