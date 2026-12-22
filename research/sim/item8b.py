"""Item 8b command line: exploration runs, the pre-registered selection, one hold-out run, the tables.

    python -I research/sim/item8b.py explore --part plain --processes 12   (then rtm, then d26)
    python -I research/sim/item8b.py select
    python -I research/sim/item8b.py confirm --processes 12   (once; needs selection.json committed)
    python -I research/sim/item8b.py report

Runs refuse on uncommitted sim code or a failing parity suite (``item8a.pins``) and record HEAD.
Seeds and the decision rule: results/item8b/PREREGISTRATION_8b.md. Never run by CI.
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
from ppbf_sim import gap_trigger, report_8b, run_a, run_b  # noqa: E402

OUT = SIM / "results" / "item8b"
SEEDS = {"exploration": item8a.MASTER_SEEDS["exploration"], "holdout-8b": item8a.MASTER_SEEDS["holdout-8b"]}
SELECTION = "research/sim/results/item8b/selection.json"


def pins() -> dict:
    if item8a._git("status", "--porcelain", "--", "research/sim/item8b.py"):
        raise SystemExit("research/sim/item8b.py has uncommitted changes: commit it first.")
    return item8a.pins()


def parts(split: str) -> dict:
    """kind -> cells. The hold-out repeats only the decision scopes (null and 1 SD cells)."""
    if split == "holdout-8b":
        plain = {**run_b.PLAIN_GRID_B, "trends": list(report_8b.DECISION_TRENDS), "effects": [0.0, report_8b.POWER_EFFECT]}
        return {"plain": list(run_a.plain_cells(plain)),
                "rtm_b": list(run_b.rtm_cells(run_b.APP_SCENARIOS, [0.0, report_8b.POWER_EFFECT]))}
    return {"plain": list(run_a.plain_cells(run_b.PLAIN_GRID_B)),
            "rtm_b": list(run_b.rtm_cells(run_b.APP_SCENARIOS, [0.0, 0.5, 1.0]))
            + list(run_b.rtm_cells(run_b.SENSITIVITY_SCENARIOS, [0.0])),
            "d26_b": list(run_b.rtm_cells(run_b.APP_SCENARIOS, [0.0, 1.0]))}


def run(name: str, split: str, kinds, args) -> None:
    meta = {"item": "8b", "pins": pins(), "split": split, "master_seed": SEEDS[split],
            "seed_rule": "sha256('master|split|cell key|chunk')[:8], big-endian; random.Random(seed).random() only",
            "control_rule": run_a.CONTROL_RULE, "control_policy": run_a.CONTROL_POLICY,
            "null_reps": args.null_reps, "power_reps": args.power_reps, "chunk_reps": args.chunk_reps,
            "processes": args.processes, "rtm_horizon_points": run_a.RTM_HORIZON,
            "points_per_week": gap_trigger.POINTS_PER_WEEK, "check_every": run_b.CHECK_EVERY,
            "check_policies": run_b.CHECK_POLICIES, "plain_grid": run_b.PLAIN_GRID_B, "rtm_grid": run_b.RTM_GRID_B,
            "app_scenarios": run_b.APP_SCENARIOS, "sensitivity_scenarios": run_b.SENSITIVITY_SCENARIOS}
    tasks = []
    for kind in kinds:
        tasks += run_a.build_tasks(kind, parts(split)[kind], SEEDS[split], split, args.null_reps, args.power_reps,
                                   args.chunk_reps)
    started = time.perf_counter()
    results = run_b.run_tasks(tasks, args.processes)
    meta["wall_seconds"] = round(time.perf_counter() - started, 1)
    item8a._write(OUT, name, meta, item8a._records(results))
    print(f"{name}: {len(results)} cells, {meta['wall_seconds']} s")


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("explore", "confirm"):
        p = sub.add_parser(name)
        if name == "explore":
            p.add_argument("--part", choices=("plain", "rtm", "d26"), required=True)
        p.add_argument("--processes", type=int, default=1)
        p.add_argument("--null-reps", type=int, default=10000)
        p.add_argument("--power-reps", type=int, default=2000)
        p.add_argument("--chunk-reps", type=int, default=500)
    sub.add_parser("select")
    sub.add_parser("report")
    args = parser.parse_args(argv)

    if args.command == "explore":
        kind = {"plain": "plain", "rtm": "rtm_b", "d26": "d26_b"}[args.part]
        run(f"exploration_{args.part}.json", "exploration", [kind], args)
    elif args.command == "select":
        docs = {p: report_8b.load(OUT / f"exploration_{p}.json") for p in ("plain", "rtm", "d26")}
        if None in docs.values():
            raise SystemExit("Run every exploration part first.")
        selection = {"exploration_heads": {p: d["pins"]["head"] for p, d in docs.items()},
                     **report_8b.select(docs["rtm"], docs["plain"])}
        (OUT / "selection.json").write_text(json.dumps(selection, indent=1) + "\n", encoding="utf-8", newline="\n")
        print(json.dumps({k: selection[k] for k in ("decision_1_gap", "decision_2_plain")}, indent=1))
    elif args.command == "confirm":
        if (OUT / "holdout.json").exists():
            raise SystemExit("holdout.json exists: the hold-out runs once.")
        if (item8a._git("ls-files", SELECTION) != SELECTION
                or item8a._git("status", "--porcelain", "--", SELECTION)):
            raise SystemExit("selection.json must be committed, unchanged, before the hold-out run.")
        run("holdout.json", "holdout-8b", ["plain", "rtm_b"], args)
    else:
        report_8b.write_tables(OUT, SIM / "results" / "item8a" / "results.json")


if __name__ == "__main__":
    main()
