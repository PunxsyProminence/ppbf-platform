"""Item 8c command line: the wellness flag and its variants (run (b) of the simulation plan).

    python -I research/sim/item8c.py benchmark --processes 1,6,12
    python -I research/sim/item8c.py explore --processes 12
    python -I research/sim/item8c.py select       (then commit exploration.json and selection.json)
    python -I research/sim/item8c.py confirm --processes 12   (once, and only if something was proposed)
    python -I research/sim/item8c.py report

Seeds, cells and the rule are in results/item8c/PREREGISTRATION.md, committed before any run. Every command
but ``report`` refuses on uncommitted code or a failing parity suite. Run explore, select and confirm on the
same commit's code: select and confirm refuse otherwise. Never run by CI. ``--tiny --out <folder>`` before a
command tries it on a few made-up athletes from seeds of their own, never the real run's.
"""

from __future__ import annotations

import argparse
import hashlib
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
TINY_SEED = 2026122703
CHUNK = 500
REPS, TINY_REPS = (20000, 2000), (40, 20)  # athletes an unchanged cell, athletes a changed cell


def require_committed(path: str) -> None:
    if item8a._git("ls-files", path) != path or item8a._git("status", "--porcelain", "--", path):
        raise SystemExit(f"{path} must be committed, unchanged, first.")


def pins() -> dict:
    """item8a's checks, plus this file and the pre-registration, and the hashes of the code that ran."""
    paths = ("research/sim/item8a.py", "research/sim/item8c.py", f"{WHERE}/PREREGISTRATION.md")
    for path in paths:
        require_committed(path)
    return {**item8a.pins(), "code": [item8a._git("rev-parse", f"HEAD:{p}") for p in ("research/sim/ppbf_sim", *paths)]}


def plan(split: str, tiny: bool) -> dict:
    """What makes the run what it is; ``load_run`` checks a result file against it."""
    grid, reps = (run_c.TINY_GRID, TINY_REPS) if tiny else (run_c.GRID, REPS)
    return {"item": "8c", "split": f"tiny-{split}" if tiny else split, "master_seed": TINY_SEED if tiny else SEEDS[split],
            "grid": grid, "variants": [list(v) for v in run_c.VARIANTS], "settings": [list(s) for s in run_c.SETTINGS],
            "null_reps": reps[0], "power_reps": reps[1], "chunk_reps": CHUNK}


def build_tasks(split: str, tiny: bool) -> list:
    p = plan(split, tiny)
    return run_a.build_tasks("wellness", run_c.cells(p["grid"]), p["master_seed"], p["split"], p["null_reps"],
                             p["power_reps"], p["chunk_reps"])


def run(split: str, args) -> None:
    path = args.out / f"{split}.json"
    if path.exists():
        raise SystemExit(f"{path.name} exists: each run is made once.")
    meta = {**plan(split, args.tiny), "pins": pins(), "processes": args.processes}
    tasks = build_tasks(split, args.tiny)
    started = time.perf_counter()
    records = run_c.run_tasks(tasks, args.processes)
    meta["wall_seconds"] = round(time.perf_counter() - started, 1)
    item8a._write(args.out, path.name, meta, records)
    print(f"{path.name}: {len(records)} cells, {meta['wall_seconds']} s")


def load(args, name: str) -> dict:
    if not (args.out / name).exists():
        raise SystemExit(f"{name} is missing: make it first.")
    return json.loads((args.out / name).read_text(encoding="utf-8"))


def require_cells(name: str, kind: str, results: list, cells: list, reps: tuple, watched: tuple) -> None:
    """Every expected cell once and no other, each with its athletes and days. ``reps`` and ``watched``: for an
    unchanged and for a changed cell."""
    want = []
    for cell in sorted(cells, key=lambda c: run_a.cell_key(kind, c)):
        n, days = reps[cell["effect"] != 0], watched[cell["effect"] != 0]
        want.append((kind, cell, n, days, n * days))
    have = [(r["kind"], r["cell"], r["tally"]["athletes"], r["tally"]["watched"], r["tally"]["days"]) for r in results]
    if have != want:
        raise SystemExit(f"{name} does not hold the pre-registered cells, each once with all its athletes.")


