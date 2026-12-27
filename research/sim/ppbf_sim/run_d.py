"""Item 8d: how often Rule 7 ("load up, wellness down") and Rule 6 ("load jumped") speak on made-up athletes.

Synthetic data only; nothing here is ratified, and this run proposes nothing. Each watched day goes the way
the app reads it: dated records, ``day_windows.py``'s rows, the two readers' twins, then ``derive_suggestions``.
Rule 1 is off, because no readiness method is established (readinessProvenance.ts). No gap is ever opened, so
nothing silences a prompt.

An athlete trains on the same three or four weekdays each week. A session's load is RPE 5 times its minutes: 30, times
one random factor for the whole week (log-normal, mean 1, coefficient of variation ``load_cv``), times
``jump`` from the day of a change on. Each session goes unrated with chance ``missing``. Check-ins come from
``day_series.py``. Load and wellness are drawn apart, so any link between them here is chance.
"""

from __future__ import annotations

import math
import random
import time
from multiprocessing import Pool

from . import day_series, day_windows, load_jumps, progression_rules, run_a, run_c, synth, wellness_trend

SESSION_DAYS = {3: (0, 2, 4), 4: (0, 2, 4, 5)}  # of each 7, so any 7 days in a row hold that many sessions
RPE, MINUTES, LONGEST = 5, 30, 300  # 300: the most minutes the app stores for a session
CHECK_INS, SPREAD = 3, 1.0  # a week; scale points per latent SD. Item 8c varies these.
HISTORY_DAYS, WATCH_DAYS, CHANGE_DAYS = 35, 84, 28
RATIOS = (1.5, 1.75, 2.0, 2.5)  # 2.0 is today's rule; the others are for sensitivity only
TODAY = RATIOS.index(progression_rules.LOAD_JUMP_RATIO)
GRID = {"sessions": [3, 4], "load_cvs": [0.15, 0.3, 0.5], "missing": [0.0, 0.1, 0.25], "phis": [0.0, 0.3, 0.6],
        "jumps": [1.0, 1.5, 2.0, 2.5], "worse": [0.0, 1.0, 1.5]}
TINY_GRID = {"sessions": [3], "load_cvs": [0.3], "missing": [0.0], "phis": [0.3], "jumps": [1.0, 2.5], "worse": [0.0, 1.5]}


def cells(grid=GRID) -> list:
    """``effect`` is 1 for a cell with a real change; ``run_a.build_tasks`` sizes a cell by it."""
    return [{"sessions": sessions, "load_cv": cv, "missing": missing, "phi": phi, "jump": jump, "worse": worse,
             "effect": float(jump != 1.0 or worse != 0.0)}
            for jump in grid["jumps"] for worse in grid["worse"] for sessions in grid["sessions"]
            for cv in grid["load_cvs"] for missing in grid["missing"] for phi in grid["phis"]]


def train(rng, days: int, sessions: int, load_cv: float, missing: float, jump: float, change_day: int) -> list:
    """One athlete's sessions as ``day_windows.py``'s records. The draws do not depend on the jump."""
    sigma = math.sqrt(math.log(1 + load_cv * load_cv))
    out = []
    for day in range(days):
        if day % 7 == 0:
            week = math.exp(sigma * synth.normal(rng) - sigma * sigma / 2)
        if day % 7 in SESSION_DAYS[sessions]:
            rated = rng.random() >= missing
            minutes = min(LONGEST, max(1, math.floor(MINUTES * week * (jump if day >= change_day else 1.0) + 0.5)))
            out.append({"athlete_id": day_series.ATHLETE, "date": day_series.day_name(day), "rpe": RPE if rated else None,
                        "minutes": minutes, "method": day_windows.SELF_REPORT, "completed": True})
    return out


def read_day(check_ins: list, trained: list, today: int) -> tuple:
    """(load ratio or None when the reader is silent, wellness is down, the rule the app shows or None)."""
    athletes, gym_today = [day_series.ATHLETE], day_series.day_name(today)
    jumps = load_jumps.read_load_jumps(day_windows.weekly_session_loads(trained, athletes, gym_today),
                                       day_windows.weekly_load_coverage(trained, [], [], athletes, gym_today))
    declines = wellness_trend.read_wellness_declines(day_windows.wellness_windows(check_ins, athletes, gym_today))
    shown = progression_rules.derive_suggestions({"rollup": [], "loadJumps": jumps, "wellnessDeclines": declines,
                                                  "today": gym_today}) if jumps else []
    if len(shown) > 1:
        raise AssertionError(f"Rules 6 and 7 both spoke on day {today}")
    return (jumps[0]["ratio"] if jumps else None), bool(declines), (shown[0]["rule"] if shown else None)


