"""Item 8c: the check-in wellness flag (wellnessTrend.ts) and 44 variants, on made-up athletes.

Synthetic data only; nothing here is ratified. The flag is read once a day, as a coach opening the board
would see it. A variant changes three numbers: the drop needed (``CUTS``, scale points; the cut-off), the
fewest check-ins on each side (``MINIMUMS``), and which items may raise it (``ITEM_SETS``). Each athlete is
made once and scored under every variant from the same window rows. On every day the scorer's reading at
today's settings is compared with the twin itself, and any difference stops the run.
"""

from __future__ import annotations

import random
import time
from multiprocessing import Pool

from . import day_series, day_windows, run_a, synth, wellness_trend

CUTS = (0.75, 1.0, 1.25, 1.5, 2.0)
MINIMUMS = (2, 3, 4)
ITEM_SETS = {"either": ("energy", "soreness"), "energy": ("energy",), "soreness": ("soreness",)}
SETTINGS = [(items, minimum) for items in ITEM_SETS for minimum in MINIMUMS]
VARIANTS = [(items, minimum, cut) for items, minimum in SETTINGS for cut in CUTS]
TODAY = ("either", wellness_trend.WELLNESS_MIN_CHECKINS, wellness_trend.WELLNESS_SHIFT_POINTS)

HISTORY_DAYS = 35  # the 7 recent and 28 prior days the flag reads
WATCH_DAYS = 84  # an unchanged athlete is watched for 12 weeks
SOON_DAYS, LATE_DAYS = 7, 14  # after a real change
GRID = {"per_week": [2, 3, 5], "phis": [0.0, 0.3, 0.6], "spreads": [0.7, 1.0, 1.3],
        "changed": ["energy", "soreness", "both"], "effects": [0.5, 1.0, 1.5]}
TINY_GRID = {"per_week": [3], "phis": [0.3], "spreads": [1.0], "changed": ["both"], "effects": [1.5]}


def null_cells(grid=GRID) -> list:
    return [{"per_week": w, "phi": phi, "spread": s, "effect": 0.0}
            for w in grid["per_week"] for phi in grid["phis"] for s in grid["spreads"]]


def cells(grid=GRID) -> list:
    return null_cells(grid) + [{**cell, "changed": which, "effect": effect} for cell in null_cells(grid)
                               for which in grid["changed"] for effect in grid["effects"]]


def worsening(row: dict, item: str) -> tuple:
    """(points the item's average moved the bad way or None, fewest check-ins on a side): the twin's sums."""
    recent, prior = row[f"{item}_recent_avg"], row[f"{item}_prior_avg"]
    fewest = min(row[f"{item}_recent_count"], row[f"{item}_prior_count"])
    if recent is None or prior is None:
        return None, fewest
    better_high = wellness_trend.WELLNESS_DIRECTIONS[item] == "higher_is_better"
    return (prior - recent if better_high else recent - prior), fewest


def read_day(record: list, today: int) -> list:
    """For each of ``SETTINGS``, the largest worsening it may read on day ``today``, or None when it can read none."""
    rows = day_windows.wellness_windows(record, [day_series.ATHLETE], day_series.day_name(today))
    return read_row(rows[0]) if rows else [None] * len(SETTINGS)  # no check-in in the 35 days: no row


def read_row(row: dict) -> list:
    moved = {item: worsening(row, item) for item in day_series.ITEMS}
    twin = {d["item"] for d in wellness_trend.read_wellness_declines([row])}
    mine = {item for item, (points, fewest) in moved.items() if points is not None and fewest >= TODAY[1]
            and flagged(points, TODAY[2])}
    if mine != twin:
        raise AssertionError(f"the scorer differs from the twin: {row}")
    out = []
    for items, minimum in SETTINGS:
        seen = [moved[i][0] for i in ITEM_SETS[items] if moved[i][0] is not None and moved[i][1] >= minimum]
        out.append(max(seen) if seen else None)
    return out


