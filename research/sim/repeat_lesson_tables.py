"""Writes results/repeat_lesson/tables.md from the committed result files. Decides nothing; draws nothing.

    python -I research/sim/repeat_lesson_tables.py

Kept apart from repeat_lesson.py, whose hash the runs record. Every file must be committed as it stands. A run file is read through
the runner's own check (``repeat_lesson.load``): its registered seed and cells, each once and in full, from the code selection.json
names. The selection and the confirmations are worked out again and must be the same.
"""

from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path
import sys

SIM = Path(__file__).resolve().parent
sys.path.insert(0, str(SIM))

import repeat_lesson as runner  # noqa: E402
from ppbf_sim.run_a import cell_key, wilson  # noqa: E402
from repeat_sim import run  # noqa: E402

LABELS = tuple(run.rules.NEEDED)
IMPROVED, LIKELY, REPLICATED = LABELS
RULES = {"as_built": "as built", "one_fault_off": "off"}
WORKS = {"none": "no lesson works", "all": "every lesson works"}
SHOWN = ("story", "trend", "chances", "level", "phi", "trained", "works", "effect", "lasts", "spread", "onset", "together", "waits")


def pct(x: float) -> str:
    return f"{x:.2%}"


def table(head, rows) -> list:
    return ["| " + " | ".join(head) + " |", "|" + "---|" * len(head),
            *("| " + " | ".join(str(x) for x in row) + " |" for row in rows), ""]


def mean(values) -> float:
    values = list(values)
    return sum(values) / len(values)


def named(cell: dict) -> str:
    """What sets a cell apart, in the pre-registration's own names."""
    return ", ".join(f"{key} {round(cell[key], 2) if type(cell[key]) is float else cell[key]}" for key in SHOWN
                     if key in ("story", "chances", "level", "phi", "trained", "works") or cell[key] != run.BASE[key])


def reach(record: dict, rule: str, label: str) -> float:
    return record["tally"][rule][label]["true"] / record["tally"][rule]["athletes"]


def false_rate(record: dict, rule: str, label: str) -> float:
    tally = record["tally"][rule]
    return tally[label]["false"] / tally["taught"] if tally["taught"] else 0.0


def bound(false: int, taught: int) -> float:
    return wilson(false, taught, run.NormalDist().inv_cdf(1 - run.LIMIT))[1]


def highest_bound(records: list, rule: str) -> float:
    """Over every cell and both deciding labels. A small cell can have a higher one than the cell with the highest rate."""
    return max(bound(r["tally"][rule][label]["false"], r["tally"][rule]["taught"]) for r in records for label in (LIKELY, REPLICATED))


def worst(records: list, rule: str, label: str) -> tuple:
    """(false, taught, rate, one-sided 95% bound, the record) of the cell with the highest rate."""
    top = max(records, key=lambda record: false_rate(record, rule, label))
    false, taught = top["tally"][rule][label]["false"], top["tally"][rule]["taught"]
    return false, taught, false / taught, bound(false, taught), top


def over(records: list, rule: str, label: str) -> list:
    return [record for record in records if false_rate(record, rule, label) > run.LIMIT]


