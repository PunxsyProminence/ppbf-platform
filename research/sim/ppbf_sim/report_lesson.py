"""ALGO-LESSON-BAR-V2: the pre-registered selection rule, and the hold-out judgement.

The rule is written in results/lesson_bar_v2/PREREGISTRATION.md; this file is that rule in code.
"""

from __future__ import annotations

from statistics import NormalDist

from .run_a import wilson
from .run_lesson import AFTER, CEILINGS, FLOORS, LAGS, POWER_SHARE, count

ALPHA = 0.05
# baseline rule -> (the tallies it reads, the delays between the tier and the lesson it must hold over)
BASELINES = {"record": ("record", LAGS), "last_5": ("last_5", LAGS), "fresh_5": ("last_5", (5, 8))}
CANDIDATES = [(f, c) for f in range(1, len(FLOORS)) for c in range(1, len(CEILINGS))]


def scope(records, baseline: str, effect: float) -> list:
    """(cell, after points, tally, lessons) for every cell the baseline rule must hold over."""
    tallies, lags = BASELINES[baseline]
    return [(r["cell"], n, r["tally"][f"{tallies}|{n}"], r["lessons"]) for r in records
            if r["cell"]["effect"] == effect and r["cell"]["lag"] in lags for n in AFTER]


def judge(records, baseline: str, floor: int, ceiling: int) -> dict:
    null = scope(records, baseline, 0.0)
    z = NormalDist().inv_cdf(1 - ALPHA / len(null))  # one-sided, shared over the scope's null cells
    counts = [(count(t, floor, ceiling, "effect_supported"), lessons, cell, n) for cell, n, t, lessons in null]
    worst = max(counts, key=lambda row: row[0] / row[1])
    power = [count(t, floor, ceiling, "effect_supported") / lessons
             for _, _, t, lessons in scope(records, baseline, POWER_SHARE)]
    unstable = [count(t, floor, ceiling, "baseline_unstable") / lessons for _, _, t, lessons in null]
    adjusted = max(wilson(k, n, z)[1] for k, n, _, _ in counts)
    return {"baseline": baseline, "floor": FLOORS[floor], "ceiling": CEILINGS[ceiling], "null_cells": len(null),
            "worst_rate": worst[0] / worst[1], "worst_cell": {**worst[2], "after": worst[3]},
            "worst_upper_95": max(wilson(k, n)[1] for k, n, _, _ in counts), "worst_upper_adjusted": adjusted,
            "holds": adjusted <= ALPHA, "power": sum(power) / len(power), "power_min": min(power),
            "power_max": max(power), "unstable_mean": sum(unstable) / len(unstable)}


def best(rows) -> dict:
    holders = [r for r in rows if r["holds"]]
    if not holders:
        return {**min(rows, key=lambda r: (r["worst_upper_adjusted"], -r["power"])), "holders": 0}
    names = list(BASELINES)
    return {**min(holders, key=lambda r: (-r["power"], r["worst_rate"], names.index(r["baseline"]), r["floor"],
                                          -r["ceiling"])), "holders": len(holders)}


def select(records) -> dict:
    rows = [judge(records, b, f, c) for b in BASELINES for f, c in CANDIDATES]
    pick = best(rows)
    return {"alpha": ALPHA, "power_share": POWER_SHARE, "result": "selected" if pick["holds"] else "none supportable",
            "pick": pick, "per_baseline": {b: best([r for r in rows if r["baseline"] == b]) for b in BASELINES},
            "candidates": rows}


def confirm(selection, holdout) -> dict:
    """The pick once on the hold-out: confirmed only if every null cell's 95% upper bound is at or below 5%."""
    pick = selection["pick"]
    row = judge(holdout, pick["baseline"], FLOORS.index(pick["floor"]), CEILINGS.index(pick["ceiling"]))
    row["confirmed"] = row["worst_upper_95"] <= ALPHA if selection["result"] == "selected" else None
    return row

