"""ALGO-LESSON-BAR-V2: the pre-registered selection rule, and the hold-out judgement.

The rule is written in results/lesson_bar_v2/PREREGISTRATION.md; this file is that rule in code.
"""

from __future__ import annotations

from statistics import NormalDist

from .run_a import cell_key, wilson
from .run_lesson import AFTER, CEILINGS, FLOORS, LAGS, POWER_SHARE, count

ALPHA = 0.05
# baseline rule -> (the tallies it reads, the delays between the tier and the lesson it must hold over)
BASELINES = {"record": ("record", LAGS), "last_5": ("last_5", LAGS), "fresh_5": ("last_5", (5, 8))}
SHARED = (5, 8)  # the lags every baseline rule must hold over: power is compared on these alone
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
    powers = [(cell["lag"], count(t, floor, ceiling, "effect_supported") / lessons)
              for cell, _, t, lessons in scope(records, baseline, POWER_SHARE)]
    power, every = [p for lag, p in powers if lag in SHARED], [p for _, p in powers]
    unstable = [count(t, floor, ceiling, "baseline_unstable") / lessons for _, _, t, lessons in null]
    adjusted = max(wilson(k, n, z)[1] for k, n, _, _ in counts)
    return {"baseline": baseline, "floor": FLOORS[floor], "ceiling": CEILINGS[ceiling], "null_cells": len(null),
            "worst_rate": worst[0] / worst[1], "worst_cell": {**worst[2], "after": worst[3]},
            "worst_upper_95": max(wilson(k, n)[1] for k, n, _, _ in counts), "worst_upper_adjusted": adjusted,
            "holds": adjusted <= ALPHA, "power": sum(power) / len(power), "power_all_lags": sum(every) / len(every),
            "power_min": min(every), "power_max": max(every), "unstable_mean": sum(unstable) / len(unstable)}


def best(rows) -> dict:
    holders = [r for r in rows if r["holds"]]
    if not holders:
        return {**min(rows, key=lambda r: (r["worst_upper_adjusted"], -r["power"])), "holders": 0}
    names = list(BASELINES)
    return {**min(holders, key=lambda r: (-r["power"], names.index(r["baseline"]), r["worst_rate"], r["floor"],
                                          -r["ceiling"])), "holders": len(holders)}


def select(records) -> dict:
    rows = [judge(records, b, f, c) for b in BASELINES for f, c in CANDIDATES]
    pick = best(rows)
    return {"alpha": ALPHA, "power_share": POWER_SHARE, "result": "selected" if pick["holds"] else "none supportable",
            "pick": pick, "per_baseline": {b: best([r for r in rows if r["baseline"] == b]) for b in BASELINES},
            "open": {b: judge(records, b, 0, 0) for b in BASELINES}, "candidates": rows,
            "ties": {b: ties_table(records, b) for b in BASELINES}}


def ties_table(records, baseline: str) -> list:
    """How often each trend ceiling refuses a no-effect baseline, tied against untied, by tau-a and by tau-b.

    ``flat`` counts the baselines with every value the same, which are among the tied ones."""
    tallies, lags = BASELINES[baseline]
    rows = []
    for chances in sorted({r["cell"]["chances"] for r in records}):
        for kind in ("tied", "untied"):
            keys = [(key.split(","), n) for r in records if r["cell"]["effect"] == 0 and r["cell"]["lag"] in lags
                    and r["cell"]["chances"] == chances for key, n in r["tally"][f"{tallies}|ties"].items()]
            seen = [(int(a), int(b), n) for (word, a, b), n in keys if (word == "untied") == (kind == "untied")]
            flat = sum(n for (word, *_), n in keys if word == "flat" and kind == "tied")
            rows.append({"chances": chances, "baselines": kind, "lessons": sum(n for *_, n in seen), "flat": flat,
                         "refused": {
                str(CEILINGS[c]): {"tau_a": sum(n for a, _, n in seen if a <= c),
                                   "tau_b": sum(n for _, b, n in seen if b <= c)}
                for c in range(1, len(CEILINGS))}})
    return rows


def confirm(selection, holdout) -> dict:
    """The pick once on the hold-out: confirmed only if every null cell's 95% upper bound is at or below 5%."""
    pick = selection["pick"]
    row = judge(holdout, pick["baseline"], FLOORS.index(pick["floor"]), CEILINGS.index(pick["ceiling"]))
    row["confirmed"] = row["worst_upper_95"] <= ALPHA if selection["result"] == "selected" else None
    return row


def rates(records, pick: dict) -> dict:
    """(cell with the first coach, after points) -> effect rate of the pick, over its baseline rule's lags."""
    tallies, lags = BASELINES[pick["baseline"]]
    at = FLOORS.index(pick["floor"]), CEILINGS.index(pick["ceiling"])
    return {(cell_key("", {**r["cell"], "observer": 1}), n):
            count(r["tally"][f"{tallies}|{n}"], *at, "effect_supported") / r["lessons"]
            for r in records if r["cell"]["lag"] in lags for n in AFTER}


def coach_change(same: dict, changed: dict) -> dict:
    """The pre-registered reading for ``requireSameObserversAndTiming``: only cells the same coach keeps at 5%."""
    usable = [key for key in same if same[key] <= ALPHA]
    pushed = [key for key in usable if changed[key] > ALPHA]
    reading = "keep" if pushed else "dropping defensible" if len(usable) == len(same) else "no evidence either way"
    return {"cells": len(same), "same_coach_at_5": len(usable), "pushed_above_5": len(pushed), "reading": reading,
            "worst_same": max(same.values()), "worst_changed": max(changed.values()),
            "largest_rise": max(changed[key] - same[key] for key in same)}


def read_sensitivity(selection: dict, parts: dict) -> dict:
    """``parts`` is name -> records. Every reading is at the pick, or at the closest candidate if none held."""
    pick = selection["pick"]
    tallies, lags = BASELINES[pick["baseline"]]
    at = f"{FLOORS.index(pick['floor'])},{CEILINGS.index(pick['ceiling'])}"
    by_part = {name: rates(records, pick) for name, records in parts.items()}
    looks = max(r["tally"][f"{tallies}|looks"].get(at, 0) / r["lessons"]
                for r in parts["base"] if r["cell"]["lag"] in lags)
    return {"read_at": {k: pick[k] for k in ("baseline", "floor", "ceiling", "holds")},
            "parts": {name: {"cells": len(r), "lowest": min(r.values()), "mean": sum(r.values()) / len(r),
                             "highest": max(r.values())} for name, r in by_part.items()},
            "any_look": {"worst": looks, "reading": "judge at one look, fixed beforehand" if looks > ALPHA else "holds"},
            "coach_change_60": coach_change(by_part["base"], by_part["observer_60"]),
            "coach_change_80": coach_change(by_part["base"], by_part["observer_80"])}
