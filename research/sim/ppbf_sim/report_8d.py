"""Item 8d: the tables of the Rule 7 run, its hold-out check, and run (d)'s table from item 8b's committed data."""

from __future__ import annotations

import itertools
from pathlib import Path

from . import run_b
from .run_a import wilson
from .run_d import RATIOS, TODAY, new_tally

HOLDOUT_CELLS = 5
RULING_C = (0.96, 0.9)  # NAP floor and |Kendall tau| ceiling, OD-2026-12-23-001
RULING_C_SCALES = {"int_1_5": "whole answers 1-5 (what the ruling covers)", "continuous": "continuous (outside the ruling)"}


def _pct(x: float) -> str:
    return f"{100 * x:.1f}"


def within(tally: dict, what: str, days: int, k: int = TODAY) -> float:
    """Share of athletes whose first prompt (``load``: Rule 6 or 7; ``rule7``) came in the first ``days`` days."""
    return sum(tally[f"first_{what}_{k}"][:days]) / tally["athletes"]


def adds_up(tally: dict) -> bool:
    """False for counts that break one of these facts, each true of all that ``run_d.add_athlete`` and ``merge`` write:

    - every count is a whole number, never negative, and there is one for each ratio or watched day;
    - an athlete never read is silent on every day and has no prompt, and any other is read on some day;
    - a day has a load prompt only if it is read, and Rule 7 is a load prompt on a day of worse wellness;
    - an athlete has no prompt before the first one, so at most one a day from then on;
    - the first Rule 7 comes no earlier than the first load prompt. On the same day it is the first load prompt;
      otherwise the athlete saw Rule 6 and then turned;
    - an athlete saw Rule 6 if some load prompt was not a Rule 7, and only such an athlete has those days;
    - a higher ratio is reached on no day that a lower one is not, and each athlete whom the lower one finds
      first, or alone, has a day of their own there.

    A wrong tally can still pass, for one when two cells have their counts swapped: only a second run shows that.
    """
    watched, blank = tally["watched"], new_tally(tally["watched"])
    if tally.keys() != blank.keys() or any(isinstance(b, list) and len(tally[key]) != len(b) for key, b in blank.items()):
        return False
    if any(type(n) is not int or n < 0 for value in tally.values() for n in (value if isinstance(value, list) else [value])):
        return False
    days, silent, never, down = (tally[f] for f in ("days", "silent_days", "never_read", "down_days"))
    if never * watched > silent or silent + tally["athletes"] - never > days:
        return False
    before = None  # the counts of the next lower ratio
    for k in range(len(RATIOS)):
        first = {what: tally[f"first_{what}_{k}"] for what in ("load", "rule7", "is7")}
        load, rule7, is7 = (sum(f) for f in first.values())
        load_days, rule7_days, rule6 = tally["load_days"][k], tally["rule7_days"][k], tally["rule6"][k]
        most = {what: sum(n * (watched - d) for d, n in enumerate(first[what])) for what in ("load", "rule7")}
        by_day = {what: list(itertools.accumulate(first[what])) for what in first}
        began_with_6 = [a - b for a, b in zip(by_day["load"], by_day["is7"])]
        turned = [a - b for a, b in zip(by_day["rule7"], by_day["is7"])]
        if not (load <= tally["athletes"] - never and load_days <= min(days - silent, most["load"])
                and rule7 <= rule7_days <= min(down, most["rule7"]) and load_days + down - rule7_days <= days
                and all(a <= b for a, b in zip(turned, [0, *began_with_6]))
                and all(a <= min(b, c) for a, b, c in zip(first["is7"], first["load"], first["rule7"]))
                and tally["turned"][k] == rule7 - is7
                and load - is7 <= rule6 <= min(load, load_days - rule7_days) and load_days - rule7_days <= rule6 * watched):
            return False
        now = {"load": (by_day["load"], load_days), "rule7": (by_day["rule7"], rule7_days),
               "rule6": ([rule6], load_days - rule7_days)}
        for what, (athletes, prompts) in now.items() if before else ():
            low_athletes, low_prompts = before[what]
            if not all(0 <= low - high <= low_prompts - prompts for low, high in zip(low_athletes, athletes)):
                return False
        before = now
    return True


def mean(records: list, value) -> float:
    """Every cell weighs the same."""
    return sum(value(r["tally"]) for r in records) / len(records)


