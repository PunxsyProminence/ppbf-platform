"""Writes results/lesson_bar_v2/tables.md from the committed result files. Decides nothing; draws nothing.

    python -I research/sim/lesson_bar_tables.py

Kept apart from lesson_bar.py, whose hash the runs record.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

SIM = Path(__file__).resolve().parent
sys.path.insert(0, str(SIM))

from ppbf_sim import report_lesson, run_lesson  # noqa: E402
from ppbf_sim.run_a import wilson  # noqa: E402

OUT = SIM / "results" / "lesson_bar_v2"
FACTORS = ("lag", "chances", "level", "phi", "trend")


def results(name: str) -> dict:
    return json.loads((OUT / name).read_text(encoding="utf-8"))


def records(split: str) -> list:
    return [r for lag in run_lesson.LAGS for r in results(f"{split}_lag{lag}.json")["results"]]


def table(head, rows) -> list:
    return ["| " + " | ".join(head) + " |", "|" + "---|" * len(head),
            *("| " + " | ".join(str(x) for x in row) + " |" for row in rows), ""]


def pct(x: float) -> str:
    return f"{x:.2%}"


def shares(rows, at, word: str) -> list:
    """(cell, after points, share of lessons with this verdict)"""
    return [(cell, n, run_lesson.count(tally, *at, word) / lessons) for cell, n, tally, lessons in rows]


def split_by(rows, name: str) -> dict:
    groups = {}
    for cell, n, share in rows:
        groups.setdefault(n if name == "after" else cell[name], []).append(share)
    return dict(sorted(groups.items()))


def mean(values) -> float:
    return sum(values) / len(values)


def candidate_row(label, r) -> tuple:
    return (label, r["baseline"], r["floor"], r["ceiling"], pct(r["worst_rate"]), pct(r["worst_upper_95"]),
            pct(r["worst_upper_adjusted"]), "yes" if r["holds"] else "no", pct(r["power"]), pct(r["unstable_mean"]))


def build() -> str:
    selection, confirmed, readings = (results(f"{n}.json") for n in ("selection", "confirmation", "sensitivity_readings"))
    pick = selection["pick"]
    at = run_lesson.FLOORS.index(pick["floor"]), run_lesson.CEILINGS.index(pick["ceiling"])
    tallies, lags = report_lesson.BASELINES[pick["baseline"]]
    head = ("", "baseline", "floor", "ceiling", "worst false-effect rate", "95% upper", "adjusted upper", "holds",
            "power, lags 5 and 8", "unstable, no effect")
    holders = sorted((r for r in selection["candidates"] if r["holds"]), key=lambda r: -r["power"])
    out = ["# Lesson bar v2: tables", "",
           "Made by `lesson_bar_tables.py` from the result files beside it. Synthetic data; nothing here is approved.", "",
           "## Every candidate that held, exploration", "",
           *table(head, [candidate_row("**pick**" if r["floor"] == pick["floor"] and r["ceiling"] == pick["ceiling"]
                                       and r["baseline"] == pick["baseline"] else "", r) for r in holders]),
           "## No floor and no ceiling (reference), exploration", "",
           *table(head, [candidate_row("OPEN", {**r, "floor": "none", "ceiling": "none"})
                         for r in selection["open"].values()]),
           "## Two pairs from item 8b (reference), exploration", "",
           *table(head, [candidate_row("", r) for r in selection["candidates"] if r["baseline"] == pick["baseline"]
                         and (r["floor"], r["ceiling"]) in ((0.88, 0.2), (0.96, 0.9))]),
           "## The pick on the hold-out, run once", "", f"Confirmed: **{confirmed['confirmed']}**", "",
           *table(head, [candidate_row("**pick**", confirmed)])]

    holdout = records("holdout")
    null, real = (report_lesson.scope(holdout, pick["baseline"], e) for e in (0.0, run_lesson.POWER_SHARE))
    false, found = shares(null, at, "effect_supported"), shares(real, at, "effect_supported")
    unstable, unstable_real = shares(null, at, "baseline_unstable"), shares(real, at, "baseline_unstable")
    rows = []
    for name in ("after", *FACTORS):
        parts = [split_by(x, name) for x in (false, found, unstable, unstable_real)]
        rows += [(name, value, pct(max(parts[0][value])), pct(mean(parts[1][value])), pct(min(parts[1][value])),
                  pct(max(parts[1][value])), pct(mean(parts[2][value])), pct(mean(parts[3][value]))) for value in parts[0]]
    out += ["## The pick on the hold-out, by factor (every lag)", "",
            *table(("factor", "value", "worst false-effect rate", "mean power", "lowest power", "highest power",
                    "mean unstable, no effect", "mean unstable, real effect"), rows)]

    rows = []
    for row in selection["ties"][pick["baseline"]]:
        if row["lessons"]:
            refused = row["refused"][str(pick["ceiling"])]
            rows.append((row["chances"], row["baselines"], row["lessons"], row["flat"],
                         *(f"{refused[tau]} ({pct(refused[tau] / row['lessons'])})" for tau in ("tau_a", "tau_b"))))
    out += ["## What ties do to the pick's ceiling (no-effect baselines, exploration)", "",
            *table(("chances", "baselines", "lessons", "flat", "refused by the engine's tau-a", "by tau-b"), rows)]

    out += ["## Sensitivity, at the pick (reported, deciding nothing)", "",
            "Effect rates over the change's cells, and the 95% bounds of the highest one. `falls_to` rows have a real effect, "
            "so they give power. Any look: an effect at any look from 5 to 12 after points, in one cell.", ""]
    rows = []
    for name in run_lesson.SENSITIVITY:
        cells = [r for r in results(f"sensitivity_{name}.json")["results"] if r["cell"]["lag"] in lags]
        seen = [(run_lesson.count(r["tally"][f"{tallies}|{n}"], *at, "effect_supported"), r["lessons"])
                for r in cells for n in run_lesson.AFTER]
        looks = [(r["tally"][f"{tallies}|looks"].get(f"{at[0]},{at[1]}", 0), r["lessons"]) for r in cells]
        top, top_look = (max(x, key=lambda row: row[0] / row[1]) for x in (seen, looks))
        rows.append((name, len(seen), pct(min(k / n for k, n in seen)), pct(mean([k / n for k, n in seen])),
                     pct(top[0] / top[1]), pct(wilson(*top)[1]),
                     "" if name.startswith("falls_to") else sum(k / n > report_lesson.ALPHA for k, n in seen),
                     pct(top_look[0] / top_look[1]), pct(wilson(*top_look)[0]), pct(wilson(*top_look)[1])))
    out += table(("change", "cells", "lowest", "mean", "highest", "its 95% upper", "cells above 5%",
                  "any look, highest", "its 95% lower", "its 95% upper"), rows)
    rows = [(name, r["cells"], r["same_coach_at_5"], r["pushed_above_5"], pct(r["worst_same"]), pct(r["worst_changed"]),
             pct(r["largest_rise"]), r["reading"]) for name, r in readings.items() if name.startswith("coach_change")]
    out += ["## Change of coach", "", *table(("run", "cells", "same coach at or below 5%", "pushed above 5%",
                                             "worst, same coach", "worst, changed coach", "largest rise", "reading"), rows)]
    rows = []
    for floor, ceiling in ((pick["floor"], pick["ceiling"]), (0.98, 0.6), (0.98, 0.2)):
        other = {**pick, "floor": floor, "ceiling": ceiling}
        rates = {name: report_lesson.rates(results(f"sensitivity_{name}.json")["results"], other).values()
                 for name in run_lesson.SENSITIVITY}
        rows.append((floor, ceiling, *(pct((mean if name.startswith("falls_to") else max)(list(r))) for name, r in rates.items())))
    out += ["## The pick beside two other holders (looked at afterwards, not part of the rule)", "",
            "The same baseline. Highest false-effect rate in each change, and mean power in the `falls_to` columns.", "",
            *table(("floor", "ceiling", *run_lesson.SENSITIVITY), rows)]
    rows = []
    for floor, ceiling in ((pick["floor"], pick["ceiling"]), (0.98, 0.6), (0.98, 0.2)):
        key = f"{run_lesson.FLOORS.index(floor)},{run_lesson.CEILINGS.index(ceiling)}"
        rows.append((floor, ceiling, *(pct(max(r["tally"][f"{tallies}|looks"].get(key, 0) / r["lessons"] for r in
                     results(f"sensitivity_{name}.json")["results"] if r["cell"]["lag"] in lags)) for name in run_lesson.SENSITIVITY)))
    out += ["The same three, counting an effect at any look from 5 to 12 after points: the highest cell in each change.", "",
            *table(("floor", "ceiling", *run_lesson.SENSITIVITY), rows)]
    rivals = [report_lesson.judge(holdout, pick["baseline"], run_lesson.FLOORS.index(f), run_lesson.CEILINGS.index(c))
              for f, c in ((pick["floor"], pick["ceiling"]), (0.98, 0.6), (0.98, 0.2))]
    out += ["The same three on the hold-out. Only the pick was tested there; the other two rows are for information.", "",
            *table(head, [candidate_row("", r) for r in rivals])]
    return "\n".join(out)


if __name__ == "__main__":
    (OUT / "tables.md").write_text(build(), encoding="utf-8", newline="\n")
