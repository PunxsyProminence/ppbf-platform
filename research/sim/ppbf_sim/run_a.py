"""Item 8a: CPU benchmark and run (a), ruling C's false-effect rate and power, by the twins.

Synthetic data only. Results are measurements, not policy: no value here is ratified, and
nothing proposes a v2 bar (that is item 8b).

THE CONTROL is the approved v1 lesson bar (``APPROVED_ATHLETE_LESSON_V1``,
apps/web/src/server/pilot/learningPolicyApprovedV1.ts): 5 before, 5 after, conservative dual
criterion with shift 0.25 SD, alpha 0.05, 3 immediacy points, trend screen NAP 0.85; and, by
D2, the same 5, 5 and 0.05 for the Mann-Whitney + NAP half. That half's NAP floor and
baseline-trend ceiling have no approved value (D2: set only from this simulation), so the
control runs them OPEN: the narrowest values its validator accepts (``OPEN_NAP_FLOOR``,
``OPEN_TREND_CEILING``). The trend ceiling then refuses only a perfectly monotone baseline.
"""

from __future__ import annotations

import math
import os
import random
import time
from multiprocessing import Pool

from . import gap_trigger, single_case, synth

OPEN_NAP_FLOOR = 1e-9
OPEN_TREND_CEILING = 1 - 1e-9
CONTROL_RULE = {
    "baselinePoints": 5, "afterPoints": 5, "shiftSd": 0.25, "alpha": 0.05,
    "immediacyFirstPoints": 3, "baselineTrendScreenMaxNap": 0.85,
}
CONTROL_POLICY = {
    "policyVersion": "sim-control-v1-open-floors", "ratifiedByAccountId": "simulation",
    "ratifiedAt": "2026-12-22T00:00:00Z", "minimumBaselineObservations": 5,
    "minimumTreatmentObservations": 5, "minimumNonoverlap": OPEN_NAP_FLOOR,
    "maximumBaselineTrend": OPEN_TREND_CEILING, "significanceLevel": 0.05,
}

PLAIN_GRID = {
    "phases": [(5, 5), (6, 6), (8, 8), (10, 10), (5, 10), (10, 5)],
    "phis": [0.0, 0.2, 0.4, 0.6], "trends": [0.0, 0.1],
    "scales": ["continuous", "int_1_10", "int_1_5"], "effects": [0.0, 0.5, 1.0, 2.0],
}
RTM_GRID = {
    "triggers": list(gap_trigger.TRIGGERS), "phis": [0.0, 0.2, 0.4, 0.6],
    "scales": ["continuous", "int_1_10", "int_1_5"], "effects": [0.0, 0.5, 1.0], "lags": [0, 3],
}
RTM_HORIZON = 36  # points watched for a first firing (12 weeks at 3 a week)
VERDICTS = ("effect_supported", "no_effect_detected", "baseline_unstable", "insufficient_evidence")


def new_tally() -> dict:
    # "disagree" counts the app's SCD_TESTS_DISAGREE reason code, which is not emitted when either test
    # abstains; "effects_differ" counts exactly one test finding an effect (the exclusive-or). Files
    # without it give the same number as scd_effect + cdc_effect - 2 * effect_supported.
    names = ("cases", *VERDICTS, "scd_effect", "cdc_effect", "disagree", "effects_differ", "scd_significant")
    tally = {name: 0 for name in names}
    tally["nap_min_when_significant"] = None
    return tally


def assess(baseline, treatment) -> dict:
    """Ruling C by its twin under the control, direction "higher is better"."""
    return single_case.assess_ruling_c(
        {"baseline": baseline, "treatment": treatment, "direction": "increase"}, CONTROL_POLICY, CONTROL_RULE)


def add_case(tally: dict, baseline, treatment, result=None) -> dict:
    """Tally one case; ``result`` lets a caller pass a verdict it already has (item 8b caches them)."""
    result = result or assess(baseline, treatment)
    scd, cdc = result["singleCase"], result["dualCriterion"]
    tally["cases"] += 1
    tally[result["verdict"]] += 1
    tally["scd_effect"] += scd["verdict"] == "effect_supported"
    tally["cdc_effect"] += cdc["verdict"] == "effect"
    tally["disagree"] += "SCD_TESTS_DISAGREE" in result["reasons"]
    tally["effects_differ"] += (scd["verdict"] == "effect_supported") != (cdc["verdict"] == "effect")
    if scd["exactP"] <= CONTROL_POLICY["significanceLevel"]:
        tally["scd_significant"] += 1
        nap, low = scd["nonoverlap"]["nap"], tally["nap_min_when_significant"]
        tally["nap_min_when_significant"] = nap if low is None else min(low, nap)
    return result


