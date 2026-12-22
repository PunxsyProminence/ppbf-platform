"""Item 8a command line: benchmark, run (a), its confirmation, and the report tables.

    python -I research/sim/item8a.py benchmark --processes 1,6,12
    python -I research/sim/item8a.py run-a --processes 12
    python -I research/sim/item8a.py confirm --processes 12
    python -I research/sim/item8a.py report

Every command but ``report`` first refuses if the code a run depends on (``ppbf_sim``, ``tests``,
``golden``, this file) has uncommitted changes, then runs the parity suite (README: it must
pass before any simulation run) and records HEAD in the result. It does not compare HEAD with
any fixed commit: the recorded HEAD is the pin. Not run by CI; the
tests drive the same functions on tiny grids. Seeds are the pre-registered ones in
results/item8a/PREREGISTRATION.md; the 8b hold-out seed is not accepted by any command here.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

SIM = Path(__file__).resolve().parent
sys.path.insert(0, str(SIM))

from ppbf_sim import gap_trigger, run_a  # noqa: E402

REPO = SIM.parent.parent
OUT = SIM / "results" / "item8a"
MASTER_SEEDS = {"benchmark": 2026122200, "exploration": 2026122201, "confirmation-8a": 2026122202,
                "holdout-8b": 2026122203}


def _git(*args) -> str:
    return subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, text=True, check=True).stdout.strip()


def pins() -> dict:
    if _git("status", "--porcelain", "--", *(f"research/sim/{p}" for p in ("ppbf_sim", "tests", "golden", "item8a.py"))):
        raise SystemExit("research/sim code, tests or golden vectors have uncommitted changes: commit them first.")
    parity = subprocess.run([sys.executable, "-m", "pytest", str(SIM), "-q", "-p", "no:cacheprovider"],
                            capture_output=True, text=True, cwd=REPO)
    summary = (parity.stdout.strip().splitlines() or [parity.stderr.strip()])[-1]
    if parity.returncode != 0:
        raise SystemExit(f"Parity suite failed, no run: {summary}")
    return {
        "head": _git("rev-parse", "HEAD"),
        "twin_single_case_last_commit": _git("log", "-1", "--format=%H", "--", "research/sim/ppbf_sim/single_case.py"),
        "twin_single_case_blob": _git("hash-object", "research/sim/ppbf_sim/single_case.py"),
        "parity_suite": summary,
        "machine": {"logical_cpus": os.cpu_count(), "python": platform.python_version(),
                    "platform": platform.platform(), "processor": platform.processor()},
        "started_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def _write(out: Path, name: str, meta: dict, records: list) -> None:
    """One metadata key per line, then one result per line, so a diff shows cells."""
    out.mkdir(parents=True, exist_ok=True)
    body = "{\n" + "".join(f" {json.dumps(k)}: {json.dumps(v, separators=(',', ':'))},\n" for k, v in meta.items())
    body += ' "results": [\n'
    body += ",\n".join("  " + json.dumps(r, separators=(",", ":")) for r in records) + "\n ]\n}\n"
    (out / name).write_text(body, encoding="utf-8", newline="\n")


def _records(results: dict) -> list:
    return [{"kind": v["kind"], "cell": v["cell"], "tally": v["tally"]} for _, v in sorted(results.items())]


def _run(name, kind_cells, split, args, extra) -> None:
    meta = {"item": "8a", "pins": pins(), "split": split, "master_seed": MASTER_SEEDS[split],
            "seed_rule": "sha256('master|split|cell key|chunk')[:8], big-endian; random.Random(seed).random() only",
            "control_rule": run_a.CONTROL_RULE, "control_policy": run_a.CONTROL_POLICY,
            "null_reps": args.null_reps, "power_reps": args.power_reps, "chunk_reps": args.chunk_reps,
            "processes": args.processes, "rtm_horizon_points": run_a.RTM_HORIZON,
            "points_per_week": gap_trigger.POINTS_PER_WEEK, **extra}
    tasks = []
    for kind, cells in kind_cells:
        tasks += run_a.build_tasks(kind, cells, MASTER_SEEDS[split], split, args.null_reps, args.power_reps,
                                   args.chunk_reps)
    started = time.perf_counter()
    results = run_a.run_tasks(tasks, args.processes)
    meta["wall_seconds"] = round(time.perf_counter() - started, 1)
    _write(Path(args.out), name, meta, _records(results))
    print(f"{name}: {len(results)} cells, {meta['wall_seconds']} s")


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", default=str(OUT), help="folder for the result files (before the command)")
    sub = parser.add_subparsers(dest="command", required=True)
    bench = sub.add_parser("benchmark")
    bench.add_argument("--processes", default="1")
    bench.add_argument("--cases", type=int, default=3000)
    for name in ("run-a", "confirm"):
        p = sub.add_parser(name)
        p.add_argument("--processes", type=int, default=1)
        p.add_argument("--null-reps", type=int, default=10000)
        p.add_argument("--power-reps", type=int, default=2000)
        p.add_argument("--chunk-reps", type=int, default=500)
    sub.add_parser("report")
    args = parser.parse_args(argv)

    if args.command == "benchmark":
        meta = {"item": "8a", "pins": pins(), "master_seed": MASTER_SEEDS["benchmark"]}
        meta.update(run_a.benchmark([int(n) for n in args.processes.split(",")], args.cases, MASTER_SEEDS["benchmark"]))
        _write(Path(args.out), "benchmark.json", meta, meta.pop("rows"))
    elif args.command == "run-a":
        _run("results.json", [("plain", list(run_a.plain_cells())), ("rtm", list(run_a.rtm_cells()))],
             "exploration", args, {"plain_grid": run_a.PLAIN_GRID, "rtm_grid": run_a.RTM_GRID})
    elif args.command == "confirm":
        grid = {**run_a.RTM_GRID, "effects": [0.0], "lags": [0]}
        _run("confirmation.json", [("rtm", list(run_a.rtm_cells(grid)))], "confirmation-8a", args, {"rtm_grid": grid})
    else:
        from ppbf_sim.report_8a import write_report
        write_report(Path(args.out))


if __name__ == "__main__":
    main()
