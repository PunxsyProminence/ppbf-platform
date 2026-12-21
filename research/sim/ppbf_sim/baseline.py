"""Python twin of the stored personal baseline (formula MVP-09's snapshot).

Source of truth: apps/web/src/server/pilot/formulas/baseline.ts
(``buildPersonalBaselineSnapshot``), with ``mean`` and ``sampleStandardDeviation``
from formulas/primitives.ts and the day-window policy test from formulas/engine.ts.

Not copied: ``calculationKey`` (a hash of the inputs: identity, not statistics) and
``formulaVersion`` (read from the formula registry). The golden file leaves both out.
Not covered yet: ``calculatePersonalBaselineComparison`` (the raw and standardized
change against this baseline).

Squares are ``d * d`` and sums are explicit left-to-right loops (see single_case.py).
Refusals raise ``TypeError`` with the TypeScript message.
"""

from __future__ import annotations

import math

from .js_compat import is_integer, js_number, parse_ms

_DAY_MS = 24 * 60 * 60 * 1000


def _is_day_window(policy) -> bool:
    return "windowDays" in policy


def _day_window_policy_is_valid(policy) -> bool:
    return (
        bool(policy["metricKey"].strip())
        and is_integer(policy["windowDays"])
        and 1 <= policy["windowDays"] <= 366
        and is_integer(policy["minimumHistory"])
        and policy["minimumHistory"] >= 2
        and is_integer(policy["adequateHistory"])
        and policy["adequateHistory"] >= policy["minimumHistory"]
        and math.isfinite(policy["sdFloor"])
        and policy["sdFloor"] > 0
    )


def _mean(values):
    total = 0.0
    for value in values:
        total = total + value
    result = total / len(values)
    return result if math.isfinite(result) else None


def _sample_sd(values):
    average = _mean(values)
    if average is None:
        return None
    total = 0.0
    for value in values:
        d = value - average
        total = total + d * d
    result = math.sqrt(total / (len(values) - 1)) if math.isfinite(total) else math.inf
    return result if math.isfinite(result) else None


def build_personal_baseline_snapshot(arg) -> dict:
    policy = arg["policy"]
    effective_at = arg.get("effectiveAt")
    day_window = policy if _is_day_window(policy) else None
    if day_window:
        policy_is_valid = (
            _day_window_policy_is_valid(day_window)
            and effective_at is not None
            and math.isfinite(parse_ms(effective_at))
        )
    else:
        policy_is_valid = (
            bool(policy["metricKey"].strip())
            and is_integer(policy["windowSize"])
            and 8 <= policy["windowSize"] <= 12
            and policy["minimumHistory"] == 4
            and is_integer(policy["adequateHistory"])
            and policy["adequateHistory"] >= 8
            and policy["adequateHistory"] <= policy["windowSize"]
        )
    if (
        not arg["organizationId"].strip()
        or not arg["athleteId"].strip()
        or not arg["unit"]
        or not policy["policyVersion"].strip()
        or not policy_is_valid
    ):
        raise TypeError("Invalid personal baseline policy.")

    ordered = sorted(arg["history"], key=lambda o: parse_ms(o["observedAt"]))
    if day_window:
        window_start = parse_ms(effective_at) - day_window["windowDays"] * _DAY_MS
        selected = [o for o in ordered if parse_ms(o["observedAt"]) > window_start]
    else:
        selected = ordered[-int(policy["windowSize"]):]
    unit = arg["unit"]
    for o in selected:
        value = o.get("value")
        if (
            o["organizationId"] != arg["organizationId"]
            or o["athleteId"] != arg["athleteId"]
            or o["kind"] != "numeric"
            or o["unit"] != unit
            or (o.get("dimensions") or {}).get("metricKey") != policy["metricKey"]
            or value is None
            or not math.isfinite(js_number(value))
            or not math.isfinite(parse_ms(o["observedAt"]))
        ):
            raise TypeError("Baseline history contains an invalid or out-of-scope observation.")

    if len(selected) < policy["minimumHistory"]:
        history_status = "insufficient_history"
    elif len(selected) < policy["adequateHistory"]:
        history_status = "building"
    else:
        history_status = "adequate"
    values = [o["value"] for o in selected]
    average = None
    sample_sd = None
    if history_status != "insufficient_history":
        average = _mean(values)
        if average is None:
            raise TypeError("Unable to calculate baseline mean: NON_FINITE_VALUE")
        sample_sd = _sample_sd(values)
        if sample_sd is None:
            raise TypeError("Unable to calculate baseline sample SD: NON_FINITE_VALUE")

    if day_window:
        parameters = {
            "metricKey": policy["metricKey"],
            "windowDays": policy["windowDays"],
            "minimumHistory": policy["minimumHistory"],
            "adequateHistory": policy["adequateHistory"],
            "sdFloor": policy["sdFloor"],
        }
    else:
        parameters = {
            "metricKey": policy["metricKey"],
            "windowSize": policy["windowSize"],
            "minimumHistory": policy["minimumHistory"],
            "adequateHistory": policy["adequateHistory"],
        }
    observation_ids = [o["observationId"] for o in selected]
    if effective_at is None:
        effective_at = selected[-1]["observedAt"] if selected else "1970-01-01T00:00:00.000Z"
    if not math.isfinite(parse_ms(effective_at)):
        raise TypeError("Invalid personal baseline effective timestamp.")

    return {
        "organizationId": arg["organizationId"],
        "athleteId": arg["athleteId"],
        "formulaId": "MVP-09",
        "metricKey": policy["metricKey"],
        "unit": unit,
        "policyVersion": policy["policyVersion"],
        "parameters": parameters,
        "windowSize": policy["windowDays"] if day_window else policy["windowSize"],
        "historyStatus": history_status,
        "baselineMean": average,
        "baselineSampleSd": sample_sd,
        "observationIds": observation_ids,
        "effectiveAt": effective_at,
    }
