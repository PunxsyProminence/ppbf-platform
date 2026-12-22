"""Python twin of Progression Intelligence's seven suggestion rules.

Source of truth: apps/web/src/server/pilot/progressionSuggestions.ts
(``deriveSuggestions`` and its Rule 7 helper ``deriveLoadUpWellnessDown``), the pure rule
evaluation over already-fetched aggregates. The queries that fetch those aggregates are
not copied. Inputs and outputs are dicts with the TypeScript field names; the three
collections the TypeScript passes as Maps are plain dicts here
(``openGapTypes``: athlete -> list of gap types; ``closedGapDays``: athlete -> gap type ->
gym day).

Constants copied (not ratified here): READINESS_DROP_POINTS 1.0, READINESS_MIN_CHECKINS_PER_HALF 2,
TRAINING_DAYS_MIN_EARLY 3, TRAINING_DAYS_DROP_RATIO 0.5, LOAD_JUMP_RATIO 2.0, LOAD_JUMP_PRIOR_WEEKS 4,
PERFORMANCE_WINDOW_DAYS_DEFAULT 28, TRANSFER_WINDOW_DAYS 60.

``dayMinus`` reads only real ``YYYY-MM-DD`` days; JavaScript's date parse also rolls a day like
2026-02-30 forward, and the twin treats it as unreadable. No vector uses one.
Numbers print with ``to_fixed`` (JavaScript's ``toFixed``) and ``js_round`` (``Math.round``).
"""

from __future__ import annotations

import re
from datetime import date, timedelta

from .js_compat import js_round, number_text, to_fixed

READINESS_DROP_POINTS = 1.0
READINESS_MIN_CHECKINS_PER_HALF = 2
TRAINING_DAYS_MIN_EARLY = 3
TRAINING_DAYS_DROP_RATIO = 0.5
LOAD_JUMP_RATIO = 2.0
LOAD_JUMP_PRIOR_WEEKS = 4
PERFORMANCE_WINDOW_DAYS_DEFAULT = 28
TRANSFER_WINDOW_DAYS = 60
LOAD_SIGNAL_WINDOW_DAYS = (LOAD_JUMP_PRIOR_WEEKS + 1) * 7

_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


def _day_minus(iso_day, days) -> str:
    if not isinstance(iso_day, str) or not _DAY.fullmatch(iso_day):
        return ""
    try:
        return (date.fromisoformat(iso_day) - timedelta(days=days)).isoformat()
    except ValueError:
        return ""



def _fixed2(value) -> float:
    return float(to_fixed(value, 2))


def _rest_note(reading) -> str:
    count = int(reading["rest_weeks_marked"])
    if count == 0:
        return ""
    note = f", includes {count} marked rest week{'' if count == 1 else 's'}"
    return note + (", back from rest" if reading["back_from_rest"] else "")


def _rest_evidence(reading) -> dict:
    if reading["rest_weeks_marked"] == 0:
        return {}
    return {"rest_weeks_marked": reading["rest_weeks_marked"], "back_from_rest": 1 if reading["back_from_rest"] else 0}


def _readiness_dropped(row) -> bool:
    return (
        row.get("readiness_early_avg") is not None
        and row.get("readiness_late_avg") is not None
        and row["readiness_early_count"] >= READINESS_MIN_CHECKINS_PER_HALF
        and row["readiness_late_count"] >= READINESS_MIN_CHECKINS_PER_HALF
        and row["readiness_early_avg"] - row["readiness_late_avg"] >= READINESS_DROP_POINTS
    )


