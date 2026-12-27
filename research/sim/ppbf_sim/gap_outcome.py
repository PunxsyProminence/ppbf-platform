"""Python twin of the gap outcome: a confirmed gap, its delivery day and later check-ins to an answer.

Source of truth: apps/web/src/server/pilot/gapOutcome.ts (``assessGapOutcome``) and
gapOutcomeVerdictPolicy.ts (``judgeGapOutcome``), with the approved bar of
gapOutcomeVerdictApprovedV2.ts. Ruling C itself is the twin in single_case.py.

Not copied, because the replay writes its own ratification record: the gate that refuses anything
but plain JSON data, and the exact match of the bar's cited sources (here they must only be present).
The request a gap makes of the bar is not compared either: only Rule 7's energy has a baseline, and
its request is the bar's own scope. The golden suite checks that the app still judges it.

Nor is the read before it (gapOutcomeResults.ts), so a caller that replays day by day must do what it does:
- give one athlete's check-ins, dated no later than the review day. A whole series answers days early;
- give ``deliveredDay`` and the ratification only once they are known. ``ratifiedAt`` is never compared
  with the review day, here or in the app;
- take ``evaluationDay`` from the suggestion's own stamp, or None. It is never worked out from readings.

A reading's day is ``YYYY-MM-DD``, as the app's read gives it. Instants are read too, from 2007 on, with
seconds and at most three decimals; any other written on a real day (24:00:00 too) is refused, though
the app may read it.
Give a complete ratification: a malformed one can raise, or answer otherwise than the app.
"""

from __future__ import annotations

import math
import re
from datetime import date, timedelta

from .day_windows import gym_day
from .js_compat import iso_from_ms, parse_ms
from .single_case import assess_ruling_c

DETECTED_FROM_RULE_PREFIX = "deterministic_rule:"  # progressionSuggestions.ts
BASELINE_POINTS = AFTER_POINTS = 5  # learningPolicyApprovedV1.ts, the lesson bar's points
FIRING_SIDE_DAYS = 7  # WELLNESS_RECENT_DAYS
ENERGY_SCALE = (1, 5)  # shared/wellnessScales.ts

# rule -> a reason it has no measure, or (measure, better, evidence key or None: no supported baseline)
TARGETS = {
    "readiness_falling": ("readiness_score", "increase", None),
    "training_days_dropping": "NO_REPEATED_MEASURE",
    "assignments_stalled": "EVENT_TRIGGERED",
    "transfer_check_failed": "EVENT_TRIGGERED",
    "competition_loss_unresolved": "EVENT_TRIGGERED",
    "load_jumped": "NO_FIXED_DIRECTION",
    "load_up_wellness_down": ("energy", "increase", "energy_recent_avg"),
}
RULING_C_TOP_REASONS = ("SCD_TESTS_DISAGREE", "SCD_PHASE_TOO_SHORT", "SCD_BASELINE_UNSTABLE", "CDC_TOO_FEW_POINTS",
                        "CDC_BASELINE_ALREADY_IMPROVING")

APPROVED_BAR = {
    "version": "gap-outcome-verdict-v2-2026-12-23",
    "verdictTest": "ruling_c",
    "scope": {
        "use": "gap_outcome", "rule": "load_up_wellness_down", "measure": "energy", "better": "increase",
        "scale": {"minimum": 1, "maximum": 5, "wholeNumbers": True}, "baselineVariant": "exclude_trigger",
        "baselinePoints": 5, "afterPoints": 5,
    },
    "mannWhitneyNap": {"minimumNonoverlap": 0.96, "maximumBaselineTrend": 0.9, "significanceLevel": 0.05},
    "dualCriterion": {"shiftSd": 0.25, "alpha": 0.05, "immediacyFirstPoints": 3, "baselineTrendScreenMaxNap": 0.85},
}
APPROVED_AT = "2026-12-23T18:53:00.000Z"

_DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_INSTANT = re.compile(r"([0-9]{4}-[0-9]{2}-[0-9]{2})T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})")


def _is_day(day) -> bool:
    if not isinstance(day, str) or not _DAY.fullmatch(day):
        return False
    try:
        date.fromisoformat(day)
    except ValueError:
        return False
    return True


def _gym_day_of(observed_at):
    if _is_day(observed_at):
        return observed_at
    written = _INSTANT.fullmatch(observed_at)
    if not written or not _is_day(written[1]):
        return None
    # 24:00 is refused by name: Python 3.14 reads it and earlier versions do not (js_compat.parse_ms).
    if "T24" in observed_at or math.isnan(parse_ms(observed_at)):
        raise ValueError(f"observedAt must be a day, or an instant with seconds and at most three decimals: {observed_at!r}")
    return gym_day(observed_at)


def _is_energy(value) -> bool:
    low, high = ENERGY_SCALE
    return not isinstance(value, bool) and low <= value <= high and value == int(value)


def _canonical_utc(text):
    ms = parse_ms(text)
    return ms if math.isfinite(ms) and iso_from_ms(ms) == text else None


