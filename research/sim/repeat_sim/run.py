"""The pre-registered cells, what is counted in each, and the rule that says whether an option holds."""

from __future__ import annotations

import random
from itertools import combinations, product
from multiprocessing import Pool
from statistics import NormalDist

from ppbf_sim import run_a, run_lesson, synth

from . import rules, season

OPTIONS, DELAYS = (0, 1, 2, 3, 4), (3, 8)
DECIDING = ("likely_worked", "worked_replicated")
LIMIT = 0.05  # learningPolicyApprovedV1.ts effectRule.alpha, and the lesson bar's own limit
MOST_DRAWS = 300  # athletes drawn for each one a chunk needs taught, before it stops short
YEAR = 104  # sessions, at two a week
FOR_GOOD = 100_000  # days
FAULT_RULES = ("as_built", "one_fault_off")
STORIES = (*(("steady", trend) for trend in (0.0, 0.02, 0.05)), *((story, 0.0) for story in (*season.AWAY, *season.COACH)))
BASE = {"chances": 2, "level": 0.9, "phi": 0.0, "trend": 0.0, "trained": 1 / 3, "per_week": 2, "sessions": YEAR,
        "story": "steady", "effect": 0.0, "lasts": FOR_GOOD, "works": "none", "spread": 1.0, "carry": 0.0,
        "behaviours": 1, "onset": 0, "link": 0.0, "together": False, "waits": False}
NEAR = {"chances": (2, 10), "level": (0.90, 0.95)}
SHARES = (1 / 3, 2 / 3)  # of the chances, those in the setting the lesson trains
EIGHT_WEEKS = 56


def _cells(grid: dict, option: int, **fixed) -> list:
    """The grid's cells; option 4 has three behaviours, coded from the same day or 12 sessions apart, half in step."""
    more = {"onset": (0, 12)} if option == 4 else {}
    base = {**BASE, **({"behaviours": 3, "link": 0.5} if option == 4 else {})}
    return [{**base, **fixed, **dict(zip((*grid, *more), values))} for values in product(*grid.values(), *more.values())]


def false_cells(option: int) -> list:
    """The cells that decide: no lesson does anything, or one of them does nothing among others that work."""
    fault = [{"story": story, "trend": trend} for story, trend in STORIES]
    together = [{"story": story, "together": True} for story in season.AWAY] if option == 4 else []
    grid = {**NEAR, "phi": (0.0, 0.3, 0.6)}
    nothing = [cell for each in fault for cell in _cells({**grid, "trained": SHARES}, option, **each)]
    nothing += [cell for each in together for cell in _cells(grid, option, **each)]
    nothing += [cell for each in (*fault, *together) for cell in _cells(grid, option, **each, waits=True)]
    grid = {**NEAR, "phi": (0.0, 0.6), "effect": (0.1, 0.5), "works": ("first", "not_first", "not_third"),
            "spread": (0.0, 1.0) if option == 3 else (1.0,)}
    lasts = FOR_GOOD if option in (3, 4) else EIGHT_WEEKS
    return nothing + [cell for each in ({}, {"trend": 0.05}, {"story": "coach_80"}, {"waits": True})
                      for cell in _cells(grid, option, **each, lasts=lasts)]


def real_cells(option: int) -> list:
    """Every lesson works, for good or for 8 weeks; two years. In option 3 it spreads to the other settings or not."""
    grid = {**NEAR, "chances": (2, 5, 10), "phi": (0.0, 0.6), "trained": SHARES, "effect": (0.7, 0.5, 0.3, 0.1),
            "lasts": (FOR_GOOD, EIGHT_WEEKS), "spread": (0.0, 1.0) if option == 3 else (1.0,)}
    return _cells(grid, option, works="all", sessions=2 * YEAR)


SENSITIVITY = {"per_week_1": {"per_week": 1}, "level_85": {"level": 0.85}, "trend_10": {"trend": 0.1},
               "spread_half": {"spread": 0.5}, "snapshot_kept": {}, "two_behaviours": {"behaviours": 2},
               "in_step": {"link": 0.9, "together": True}, "carries_over": {"carry": 0.5}}