def derive_suggestions(arg) -> list:
    rollup = arg["rollup"]
    stalled = arg.get("stalled", [])
    open_gap_types = arg.get("openGapTypes", {})
    transfer_failures = arg.get("transferFailures", [])
    competition_losses = arg.get("competitionLosses", [])
    load_jumps = arg.get("loadJumps", [])
    wellness_declines = arg.get("wellnessDeclines", [])
    closed_gap_days = arg.get("closedGapDays", {})
    today = arg["today"]
    suggestions = []

    def open_types(athlete_id):
        return set(open_gap_types.get(athlete_id, []))

    def closed_before(athlete_id, gap_type, frm):
        closed = closed_gap_days.get(athlete_id, {}).get(gap_type)
        return closed is not None and frm != "" and frm <= closed

    def silenced(athlete_id, gap_type, window_days):
        return gap_type in open_types(athlete_id) or (
            closed_gap_days.get(athlete_id, {}).get(gap_type) is not None
            and closed_before(athlete_id, gap_type, _day_minus(today, window_days - 1))
        )

    def silenced_by_date(athlete_id, gap_type, evidence_day):
        return gap_type in open_types(athlete_id) or closed_before(athlete_id, gap_type, evidence_day)

    rule7 = _derive_load_up_wellness_down(rollup, load_jumps, wellness_declines, silenced)
    athletes_with_rule7 = {s["athlete_id"] for s in rule7}
    athletes_load_jumped = {r["athlete_id"] for r in load_jumps if r["ratio"] >= LOAD_JUMP_RATIO}

    for row in rollup:
        if (
            row.get("readiness_early_avg") is not None
            and row.get("readiness_late_avg") is not None
            and _readiness_dropped(row)
            and not silenced(row["athlete_id"], "endurance", PERFORMANCE_WINDOW_DAYS_DEFAULT)
            and not (silenced(row["athlete_id"], "recovery", LOAD_SIGNAL_WINDOW_DAYS) and row["athlete_id"] in athletes_load_jumped)
            and row["athlete_id"] not in athletes_with_rule7
        ):
            suggestions.append({
                "athlete_id": row["athlete_id"],
                "rule": "readiness_falling",
                "gap_type": "endurance",
                "suggested_description": (
                    f"Readiness scores gym staff entered fell from an average of {to_fixed(row['readiness_early_avg'], 1)} to "
                    f"{to_fixed(row['readiness_late_avg'], 1)} across the recent window. Worth a recovery/conditioning look."
                ),
                "evidence": {
                    "readiness_early_avg": _fixed2(row["readiness_early_avg"]),
                    "readiness_late_avg": _fixed2(row["readiness_late_avg"]),
                    "readiness_early_count": row["readiness_early_count"],
                    "readiness_late_count": row["readiness_late_count"],
                },
            })

        if (
            row["training_days_recorded_late"] > 0
            and row["training_days_early"] >= TRAINING_DAYS_MIN_EARLY
            and row["training_days_late"] <= row["training_days_early"] * TRAINING_DAYS_DROP_RATIO
            and not silenced(row["athlete_id"], "mental", PERFORMANCE_WINDOW_DAYS_DEFAULT)
        ):
            suggestions.append({
                "athlete_id": row["athlete_id"],
                "rule": "training_days_dropping",
                "gap_type": "mental",
                "suggested_description": (
                    f"Training days dropped from {number_text(row['training_days_early'])} to {number_text(row['training_days_late'])} between the older "
                    "and newer halves of the window. Worth a consistency conversation."
                ),
                "evidence": {"training_days_early": row["training_days_early"], "training_days_late": row["training_days_late"]},
            })

    athletes_with_mental = {s["athlete_id"] for s in suggestions if s["gap_type"] == "mental"}
    for row in stalled:
        newest = row.get("newest_due_date")
        if silenced_by_date(row["athlete_id"], "mental", newest if newest is not None else row["oldest_due_date"]):
            continue
        if row["athlete_id"] in athletes_with_mental:
            continue
        count = row["stalled_count"]
        suggestions.append({
            "athlete_id": row["athlete_id"],
            "rule": "assignments_stalled",
            "gap_type": "mental",
            "suggested_description": (
                f"{number_text(count)} drill assignment{'' if count == 1 else 's'} past due "
                f"(oldest due {row['oldest_due_date']}) without completion. Worth a follow-through check."
            ),
            "evidence": {"stalled_count": count, "oldest_due_date": row["oldest_due_date"]},
        })

    for failure in transfer_failures:
        if silenced(failure["athlete_id"], "skill", TRANSFER_WINDOW_DAYS + 1):
            continue
        controlled_total = failure["controlled_makes"] + failure["controlled_misses"]
        live_total = failure["live_makes"] + failure["live_misses"]
        controlled_rate = failure["controlled_makes"] / controlled_total if controlled_total > 0 else 0
        live_rate = failure["live_makes"] / live_total if live_total > 0 else 0
        suggestions.append({
            "athlete_id": failure["athlete_id"],
            "rule": "transfer_check_failed",
            "gap_type": "skill",
            "suggested_description": (
                f"{failure['metric_kind']} holds up in controlled practice ({number_text(failure['controlled_makes'])}/{number_text(controlled_total)}, "
                f"{number_text(js_round(controlled_rate * 100))}%) but is not transferring to live sparring "
                f"({number_text(failure['live_makes'])}/{number_text(live_total)}, {number_text(js_round(live_rate * 100))}%). Worth a pressure-tested look."
            ),
            "evidence": {
                "metric_kind": failure["metric_kind"],
                "controlled_makes": failure["controlled_makes"],
                "controlled_misses": failure["controlled_misses"],
                "live_makes": failure["live_makes"],
                "live_misses": failure["live_misses"],
            },
        })

    for row in competition_losses:
        entered = row.get("last_entered_day")
        if silenced_by_date(row["athlete_id"], "technique", entered if entered is not None else row["most_recent_competition_date"]):
            continue
        count = row["loss_count"]
        suggestions.append({
            "athlete_id": row["athlete_id"],
            "rule": "competition_loss_unresolved",
            "gap_type": "technique",
            "suggested_description": (
                f"{number_text(count)} recorded competition loss{'' if count == 1 else 'es'}, most recently at "
                f"{row['most_recent_competition_name']} ({row['most_recent_competition_date']}): "
                f"\"{row['most_recent_lesson_note']}\". Worth turning the lesson into a tracked gap."
            ),
            "evidence": {
                "loss_count": count,
                "most_recent_competition_name": row["most_recent_competition_name"],
                "most_recent_competition_date": row["most_recent_competition_date"],
                "most_recent_lesson_note": row["most_recent_lesson_note"],
            },
        })

    athletes_with_endurance = {s["athlete_id"] for s in suggestions if s["gap_type"] == "endurance"}
    for reading in load_jumps:
        if reading["ratio"] < LOAD_JUMP_RATIO:
            continue
        if silenced(reading["athlete_id"], "endurance", LOAD_SIGNAL_WINDOW_DAYS):
            continue
        if reading["athlete_id"] in athletes_with_endurance:
            continue
        if reading["athlete_id"] in athletes_with_rule7:
            continue
        if silenced(reading["athlete_id"], "recovery", LOAD_SIGNAL_WINDOW_DAYS):
            continue
        acute = js_round(reading["acute_load"])
        usual = js_round(reading["usual_weekly_load"])
        ratio = to_fixed(reading["ratio"], 1)
        suggestions.append({
            "athlete_id": reading["athlete_id"],
            "rule": "load_jumped",
            "gap_type": "endurance",
            "suggested_description": (
                f"Training load jumped: {number_text(acute)} over the last 7 days against a usual week of {number_text(usual)} "
                f"({ratio}x, averaged over {number_text(reading['prior_weeks_with_load'])} of the {LOAD_JUMP_PRIOR_WEEKS} weeks before"
                f"{_rest_note(reading)}; session RPE x minutes, unvalidated). Worth a look."
            ),
            "evidence": {
                "acute_load": acute,
                "usual_weekly_load": usual,
                "ratio": _fixed2(reading["ratio"]),
                "ratio_shown": ratio,
                "prior_weeks_with_load": reading["prior_weeks_with_load"],
                **_rest_evidence(reading),
            },
        })

    suggestions.extend(rule7)
    return suggestions


