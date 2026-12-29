"""The replay: a made-up gym, day by day, through copies of the app's joined decision makers.

    python -I research/sim/replay.py               # the full replay: writes results/replay/ (over an earlier run), shows the page
    python -I research/sim/replay.py --tiny        # small check: 3 athletes, 42 days, 2 more gyms, a temporary folder
    python -I research/sim/replay.py benchmark     # times a few gyms first; writes nothing

Every command first refuses if the code it depends on has uncommitted changes, then runs the parity
suite (``item8a.pins``). Needs Python with pytest. CPU only. Not run by CI; the tests drive the same
functions on tiny gyms. Seeds and expectations: results/replay/PREREGISTRATION.md. The tiny check and
the benchmark have a seed of their own, so neither shows a registered result early.
"""

from __future__ import annotations

import argparse
import os
import sys
import tempfile
import time
from collections import Counter
from multiprocessing import Pool
from pathlib import Path

SIM = Path(__file__).resolve().parent
sys.path.insert(0, str(SIM))

import item8a  # noqa: E402
from ppbf_sim import replay_gym, replay_report, replay_run  # noqa: E402

OUT = SIM / "results" / "replay"
SHOWN_SEED, MANY_SEED, CHECK_SEED = 2026122630, 2026122631, 2026122699
GYMS = 200
TINY = {"athletes": ("FAKE-A1", "FAKE-A3", "FAKE-B1"), "days": 42, "gyms": 2}


def pins() -> dict:
    if item8a._git("status", "--porcelain", "--", "research/sim/replay.py", "research/sim/results/replay/PREREGISTRATION.md"):
        raise SystemExit("replay.py or its pre-registration has uncommitted changes: commit them first.")
    return item8a.pins()


def many_gyms(seed, gyms, athletes, days, processes) -> dict:
    total: Counter = Counter()
    tasks = [(seed, number, athletes, days) for number in range(gyms)]
    if processes == 1:
        for counts in map(replay_run.gym_counts, tasks):
            total.update(counts)
        return dict(total)
    with Pool(processes) as pool:
        for counts in pool.imap_unordered(replay_run.gym_counts, tasks):
            total.update(counts)
    return dict(total)


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", nargs="?", choices=("run", "benchmark"), default="run")
    parser.add_argument("--tiny", action="store_true")
    parser.add_argument("--processes", type=int, default=os.cpu_count() or 1)
    args = parser.parse_args(argv)
    if args.processes < 1:
        parser.error("--processes must be 1 or more")
    pinned = pins()
    started = time.perf_counter()
    if args.command == "benchmark":
        gyms = 2 * args.processes
        many_gyms(CHECK_SEED, gyms, replay_gym.ATHLETES, replay_gym.DAYS, args.processes)
        spent = time.perf_counter() - started
        print(f"{gyms} gyms on {args.processes} processes: {spent:.0f} s. {GYMS} gyms would take about {spent * GYMS / gyms / 60:.0f} min.")
        return
    athletes, days, gyms = TINY.values() if args.tiny else (replay_gym.ATHLETES, replay_gym.DAYS, GYMS)
    shown, others = (CHECK_SEED, CHECK_SEED) if args.tiny else (SHOWN_SEED, MANY_SEED)
    rows = replay_run.replay(replay_gym.make_gym(shown, athletes, days))
    many = many_gyms(others, gyms, athletes, days, args.processes)
    meta = {"tiny": args.tiny, "seeds": [shown, others], "days": days, "gyms": gyms, "pins": pinned,
            "wall_seconds": round(time.perf_counter() - started, 1)}
    out = Path(tempfile.mkdtemp(prefix="replay-tiny-")) if args.tiny else OUT
    print(replay_report.write_results(out, meta, rows, many))
    print("Files:", str(out).encode("ascii", "backslashreplace").decode())


if __name__ == "__main__":
    main()
