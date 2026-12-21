"""Python twin of the check-in wellness decline read.

Source of truth: apps/web/src/server/pilot/wellnessTrend.ts (``readWellnessDeclines``).
Copied line for line; see single_case.py for the twin rules. The two items and
their directions are copied from apps/web/src/shared/wellnessScales.ts
(energy: higher_is_better, soreness: higher_is_worse).
"""

from __future__ import annotations

from .js_compat import js_number

WELLNESS_TREND_ITEMS = ("energy", "soreness")
WELLNESS_DIRECTIONS = {"energy": "higher_is_better", "soreness": "higher_is_worse"}
WELLNESS_MIN_CHECKINS = 2
WELLNESS_SHIFT_POINTS = 1.0
FLOAT_TOLERANCE = 1e-9


def read_wellness_declines(rows) -> list:
    declines = []
    for row in rows:
        for item in WELLNESS_TREND_ITEMS:
            recent_avg = row.get(f"{item}_recent_avg")
            prior_avg = row.get(f"{item}_prior_avg")
            recent_count = js_number(row.get(f"{item}_recent_count"))
            prior_count = js_number(row.get(f"{item}_prior_count"))
            if recent_avg is None or prior_avg is None:
                continue
            if recent_count < WELLNESS_MIN_CHECKINS or prior_count < WELLNESS_MIN_CHECKINS:
                continue

            direction = WELLNESS_DIRECTIONS[item]
            recent = js_number(recent_avg)
            prior = js_number(prior_avg)
            worsening = prior - recent if direction == "higher_is_better" else recent - prior
            if worsening < WELLNESS_SHIFT_POINTS - FLOAT_TOLERANCE:
                continue

            declines.append({
                "athlete_id": row["athlete_id"],
                "item": item,
                "direction": direction,
                "recent_avg": recent,
                "prior_avg": prior,
                "recent_count": recent_count,
                "prior_count": prior_count,
            })
    return declines
