"""Python twin of the weekly load-jump read (Rule 6's input).

Source of truth: apps/web/src/server/pilot/weeklySessionLoad.ts
(``classifyLoadWeek``, ``readLoadWeekCoverage``, ``readLoadJumps``, ``readLoadWaiting``) and the CORE-13
ratio it calls (formulas/primitives.ts ``acuteChronicWorkloadRatio``). The loads
this read hands CORE-13 always pass its scope checks (one organization, athlete
and context, a valid timestamp, a moderate manual source), so only the ratio's
own refusals matter here: a non-finite or negative load, or a zero usual week.
Whether the ratio clears LOAD_JUMP_RATIO is the caller's test and is not here.
"""

from __future__ import annotations

import math

from .js_compat import js_number, number_text

LOAD_JUMP_PRIOR_WEEKS = 4
LOAD_JUMP_MIN_PRIOR_WEEKS = 3
RATED_SHARE_MIN = 0.75
REST_WEEK_MIN_MARKED_DAYS = 4


def classify_load_week(attended, rated, marked_days) -> str:
    if not (attended > 0):
        return "rest_marked" if marked_days >= REST_WEEK_MIN_MARKED_DAYS else "not_logged"
    return "logged" if rated / attended >= RATED_SHARE_MIN else "partly_logged"


def read_load_week_coverage(rows, athlete_id) -> list:
    by_week = {}
    for row in rows:
        if row["athlete_id"] == athlete_id:
            by_week[js_number(row["week_index"])] = row
    weeks = []
    for week in range(0, LOAD_JUMP_PRIOR_WEEKS + 1):
        row = by_week.get(float(week))
        attended = js_number(row.get("attended") if row else 0)
        rated = js_number(row.get("rated") if row else 0)
        marked_days = js_number(row.get("marked_days") if row else 0)
        weeks.append({
            "week_index": week,
            "attended": attended,
            "rated": rated,
            "marked_days": marked_days,
            "status": classify_load_week(attended, rated, marked_days),
        })
    return weeks


def _acute_chronic_ratio(acute, chronic):
    """CORE-13's number, or None when it gives none."""
    if not (math.isfinite(acute) and math.isfinite(chronic)):
        return None
    if acute < 0 or chronic < 0 or chronic == 0:
        return None
    value = acute / chronic
    return value if math.isfinite(value) else None


def read_load_jumps(rows, coverage) -> list:
    by_athlete = {}
    for row in rows:
        if row["week_index"] < 0 or row["week_index"] > LOAD_JUMP_PRIOR_WEEKS:
            continue
        by_athlete.setdefault(row["athlete_id"], {})[js_number(row["week_index"])] = js_number(row["week_load"])

    readings = []
    for athlete_id, weeks in by_athlete.items():
        status = read_load_week_coverage(coverage, athlete_id)
        if status[0]["status"] != "logged":
            continue
        usual_weeks = status[1:]
        if any(week["status"] == "partly_logged" for week in usual_weeks):
            continue

        prior = []
        logged_with_load = 0
        for week in usual_weeks:
            if week["status"] == "logged":
                load = weeks.get(float(week["week_index"]), 0.0)
                if load > 0:
                    logged_with_load += 1
                prior.append(load)
            elif week["status"] == "rest_marked":
                prior.append(0.0)
        if len(prior) < LOAD_JUMP_MIN_PRIOR_WEEKS or logged_with_load == 0:
            continue

        acute = weeks.get(0.0, 0.0)
        total = 0.0
        for load in prior:
            total = total + load
        usual = total / len(prior)
        ratio = _acute_chronic_ratio(acute, usual)
        if ratio is None:
            continue

        readings.append({
            "athlete_id": athlete_id,
            "acute_load": acute,
            "usual_weekly_load": usual,
            "ratio": ratio,
            "prior_weeks_with_load": len(prior),
            "rest_weeks_marked": sum(1 for week in usual_weeks if week["status"] == "rest_marked"),
            "back_from_rest": status[1]["status"] == "rest_marked",
        })
    return readings


def read_load_waiting(rows, coverage) -> list:
    """Athletes whose partly rated weeks are what stops ``read_load_jumps`` from reading them."""
    waiting = []
    for athlete_id in dict.fromkeys(r["athlete_id"] for r in rows if 0 <= r["week_index"] <= LOAD_JUMP_PRIOR_WEEKS):
        this_week, *usual_weeks = read_load_week_coverage(coverage, athlete_id)
        partly = [week for week in usual_weeks if week["status"] == "partly_logged"]
        if this_week["status"] not in ("logged", "partly_logged") or (this_week["status"] == "logged" and not partly):
            continue
        if sum(1 for week in usual_weeks if week["status"] != "not_logged") < LOAD_JUMP_MIN_PRIOR_WEEKS:
            continue
        missing = []
        if this_week["status"] == "partly_logged":
            missing.append(f"Ratings for this week: {number_text(this_week['rated'])} of {number_text(this_week['attended'])} "
                           "attended sessions have a rating and minutes.")
        if partly:
            rated, attended = (number_text(sum(week[field] for week in partly)) for field in ("rated", "attended"))
            missing.append(f"Ratings for the usual week: {len(partly)} of the {LOAD_JUMP_PRIOR_WEEKS} weeks before "
                           f"{'is' if len(partly) == 1 else 'are'} partly rated ({rated} of {attended} sessions rated).")
        waiting.append({"athlete_id": athlete_id, "missing": missing})
    return waiting
