"""Item 8b: candidate NAP floors and baseline-trend ceilings, judged jointly with D8's baseline variant,
delivery lag, trend and Rule 7's load-jump gate (synthetic data only; nothing here is ratified).

Each case is judged ONCE by the ruling C twin under 8a's control (floor and ceiling OPEN). The only
inputs a floor or ceiling acts on are kept exactly: twice the NAP's improved pairs (``nap2``) and
|concordant - discordant| of the baseline (``abs_cd``), from which the twin's own NAP and |Kendall tau|
floats are rebuilt bit for bit (checked on every case). So the verdict under ANY floor and ceiling
follows from the tallies without re-running: ``verdict_under`` restates the twin's branch order, and
every run checks it against the twin itself (``CHECK_POLICIES``) on one case in ``CHECK_EVERY``.
"""

from __future__ import annotations

import random
from multiprocessing import Pool

from . import gap_trigger, run_a, single_case, synth

FLOORS = (0.80, 0.82, 0.84, 0.86, 0.88, 0.90, 0.92, 0.94, 0.96, 0.98)  # minimumNonoverlap candidates
CEILINGS = (0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2)  # maximumBaselineTrend candidates (|Kendall tau|)
OPEN = (run_a.OPEN_NAP_FLOOR, run_a.OPEN_TREND_CEILING)  # 8a's control, shown for reference only
CHECK_POLICIES = ((0.80, 0.9), (0.88, 0.5), (0.96, 0.3), OPEN)
CHECK_EVERY = 100

PLAIN_GRID_B = {**run_a.PLAIN_GRID, "trends": [0.0, 0.02, 0.05, 0.1], "effects": [0.0, 0.5, 1.0]}
RTM_GRID_B = {"phis": [0.0, 0.2, 0.4, 0.6], "trends": [0.0, 0.02, 0.05], "lags": [0, 3, 6]}
APP = "R7_energy_decline", "int_1_5"  # energy is a 1-5 whole number: the app-conforming scenario
APP_SCENARIOS = [(*APP, 1.0), (*APP, 0.25)]  # (trigger, scale, weekly load-jump gate)
SENSITIVITY_SCENARIOS = [("R7_energy_decline", "continuous", 1.0), ("R7_energy_decline", "continuous", 0.25),
                         ("R7_energy_decline", "int_1_10", 1.0), ("R7_energy_decline", "int_1_10", 0.25),
                         ("R1_readiness_falling", "continuous", 1.0), ("R1_readiness_falling", "int_1_10", 1.0),
                         ("R1_readiness_falling", "int_1_5", 1.0)]  # Rule 1 has no load gate
RECORDS = {"rtm_b": "long", "d26_b": "first_point"}


def nap_of(nap2: int, baseline_n: int, treatment_n: int) -> float:
    return (nap2 / 2) / (baseline_n * treatment_n)


def tau_of(abs_cd: int, baseline_n: int) -> float:
    return abs_cd / ((baseline_n * (baseline_n - 1)) / 2)


def verdict_under(cdc_verdict: str, significant: bool, nap: float, abs_tau: float, floor: float, ceiling: float) -> str:
    """Ruling C's verdict under (floor, ceiling) for phases at or above the 5 / 5 minimum (single_case.py order)."""
    if abs_tau > ceiling or cdc_verdict == "baseline_already_improving":
        return "baseline_unstable"
    if significant and nap >= floor and cdc_verdict == "effect":
        return "effect_supported"
    return "no_effect_detected"


def new_tally() -> dict:
    tally = run_a.new_tally()
    tally.update({"unassessed": 0, "cdc_already": 0, "twin_checks": 0, "tau_hist": {}, "both_hist": {}})
    return tally


def add_case(tally: dict, baseline, treatment, result: dict, check: bool) -> None:
    run_a.add_case(tally, baseline, treatment, result)
    scd, cdc = result["singleCase"], result["dualCriterion"]
    n, m = len(baseline), len(treatment)
    abs_cd = round(abs(scd["baselineTrend"]) * ((n * (n - 1)) / 2))
    nap2 = round(scd["nonoverlap"]["improvedPairs"] * 2)
    nap, abs_tau = nap_of(nap2, n, m), tau_of(abs_cd, n)
    if result["verdict"] == "insufficient_evidence" or nap != scd["nonoverlap"]["nap"] or abs_tau != abs(scd["baselineTrend"]):
        raise AssertionError(f"case outside the 8b shortcut: {baseline} {treatment}")
    if cdc["verdict"] == "baseline_already_improving":
        tally["cdc_already"] += 1
    else:
        tally["tau_hist"][str(abs_cd)] = tally["tau_hist"].get(str(abs_cd), 0) + 1
    significant = scd["exactP"] <= run_a.CONTROL_POLICY["significanceLevel"]
    if significant and cdc["verdict"] == "effect":
        key = f"{nap2},{abs_cd}"
        tally["both_hist"][key] = tally["both_hist"].get(key, 0) + 1
    if check:
        inputs = {"baseline": baseline, "treatment": treatment, "direction": "increase"}
        for floor, ceiling in CHECK_POLICIES:
            policy = {**run_a.CONTROL_POLICY, "minimumNonoverlap": floor, "maximumBaselineTrend": ceiling}
            twin = single_case.assess_ruling_c(inputs, policy, run_a.CONTROL_RULE)["verdict"]
            if twin != verdict_under(cdc["verdict"], significant, nap, abs_tau, floor, ceiling):
                raise AssertionError(f"verdict_under differs from the twin at {floor}, {ceiling}: {inputs}")
        tally["twin_checks"] += 1