ONLY_OPTION_4 = ("two_behaviours", "in_step", "carries_over")


def sensitivity_cells(option: int, name: str) -> list:
    """One change at a time: four stories without an effect, and lessons that work well or by half."""
    if name in ONLY_OPTION_4 and option != 4:
        return []
    change, grid = SENSITIVITY[name], {**NEAR, "phi": (0.0, 0.6)}
    grid = {k: v for k, v in grid.items() if k not in change}
    weeks = YEAR * change.get("per_week", 2) // 2
    null = [cell for story, trend in (("steady", 0.0), ("steady", 0.05), ("goes_fast", 0.0), ("goes_slow", 0.0))
            for cell in _cells(grid, option, **{"story": story, "trend": trend, "sessions": weeks, **change})]
    real = _cells({**grid, "effect": (0.5, 0.1), "lasts": (FOR_GOOD, EIGHT_WEEKS)}, option,
                  **{"works": "all", "sessions": 2 * weeks, **change})
    return list({run_a.cell_key("", cell): cell for cell in null + real}.values())  # a changed trend makes two stories one


SWITCH_STORIES = {"works_and_holds": (0.1, FOR_GOOD), "works_in_part": (0.5, FOR_GOOD), "works_then_relapses": (0.1, EIGHT_WEEKS)}
SWITCHED_OFF = ((), *((one,) for one in season.SWITCHES), *combinations(season.SWITCHES, 2), season.SWITCHES)


def switch_cells() -> list:
    return [cell for effect, lasts in SWITCH_STORIES.values()
            for cell in _cells(NEAR, 0, phi=0.3, effect=effect, lasts=lasts, works="all", sessions=2 * YEAR)]


def new_tally() -> dict:
    return {"athletes": 0, "taught": 0, "lessons": 0, "capped": 0, **{name: {"athletes": 0, "true": 0, "false": 0, "given": 0, "given_false": 0, "weeks": {}}
                                            for name in rules.NEEDED}}


def count(tally: dict, lessons: list) -> None:
    """One athlete. A label is false when any lesson behind it did nothing; reaching one reaches the weaker ones too.
    ``weeks`` has the week of the first true one."""
    tally["athletes"] += 1
    tally["taught"] += bool(lessons)  # had a lesson looked at: only these can get a label
    tally["lessons"] += len(lessons)
    for name, needed in rules.NEEDED.items():
        reached = [lesson for lesson in lessons if lesson["label"] and rules.NEEDED[lesson["label"]] >= needed]
        false = [lesson for lesson in reached
                 if not all(each["worked"] for each in (lesson["behind"] if needed > 1 else [lesson]))]
        true = [lesson for lesson in reached if not any(lesson is each for each in false)]
        if true:
            week = str(true[0]["week"])
            tally[name]["weeks"][week] = tally[name]["weeks"].get(week, 0) + 1
        for key, value in (("athletes", bool(reached)), ("true", bool(true)), ("false", bool(false)),
                           ("given", len(reached)), ("given_false", len(false))):
            tally[name][key] += value


def run_chunk(task) -> tuple:
    """One chunk of one cell, under the one-fault rule as built and off. The same athletes for every option and
    delay until their lessons differ.

    ``base`` is what the size counts: every ``athletes``, or only those ``taught``, drawing athletes until there are
    enough or the cap is reached. ``capped`` counts the chunks that stopped short."""
    index, cell, option, delay, off, seed_parts, chunk, size, base = task
    rng = random.Random(synth.derive_seed(*seed_parts, run_a.cell_key("repeat", cell), chunk))
    tallies = {name: new_tally() for name in FAULT_RULES}
    while tallies["as_built"][base] < size:
        if tallies["as_built"]["athletes"] >= MOST_DRAWS * size:
            for tally in tallies.values():
                tally["capped"] = 1
            break
        first = not tallies["as_built"]["athletes"]
        seed = int(rng.random() * 2 ** 53)
        lessons = season.athlete(random.Random(seed), cell, option, delay, off)
        count(tallies["as_built"], lessons)
        if first:  # the short way to the verdict against the whole twin; a difference stops the run
            for lesson in lessons:
                before, after = (rules.rates(lesson[side], lesson["unit"].only) for side in ("before", "after"))
                if len(before) >= rules.POINTS:
                    run_lesson.check_with_twin(list(before), list(after), run_lesson.judge(before, after))
        count(tallies["one_fault_off"], season.athlete(random.Random(seed), cell, option, delay, (*off, "one_fault"))
              if option in (1, 2) or off else season.one_fault_off(lessons))
    return index, tallies


