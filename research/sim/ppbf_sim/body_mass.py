"""Python twin of the check-in body-mass summary and its flag.

Source of truth: apps/web/src/server/pilot/athleteBodyMass.ts (``summarizeBodyMass``,
``flagText``, ``toKilograms``, ``toPounds``, ``bodyMassCorrectable``), with MVP-12's
seven-day change from formulas/engine.ts (``calculateSevenDayWeightChange``).

The twin starts from the rows the SQL returns (already limited to the last 30 days,
up to ``now``, superseded entries removed, oldest first); the vectors do not test
that SQL. Every weigh-in the summary hands MVP-12 is a kilogram value from 6 to 7
days before the latest one, so the formula's own refusals cannot fire and its value
is the plain difference.
"""

from __future__ import annotations

import math

from .js_compat import iso_from_ms, js_number, js_round, number_text, parse_ms

KG_PER_LB = 0.45359237
HOUR_MS = 60 * 60 * 1000
DAY_MS = 24 * HOUR_MS
BODY_MASS_FLAG_PERCENT = 5
BODY_MASS_WINDOW_DAYS = 7
BODY_MASS_TOLERANCE_HOURS = 24
BODY_MASS_KG_MIN = 20
BODY_MASS_KG_MAX = 250
BODY_MASS_CORRECTION_DAYS = 8


def to_kilograms(value, unit) -> float:
    kilograms = value * KG_PER_LB if unit == "lb" else value
    return js_round(kilograms * 100) / 100


def to_pounds(kilograms) -> float:
    return js_round((kilograms / KG_PER_LB) * 10) / 10


def _weigh_in(row):
    raw = None if row["numeric_value"] is None else js_number(row["numeric_value"])
    if raw is None or not math.isfinite(raw) or raw <= 0:
        return None
    if row["unit"] not in ("kilograms", "pounds"):
        return None
    kilograms = to_kilograms(raw, "lb") if row["unit"] == "pounds" else raw
    if kilograms < BODY_MASS_KG_MIN or kilograms > BODY_MASS_KG_MAX:
        return None
    return {"observation_id": row["observation_id"], "value": kilograms, "observed_at": iso_from_ms(parse_ms(row["observed_at"]))}


def _span_text(milliseconds) -> str:
    days = js_round(milliseconds / DAY_MS)
    if days < 1:
        return "within a day"
    return "in 1 day" if days == 1 else f"in {number_text(days)} days"


def flag_text(change) -> str:
    direction = "down" if change["percent"] < 0 else "up"
    percent = f"{abs(change['percent']):.1f}"
    span = parse_ms(change["later_observed_at"]) - parse_ms(change["prior_observed_at"])
    return (
        f"Weight {direction} {percent}% {_span_text(span)} "
        f"({number_text(to_pounds(change['prior_kilograms']))} lb \u2192 {number_text(to_pounds(change['later_kilograms']))} lb). Check in with the athlete."
    )


def _describe_change(prior, later, difference):
    ratio = difference / prior["value"]
    return {
        "ratio": ratio,
        "change": {
            "percent": js_round(ratio * 1000) / 10,
            "kilograms": js_round(difference * 100) / 100,
            "prior_kilograms": prior["value"],
            "prior_observed_at": prior["observed_at"],
            "later_kilograms": later["value"],
            "later_observed_at": later["observed_at"],
            "days": js_round((parse_ms(later["observed_at"]) - parse_ms(prior["observed_at"])) / DAY_MS),
        },
    }


def summarize_body_mass(rows, now) -> dict:
    now_ms = parse_ms(now)
    weigh_ins = [w for w in (_weigh_in(row) for row in rows) if w is not None]

    correctable = []
    for row in rows:
        raw = None if row["numeric_value"] is None else js_number(row["numeric_value"])
        if raw is None or not math.isfinite(raw):
            continue
        if row["unit"] not in ("kilograms", "pounds"):
            continue
        observed_at = iso_from_ms(parse_ms(row["observed_at"]))
        observed_ms = parse_ms(observed_at)
        if not (math.isfinite(observed_ms) and observed_ms >= now_ms - BODY_MASS_CORRECTION_DAYS * DAY_MS):
            continue
        kilograms = to_kilograms(raw, "lb") if row["unit"] == "pounds" else raw
        correctable.append({
            "observation_id": row["observation_id"], "kilograms": kilograms,
            "pounds": to_pounds(kilograms), "observed_at": observed_at,
        })
    correctable.reverse()

    empty = {
        "latest": None, "correctable_entries": correctable, "change": None, "largest_change_in_window": None,
        "flagged": False, "flag_text": None,
        "threshold_percent": BODY_MASS_FLAG_PERCENT, "window_days": BODY_MASS_WINDOW_DAYS,
    }
    if not weigh_ins:
        return empty
    current = weigh_ins[-1]
    latest = {
        "observation_id": current["observation_id"], "kilograms": current["value"],
        "pounds": to_pounds(current["value"]), "observed_at": current["observed_at"],
    }
    current_ms = parse_ms(current["observed_at"])

    seven_day = None
    target = current_ms - BODY_MASS_WINDOW_DAYS * DAY_MS
    prior = None
    for candidate in weigh_ins:
        candidate_ms = parse_ms(candidate["observed_at"])
        if candidate_ms < target:
            continue
        distance = abs(candidate_ms - target)
        if distance > BODY_MASS_TOLERANCE_HOURS * HOUR_MS:
            continue
        if prior is None or distance < abs(parse_ms(prior["observed_at"]) - target):
            prior = candidate
    if prior is not None:
        seven_day = _describe_change(prior, current, current["value"] - prior["value"])

    largest = None
    windowed = [w for w in weigh_ins if parse_ms(w["observed_at"]) >= target]
    for a in range(len(windowed)):
        for b in range(a + 1, len(windowed)):
            candidate = _describe_change(windowed[a], windowed[b], windowed[b]["value"] - windowed[a]["value"])
            if largest is None or abs(candidate["ratio"]) > abs(largest["ratio"]):
                largest = candidate

    over = [item for item in (seven_day, largest) if item is not None and abs(item["ratio"]) * 100 > BODY_MASS_FLAG_PERCENT]
    over.sort(key=lambda item: -abs(item["ratio"]))
    return {
        **empty,
        "latest": latest,
        "change": seven_day["change"] if seven_day else None,
        "largest_change_in_window": largest["change"] if largest else None,
        "flagged": len(over) > 0,
        "flag_text": flag_text(over[0]["change"]) if over else None,
    }
