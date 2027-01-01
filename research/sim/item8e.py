"""Item 8e command line: can a gym's own records tell the weight K of a gym prior? (run (e), "Buhlmann k")

    python -I research/sim/item8e.py benchmark --processes 1,6,12
    python -I research/sim/item8e.py explore --processes 12   (then commit exploration.json)
    python -I research/sim/item8e.py select                    (then commit selection.json)
    python -I research/sim/item8e.py confirm --processes 12   (once: part 1's cells on the hold-out seed)
    python -I research/sim/item8e.py report

Seeds, cells and the rule are in results/item8e/PREREGISTRATION.md, finalised before the exploration. Every command
refuses on uncommitted code or a failing parity suite, and the last three also need explore's code.
Never run by CI. ``--tiny --out <folder>`` before a command tries it on a few made-up gyms, never the real run's.
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

SIM = Path(__file__).resolve().parent
sys.path.insert(0, str(SIM))

import item8a  # noqa: E402
import item8c  # noqa: E402
from ppbf_sim import report_8e, run_a, run_e  # noqa: E402

OUT = SIM / "results" / "item8e"
SEEDS = {"benchmark": 2026122720, "exploration": 2026122721, "holdout": 2026122722}
TINY_SEED = 2026122723
GYMS, TINY_GYMS, CHUNK, TINY_CHUNK = 2000, 20, 100, 10


def pins() -> dict:
    paths = [f"research/sim/{p}" for p in ("item8a.py", "item8c.py", "item8e.py", "results/item8e/PREREGISTRATION.md")]
    for path in paths:
        item8c.require_committed(path)
    return {**item8a.pins(), "code": [item8a._git("rev-parse", f"HEAD:{p}") for p in ("research/sim/ppbf_sim", *paths)]}


def plan(split: str, tiny: bool) -> dict:
    """What makes the run what it is; ``load_run`` checks a result file against it. The hold-out is part 1 only."""
    grid = run_e.TINY_GRID if tiny else run_e.GRID
    return {"item": "8e", "split": f"tiny-{split}" if tiny else split, "master_seed": TINY_SEED if tiny else SEEDS[split],
            "grid": {**grid, "shapes": ["beta"]} if split == "holdout" else grid,
            "gyms": TINY_GYMS if tiny else GYMS, "chunk_gyms": TINY_CHUNK if tiny else CHUNK}


def build_tasks(split: str, tiny: bool) -> list:
    p = plan(split, tiny)
    return run_e.build_tasks(run_e.cells(p["grid"]), p["master_seed"], p["split"], p["gyms"], p["chunk_gyms"])


def run(split: str, args) -> None:
    if (args.out / f"{split}.json").exists():
        raise SystemExit(f"{split}.json exists: each run is made once.")
    meta = {**plan(split, args.tiny), "pins": pins(), "processes": args.processes}
    started = time.perf_counter()
    records = run_e.run_tasks(build_tasks(split, args.tiny), args.processes)
    meta["wall_seconds"] = round(time.perf_counter() - started, 1)
    item8a._write(args.out, f"{split}.json", meta, records)
    print(f"{split}.json: {len(records)} cells, {meta['wall_seconds']} s")


def load_run(args, split: str, now: dict) -> dict:
    """The run's file, if it is the pre-registered one, whole, and made with the code of ``now``."""
    doc = item8c.load(args, f"{split}.json")
    wrong = [key for key, value in plan(split, args.tiny).items() if doc.get(key) != value]
    if wrong:
        raise SystemExit(f"{split}.json is not the pre-registered run: {', '.join(wrong)} differ.")
    want = sorted(run_e.cells(doc["grid"]), key=lambda c: run_a.cell_key("k", c))
    if [(r["cell"], r["tally"].get("gyms")) for r in doc["results"]] != [(c, doc["gyms"]) for c in want]:
        raise SystemExit(f"{split}.json does not hold the pre-registered cells, each once with all its gyms.")
    if not all(report_8e.adds_up(r["tally"], r["cell"]["athletes"]) for r in doc["results"]):
        raise SystemExit(f"{split}.json has a cell whose counts do not add up.")
    item8c.require_code(doc["pins"]["code"], now, doc["pins"]["head"])
    return doc


def select(args, doc: dict) -> dict:
    return {**report_8e.select(doc["results"]), "exploration_sha256": item8c.digest(args)}


def require_same(args, name: str, made: dict) -> None:
    have = item8c.load(args, name)
    if {key: have.get(key) for key in made} != made:
        raise SystemExit(f"{name} is not what the rule gives from the result files.")


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT, help="folder for the files (before the command)")
    parser.add_argument("--tiny", action="store_true", help="a few gyms, never the real run's, to try a command")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("benchmark").add_argument("--processes", type=item8c.process_counts, default="1")
    for name in ("explore", "confirm"):
        sub.add_parser(name).add_argument("--processes", type=item8c.process_count, default=1)
    for name in ("select", "report"):
        sub.add_parser(name)
    args = parser.parse_args(argv)
    if args.tiny == (args.out.resolve() == OUT.resolve()):
        raise SystemExit("--tiny needs its own --out folder, and a full run writes to results/item8e.")
    if args.tiny and SIM in (args.out.resolve(), *args.out.resolve().parents):
        raise SystemExit("--tiny must write outside research/sim, where the real results are.")

    if args.command in ("select", "confirm", "report") and not args.tiny:
        for name in ("exploration.json", *(["selection.json"] if args.command == "confirm" else [])):
            item8c.require_committed(f"research/sim/results/item8e/{name}")
    if args.command == "benchmark":
        p = plan("benchmark", args.tiny)
        meta = {"item": "8e", "pins": pins(), "master_seed": p["master_seed"]}
        rows = run_e.benchmark(args.processes, p["master_seed"], p["gyms"], p["chunk_gyms"], p["grid"])
        item8a._write(args.out, "benchmark.json", meta, rows)
        for row in rows:
            print(f"{row['processes']} processes: explore would take about {row['projected_minutes']} minutes")
    elif args.command == "explore":
        run("exploration", args)
    elif args.command == "select":
        if (args.out / "holdout.json").exists():
            raise SystemExit("holdout.json exists: the selection is closed.")
        now = pins()
        selection = {"head": now["head"], **select(args, load_run(args, "exploration", now))}
        item8c.write(args, "selection.json", selection)
        print(selection["pick"])
    elif args.command == "confirm":
        item8c.load(args, "selection.json")
        if (args.out / "confirmation.json").exists():
            raise SystemExit("confirmation.json exists: the hold-out is used once.")
        now = pins()
        selection = select(args, load_run(args, "exploration", now))
        require_same(args, "selection.json", selection)
        if not (args.out / "holdout.json").exists():  # there already if an earlier confirm stopped after the run
            run("holdout", args)
        result = report_8e.confirm(selection, load_run(args, "holdout", now)["results"])
        item8c.write(args, "confirmation.json", {"head": now["head"], **result})
        print(report_8e.verdict(result))
    else:
        now = pins()
        doc, confirmation = load_run(args, "exploration", now), None
        selection = select(args, doc)
        held, confirmed = ((args.out / f"{name}.json").exists() for name in ("holdout", "confirmation"))
        if held or confirmed or (args.out / "selection.json").exists():
            require_same(args, "selection.json", selection)
        if held or confirmed:
            confirmation = report_8e.confirm(selection, load_run(args, "holdout", now)["results"])
            require_same(args, "confirmation.json", confirmation)
        report_8e.write_tables(args.out, doc, confirmation)


if __name__ == "__main__":
    main()