def new_tally(watched: int) -> dict:
    """Per ratio k (``RATIOS``), a "load prompt" being Rule 6 or 7: days with one and with Rule 7; athletes who ever
    saw Rule 6 and, of those who saw it before any Rule 7, who saw Rule 7 later (``turned``). By watched day: athletes
    whose first load prompt (``first_load``) and first Rule 7 came then, and whose first load prompt was a Rule 7
    (``first_is7``)."""
    zeros = [0] * len(RATIOS)
    return {"athletes": 0, "days": 0, "watched": watched, "silent_days": 0, "never_read": 0, "down_days": 0,
            "load_days": [*zeros], "rule7_days": [*zeros], "rule6": [*zeros], "turned": [*zeros],
            **{f"first_{what}_{k}": [0] * watched for what in ("load", "rule7", "is7") for k in range(len(RATIOS))}}


def add_athlete(tally: dict, days: list) -> None:
    tally["athletes"] += 1
    tally["days"] += len(days)
    tally["silent_days"] += sum(1 for ratio, _, _ in days if ratio is None)
    tally["never_read"] += all(ratio is None for ratio, _, _ in days)
    tally["down_days"] += sum(1 for _, down, _ in days if down)
    for k, needed in enumerate(RATIOS):
        load = [d for d, (ratio, _, _) in enumerate(days) if ratio is not None and ratio >= needed]
        both = [d for d in load if days[d][1]]
        if k == TODAY and [d for d, day in enumerate(days) if day[2]] != load:
            raise AssertionError("the scorer's load prompts differ from the twin's")
        if k == TODAY and [d for d, day in enumerate(days) if day[2] == "load_up_wellness_down"] != both:
            raise AssertionError("the scorer's Rule 7 days differ from the twin's")
        tally["load_days"][k] += len(load)
        tally["rule7_days"][k] += len(both)
        if load:
            tally[f"first_load_{k}"][load[0]] += 1
            tally[f"first_is7_{k}"][load[0]] += days[load[0]][1]
            tally["rule6"][k] += len(load) > len(both)
            tally["turned"][k] += bool(both) and both[0] > load[0]
        if both:
            tally[f"first_rule7_{k}"][both[0]] += 1


def run_chunk(task):
    """One chunk of one cell, seeded as in 8a, so results do not depend on process count or order."""
    kind, cell, master_seed, split, chunk, reps = task
    rng = random.Random(synth.derive_seed(master_seed, split, run_a.cell_key(kind, cell), chunk))
    watched = CHANGE_DAYS if cell["effect"] else WATCH_DAYS
    end = HISTORY_DAYS + watched
    tally = new_tally(watched)
    change = {item: cell["worse"] for item in day_series.ITEMS}
    for _ in range(reps):
        checks = day_series.check_ins(rng, end, CHECK_INS, cell["phi"], SPREAD, change, HISTORY_DAYS)
        trained = train(rng, end, cell["sessions"], cell["load_cv"], cell["missing"], cell["jump"], HISTORY_DAYS)
        add_athlete(tally, [read_day(checks, trained, day) for day in range(HISTORY_DAYS, end)])
    return kind, cell, tally


def run_tasks(tasks, processes: int) -> list:
    """One record per cell, sorted by cell key; the same tasks give the same records for any process count."""
    results = {}

    def absorb(kind, cell, tally):
        key = run_a.cell_key(kind, cell)
        if key in results:
            run_c.merge(results[key]["tally"], tally)
        else:
            results[key] = {"kind": kind, "cell": cell, "tally": tally}

    if processes <= 1:
        for task in tasks:
            absorb(*run_chunk(task))
    else:
        with Pool(processes) as pool:
            for out in pool.imap_unordered(run_chunk, tasks, chunksize=1):
                absorb(*out)
    return [results[key] for key in sorted(results)]


def benchmark(process_counts, athletes: int, master_seed: int, null_reps: int, change_reps: int) -> list:
    """The full grid's projected minutes at each process count. No rate is reported."""
    rows = []
    plan = [c for c in cells() if (c["load_cv"], c["phi"]) == (0.3, 0.3) and (c["jump"], c["worse"]) in ((1.0, 0.0), (2.0, 1.0))]
    for processes in process_counts:
        seconds = 0.0
        for cell in plan:  # each stands for its own sessions and missing share: 9 unchanged and 99 changed cells
            total = 99 * change_reps if cell["effect"] else 9 * null_reps
            tasks = [("rule7", cell, master_seed, "benchmark", chunk, athletes) for chunk in range(processes)]
            started = time.perf_counter()
            run_tasks(tasks, processes)
            seconds += (time.perf_counter() - started) / (processes * athletes) * total
        rows.append({"processes": processes, "projected_minutes": round(seconds / 60, 1)})
    return rows