def merge(into: dict, other: dict) -> None:
    for key, value in other.items():
        if isinstance(value, dict):
            merge(into.setdefault(key, {}), value)
        else:
            into[key] = into.get(key, 0) + value


def run_tasks(jobs: list, seed_parts: tuple, chunk: int, processes: int) -> list:
    """``jobs`` is [(cell, option, delay, switched off, size, base)]; the same jobs give the same records at any count."""
    tasks = [(i, cell, option, delay, off, seed_parts, c, min(chunk, n - c * chunk), base)
             for i, (cell, option, delay, off, n, base) in enumerate(jobs) for c in range(-(-n // chunk))]
    results = [{} for _ in jobs]
    if processes <= 1:
        for index, tallies in map(run_chunk, tasks):
            merge(results[index], tallies)
    else:
        with Pool(processes) as pool:
            for index, tallies in pool.imap_unordered(run_chunk, tasks):
                merge(results[index], tallies)
    for tallies in results:
        for tally in tallies.values():
            for name in rules.NEEDED:
                tally[name]["weeks"] = dict(sorted(tally[name]["weeks"].items(), key=lambda pair: int(pair[0])))
    return [{"cell": cell, "off": list(off), "tally": tallies} for (cell, _, _, off, *_), tallies in zip(jobs, results)]


def judge(records: list) -> dict:
    """Whether one option at one delay HOLDS, and its reach, for the one-fault rule as built (which decides) and off."""
    false = [r for r in records if r["cell"]["works"] != "all"]
    real = [r for r in records if r["cell"]["works"] == "all"]
    z = NormalDist().inv_cdf(1 - LIMIT)  # not divided by the cells: all must pass, so the one that is over the limit must too
    out = {"false_cells": len(false), "z": round(z, 4)}
    for rule in FAULT_RULES:
        worst = {}
        for name in DECIDING:
            def bound(record):
                tally = record["tally"][rule]
                return run_a.wilson(tally[name]["false"], tally["taught"], z)[1] if tally["taught"] else 1.0
            top = max(false, key=bound)
            tally = top["tally"][rule]
            worst[name] = {"false": tally[name]["false"], "taught": tally["taught"], "athletes": tally["athletes"],
                           "upper": bound(top), "cell": top["cell"]}
        reach = {name: sum(r["tally"][rule][name]["true"] / r["tally"][rule]["athletes"] for r in real) / len(real)
                 for name in rules.NEEDED}
        capped = [{"cell": r["cell"], "taught": r["tally"][rule]["taught"], "athletes": r["tally"][rule]["athletes"]}
                  for r in false if r["tally"][rule]["capped"]]
        holds = not capped and all(each["upper"] <= LIMIT for each in worst.values())
        over = any(r["tally"][rule][name]["false"] > LIMIT * r["tally"][rule]["taught"] for r in false for name in DECIDING
                   if not r["tally"][rule]["capped"])
        never = [name for name in DECIDING if not any(r["tally"][rule][name]["athletes"] for r in records)]
        result = "never given" if DECIDING[0] in never else "holds" if holds else "fails" if over else "cannot tell"
        out[rule] = {"result": result, "never_given": never, "capped": capped, "worst": worst, "mean_reach": reach}
    return out


def select(judged: dict) -> dict:
    """``judged`` is option -> delay -> ``judge``. Each option stands alone; between its delays, the higher mean reach
    of ``likely_worked``, then the shorter delay."""
    picks = {}
    for option, delays in judged.items():
        holding = [delay for delay in delays if delays[delay]["as_built"]["result"] == "holds"]
        picks[option] = max(holding, key=lambda d: (delays[d]["as_built"]["mean_reach"]["likely_worked"], -int(d)), default=None)
    return picks