def weeks(records: list, rule: str, label: str) -> str:
    """The week by which a tenth, half and nine tenths of those who truly got it had it; the first and the last."""
    seen = Counter()
    for record in records:
        seen.update({int(week): n for week, n in record["tally"][rule][label]["weeks"].items()})
    order = sorted(seen.elements())
    if not order:
        return "never"
    at = [order[max(0, -(-len(order) * share // 100) - 1)] for share in (10, 50, 90)]
    return f"{order[0]} / {at[0]} / **{at[1]}** / {at[2]} / {order[-1]}"


def median_week(records: list, rule: str, label: str) -> str:
    text = weeks(records, rule, label)
    return "" if text == "never" else f" (week {text.split('**')[1]})"


def saved(file: str) -> dict:
    """The selection or a confirmation: no run file, so the caller works it out again."""
    runner.item8c.require_committed(f"{runner.WHERE}/{file}")
    return json.loads((runner.OUT / file).read_text(encoding="utf-8"))


def read() -> tuple:
    """Every file, checked: (args, the exploration, the hold-out, both by option and delay)."""
    chosen = saved("selection.json")
    args = argparse.Namespace(out=runner.OUT, tiny=False, pins={"code": chosen["code"]})
    if chosen != runner.selected(args):
        raise SystemExit("selection.json is not what the exploration files say.")

    def all_parts(split: str, option: int, delay: int) -> list:
        return [record for part in range(1, runner.PARTS[option] + 1)
                for record in runner.load(runner.name_of(split, option, delay, part), args, split, option, delay, part)]
    explored = {(option, delay): all_parts("exploration", option, delay) for option in run.OPTIONS for delay in run.DELAYS}
    held = {}
    for option, pick in chosen["picks"].items():
        if pick is None:
            continue
        held[int(option), int(pick)] = records = all_parts("holdout", int(option), int(pick))
        said = saved(f"confirmation_option{option}.json")
        found = json.loads(json.dumps(run.judge(records)))
        if said != {"code": chosen["code"], "delay": int(pick), "result": said["result"], **found} or (
                said["result"] == "confirmed") != (found["as_built"]["result"] == "holds"):
            raise SystemExit(f"confirmation_option{option}.json is not what its hold-out files say.")
    return args, explored, held


def build() -> str:
    args, explored, held = read()
    runs = [*((*key, "exploration", records) for key, records in explored.items()),
            *((*key, "hold-out", records) for key, records in held.items())]
    # One set of records for each option at 8 sessions: the hold-out, and the exploration for option 0, which has none.
    best = {option: held.get((option, 8), explored[option, 8]) for option in run.OPTIONS}
    null = {option: [r for r in records if r["cell"]["works"] != "all"] for option, records in best.items()}
    real = {option: [r for r in records if r["cell"]["works"] == "all"] for option, records in best.items()}
    out = ["# Repeated lessons: tables", "",
           "Made by `repeat_lesson_tables.py` from the result files beside it, after the runner's own check of every file. **Synthetic data; "
           "no rate here is a forecast for a gym, and nothing is adopted.** The rule, the cells and the words are in `PREREGISTRATION.md`.", "",
           "Unless a table says otherwise: options 1 to 4 are the hold-out and option 0 the exploration, all at 8 sessions. \"As built\" and "
           "\"off\" are the one-fault rule; only \"as built\" decides. False rates are of athletes who had a lesson looked at in one year; "
           "reach is of all athletes, in two years.", ""]

    rows = []
    for option, delay, split, records in runs:
        found = run.judge(records)
        for rule, word in RULES.items():
            each = found[rule]
            rows.append((option, delay, split, word, each["result"], found["false_cells"], len(each["capped"]),
                         *(f"{w['false']} of {w['taught']} = {pct(w['false'] / w['taught'])}; bound {pct(w['upper'])}; "
                           f"{pct(w['false'] / w['athletes'])} of all {w['athletes']}" for w in each["worst"].values()),
                         *(pct(each["mean_reach"][label]) for label in LABELS)))
    out += ["## 1. The rule, for every option and delay", "",
            "The worst cell is the one with the highest one-sided 95% bound. The result with the rule off decides nothing.", "",
            *table(("option", "delay", "run", "one-fault rule", "result", "deciding cells", "cells at the cap", f"worst cell, `{LIKELY}`",
                    f"worst cell, `{REPLICATED}`", *(f"mean reach, `{label}`" for label in LABELS)), rows)]

    rows = [(option, delay, split, word, label, f"{false} of {taught} = {pct(rate)}", pct(upper), f"{len(over(cells, rule, label))} of {len(cells)}",
             named(top["cell"]))
            for option, delay, split, records in runs for cells in [[r for r in records if r["cell"]["works"] != "all"]]
            for rule, word in RULES.items() for label in LABELS
            for false, taught, rate, upper, top in [worst(cells, rule, label)] if false]
    out += ["## 2. The cell with the most false labels, by name", "",
            f"`{IMPROVED}` is not a deciding label: its false rates are shown because the one-fault rule guards it too. A row is left out "
            "when no cell had a false one.", "",
            *table(("option", "delay", "run", "one-fault rule", "label", "false", "bound", "cells over 5%", "cell"), rows)]

    out += ["## 3. Reach, by what was varied", ""]
    for label in LABELS:
        for rule, word in RULES.items():
            rows = [("every cell of row 3", "", *(pct(mean(reach(r, rule, label) for r in real[o])) for o in run.OPTIONS)),
                    ("the highest cell", "", *(pct(max(reach(r, rule, label) for r in real[o])) for o in run.OPTIONS)),
                    ("cells where nobody got it", "", *(f"{sum(not reach(r, rule, label) for r in real[o])} of {len(real[o])}" for o in run.OPTIONS))]
            for factor in ("effect", "lasts", "chances", "trained", "phi", "level", "spread", "onset"):
                for value in sorted({r["cell"][factor] for o in run.OPTIONS for r in real[o]}):
                    cells = {o: [r for r in real[o] if r["cell"][factor] == value] for o in run.OPTIONS}
                    if factor in ("spread", "onset") and value == run.BASE[factor]:  # a factor of one option only
                        cells = {o: found if len(found) < len(real[o]) else [] for o, found in cells.items()}
                    shown = {run.FOR_GOOD: "for good", run.EIGHT_WEEKS: "8 weeks"}.get(value, round(value, 2)) if factor == "lasts" else round(value, 2)
                    rows.append((factor, shown, *(pct(mean(reach(r, rule, label) for r in found)) if found else "" for found in cells.values())))
            out += [f"**`{label}`, one-fault rule {word}**", "", *table(("", "", *(f"option {o}" for o in run.OPTIONS)), rows)]

    out += ["## 4. Reach by effect, chances and trained share, with the middle week", "",
            f"`{LIKELY}`, the mean over the other values, and the week by which half of those who truly got it had it.", ""]
    for rule, word in RULES.items():
        rows = []
        for effect in (0.1, 0.3, 0.5, 0.7):
            for chances in (2, 5, 10):
                for trained in run.SHARES:
                    cells = {o: [r for r in real[o] if (r["cell"]["effect"], r["cell"]["chances"], r["cell"]["trained"]) == (effect, chances, trained)]
                             for o in run.OPTIONS[1:]}
                    rows.append((effect, chances, round(trained, 2), *(pct(mean(reach(r, rule, LIKELY) for r in found)) + median_week(found, rule, LIKELY)
                                                                       for found in cells.values())))
        out += [f"**One-fault rule {word}** (option 0: never)", "",
                *table(("share after the lesson", "chances", "trained share", *(f"option {o}" for o in run.OPTIONS[1:])), rows)]

    rows = [(o, word, *(weeks(real[o], rule, label) for label in LABELS)) for o in run.OPTIONS for rule, word in RULES.items()]
    out += ["## 5. Weeks to the first true label", "", "First / 10% / **half** / 90% / last, of the athletes of row 3 who truly got it.", "",
            *table(("option", "one-fault rule", *(f"`{label}`" for label in LABELS)), rows)]

    rows = []
    for o in run.OPTIONS:
        for word, cells in (("1. no lesson does anything", [r for r in null[o] if r["cell"]["works"] == "none"]),
                            ("2. some work, some do nothing", [r for r in null[o] if r["cell"]["works"] != "none"]),
                            ("3. every lesson works", real[o])):
            for rule, rule_word in RULES.items():
                lessons = sum(r["tally"][rule]["lessons"] for r in cells)
                sums = [(sum(r["tally"][rule][label]["given"] for r in cells), sum(r["tally"][rule][label]["given_false"] for r in cells)) for label in LABELS]
                rows.append((o, word, rule_word, lessons, *(f"{false} of {given}" + (f" = {pct(false / given)}" if given else "") for given, false in sums),
                             *(f"{false / lessons * 1000:.3f}" for _, false in sums)))
    out += ["## 6. False labels for each label given, and for each lesson looked at", "",
            "In row 1 every label is false by definition, so there the last three columns are the ones to read.", "",
            *table(("option", "row of cells", "one-fault rule", "lessons looked at", *(f"false of `{label}` given" for label in LABELS),
                    *(f"false `{label}` for 1,000 lessons" for label in LABELS)), rows)]

    records = runner.load("switches.json", args, "switches")
    rows = []
    for off in run.SWITCHED_OFF:
        row = []
        for effect, lasts in run.SWITCH_STORIES.values():
            cells = [r for r in records if r["off"] == list(off) and (r["cell"]["effect"], r["cell"]["lasts"]) == (effect, lasts)]
            row += [mean(reach(r, "as_built", LIKELY) for r in cells), mean(false_rate(r, "as_built", LIKELY) for r in cells),
                    mean(reach(r, "as_built", REPLICATED) for r in cells), mean(reach(r, "as_built", IMPROVED) for r in cells),
                    sum(r["tally"]["as_built"]["lessons"] for r in cells) / sum(r["tally"]["as_built"]["athletes"] for r in cells)]
        rows.append((off, row))
    rows.sort(key=lambda each: (-each[1][10], each[1][11], len(each[0]), each[0]))
    named_stories = ("works and holds", "works in part and holds", "works, then comes back after 8 weeks")
    out += ["## 7. What blocks a second lesson: today's rules with pieces switched off", "",
            f"Option 0 at 8 sessions, 4 cells of 1,000 athletes for each story, two years. In each story: true `{LIKELY}` / false `{LIKELY}` (of those taught) / true "
            f"`{REPLICATED}` / true `{IMPROVED}` / lessons an athlete. Highest true `{LIKELY}` in the last story first.", "",
            *table(("switched off", *named_stories), [
                (" + ".join(f"`{one}`" for one in off) if 0 < len(off) < len(run.season.SWITCHES) else "all eight" if off else "nothing",
                 *(" / ".join([*map(pct, row[i:i + 4]), f"{row[i + 4]:.1f}"]) for i in (0, 5, 10))) for off, row in rows])]

    rows, over_rows = [], []
    for o in run.OPTIONS:
        same = {cell_key("", cell) for cell in run.sensitivity_cells(o, "snapshot_kept")}  # the cells with nothing changed
        sets = [("nothing", [r for r in best[o] if cell_key("", r["cell"]) in same])]
        sets += [(name, runner.load(f"sensitivity_option{o}_{name}.json", args, "sensitivity", o, 8, None, name))
                 for name in run.SENSITIVITY if run.sensitivity_cells(o, name)]
        for name, records in sets:
            none, works = ([r for r in records if r["cell"]["works"] == word] for word in WORKS)
            tops = [worst(none, "as_built", label) for label in LABELS]
            rows.append((o, name, len(none), min(r["tally"]["as_built"]["taught"] for r in none),
                         *(f"{false} of {taught} = {pct(rate)}; bound {pct(upper)}; {len(over(none, 'as_built', label))}"
                           for label, (false, taught, rate, upper, _) in list(zip(LABELS, tops))[1:]),
                         *(pct(mean(reach(r, rule, label) for r in works)) for label in (LIKELY, REPLICATED) for rule in RULES),
                         sum(len(over(none, "one_fault_off", label)) for label in (LIKELY, REPLICATED)),
                         " / ".join(pct(highest_bound(none, rule)) for rule in RULES)))
            if name != "nothing":
                for rule, word in RULES.items():
                    found = over(none, rule, IMPROVED)
                    top = worst(none, rule, IMPROVED)
                    stories = Counter((r["cell"]["story"] if r["cell"]["story"] != "steady" else f"steady, trend {r['cell']['trend']}") for r in found)
                    over_rows.append((o, name, word, f"{len(found)} of {len(none)}", "; ".join(f"{story}: {n}" for story, n in sorted(stories.items())),
                                      f"{top[0]} of {top[1]} = {pct(top[2])}", named(top[4]["cell"])))
    out += ["## 8. Sensitivity: one change at a time", "",
            "Reported, deciding nothing. False labels in the cells where no lesson works, as built: the cell with the highest rate, its bound, and the "
            "number of cells over 5%. Reach over the cells where every lesson works, whose shares after the lesson are 0.1 and 0.5 only, so "
            "compare it with the row \"nothing\" (the same cells of the main run), not with table 1.", "",
            *table(("option", "changed", "cells", "fewest taught in a cell", f"false `{LIKELY}`", f"false `{REPLICATED}`",
                    f"reach `{LIKELY}`, as built", "off", f"reach `{REPLICATED}`, as built", "off", "cells over 5% with the rule off, both labels",
                    "highest bound of any cell, both labels: as built / off"), rows),
            f"### False `{IMPROVED}` in the same runs", "", "Not a deciding label. Cells over 5% of athletes taught, by story, and the highest one.", "",
            *table(("option", "changed", "one-fault rule", "cells over 5%", "by story", "highest", "cell"), over_rows)]
    return "\n".join(out)


if __name__ == "__main__":
    (runner.OUT / "tables.md").write_text(build(), encoding="utf-8", newline="\n")
