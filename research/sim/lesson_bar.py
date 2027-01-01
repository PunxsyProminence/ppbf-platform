"""ALGO-LESSON-BAR-V2 command line: exploration, selection, one hold-out run, sensitivity.

    python -I research/sim/lesson_bar.py benchmark                             (times only, no rates)
    python -I research/sim/lesson_bar.py explore --lag 0 --processes 4         (then 3, 5, 8)
    python -I research/sim/lesson_bar.py select
    python -I research/sim/lesson_bar.py confirm --lag 0 --processes 4         (then 3, 5, 8; each once)
    python -I research/sim/lesson_bar.py judge                                 (the pick on the hold-out)
    python -I research/sim/lesson_bar.py sensitivity --processes 4             (again after a stop: skips finished parts)
    python -I research/sim/lesson_bar.py read                                  (the readings on the sensitivity runs)

The seeds, the cells and the decision rule are in results/lesson_bar_v2/PREREGISTRATION.md, committed before
any run. Runs refuse on uncommitted code or a failing parity suite and record HEAD. Never run by CI.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

SIM = Path(__file__).resolve().parent
sys.path.insert(0, str(SIM))

import item8a  # noqa: E402
from ppbf_sim import report_lesson, run_a, run_lesson  # noqa: E402

OUT = SIM / "results" / "lesson_bar_v2"
WHERE = "research/sim/results/lesson_bar_v2"
SEEDS = {"exploration": 2026122611, "holdout": 2026122612, "sensitivity": 2026122613, "benchmark": 2026122610}
REPS = (40000, 5000)  # lessons a no-effect cell, lessons an effect cell


def committed(path: str) -> bool:
    return item8a._git("ls-files", path) == path and not item8a._git("status", "--porcelain", "--", path)


def pins() -> dict:
    """item8a's checks, this file and the pre-registration committed, and the hashes of the code that ran."""
    for path in ("research/sim/lesson_bar.py", f"{WHERE}/PREREGISTRATION.md"):
        if not committed(path):
            raise SystemExit(f"{path} must be committed, unchanged, before a run.")
    return {**item8a.pins(), "code": [item8a._git("rev-parse", f"HEAD:{path}") for path in (
        "research/sim/ppbf_sim", "research/sim/lesson_bar.py", "research/sim/item8a.py", f"{WHERE}/PREREGISTRATION.md")]}


def run(split: str, name: str, cells: list, args) -> None:
    if (OUT / name).exists():
        raise SystemExit(f"{name} exists: each run is made once.")
    kind = "sensitivity" if split == "sensitivity" else "lesson"
    meta = {"item": "lesson-bar-v2", "pins": pins(), "split": split, "master_seed": SEEDS[split],
            "seed_rule": "sha256('master|split|cell key|chunk')[:8], big-endian; random.Random(seed).random() only",
            "control_rule": run_a.CONTROL_RULE, "control_policy": run_a.CONTROL_POLICY, "floors": run_lesson.FLOORS,
            "ceilings": run_lesson.CEILINGS, "null_reps": args.null_reps, "power_reps": args.power_reps,
            "chunk_reps": args.chunk_reps, "processes": args.processes}
    started = time.perf_counter()
    records = run_lesson.run_tasks(run_a.build_tasks(kind, cells, SEEDS[split], split, args.null_reps,
                                                     args.power_reps, args.chunk_reps), args.processes)
    meta["wall_seconds"] = round(time.perf_counter() - started, 1)
    item8a._write(OUT, name, meta, records)
    print(f"{name}: {len(records)} cells, {meta['wall_seconds']} s")


def whole(records: list, cells: list, looks: bool) -> bool:
    """Exactly the expected cells, each once, with every lesson of its size in every tally."""
    def key(cell):  # the cell itself, not run_a.cell_key: there a lag of "3" reads like 3
        return json.dumps(cell, sort_keys=True)
    if sorted(key(r["cell"]) for r in records) != sorted(key(c) for c in cells):
        return False
    counted = {f"{rule}|{n}" for rule in run_lesson.RULES for n in (*run_lesson.AFTER, "ties")}
    seen = {f"{rule}|looks" for rule in run_lesson.RULES} if looks else set()  # a lesson adds to many candidates
    for r in records:
        size = REPS[0] if r["cell"]["effect"] == 0 else REPS[1]
        if (r["lessons"] != size or set(r["tally"]) != counted | seen
                or any(sum(r["tally"][name].values()) != size for name in counted)
                or any(n > size for name in seen for n in r["tally"][name].values())):
            return False
    return True