def merge(into: dict, other: dict) -> None:
    for key, value in other.items():
        if key == "nap_min_when_significant":
            if value is not None:
                into[key] = value if into[key] is None else min(into[key], value)
        elif isinstance(value, dict):
            for bucket, count in value.items():
                into[key][bucket] = into[key].get(bucket, 0) + count
        else:
            into[key] += value


def under(tally: dict, baseline_n: int, treatment_n: int, floor: float, ceiling: float) -> dict:
    """Counts under a candidate (floor, ceiling), from one tally. ``cases`` = judged (5 baseline points found)."""
    effect = 0
    for key, count in tally["both_hist"].items():
        nap2, abs_cd = (int(part) for part in key.split(","))
        if nap_of(nap2, baseline_n, treatment_n) >= floor and tau_of(abs_cd, baseline_n) <= ceiling:
            effect += count
    unstable = tally["cdc_already"] + sum(count for abs_cd, count in tally["tau_hist"].items()
                                          if tau_of(int(abs_cd), baseline_n) > ceiling)
    return {"cases": tally["cases"], "effect": effect, "unstable": unstable, "unassessed": tally["unassessed"]}


def rtm_cells(scenarios, effects, grid=RTM_GRID_B):
    for trigger, scale, gate in scenarios:
        for phi in grid["phis"]:
            for trend in grid["trends"]:
                for lag in grid["lags"]:
                    for effect in effects:
                        yield {"trigger": trigger, "scale": scale, "gate": gate, "phi": phi, "trend": trend,
                               "lag": lag, "effect": effect}


def tally_names(cell) -> list:
    names = list(gap_trigger.VARIANTS_B)
    return names + [f"unselected_{v}" for v in names] if cell["effect"] == 0 else names


def run_chunk(task):
    """One chunk of one cell, seeded as in 8a (``run_a.cell_key``), so it is order- and process-free."""
    kind, cell, master_seed, split, chunk, reps = task
    rng = random.Random(synth.derive_seed(master_seed, split, run_a.cell_key(kind, cell), chunk))
    if kind == "plain":
        tally = new_tally()
        for i in range(reps):
            baseline, treatment = synth.single_case_series(rng, cell["baseline"], cell["treatment"], cell["phi"],
                                                           cell["trend"], cell["effect"], cell["scale"])
            add_case(tally, baseline, treatment, run_a.assess(baseline, treatment), i % CHECK_EVERY == 0)
        return kind, cell, tally
    tallies = {name: new_tally() for name in tally_names(cell)}
    drawn = done = 0
    while done < reps:
        drawn += 1
        case = gap_trigger.rtm_case_b(rng, cell["trigger"], cell["phi"], cell["scale"], cell["trend"], cell["effect"],
                                      cell["lag"], cell["gate"], RECORDS[kind], run_a.RTM_HORIZON,
                                      unselected=cell["effect"] == 0)
        if case is None:
            continue
        check = done % CHECK_EVERY == 0
        done += 1
        for prefix in ("", "unselected_"):
            if prefix and "unselected" not in case:
                continue
            bases, after = case["unselected" if prefix else "selected"]
            judged = {}  # variants with the same baseline share one twin call
            for variant in gap_trigger.VARIANTS_B:
                tally, baseline = tallies[prefix + variant], bases[variant]
                if baseline is None:
                    tally["unassessed"] += 1
                    continue
                key = tuple(baseline)
                fresh = key not in judged
                if fresh:
                    judged[key] = run_a.assess(baseline, after)
                add_case(tally, baseline, after, judged[key], check and fresh)
    tallies["athletes_drawn"] = drawn
    return kind, cell, tallies


def run_tasks(tasks, processes: int) -> dict:
    """Merged tallies by cell key; the same tasks give the same tallies for any process count or order."""
    results = {}

    def absorb(kind, cell, tally):
        key = run_a.cell_key(kind, cell)
        if key not in results:
            results[key] = {"kind": kind, "cell": cell, "tally": tally}
        elif kind == "plain":
            merge(results[key]["tally"], tally)
        else:
            for name, value in tally.items():
                if name == "athletes_drawn":
                    results[key]["tally"][name] += value
                else:
                    merge(results[key]["tally"][name], value)

    if processes <= 1:
        for task in tasks:
            absorb(*run_chunk(task))
    else:
        with Pool(processes) as pool:
            for out in pool.imap_unordered(run_chunk, tasks, chunksize=1):
                absorb(*out)
    return results
