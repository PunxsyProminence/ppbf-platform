"""Item 8d command line: Rule 7 (run (c) of the simulation plan), and run (d)'s table from committed data.

    python -I research/sim/item8d.py benchmark --processes 1,6,12
    python -I research/sim/item8d.py explore --processes 12   (then commit exploration.json)
    python -I research/sim/item8d.py confirm --processes 12   (once: the five worst unchanged cells again)
    python -I research/sim/item8d.py report
    python -I research/sim/item8d.py ruling-c                  (no simulation)

Seeds, cells and measures are in results/item8d/PREREGISTRATION.md, committed before any run. The first four
commands refuse on uncommitted code or a failing parity suite; confirm and report also need explore's code.
Never run by CI. ``--tiny --out <folder>`` before a command tries it on a few made-up athletes, never the real run's.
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
import item8c  # noqa: E402
from ppbf_sim import report_8d, run_a, run_d  # noqa: E402

OUT = SIM / "results" / "item8d"
SEEDS = {"benchmark": 2026122710, "exploration": 2026122711, "holdout": 2026122712}
TINY_SEED = 2026122713
REPS, TINY_REPS, CHUNK = (10000, 2000), (40, 20), 250  # athletes an unchanged cell, a changed cell, a chunk


def pins() -> dict:
    paths = [f"research/sim/{p}" for p in ("item8a.py", "item8c.py", "item8d.py", "results/item8d/PREREGISTRATION.md")]
    for path in paths:
        item8c.require_committed(path)
    return {**item8a.pins(), "code": [item8a._git("rev-parse", f"HEAD:{p}") for p in ("research/sim/ppbf_sim", *paths)]}


def plan(split: str, tiny: bool) -> dict:
    """What makes the run what it is; ``load_run`` checks a result file against it."""
    reps = TINY_REPS if tiny else REPS
    return {"item": "8d", "split": f"tiny-{split}" if tiny else split, "master_seed": TINY_SEED if tiny else SEEDS[split],
            "grid": run_d.TINY_GRID if tiny else run_d.GRID, "ratios": list(run_d.RATIOS), "null_reps": reps[0],
            "change_reps": reps[1], "chunk_reps": CHUNK}


def build_tasks(split: str, tiny: bool, cells: list) -> list:
    p = plan(split, tiny)
    return run_a.build_tasks("rule7", cells, p["master_seed"], p["split"], p["null_reps"], p["change_reps"], p["chunk_reps"])


def run(split: str, args, cells: list) -> None:
    if (args.out / f"{split}.json").exists():
        raise SystemExit(f"{split}.json exists: each run is made once.")
    meta = {**plan(split, args.tiny), "pins": pins(), "processes": args.processes}
    started = time.perf_counter()
    records = run_d.run_tasks(build_tasks(split, args.tiny, cells), args.processes)
    meta["wall_seconds"] = round(time.perf_counter() - started, 1)
    item8a._write(args.out, f"{split}.json", meta, records)
    print(f"{split}.json: {len(records)} cells, {meta['wall_seconds']} s")


def load_run(args, split: str, cells: list) -> dict:
    doc = item8c.load(args, f"{split}.json")
    wrong = [key for key, value in plan(split, args.tiny).items() if doc.get(key) != value]
    if wrong:
        raise SystemExit(f"{split}.json is not the pre-registered run: {', '.join(wrong)} differ.")
    item8c.require_cells(f"{split}.json", "rule7", doc["results"], cells, (doc["null_reps"], doc["change_reps"]),
                         (run_d.WATCH_DAYS, run_d.CHANGE_DAYS))
    if not all(report_8d.adds_up(r["tally"]) for r in doc["results"]):
        raise SystemExit(f"{split}.json has a cell whose counts do not add up.")
    return doc


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT, help="folder for the files (before the command)")
    parser.add_argument("--tiny", action="store_true", help="a few athletes, never the real run's, to try a command")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("benchmark").add_argument("--processes", type=item8c.process_counts, default="1")
    for name in ("explore", "confirm"):
        sub.add_parser(name).add_argument("--processes", type=item8c.process_count, default=1)
    for name in ("report", "ruling-c"):
        sub.add_parser(name)
    args = parser.parse_args(argv)
    if args.tiny == (args.out.resolve() == OUT.resolve()):
        raise SystemExit("--tiny needs its own --out folder, and a full run writes to results/item8d.")
    if args.tiny and SIM in (args.out.resolve(), *args.out.resolve().parents):
        raise SystemExit("--tiny must write outside research/sim, where the real results are.")

    every = run_d.cells(plan("exploration", args.tiny)["grid"])
    if args.command == "benchmark":
        meta = {"item": "8d", "pins": pins(), "master_seed": SEEDS["benchmark"]}
        rows = run_d.benchmark(args.processes, 2 if args.tiny else 400, SEEDS["benchmark"], *REPS)
        item8a._write(args.out, "benchmark.json", meta, rows)
        for row in rows:
            print(f"{row['processes']} processes: the full grid would take about {row['projected_minutes']} minutes")
    elif args.command == "explore":
        run("exploration", args, every)
    elif args.command == "confirm":
        if not args.tiny:
            item8c.require_committed("research/sim/results/item8d/exploration.json")
        doc = load_run(args, "exploration", every)
        item8c.require_code(doc["pins"]["code"], pins(), doc["pins"]["head"])
        run("holdout", args, report_8d.worst_unchanged(doc["results"]))
    elif args.command == "report":
        doc, holdout = load_run(args, "exploration", every), None
        item8c.require_code(doc["pins"]["code"], pins(), doc["pins"]["head"])
        if (args.out / "holdout.json").exists():
            holdout = load_run(args, "holdout", report_8d.worst_unchanged(doc["results"]))
            item8c.require_code(holdout["pins"]["code"], doc["pins"], doc["pins"]["head"])
        report_8d.write_tables(args.out, doc, holdout)
    else:
        doc = json.loads((SIM / "results" / "item8b" / "exploration_plain.json").read_text(encoding="utf-8"))
        args.out.mkdir(parents=True, exist_ok=True)
        (args.out / "ruling_c_by_phase.md").write_text(report_8d.ruling_c_tables(doc), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