def merge(into: dict, other: dict) -> None:
    for key, value in other.items():
        if key == "nap_min_when_significant":
            if value is not None:
                into[key] = value if into[key] is None else min(into[key], value)
        else:
            into[key] += value


def cell_key(kind: str, cell: dict) -> str:
    return kind + ":" + ",".join(f"{k}={cell[k]}" for k in sorted(cell))


def run_chunk(task):
    """One chunk of one cell, seeded from (master seed, split, cell, chunk): order-free and reproducible."""
    kind, cell, master_seed, split, chunk, reps = task
    rng = random.Random(synth.derive_seed(master_seed, split, cell_key(kind, cell), chunk))
    if kind == "plain":
        tally = new_tally()
        for _ in range(reps):
            series = synth.single_case_series(rng, cell["baseline"], cell["treatment"], cell["phi"],
                                              cell["trend"], cell["effect"], cell["scale"])
            add_case(tally, *series)
        return kind, cell, tally
    tallies = {variant: new_tally() for variant in gap_trigger.VARIANTS}
    tallies["athletes_drawn"] = 0
    done = 0
    while done < reps:
        tallies["athletes_drawn"] += 1
        case = gap_trigger.gap_trigger_case(rng, cell["trigger"], cell["phi"], cell["scale"], cell["effect"],
                                            cell["lag"], 5, 5, RTM_HORIZON)
        if case is None:
            continue
        done += 1
        bases, after = case
        for variant in gap_trigger.VARIANTS:
            add_case(tallies[variant], bases[variant], after)
    return kind, cell, tallies


def plain_cells(grid=PLAIN_GRID):
    for (baseline, treatment) in grid["phases"]:
        for phi in grid["phis"]:
            for trend in grid["trends"]:
                for scale in grid["scales"]:
                    for effect in grid["effects"]:
                        yield {"baseline": baseline, "treatment": treatment, "phi": phi, "trend": trend,
                               "scale": scale, "effect": effect}


def rtm_cells(grid=RTM_GRID):
    for trigger in grid["triggers"]:
        for phi in grid["phis"]:
            for scale in grid["scales"]:
                for effect in grid["effects"]:
                    for lag in grid["lags"]:
                        yield {"trigger": trigger, "phi": phi, "scale": scale, "effect": effect, "lag": lag}


def build_tasks(kind, cells, master_seed, split, null_reps, power_reps, chunk_reps):
    tasks = []
    for cell in cells:
        total = null_reps if cell["effect"] == 0 else power_reps
        for chunk in range(math.ceil(total / chunk_reps)):
            tasks.append((kind, cell, master_seed, split, chunk, min(chunk_reps, total - chunk * chunk_reps)))
    return tasks


def run_tasks(tasks, processes: int) -> dict:
    """Merged tallies by cell key. The same tasks give the same tallies for any process count."""
    results = {}

    def absorb(kind, cell, tally):
        key = cell_key(kind, cell)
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


def wilson(successes: int, trials: int, z: float = 1.959963984540054):
    """Wilson 95% interval for a rate."""
    if trials == 0:
        return None, None
    p = successes / trials
    denominator = 1 + z * z / trials
    centre = (p + z * z / (2 * trials)) / denominator
    half = z * math.sqrt(p * (1 - p) / trials + z * z / (4 * trials * trials)) / denominator
    return max(0.0, centre - half), min(1.0, centre + half)


def _bench_chunk(task):
    scale, cases, seed = task
    rng = random.Random(seed)
    tally = new_tally()
    for _ in range(cases):
        add_case(tally, *synth.single_case_series(rng, 5, 5, 0.0, 0.0, 0.0, scale))
    return tally["cases"]


def benchmark(process_counts, cases_per_process: int, master_seed: int, scales=("continuous", "int_1_5")):
    """Ruling C evaluations per second at 5 v 5, wall clock (making each series is inside it)."""
    rows = []
    for scale in scales:
        for processes in process_counts:
            tasks = [(scale, cases_per_process, synth.derive_seed(master_seed, "bench", scale, processes, i))
                     for i in range(processes)]
            if processes == 1:
                started = time.perf_counter()
                _bench_chunk(tasks[0])
                wall = time.perf_counter() - started
            else:
                with Pool(processes) as pool:
                    pool.map(_bench_chunk, [(scale, 50, 0)] * processes)  # warm the workers
                    started = time.perf_counter()
                    pool.map(_bench_chunk, tasks, chunksize=1)
                    wall = time.perf_counter() - started
            evaluations = processes * cases_per_process
            rows.append({"scale": scale, "processes": processes, "evaluations": evaluations,
                         "wall_seconds": round(wall, 3), "evaluations_per_second": round(evaluations / wall, 1),
                         "microseconds_per_evaluation_per_process": round(wall * processes / evaluations * 1e6, 1)})
    return {"logical_cpus": os.cpu_count(), "phase": "5v5", "rows": rows}