def _derive_load_up_wellness_down(rollup, load_jumps, wellness_declines, silenced) -> list:
    rollup_by_athlete = {}
    for row in rollup:
        rollup_by_athlete[row["athlete_id"]] = row
    suggestions = []
    for reading in load_jumps:
        if reading["ratio"] < LOAD_JUMP_RATIO:
            continue
        if silenced(reading["athlete_id"], "recovery", LOAD_SIGNAL_WINDOW_DAYS):
            continue
        declines = [d for d in wellness_declines if d["athlete_id"] == reading["athlete_id"]]
        row = rollup_by_athlete.get(reading["athlete_id"])
        readiness = None
        if row is not None and row.get("readiness_early_avg") is not None and row.get("readiness_late_avg") is not None and _readiness_dropped(row):
            readiness = {"row": row, "early": row["readiness_early_avg"], "late": row["readiness_late_avg"]}
        if not declines and not readiness:
            continue
        acute = js_round(reading["acute_load"])
        usual = js_round(reading["usual_weekly_load"])
        evidence = {
            "acute_load": acute,
            "usual_weekly_load": usual,
            "ratio": _fixed2(reading["ratio"]),
            "prior_weeks_with_load": reading["prior_weeks_with_load"],
            **_rest_evidence(reading),
        }
        signals = []
        for decline in declines:
            signals.append(f"{decline['item']} {to_fixed(decline['prior_avg'], 1)} \u2192 {to_fixed(decline['recent_avg'], 1)}")
            evidence[f"{decline['item']}_prior_avg"] = _fixed2(decline["prior_avg"])
            evidence[f"{decline['item']}_recent_avg"] = _fixed2(decline["recent_avg"])
            evidence[f"{decline['item']}_prior_count"] = decline["prior_count"]
            evidence[f"{decline['item']}_recent_count"] = decline["recent_count"]
        if readiness:
            signals.append(f"readiness {to_fixed(readiness['early'], 1)} \u2192 {to_fixed(readiness['late'], 1)}")
            evidence["readiness_early_avg"] = _fixed2(readiness["early"])
            evidence["readiness_late_avg"] = _fixed2(readiness["late"])
            evidence["readiness_early_count"] = readiness["row"]["readiness_early_count"]
            evidence["readiness_late_count"] = readiness["row"]["readiness_late_count"]
        suggestions.append({
            "athlete_id": reading["athlete_id"],
            "rule": "load_up_wellness_down",
            "gap_type": "recovery",
            "suggested_description": (
                f"Load up, wellness down: {number_text(acute)} this week vs a usual {number_text(usual)} ({to_fixed(reading['ratio'], 1)}x{_rest_note(reading)}); "
                f"{'; '.join(signals)}. Session RPE x minutes, unvalidated. Consider whether a lighter week fits."
            ),
            "evidence": evidence,
        })
    return suggestions
