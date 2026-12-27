"""ALGO-LESSON-BAR-V2: ruling C on synthetic lessons, every NAP floor and trend ceiling scored at once.

As in item 8b, a floor and a ceiling act only on the NAP and on the baseline's |Kendall tau|, so each
case is reduced to how many candidate floors its NAP reaches and how many ceilings its |tau| stays
under. The parts come from the twin's own functions (single_case.py); one lesson in ``CHECK_EVERY``
is judged again by the whole twin under four policies, and any difference stops the run.
"""

from __future__ import annotations

import random
from functools import lru_cache
from itertools import product
from multiprocessing import Pool

from . import lesson_series, run_a, run_b, single_case, synth

FLOORS = (run_a.OPEN_NAP_FLOOR, *run_b.FLOORS)  # index 0 is OPEN: reported, never selected
CEILINGS = (run_a.OPEN_TREND_CEILING, *run_b.CEILINGS)
RULES = ("record", "last_5")
AFTER = tuple(range(5, 11))  # every length: the binomial step is loosest at 8, not at 5 or 10
LOOKS = tuple(range(5, 13))
CHECK_EVERY = 100
BASE = {"sd": 1.0, "per_week": 2, "observer": 1}
GRID = {"chances": (2, 10), "level": (0.90, 0.95), "phi": (0.0, 0.3, 0.6), "trend": (0.0, 0.02, 0.05)}
LAGS = (0, 3, 5, 8)
POWER_SHARE = 0.5
NEAR = {"chances": (2, 10), "level": (0.90, 0.95), "phi": (0.0, 0.6), "trend": (0.0, 0.05), "lag": (0, 5)}
# One change at a time from NEAR. observer 0.6: at half prevalence, agreement is 0.8 and kappa 0.6 exactly,
# the approved calibration bar's floors; 0.8 is halfway to the same coach.
SENSITIVITY = {"base": {}, "chances_5": {"chances": 5}, "sd_half": {"sd": 0.5}, "level_85": {"level": 0.85},
               "trend_10": {"trend": 0.1}, "per_week_1": {"per_week": 1}, "per_week_3": {"per_week": 3},
               "observer_80": {"observer": 0.8}, "observer_60": {"observer": 0.6},
               "falls_to_70": {"effect": 0.7}, "falls_to_20": {"effect": 0.2}}


def _cells(grid, **fixed):
    return [{**BASE, **dict(zip(grid, values)), **fixed} for values in product(*grid.values())]


def decision_cells(lag: int) -> list:
    return _cells(GRID, lag=lag, effect=0.0) + _cells(GRID, lag=lag, effect=POWER_SHARE)


def sensitivity_cells(name: str) -> list:
    change = {"effect": 0.0, **SENSITIVITY[name]}
    return _cells({k: v for k, v in NEAR.items() if k not in change}, **change)


@lru_cache(maxsize=200_000)
def judge(baseline: tuple, after: tuple):
    """(floors reached, ceilings met), or None when the dual criterion's own screen refuses. 0 floors = no effect."""
    cdc = single_case.conservative_dual_criterion(baseline, after, "decrease", run_a.CONTROL_RULE)
    if cdc["verdict"] == "too_few_points":
        raise AssertionError(f"phase below the bar's 5 points: {baseline} {after}")
    if cdc["verdict"] == "baseline_already_improving":
        return None
    tau = abs(single_case.kendall_tau(baseline))
    ceilings = len([c for c in CEILINGS if tau <= c])
    if (cdc["verdict"] != "effect" or single_case.exact_conditional_mann_whitney_p(baseline, after, "decrease")
            > run_a.CONTROL_POLICY["significanceLevel"]):
        return 0, ceilings
    nap = single_case.nonoverlap_of_all_pairs(baseline, after, "decrease")["nap"]
    return len([f for f in FLOORS if nap >= f]), ceilings


def verdict(judged, floor: int, ceiling: int) -> str:
    """Ruling C's word under candidate number (floor, ceiling)."""
    if judged is None or judged[1] <= ceiling:
        return "baseline_unstable"
    return "effect_supported" if judged[0] > floor else "no_effect_detected"