def flagged(points, cut: float) -> bool:
    return points is not None and points >= cut - wellness_trend.FLOAT_TOLERANCE


def new_tally(watched: int) -> dict:
    """Counts per variant (``VARIANTS`` order) and per setting (``SETTINGS`` order)."""
    zeros = [0] * len(VARIANTS)
    return {"athletes": 0, "days": 0, "watched": watched, "soon": [*zeros], "late": [*zeros], "ever": [*zeros],
            "flag_days": [*zeros], "late_gained": [*zeros], "late_lost": [*zeros], "unread_days": [0] * len(SETTINGS)}


def add_athlete(tally: dict, readings: list) -> None:
    """``readings``: ``read_day`` for each watched day in order, the first being the day of any change.

    ``late_gained`` and ``late_lost`` count athletes on whom a variant and today's rule differ within 14 days.
    """
    late = [False] * len(VARIANTS)
    tally["athletes"] += 1
    tally["days"] += len(readings)
    for s in range(len(SETTINGS)):
        points = [day[s] for day in readings]
        tally["unread_days"][s] += sum(1 for p in points if p is None)
        for c, cut in enumerate(CUTS):
            days = [d for d, p in enumerate(points) if flagged(p, cut)]
            if not days:
                continue
            v = s * len(CUTS) + c
            tally["ever"][v] += 1
            tally["flag_days"][v] += len(days)
            tally["soon"][v] += days[0] < SOON_DAYS
            late[v] = days[0] < LATE_DAYS
    today = late[VARIANTS.index(TODAY)]
    for v, found in enumerate(late):
        tally["late"][v] += found
        tally["late_gained"][v] += found and not today
        tally["late_lost"][v] += today and not found


def run_chunk(task):
    """One chunk of one cell, seeded as in 8a, so results do not depend on process count or order."""
    kind, cell, master_seed, split, chunk, reps = task
    rng = random.Random(synth.derive_seed(master_seed, split, run_a.cell_key(kind, cell), chunk))
    watched = LATE_DAYS if cell["effect"] else WATCH_DAYS
    which = day_series.ITEMS if cell.get("changed") == "both" else (cell.get("changed"),)
    change = {item: cell["effect"] for item in which} if cell["effect"] else None
    tally = new_tally(watched)
    for _ in range(reps):
        record = day_series.check_ins(rng, HISTORY_DAYS + watched, cell["per_week"], cell["phi"], cell["spread"],
                                      change, HISTORY_DAYS)
        add_athlete(tally, [read_day(record, day) for day in range(HISTORY_DAYS, HISTORY_DAYS + watched)])
    return kind, cell, tally


def merge(into: dict, other: dict) -> None:
    for key, value in other.items():
        if isinstance(value, list):
            into[key] = [a + b for a, b in zip(into[key], value)]
        elif key != "watched":
            into[key] += value


def run_tasks(tasks, processes: int) -> list:
    """One record per cell, sorted by cell key; the same tasks give the same records for any process count."""
    results = {}

    def absorb(kind, cell, tally):
        key = run_a.cell_key(kind, cell)
        if key in results:
            merge(results[key]["tally"], tally)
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


def benchmark(process_counts, athletes: int, master_seed: int, null_reps: int, power_reps: int) -> list:
    """Athletes a second at each process count, and the full grid's projected minutes. No rate is reported."""
    rows = []
    for processes in process_counts:
        seconds = 0.0
        for per_week in GRID["per_week"]:
            for effect, count, reps in ((0.0, 9, null_reps), (1.0, 81, power_reps)):
                cell = {"per_week": per_week, "phi": 0.3, "spread": 1.0, "effect": effect}
                if effect:
                    cell["changed"] = "both"
                tasks = [("wellness", cell, master_seed, "benchmark", chunk, athletes) for chunk in range(processes)]
                started = time.perf_counter()
                run_tasks(tasks, processes)
                seconds += (time.perf_counter() - started) / (processes * athletes) * count * reps
        rows.append({"processes": processes, "projected_minutes": round(seconds / 60, 1)})
    return rows
