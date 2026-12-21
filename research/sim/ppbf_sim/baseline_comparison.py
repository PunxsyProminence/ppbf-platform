"""Python twin of formula MVP-09: a new value against the athlete's own baseline.

Source of truth: apps/web/src/server/pilot/formulas/engine.ts
(``calculatePersonalBaselineComparison``, ``commonValidation``, ``stateFor``,
``unavailableResults``), with ``mean``, ``sampleStandardDeviation`` and
``standardizedChange`` from formulas/primitives.ts. It returns the two outputs
(raw change, standardized change) projected to the fields that carry the answer:
output key, unit, value, state, hard blocks, warnings, unavailable reason and the
input observation ids. Hashes, provenance and the quality block are left out.

Squares are ``d * d`` and sums are explicit left-to-right loops (see single_case.py).
"""

from __future__ import annotations

import math

from .baseline import _day_window_policy_is_valid, _mean, _sample_sd
from .js_compat import is_integer, parse_ms

_DAY_MS = 24 * 60 * 60 * 1000


def _dedupe(values):
    seen = []
    for value in values:
        if value not in seen:
            seen.append(value)
    return seen


def _common_validation(observations):
    hard, warnings = [], []
    if len({o["organizationId"] for o in observations}) > 1:
        hard.append("ORGANIZATION_SCOPE_MISMATCH")
    if len({o["athleteId"] for o in observations}) > 1:
        hard.append("ATHLETE_SCOPE_MISMATCH")
    for o in observations:
        if not math.isfinite(parse_ms(o["observedAt"])):
            hard.append("INVALID_TIMESTAMP")
        quality = o["source"]["quality"]
        if quality == "failed":
            hard.append("SOURCE_QUALITY_FAIL")
        elif quality == "low":
            warnings.append("SOURCE_QUALITY_WARNING")
        if o["source"]["type"] in ("manual", "coach_tag", "imported"):
            warnings.append("FALLBACK_SOURCE_USED")
        value = o.get("value")
        if value is not None and not math.isfinite(value):
            hard.append("NON_FINITE_VALUE")
    return _dedupe(hard), _dedupe(warnings)


def _dimension_string(observation, key):
    value = (observation.get("dimensions") or {}).get(key)
    return value.strip() if isinstance(value, str) and value.strip() else None


def _state_for(hard, warnings):
    if hard:
        return "invalid"
    return "warning" if warnings else "valid"


def calculate_personal_baseline_comparison(arg) -> list:
    current, history, policy = arg["current"], arg["history"], arg["policy"]
    policy_version = arg["policyVersion"]
    day_window = policy if "windowDays" in policy else None
    current_ms = parse_ms(current["observedAt"])
    if day_window:
        window_start = current_ms - day_window["windowDays"] * _DAY_MS
        selected = [o for o in history if parse_ms(o["observedAt"]) > window_start]
    else:
        selected = history[-int(policy["windowSize"]):]
    observations = [*selected, current]
    outputs = [("raw_change", current["unit"]), ("standardized_change", "ratio")]
    ids = [o["observationId"] for o in observations]

    hard, warnings = _common_validation(observations)
    hard = list(hard)
    if day_window:
        policy_is_valid = _day_window_policy_is_valid(day_window)
    else:
        policy_is_valid = (
            bool(policy["metricKey"].strip())
            and is_integer(policy["windowSize"]) and 8 <= policy["windowSize"] <= 12
            and policy["minimumHistory"] == 4
            and is_integer(policy["adequateHistory"]) and policy["adequateHistory"] >= 8
            and policy["adequateHistory"] <= policy["windowSize"]
        )
    if not (len(policy_version.strip()) > 0 and len(policy_version) <= 120) or not policy_is_valid:
        hard.append("INVALID_POLICY")
    for o in observations:
        if o["kind"] != "numeric":
            hard.append("OBSERVATION_KIND_MISMATCH")
        if o["unit"] != current["unit"]:
            hard.append("UNIT_MISMATCH")
        if _dimension_string(o, "metricKey") != policy["metricKey"]:
            hard.append("DIMENSION_MISMATCH")
        if o.get("value") is None:
            hard.append("INSUFFICIENT_DATA")
    chronological = all(
        not (parse_ms(selected[i]["observedAt"]) < parse_ms(selected[i - 1]["observedAt"])) for i in range(1, len(selected))
    )
    if not chronological:
        hard.append("OBSERVATIONS_NOT_CHRONOLOGICAL")
    if any(parse_ms(o["observedAt"]) >= current_ms for o in selected):
        hard.append("OBSERVATIONS_NOT_CHRONOLOGICAL")
    if len(selected) < policy["minimumHistory"]:
        hard.append("INSUFFICIENT_HISTORY")
    hard = _dedupe(hard)

    def result(key, unit, value, state, blocks, warn, reason):
        return {
            "outputKey": key, "unit": unit, "value": value, "state": state,
            "hardBlocks": blocks, "warnings": warn, "unavailableReason": reason, "inputObservationIds": ids,
        }

    def unavailable(state, blocks):
        return [result(k, u, None, state, blocks, warnings, blocks[0] if blocks else "INSUFFICIENT_DATA") for k, u in outputs]

    if hard:
        state = "insufficient" if ("INSUFFICIENT_HISTORY" in hard or "INSUFFICIENT_DATA" in hard) else "invalid"
        return unavailable(state, hard)

    values = [o["value"] for o in selected]
    baseline_mean = _mean(values)
    baseline_sd = _sample_sd(values) if baseline_mean is not None else None
    if baseline_mean is None or baseline_sd is None:
        return unavailable("invalid", ["NON_FINITE_VALUE"])

    if len(selected) < policy["adequateHistory"]:
        warnings = _dedupe([*warnings, "SHORT_BASELINE"])
    raw_change = current["value"] - baseline_mean
    denominator = max(baseline_sd, day_window["sdFloor"]) if day_window else baseline_sd
    if not (math.isfinite(current["value"]) and math.isfinite(baseline_mean) and math.isfinite(denominator)):
        failure = "NON_FINITE_VALUE"
    elif denominator == 0:
        failure = "ZERO_VARIANCE"
    elif denominator < 0:
        failure = "NEGATIVE_VALUE"
    else:
        standardized = (current["value"] - baseline_mean) / denominator
        failure = None if math.isfinite(standardized) else "NON_FINITE_VALUE"

    raw = result("raw_change", current["unit"], raw_change, _state_for([], warnings), [], warnings, None)
    if failure is None:
        return [raw, result("standardized_change", "ratio", standardized, _state_for([], warnings), [], warnings, None)]
    return [raw, result("standardized_change", "ratio", None, "insufficient", [failure], warnings, failure)]