def pick(records: list, **wanted) -> list:
    return [r for r in records if all(r["cell"][key] == value for key, value in wanted.items())]


def worst_unchanged(records: list) -> list:
    """The unchanged cells where most athletes saw Rule 7; the hold-out runs these again on fresh athletes."""
    rows = [r for r in records if not r["cell"]["effect"]]
    order = sorted(range(len(rows)), key=lambda i: (-within(rows[i]["tally"], "rule7", 84), i))
    return [rows[i]["cell"] for i in order[:HOLDOUT_CELLS]]


def _table(head: list, rows: list) -> list:
    return ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)] + ["| " + " | ".join(map(str, r)) + " |" for r in rows] + [""]


def pooled(records: list, part, whole) -> str:
    """Share over all the cells together, and how many athletes or days it rests on."""
    count = sum(whole(r["tally"]) for r in records)
    return f"{_pct(sum(part(r['tally']) for r in records) / count)} ({count})" if count else "- (0)"


def write_tables(out: Path, doc: dict, holdout: dict | None) -> None:
    records, k = doc["results"], TODAY
    values = {key: sorted({r["cell"][key] for r in records}) for key in ("sessions", "load_cv", "missing", "phi", "jump", "worse")}
    unchanged = pick(records, jump=1.0, worse=0.0)
    lines = ["# Item 8d tables (generated by `item8d.py report`; do not edit)", "",
             f"Run at `{doc['pins']['head']}`. Percent of athletes unless it says days. Every cell weighs the same, except in",
             "columns with a count in brackets: those pool the athletes (or days) of all their cells, and the count is how many.",
             "A \"load prompt\" is Rule 6 or Rule 7.", "", "## Unchanged athletes, 12 weeks", ""]
    rows = []
    for sessions in values["sessions"]:
        for missing in values["missing"]:
            for cv in values["load_cv"]:
                group = pick(unchanged, sessions=sessions, missing=missing, load_cv=cv)
                rows.append([sessions, _pct(missing), cv, *(_pct(mean(group, f)) for f in (
                    lambda t: within(t, "load", 84), lambda t: t["rule6"][k] / t["athletes"], lambda t: within(t, "rule7", 84),
                    lambda t: t["rule7_days"][k] / t["days"], lambda t: t["down_days"] / t["days"],
                    lambda t: t["silent_days"] / t["days"], lambda t: t["never_read"] / t["athletes"])),
                    pooled(group, lambda t: t["load_days"][k], lambda t: t["days"] - t["silent_days"]),
                    pooled(group, lambda t: t["turned"][k], lambda t: sum(t[f"first_load_{k}"]) - sum(t[f"first_is7_{k}"]))])
    lines += _table(["sessions a week", "ratings missing", "load spread (CV)", "any load prompt", "Rule 6", "Rule 7", "days with Rule 7",
                     "days wellness is down", "days the load reader is silent", "never read", "load prompt, of the days read", "Rule 6 first, then Rule 7"], rows)
    lines += ["## The same by phi, no ratings missing", ""]
    lines += _table(["phi", "any load prompt", "Rule 7"], [
        [phi, *(_pct(mean(pick(unchanged, phi=phi, missing=0.0), lambda t, w=w: within(t, w, 84))) for w in ("load", "rule7"))]
        for phi in values["phi"]])
    lines += ["## From the day of a real change", "", "The rows with load x 1.0 and worse by 0.0 are unchanged athletes: what chance alone gives.",
              "\"First is Rule 7\" is of athletes with a load prompt in 28 days.", ""]
    rows = []
    for sessions in values["sessions"]:
        for missing in values["missing"]:
            for jump in values["jump"]:
                for worse in values["worse"]:
                    group = pick(records, sessions=sessions, missing=missing, jump=jump, worse=worse)
                    rows.append([sessions, _pct(missing), jump, worse,
                                 *(_pct(mean(group, lambda t, w=what, d=days: within(t, w, d)))
                                   for what in ("load", "rule7") for days in (7, 14, 28)),
                                 pooled(group, lambda t: sum(t[f"first_is7_{k}"][:28]), lambda t: sum(t[f"first_load_{k}"][:28]))])
    lines += _table(["sessions a week", "ratings missing", "load x", "wellness worse by", "load prompt in 7 days", "in 14", "in 28",
                     "Rule 7 in 7 days", "in 14", "in 28", "first is Rule 7"], rows)
    lines += ["## Other load ratios, no ratings missing (sensitivity only; 2.0 is the ruling)", ""]
    both = [r for r in pick(records, missing=0.0) if r["cell"]["jump"] >= 2 and r["cell"]["worse"] >= 1]
    quiet = pick(unchanged, missing=0.0)
    lines += _table(["ratio", "unchanged: any load prompt, 12 weeks", "unchanged: Rule 7, 12 weeks", "unchanged: Rule 7 in 14 days",
                     "load 2x or more and wellness worse: Rule 7 in 14 days"],
                    [[needed, *(_pct(mean(group, lambda t, w=w, d=d, i=i: within(t, w, d, i)))
                                for group, w, d in ((quiet, "load", 84), (quiet, "rule7", 84), (quiet, "rule7", 14), (both, "rule7", 14)))]
                     for i, needed in enumerate(RATIOS)])
    if holdout:
        lines += ["## The five unchanged cells with most Rule 7, again on fresh athletes", ""]
        rows = []
        for r in holdout["results"]:
            cell, t = r["cell"], r["tally"]
            before = next(x["tally"] for x in unchanged if x["cell"] == cell)
            low, high = wilson(sum(t[f"first_rule7_{k}"]), t["athletes"])
            rows.append([cell["sessions"], _pct(cell["missing"]), cell["load_cv"], cell["phi"], _pct(within(before, "rule7", 84)),
                         f"{_pct(within(t, 'rule7', 84))} ({_pct(low)}-{_pct(high)})"])
        lines += _table(["sessions a week", "ratings missing", "load spread (CV)", "phi", "Rule 7 in 12 weeks, exploration",
                         "hold-out (95%)"], rows)
    (out / "tables.md").write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8", newline="\n")