def load(split: str, files: dict, code: list) -> tuple:
    """(records of each file, the runs' heads); ``files`` is name -> its cells. Every file must be the full run."""
    docs = []
    for name in files:
        if not (OUT / name).exists():
            raise SystemExit(f"{name} is missing: run it first.")
        docs.append(json.loads((OUT / name).read_text(encoding="utf-8")))
    for (name, cells), doc in zip(files.items(), docs):
        if ([doc[k] for k in ("split", "master_seed", "null_reps", "power_reps")] != [split, SEEDS[split], *REPS]
                or doc["pins"]["code"] != code):
            raise SystemExit(f"{name} is not a full {split} run of the same code.")
        if not whole(doc["results"], cells, split == "sensitivity"):
            raise SystemExit(f"{name} does not hold its pre-registered cells, each once and in full.")
    return [d["results"] for d in docs], {n: d["pins"]["head"] for n, d in zip(files, docs)}


def lag_files(split: str) -> dict:
    return {f"{split}_lag{lag}.json": run_lesson.decision_cells(lag) for lag in run_lesson.LAGS}


def write(name: str, content: dict) -> None:
    (OUT / name).write_text(json.dumps(content, indent=1) + "\n", encoding="utf-8", newline="\n")


def benchmark() -> None:
    pins()
    for lag, chances in ((0, 2), (8, 2), (0, 10), (8, 10)):
        cell = {**run_lesson.BASE, "chances": chances, "level": 0.9, "phi": 0.6, "trend": 0.05, "lag": lag, "effect": 0.0}
        for kind in ("lesson", "sensitivity"):
            started = time.perf_counter()
            out = run_lesson.run_chunk((kind, cell, SEEDS["benchmark"], "benchmark", 0, 500))[2]
            print(f"{kind} lag {lag}, {chances} chances: {(time.perf_counter() - started) * 2:.2f} ms a lesson, "
                  f"{out['drawn'] / 500:.1f} athletes drawn for each")


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("explore", "confirm", "sensitivity"):
        p = sub.add_parser(name)
        if name != "sensitivity":
            p.add_argument("--lag", type=int, choices=run_lesson.LAGS, required=True)
        p.add_argument("--processes", type=int, default=1)
        p.set_defaults(null_reps=REPS[0], power_reps=REPS[1], chunk_reps=500)
    for name in ("benchmark", "select", "judge", "read"):
        sub.add_parser(name)
    args = parser.parse_args(argv)

    if args.command == "benchmark":
        benchmark()
    elif args.command == "explore":
        run("exploration", f"exploration_lag{args.lag}.json", run_lesson.decision_cells(args.lag), args)
    elif args.command == "select":
        if any((OUT / name).exists() for name in lag_files("holdout")):
            raise SystemExit("A hold-out file exists: the selection is closed.")
        now = pins()
        parts, heads = load("exploration", lag_files("exploration"), now["code"])
        selection = {"head": now["head"], "exploration_heads": heads, "code": now["code"],
                     **report_lesson.select([r for part in parts for r in part])}
        write("selection.json", selection)
        print(selection["result"], json.dumps(selection["pick"], indent=1))
    else:
        if not committed(f"{WHERE}/selection.json"):
            raise SystemExit("selection.json must be committed, unchanged, first.")
        selection = json.loads((OUT / "selection.json").read_text(encoding="utf-8"))
        if args.command in ("confirm", "judge") and selection["result"] != "selected":
            raise SystemExit("Nothing was selected: there is no hold-out.")
        now = pins()
        if now["code"] != selection["code"]:
            raise SystemExit("The code or the pre-registration changed after the selection: put it back first.")
        if args.command == "confirm":
            run("holdout", f"holdout_lag{args.lag}.json", run_lesson.decision_cells(args.lag), args)
        elif args.command == "sensitivity":
            for name in run_lesson.SENSITIVITY:
                if (OUT / f"sensitivity_{name}.json").exists():
                    print(f"sensitivity_{name}.json exists: kept.")
                else:
                    run("sensitivity", f"sensitivity_{name}.json", run_lesson.sensitivity_cells(name), args)
        elif args.command == "judge":
            parts, heads = load("holdout", lag_files("holdout"), now["code"])
            write("confirmation.json", {"head": now["head"], "holdout_heads": heads,
                                        **report_lesson.confirm(selection, [r for part in parts for r in part])})
        else:
            names = list(run_lesson.SENSITIVITY)
            parts, heads = load("sensitivity", {f"sensitivity_{n}.json": run_lesson.sensitivity_cells(n) for n in names},
                                now["code"])
            write("sensitivity_readings.json", {"head": now["head"], "sensitivity_heads": heads,
                                                **report_lesson.read_sensitivity(selection, dict(zip(names, parts)))})


if __name__ == "__main__":
    main()