def ties(baseline: tuple) -> str:
    """"flat|tied|untied,ceilings met by the engine's tau-a,ceilings met by tau-b" (tau-b corrects for ties)."""
    pairs = len(baseline) * (len(baseline) - 1) // 2
    tied = sum(baseline.count(v) * (baseline.count(v) - 1) // 2 for v in set(baseline))
    tau_a = abs(single_case.kendall_tau(baseline))
    tau_b = tau_a / (1 - tied / pairs) ** 0.5 if tied < pairs else 0.0  # undefined when flat: counted as 0
    met = [len([c for c in CEILINGS if tau <= c]) for tau in (tau_a, tau_b)]
    return f"{'flat' if tied == pairs else 'tied' if tied else 'untied'},{met[0]},{met[1]}"


def check_with_twin(baseline, after, judged) -> None:
    for floor, ceiling in ((0, 0), (1, 1), (8, 4), (9, 8)):
        policy = {**run_a.CONTROL_POLICY, "minimumNonoverlap": FLOORS[floor], "maximumBaselineTrend": CEILINGS[ceiling]}
        twin = single_case.assess_ruling_c({"baseline": baseline, "treatment": after, "direction": "decrease"},
                                           policy, run_a.CONTROL_RULE)["verdict"]
        if twin != verdict(judged, floor, ceiling):
            raise AssertionError(f"the shortcut differs from the twin: {baseline} {after} {policy}")


def _add(counts: dict, key: str) -> None:
    counts[key] = counts.get(key, 0) + 1


def run_chunk(task):
    """Tallies ``rule|after`` -> {"floors,ceilings": cases}; ``rule|looks`` -> an effect at any look, per candidate;
    ``rule|ties`` -> :func:`ties` of the baseline, lessons the dual criterion's screen refused included."""
    kind, cell, master_seed, split, chunk, reps = task
    rng = random.Random(synth.derive_seed(master_seed, split, run_a.cell_key(kind, cell), chunk))
    looks = kind == "sensitivity"
    points = LOOKS if looks else AFTER
    tally = {f"{rule}|{n}": {} for rule in RULES for n in AFTER}
    tally.update({f"{rule}|ties": {} for rule in RULES})
    if looks:
        tally.update({f"{rule}|looks": {} for rule in RULES})
    drawn = done = checks = 0
    while done < reps:
        drawn += 1
        case = lesson_series.lesson_case(rng, cell, max(points))
        if case is None:
            continue
        baselines, after = case
        for rule in RULES:
            baseline, reached = tuple(baselines[rule]), []
            _add(tally[f"{rule}|ties"], ties(baseline))
            for n in points:
                judged = judge(baseline, tuple(after[:n]))
                if n in AFTER:
                    _add(tally[f"{rule}|{n}"], "refused" if judged is None else f"{judged[0]},{judged[1]}")
                if judged and judged[0]:
                    reached.append(judged)
                if done % CHECK_EVERY == 0:
                    check_with_twin(baselines[rule], after[:n], judged)
                    checks += 1
            if looks:
                for f, c in {(f, c) for a, b in reached for f in range(a) for c in range(b)}:
                    _add(tally[f"{rule}|looks"], f"{f},{c}")
        done += 1
    return kind, cell, {"lessons": done, "drawn": drawn, "twin_checks": checks, "tally": tally}


def merge(into: dict, other: dict) -> None:
    for name in ("lessons", "drawn", "twin_checks"):
        into[name] += other[name]
    for name, counts in other["tally"].items():
        for key, count in counts.items():
            into["tally"][name][key] = into["tally"][name].get(key, 0) + count


def run_tasks(tasks, processes: int) -> list:
    """Merged records in cell order; the same tasks give the same records for any process count or order."""
    results = {}

    def absorb(kind, cell, out):
        key = run_a.cell_key(kind, cell)
        if key in results:
            merge(results[key], out)
        else:
            results[key] = {"cell": cell, **out}

    if processes <= 1:
        for task in tasks:
            absorb(*run_chunk(task))
    else:
        with Pool(processes) as pool:
            for out in pool.imap_unordered(run_chunk, tasks, chunksize=1):
                absorb(*out)
    for record in results.values():
        record["tally"] = {name: dict(sorted(counts.items())) for name, counts in record["tally"].items()}
    return [results[key] for key in sorted(results)]


def count(counts: dict, floor: int, ceiling: int, word: str) -> int:
    """Lessons with this verdict under one candidate, from one ``rule|after`` tally."""
    total = 0
    for key, cases in counts.items():
        judged = None if key == "refused" else tuple(int(part) for part in key.split(","))
        total += cases if verdict(judged, floor, ceiling) == word else 0
    return total