def ruling_c_tables(doc: dict) -> str:
    """Run (d): ruling C's false effects and power by phase length and phi at 0.96 / 0.9, from item 8b's file."""
    results = [r for r in doc["results"] if r["kind"] == "plain"]
    phases = sorted({(r["cell"]["baseline"], r["cell"]["treatment"]) for r in results}, key=lambda p: (p[0] != p[1], p))
    phis = sorted({r["cell"]["phi"] for r in results})
    trends = sorted({r["cell"]["trend"] for r in results})

    def share(scale, phase, phi, trend, effect):
        r, = pick(results, scale=scale, baseline=phase[0], treatment=phase[1], phi=phi, trend=trend, effect=effect)
        counts = run_b.under(r["tally"], *phase, *RULING_C)
        return 100 * counts["effect"] / counts["cases"]

    lines = ["# Ruling C by phase length and autocorrelation, at NAP floor 0.96 and |Kendall tau| ceiling 0.9", "",
             "Generated by `item8d.py ruling-c` from item 8b's committed `exploration_plain.json`; no new simulation.",
             "0.96 / 0.9 is approved for Rule 7 energy, whole numbers 1-5, 5 before and 5 after only (OD-2026-12-23-001).",
             "The other rows and the continuous scale describe it and support no other use. Percent; phi above 0.6 was not run.",
             "Item 8b also ran whole numbers 1-10, not shown: its worst 5v5 cell up to trend 0.05 is 4.65.",
             "",
             "Up to trend 0.05, item 8b's envelope, the worst 5v5 cell is 2.95 on whole answers 1-5 and 5.13 on the continuous",
             "scale. Trend 0.1 was item 8b's sensitivity case. These series were not picked by a trigger. Item 8b's Rule 7 cases",
             "were: their worst rate at 0.96 / 0.9 was 3.73 in the exploration and 3.58 in the hold-out (OD-2026-12-23-001).", ""]
    for scale, words in RULING_C_SCALES.items():
        lines += [f"## Scale: {words}", "", "### False effects, by trend (latent SD per reading)", ""]
        lines += _table(["phases", "trend", *(f"phi {phi}" for phi in phis)],
                        [[f"{p[0]}v{p[1]}", trend, *(f"{share(scale, p, phi, trend, 0.0):.2f}" for phi in phis)]
                         for p in phases for trend in trends])
        lines += ["### Power at a step of 1 latent SD, no trend", ""]
        lines += _table(["phases", *(f"phi {phi}" for phi in phis)],
                        [[f"{p[0]}v{p[1]}", *(f"{share(scale, p, phi, 0.0, 1.0):.1f}" for phi in phis)] for p in phases])
    return "\n".join(lines).rstrip() + "\n"