def load_run(args, split: str) -> dict:
    doc = load(args, f"{split}.json")
    wrong = [key for key, value in plan(split, args.tiny).items() if doc.get(key) != value]
    if wrong:
        raise SystemExit(f"{split}.json is not the pre-registered run: {', '.join(wrong)} differ.")
    require_cells(f"{split}.json", "wellness", doc["results"], run_c.cells(doc["grid"]), (doc["null_reps"], doc["power_reps"]),
                  (run_c.WATCH_DAYS, run_c.LATE_DAYS))
    if not all(report_8c.adds_up(r["tally"]) for r in doc["results"]):
        raise SystemExit(f"{split}.json has a cell whose counts do not add up.")
    return doc


def process_count(text: str) -> int:
    if (count := int(text)) < 1:
        raise argparse.ArgumentTypeError("at least 1 process is needed")
    return count


def process_counts(text: str) -> list:
    return [process_count(part) for part in text.split(",")]


def require_code(code: list, now: dict, head: str) -> None:
    if code != now["code"]:
        raise SystemExit(f"The code or the pre-registration is not that of the earlier step: use the code of {head}.")


def digest(args) -> str:
    """The sha256 of exploration.json, read as text so that a checkout with Windows line ends gives the same."""
    return hashlib.sha256((args.out / "exploration.json").read_text(encoding="utf-8").encode()).hexdigest()


def write(args, name: str, content: dict) -> None:
    (args.out / name).write_text(json.dumps(content, indent=1) + "\n", encoding="utf-8", newline="\n")


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT, help="folder for the files (before the command)")
    parser.add_argument("--tiny", action="store_true", help="a few athletes from their own seeds, to try a command")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("benchmark").add_argument("--processes", type=process_counts, default="1")
    for name in ("explore", "confirm"):
        sub.add_parser(name).add_argument("--processes", type=process_count, default=1)
    for name in ("select", "report"):
        sub.add_parser(name)
    args = parser.parse_args(argv)
    if args.tiny == (args.out.resolve() == OUT.resolve()):
        raise SystemExit("--tiny needs its own --out folder, and a full run writes to results/item8c.")
    if args.tiny and SIM in (args.out.resolve(), *args.out.resolve().parents):
        raise SystemExit("--tiny must write outside research/sim, where the real results are.")

    if args.command == "benchmark":
        meta = {"item": "8c", "pins": pins(), "master_seed": SEEDS["benchmark"]}
        rows = run_c.benchmark(args.processes, 5 if args.tiny else 200,
                               SEEDS["benchmark"], *REPS)
        item8a._write(args.out, "benchmark.json", meta, rows)
        for row in rows:
            print(f"{row['processes']} processes: the full grid would take about {row['projected_minutes']} minutes")
    elif args.command == "explore":
        run("exploration", args)
    elif args.command == "select":
        if (args.out / "holdout.json").exists():
            raise SystemExit("holdout.json exists: the selection is closed.")
        now, doc = pins(), load_run(args, "exploration")
        require_code(doc["pins"]["code"], now, doc["pins"]["head"])
        selection = {"head": now["head"], "code": now["code"], "exploration_sha256": digest(args),
                     **report_8c.select(doc["results"])}
        write(args, "selection.json", selection)
        print(selection["result"], selection["pick"] or "")
    elif args.command == "confirm":
        selection = load(args, "selection.json")
        if not args.tiny:
            for name in ("exploration.json", "selection.json"):
                require_committed(f"{WHERE}/{name}")
        if selection["result"] != "proposed":
            raise SystemExit("Nothing was proposed: there is no hold-out run.")
        if (args.out / "confirmation.json").exists():
            raise SystemExit("confirmation.json exists: the hold-out is used once.")
        now = pins()
        require_code(selection["code"], now, selection["head"])
        rule = report_8c.select(load_run(args, "exploration")["results"])
        if selection.get("exploration_sha256") != digest(args):
            raise SystemExit("exploration.json is not the file that selection.json was made from.")
        if any(selection.get(key) != value for key, value in rule.items()):
            raise SystemExit("selection.json is not what the rule picks from exploration.json.")
        if not (args.out / "holdout.json").exists():  # there already if an earlier confirm stopped after the run
            run("holdout", args)
        doc = load_run(args, "holdout")
        require_code(doc["pins"]["code"], now, doc["pins"]["head"])
        result = {"head": doc["pins"]["head"], **report_8c.confirm(selection, doc["results"])}
        write(args, "confirmation.json", result)
        print(result["result"], result["pick"])
    else:
        doc = load_run(args, "exploration")
        require_code(doc["pins"]["code"], pins(), doc["pins"]["head"])
        report_8c.write_tables(args.out, doc)


if __name__ == "__main__":
    main()