def _bar_applies(ratified) -> bool:
    ratified_at = _canonical_utc(ratified["ratifiedAt"])
    account = ratified["ratifiedByAccountId"]
    return (
        ratified["ratifiedByRole"] == "organization_admin" and isinstance(account, str) and account.strip() != ""
        and ratified_at is not None and bool(ratified["citations"]) and ratified["bar"] == APPROVED_BAR
        and ratified["policyVersion"] == APPROVED_BAR["version"] and ratified_at >= parse_ms(APPROVED_AT)
    )


def _judge(ratified, baseline, after):
    """Ruling C with the approved numbers, and the thresholds it used."""
    rule = {"baselinePoints": BASELINE_POINTS, "afterPoints": AFTER_POINTS, **APPROVED_BAR["dualCriterion"]}
    policy = {
        "policyVersion": APPROVED_BAR["version"], "ratifiedByAccountId": ratified["ratifiedByAccountId"],
        "ratifiedAt": ratified["ratifiedAt"], "minimumBaselineObservations": BASELINE_POINTS,
        "minimumTreatmentObservations": AFTER_POINTS, **APPROVED_BAR["mannWhitneyNap"],
    }
    assessment = assess_ruling_c({"baseline": baseline, "treatment": after, "direction": "increase"}, policy, rule)
    return assessment, {"policyVersion": APPROVED_BAR["version"], **APPROVED_BAR["mannWhitneyNap"], "dualCriterion": rule}


def assess_gap_outcome(gap, ratified=None) -> dict:
    detected_from = gap["detectedFrom"] or ""
    rule = detected_from.removeprefix(DETECTED_FROM_RULE_PREFIX) if detected_from.startswith(DETECTED_FROM_RULE_PREFIX) else None
    target = TARGETS.get(rule, "NOT_A_RULE_GAP")
    measure, better, evidence_key = (None, None, None) if isinstance(target, str) else target

    def result(reasons, baseline=(), after=(), ruling_c=None, outcome="unassessed", thresholds=None):
        return {"gapId": gap["gapId"], "outcome": outcome, "reasons": reasons, "rulingC": ruling_c, "thresholds": thresholds,
                "measure": measure, "better": better, "baseline": list(baseline), "after": list(after)}

    if isinstance(target, str):
        return result([target])
    if evidence_key is None:
        return result(["NO_SUPPORTED_BASELINE_VARIANT"])
    evidence = (gap["detectionData"] or {}).get(evidence_key)
    if isinstance(evidence, bool) or not isinstance(evidence, (int, float)):
        return result(["TARGET_MEASURE_NOT_IN_TRIGGER"])
    evaluated, delivered = gap["evaluationDay"], gap["deliveredDay"]
    if not _is_day(evaluated):
        return result(["EVALUATION_DAY_UNKNOWN"])
    if delivered is None:
        return result(["NOT_DELIVERED"])
    if not _is_day(delivered):
        return result(["UNREADABLE_DATA"])
    if delivered < evaluated:
        return result(["DELIVERY_BEFORE_EVALUATION"])

    dated = [(_gym_day_of(r["observedAt"]), r["value"]) for r in gap["readings"] if r["value"] is not None]
    if any(day is None for day, _ in dated):
        return result(["UNREADABLE_DATA"])
    dated.sort(key=lambda r: r[0])
    first_firing_day = (date.fromisoformat(evaluated) - timedelta(days=FIRING_SIDE_DAYS - 1)).isoformat()
    before = [r for r in dated if r[0] < delivered and not first_firing_day <= r[0] <= evaluated][-BASELINE_POINTS:]
    following = [r for r in dated if r[0] > delivered][:AFTER_POINTS]
    days = [day for day, _ in dated]
    if any(days.count(day) > 1 for day, _ in before + following):
        return result(["DUPLICATE_DAY"])
    baseline, after = [value for _, value in before], [value for _, value in following]
    if not all(_is_energy(value) for value in baseline + after):
        return result(["UNREADABLE_DATA"])

    short = ["TOO_FEW_BASELINE_POINTS"] if len(baseline) < BASELINE_POINTS else []
    short += ["TOO_FEW_AFTER_POINTS"] if len(after) < AFTER_POINTS else []
    straddled = ["STRADDLING_POINT_EXCLUDED"] if delivered in days else []
    if short:
        return result(short + straddled, baseline, after)
    if ratified is None:
        return result(["NO_RATIFIED_V2_BAR", *straddled], baseline, after, "abstains")
    if not _bar_applies(ratified):
        return result(["V2_BAR_REFUSED", *straddled], baseline, after, "abstains")
    assessment, thresholds = _judge(ratified, baseline, after)
    surfaced = [reason for reason in RULING_C_TOP_REASONS if reason in assessment["reasons"]]
    if assessment["verdict"] == "effect_supported":
        return result(straddled, baseline, after, assessment, "improvement_supported", thresholds)
    if assessment["verdict"] == "no_effect_detected":
        return result(surfaced + straddled, baseline, after, assessment, "no_improvement_shown", thresholds)
    return result(["RULING_C_ABSTAINED", *surfaced, *straddled], baseline, after, assessment, "unassessed", thresholds)
