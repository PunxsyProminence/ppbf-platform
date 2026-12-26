"""Item 8c command line: the wellness flag and its variants (run (b) of the simulation plan).

    python -I research/sim/item8c.py benchmark --processes 1,6,12
    python -I research/sim/item8c.py explore --processes 12
    python -I research/sim/item8c.py select       (then commit selection.json)
    python -I research/sim/item8c.py confirm --processes 12   (once, and only if something was proposed)
    python -I research/sim/item8c.py report

Seeds, cells and the rule are in results/item8c/PREREGISTRATION.md, committed before any run. Every command
but ``report`` refuses on uncommitted code or a failing parity suite, and records HEAD. Never run by CI.
``--tiny --out <folder>`` before a command tries it on two cells, away from the real results.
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
from ppbf_sim import report_8c, run_a, run_c  # noqa: E402

OUT = SIM / "results" / "item8c"
WHERE = "research/sim/results/item8c"
SEEDS = {"benchmark": 2026122700, "exploration": 2026122701, "holdout": 2026122702}
REPS, TINY_REPS = (20000, 2000), (40, 40)  # athletes an unchanged cell, athletes a changed cell


def require_committed(path: str) -> None:
    if item8a._git("ls-files", path) != path or item8a._git("status", "--porcelain", "--", path):
        raise SystemExit(f"{path} must be committed, unchanged, first.")


def pins() -> dict:
    """item8a's checks, plus this file and the pre-registration, and the hashes of the code that ran."""
    paths = ("research/sim/item8c.py", f"{WHERE}/PREREGISTRATION.md")
    for path in paths:
        require_committed(path)
    return {**item8a.pins(), "code": [item8a._git("rev-parse", f"HEAD:{p}") for p in ("research/sim/ppbf_sim", *paths)]}


def run(split: str, args) -> None:
    path = args.out / f"{split}.json"
    if path.exists():
        raise SystemExit(f"{path.name} exists: each run is made once.")
    grid, reps = (run_c.TINY_GRID, TINY_REPS) if args.tiny else (run_c.GRID, REPS)
    meta = {"item": "8c", "pins": pins(), "split": split, "master_seed": SEEDS[split], "tiny": args.tiny, "grid": grid,
            "variants": run_c.VARIANTS, "settings": run_c.SETTINGS, "null_reps": reps[0], "power_reps": reps[1],
            "processes": args.processes}
    tasks = run_a.build_tasks("wellness", run_c.cells(grid), SEEDS[split], split, *reps, 500)
    started = time.perf_counter()
    records = run_c.run_tasks(tasks, args.processes)
    meta["wall_seconds"] = round(time.perf_counter() - started, 1)
    item8a._write(args.out, path.name, meta, records)
    print(f"{path.name}: {len(records)} cells, {meta['wall_seconds']} s")


def load(args, name: str) -> dict:
    if not (args.out / name).exists():
        raise SystemExit(f"{name} is missing: make it first.")
    return json.loads((args.out / name).read_text(encoding="utf-8"))


def write(args, name: str, content: dict) -> None:
    (args.out / name).write_text(json.dumps(content, indent=1) + "\n", encoding="utf-8", newline="\n")


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT, help="folder for the files (before the command)")
    parser.add_argument("--tiny", action="store_true", help="two cells of 40 athletes, to try a command")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("benchmark").add_argument("--processes", default="1")
    for name in ("explore", "confirm"):
        sub.add_parser(name).add_argument("--processes", type=int, default=1)
    for name in ("select", "report"):
        sub.add_parser(name)
    args = parser.parse_args(argv)
    if args.tiny == (args.out.resolve() == OUT.resolve()):
        raise SystemExit("--tiny needs its own --out folder, and a full run writes to results/item8c.")

    if args.command == "benchmark":
        meta = {"item": "8c", "pins": pins(), "master_seed": SEEDS["benchmark"]}
        rows = run_c.benchmark([int(n) for n in args.processes.split(",")], 5 if args.tiny else 200,
                               SEEDS["benchmark"], *REPS)
        item8a._write(args.out, "benchmark.json", meta, rows)
        for row in rows:
            print(f"{row['processes']} processes: the full grid would take about {row['projected_minutes']} minutes")
    elif args.command == "explore":
        run("exploration", args)
    elif args.command == "select":
        if (args.out / "holdout.json").exists():
            raise SystemExit("holdout.json exists: the selection is closed.")
        now, doc = pins(), load(args, "exploration.json")
        if doc["pins"]["code"] != now["code"]:
            raise SystemExit("The code or the pre-registration changed after the exploration: put it back first.")
        selection = {"head": now["head"], "code": now["code"], **report_8c.select(doc["results"])}
        write(args, "selection.json", selection)
        print(selection["result"], selection["pick"] or "")
    elif args.command == "confirm":
        selection = load(args, "selection.json")
        if not args.tiny:
            require_committed(f"{WHERE}/selection.json")
        if selection["result"] != "proposed":
            raise SystemExit("Nothing was proposed: there is no hold-out run.")
        if pins()["code"] != selection["code"]:
            raise SystemExit("The code or the pre-registration changed after the selection: put it back first.")
        run("holdout", args)
        result = report_8c.confirm(selection, load(args, "holdout.json")["results"])
        write(args, "confirmation.json", result)
        print(result["result"], result["pick"])
    else:
        report_8c.write_tables(args.out)


if __name__ == "__main__":
    main()
