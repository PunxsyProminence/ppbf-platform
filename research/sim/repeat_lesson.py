"""ALGO-REPEAT-LESSON-DESIGN command line: five ways to credit a second and a third lesson, each judged alone.

    python -I research/sim/repeat_lesson.py benchmark --processes 1,6,12      (times only, no rates)
    python -I research/sim/repeat_lesson.py switches --processes 12
    python -I research/sim/repeat_lesson.py explore --option 0 --delay 3 --part 1 --processes 12  (then every one)
    python -I research/sim/repeat_lesson.py select                            (after the files above are committed)
    python -I research/sim/repeat_lesson.py confirm --option 3 --part 1 --processes 12 (each option picked, once)
    python -I research/sim/repeat_lesson.py judge --option 3                  (after its hold-out files are committed)
    python -I research/sim/repeat_lesson.py sensitivity --option 0 --processes 12           (then every option)

``explore`` and ``confirm`` take an option in parts: ``--part 1``, then the others. Option 0 has 2 parts, options 1 to 3
have 3, and option 4 has 8. The exact order and the files are in README.md. The seeds, the cells and the rule are in results/repeat_lesson/PREREGISTRATION.md, committed before any run. Every
command but ``--tiny`` refuses on uncommitted code or a failing suite. Never run by CI. ``--tiny --out <folder>`` before
a command tries it on a few athletes from a seed of their own.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

SIM = Path(__file__).resolve().parent
sys.path.insert(0, str(SIM))

import item8a  # noqa: E402
import item8c  # noqa: E402
from repeat_sim import run  # noqa: E402

OUT = SIM / "results" / "repeat_lesson"
WHERE = "research/sim/results/repeat_lesson"
SEEDS = {"benchmark": 2026122810, "exploration": 2026122811, "holdout": 2026122812, "sensitivity": 2026122813, "tiny": 2026122814}
SIZES = {"false": 5_000, "real": 2_000, "sensitivity": 2_000, "switches": 1_000, "tiny": 2}  # "false" counts athletes taught, the others all
CHUNK = 100
PARTS = {0: 2, 1: 3, 2: 3, 3: 3, 4: 8}  # files an option's cells are spread over, for ``explore`` and ``confirm``


def pins() -> dict:
    """item8a's checks (the whole suite must pass), this file, repeat_sim and the pre-registration committed, and their hashes."""
    paths = ("research/sim/repeat_sim", "research/sim/repeat_lesson.py", "research/sim/item8a.py", "research/sim/item8c.py",
             f"{WHERE}/PREREGISTRATION.md")
    if not item8a._git("ls-files", paths[-1]) or item8a._git("status", "--porcelain", "--", *paths):
        raise SystemExit("The code or the pre-registration has uncommitted changes: commit them first.")
    return {**item8a.pins(), "code": [item8a._git("rev-parse", f"HEAD:{path}") for path in ("research/sim/ppbf_sim", *paths)]}


def jobs(split: str, option: int, delay: int, part, tiny: bool, name: str = "") -> list:
    """[(cell, option, delay, switched off, size, what the size counts)] of one file. Only the cells that decide draw
    athletes until enough had a lesson; the others take each athlete drawn."""
    def size(kind: str) -> tuple:
        return SIZES["tiny" if tiny else kind], "taught" if kind == "false" else "athletes"
    if split == "switches":
        return [(cell, 0, 8, off, *size(split)) for cell in run.switch_cells() for off in run.SWITCHED_OFF]
    cells = run.sensitivity_cells(option, name) if split == "sensitivity" else [*run.false_cells(option), *run.real_cells(option)]
    cells = [cell for i, cell in enumerate(cells) if part is None or i // 2 % PARTS[option] == part - 1]
    off = ("snapshot",) if name == "snapshot_kept" else ()
    if split == "sensitivity":
        return [(cell, option, delay, off, *size(split)) for cell in cells]
    return [(cell, option, delay, off, *size("real" if cell["works"] == "all" else "false")) for cell in cells]


def plan(split: str, args, option=0, delay=8, part=None, name="") -> dict:
    seed = "tiny" if args.tiny else split if split in SEEDS else "exploration"
    return {"item": "repeat-lesson", "split": split, "tiny": args.tiny, "master_seed": SEEDS[seed],
            "option": option, "delay": delay, "part": part, "change": name}


def make(file: str, args, *which) -> None:
    """Runs one file, once."""
    args.out.mkdir(parents=True, exist_ok=True)
    unfinished = args.out / f"{file}.unfinished"
    if (args.out / file).exists():
        raise SystemExit(f"{file} exists: each run is made once.")
    try:
        unfinished.open("x").close()  # taken before the run, so two copies of one command cannot both make the file
    except FileExistsError:
        raise SystemExit(f"{unfinished.name} exists: see README.md, on an .unfinished file.") from None
    try:
        if (args.out / file).exists():  # made by another copy since the check above
            raise SystemExit(f"{file} exists: each run is made once.")
        meta, records = run_one(args, *which)
        item8a._write(args.out, unfinished.name, meta, records)
    except BaseException:
        unfinished.unlink()
        raise
    try:
        os.link(unfinished, args.out / file)  # last, so a run cut off never leaves a file that looks finished; never over another
    except FileExistsError:
        raise SystemExit(f"{file} exists: this run's own result is left in {unfinished.name}.") from None
    unfinished.unlink()
    print(f"{file}: {len(records)} cells, {meta['wall_seconds']} s")


def run_one(args, *which) -> tuple:
    meta = {**plan(which[0], args, *which[1:]), "pins": args.pins, "processes": args.processes}
    started = time.perf_counter()
    records = run.run_tasks(jobs(which[0], meta["option"], meta["delay"], meta["part"], args.tiny, meta["change"]),
                            (meta["master_seed"], which[0]), CHUNK, args.processes)
    meta["wall_seconds"] = round(time.perf_counter() - started, 1)
    return meta, records


def once(args, name: str, content: dict) -> None:
    """item8c.write, but never over a file that is there."""
    with (args.out / name).open("x", encoding="utf-8", newline="\n") as file:
        file.write(json.dumps(content, indent=1) + "\n")


def whole(tally: dict, size: int, base: str) -> bool:
    """Whether one tally can be what ``run.count`` and ``run.run_chunk`` make of a full cell. PREREGISTRATION.md lists the rules.
    ``shaped`` has checked the weeks."""
    athletes, taught, lessons, capped = (tally[key] for key in ("athletes", "taught", "lessons", "capped"))
    chunk = min(CHUNK, size)
    chunks, short = -(-size // chunk), size - taught
    if base == "athletes":
        full = athletes == size and capped == 0
    else:  # a chunk at the cap drew exactly its most and lacks at least one; any other is full
        full = capped <= short <= capped * chunk and (
            capped * run.MOST_DRAWS * chunk + (chunks - capped) * chunk <= athletes <= run.MOST_DRAWS * size)
    labels = [tally[name] for name in run.rules.NEEDED]
    improved, likely, replicated = labels
    counts = [athletes, taught, lessons, capped, *(each[key] for each in labels for key in each if key != "weeks"),
              *(n for each in labels for n in each["weeks"].values())]

    def true_given(each: dict) -> int:
        return each["given"] - each["given_false"]

    def true_repeats(each: dict) -> int:
        return true_given(each) - each["true"]

    def both(each: dict) -> int:  # athletes with a true one and a false one
        return each["true"] + each["false"] - each["athletes"]
    return (
        full and all(type(n) is int and n >= 0 for n in counts)
        and taught <= athletes and (taught > 0) == (lessons > 0)
        and improved["given"] - improved["athletes"] <= lessons - taught  # one athlete's second label takes a second lesson
        and likely["given"] <= lessons - taught  # never on an athlete's first lesson
        and replicated["given"] <= lessons - taught - likely["athletes"]  # nor on the second
        and all(
            max(each["true"], each["false"]) <= each["athletes"] <= min(taught, each["true"] + each["false"])
            and each["false"] <= each["given_false"] and (each["false"] > 0) == (each["given_false"] > 0)
            and each["true"] <= true_given(each) and (each["true"] > 0) == (true_given(each) > 0)
            and sum(each["weeks"].values()) == each["true"]
            for each in labels)
        and all(  # who has a label has the weaker ones too, and truly so, and no later
            weaker["athletes"] >= stronger["athletes"] and weaker["given"] >= stronger["given"]
            and true_given(weaker) >= true_given(stronger)
            and weaker["given"] - weaker["athletes"] >= stronger["given"] - stronger["athletes"]  # nor more repeats
            and true_repeats(weaker) >= true_repeats(stronger)
            and all(by_week(weaker, int(week)) >= by_week(stronger, int(week)) for week in stronger["weeks"])
            for weaker, stronger in ((improved, likely), (likely, replicated)))
        # a first lesson never gets likely_worked: one lesson behind it is improved_after's alone, in all and among the true ones
        and improved["given"] - improved["athletes"] >= likely["given"]
        and true_given(improved) - improved["true"] >= true_given(likely)
        # a false label of a stronger kind makes the weaker ones false too, and both a true and a false one reach down alike
        and improved["false"] >= likely["false"] and both(improved) >= both(likely) >= both(replicated)
        and likely["false"] >= replicated["false"] and likely["given_false"] >= replicated["given_false"]
        # not between improved and likely: a true first lesson's label can come with a false second one
        and likely["given_false"] - likely["false"] >= replicated["given_false"] - replicated["false"])


def by_week(each: dict, week: int) -> int:
    """The athletes whose first true one of this label came by ``week``."""
    return sum(n for key, n in each["weeks"].items() if int(key) <= week)


def shaped(tallies) -> bool:
    """Exactly the two one-fault rules, each with ``run.new_tally``'s fields, and weeks as ``run.count`` writes them."""
    blank = run.new_tally()

    def like(tally) -> bool:
        return type(tally) is dict and tally.keys() == blank.keys() and all(
            type(tally[name]) is dict and tally[name].keys() == blank[name].keys() and type(tally[name]["weeks"]) is dict
            and all(week.isascii() and week.isdigit() and week[0] != "0" and type(n) is int and n > 0
                    for week, n in tally[name]["weeks"].items())
            for name in run.rules.NEEDED)
    return type(tallies) is dict and tallies.keys() == set(run.FAULT_RULES) and all(like(each) for each in tallies.values())


def of_the_job(tally: dict, job: tuple) -> bool:
    """What a whole tally must also be for its own cell, option and switches."""
    cell, option, delay, off, *_ = job
    points, per_week, sessions = run.rules.POINTS, cell["per_week"], cell["sessions"]
    labels = [tally[name] for name in run.rules.NEEDED]
    _, likely, replicated = labels
    in_turn = "overlap" not in off  # one lesson at a time: looked at in the order they start, on one drill
    true_apart = likely["given"] - likely["given_false"] - (replicated["given"] - replicated["given_false"])
    if "overlap" in off:  # each unit can start one after every session that leaves time for it
        units = 3 if option == 3 else cell["behaviours"] if option == 4 else 1
        most = units * (sessions - 2 * points + 1)
    else:  # one at a time, and the first only after the baseline's sessions
        most = (sessions - points) // points
        if option == 0 and "limit" not in off:  # the tier is reached once, and no lesson starts over ``delay`` sessions later
            most = min(most, 1 + delay // points)
    first_week, last_week = (2 * points - 1) // per_week + 1, (sessions - 1) * 7 // per_week // 7 + 1
    nothing = not cell["effect"] or cell["works"] == "none"
    return (
        tally["lessons"] <= tally["taught"] * most
        and all(each["given"] <= each["athletes"] * (most - weaker) for weaker, each in enumerate(labels))
        and all(first_week <= int(week) <= last_week for each in labels for week in each["weeks"])
        and ("overlap" in off or all(  # one at a time, so the next label comes a lesson later
            by_week(weaker, int(week) - points // per_week) >= by_week(stronger, int(week))
            for weaker, stronger in zip(labels, labels[1:]) for week in stronger["weeks"]))
        and (not nothing or all(each["true"] == 0 for each in labels))
        # in turn, whoever got likely_worked got it once more than worked_replicated, truly if ever truly
        and (not in_turn or likely["given"] - replicated["given"] == likely["athletes"])
        and (not in_turn or true_apart == likely["true"])
        and (not in_turn or likely["athletes"] - likely["false"] >= replicated["athletes"] - replicated["false"]))


def one_fault_agrees(tallies: dict, option: int, off) -> bool:
    """The two one-fault rules against each other. Options 1 and 2 go on differently after a pass, so nothing holds them."""
    built, loose = (tallies[rule] for rule in run.FAULT_RULES)
    if "one_fault" in off:
        return built == loose
    if option in (1, 2):
        return True
    improved, more = (tally["improved_after"] for tally in (built, loose))
    return (
        built["lessons"] == loose["lessons"]  # the same lessons, more of them passed
        and all(loose[name][key] >= built[name][key] for name in run.rules.NEEDED for key in ("athletes", "given"))
        # only improved_after judges its lesson alone, so only its true ones cannot turn false
        and more["true"] >= improved["true"] and more["given"] - more["given_false"] >= improved["given"] - improved["given_false"]
        and ("overlap" in off or all(by_week(more, int(week)) >= by_week(improved, int(week)) for week in improved["weeks"])))


def possible(tallies: dict, job: tuple) -> bool:
    """Whether one record's tallies can be what ``run.run_tasks`` makes of ``job``."""
    _, option, _, off, size, base = job
    return (shaped(tallies)
            and len({(t["athletes"], t["taught"], t["capped"]) for t in tallies.values()}) == 1
            and all(whole(tally, size, base) and of_the_job(tally, job) for tally in tallies.values())
            and one_fault_agrees(tallies, option, off))


def load(file: str, args, *which) -> list:
    """The records of one file, which must be the pre-registered run, whole, from the code in use now."""
    if not (args.out / file).exists():
        raise SystemExit(f"{file} is missing: run it first.")
    if not args.tiny:
        item8c.require_committed(f"{WHERE}/{file}")
    doc = json.loads((args.out / file).read_text(encoding="utf-8"))
    want = plan(which[0], args, *which[1:])
    if any(doc[key] != value for key, value in want.items()) or doc["pins"]["code"] != args.pins["code"]:
        raise SystemExit(f"{file} is not the pre-registered run of this code.")
    expected = jobs(which[0], want["option"], want["delay"], want["part"], args.tiny, want["change"])
    if [(r["cell"], r["off"]) for r in doc["results"]] != [(job[0], list(job[3])) for job in expected] or not all(
            possible(record["tally"], job) for record, job in zip(doc["results"], expected)):
        raise SystemExit(f"{file} does not hold its pre-registered cells, each once and in full.")
    return doc["results"]


def judged(split: str, args, option: int, delay: int) -> dict:
    return run.judge([record for part in range(1, PARTS[option] + 1)
                      for record in load(name_of(split, option, delay, part), args, split, option, delay, part)])


def name_of(split: str, option: int, delay: int, part) -> str:
    return f"{split}_option{option}_delay{delay}_part{part}.json"


def selected(args) -> dict:
    """What the exploration files say, as ``selection.json`` holds it."""
    found = {str(option): {str(delay): judged("exploration", args, option, delay) for delay in run.DELAYS} for option in run.OPTIONS}
    return json.loads(json.dumps({"code": args.pins["code"], "picks": run.select(found), "judged": found}))


def benchmark(args) -> None:
    """Times, and the most athletes drawn for each one taught. Every 17th cell: the slowest can be missed, so it is a floor."""
    split, some = ("tiny", 2) if args.tiny else ("benchmark", 50)
    for option in run.OPTIONS:
        for processes in args.processes:
            every = jobs("exploration", option, 8, 1, False)
            few = [(*job[:4], some, job[5]) for job in every[::17]]
            started = time.perf_counter()
            records = run.run_tasks(few, (SEEDS[split], "benchmark"), 10, processes)
            minutes = (time.perf_counter() - started) / some / len(few) * sum(job[4] for job in every) / 60
            tallies = [each["tally"]["as_built"] for each in records if each["cell"]["works"] != "all"]
            drawn = max(tally["athletes"] / max(tally["taught"], 1) for tally in tallies)
            print(f"option {option}, {processes} processes: one explore command would take about {minutes:.0f} minutes or more; "
                  f"at most {drawn:.0f} drawn for each one taught in the sample")


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT, help="folder for the files (before the command)")
    parser.add_argument("--tiny", action="store_true", help="a few athletes from a seed of their own, to try a command")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("benchmark").add_argument("--processes", type=item8c.process_counts, default="1")
    for name in ("switches", "explore", "confirm", "judge", "sensitivity"):
        p = sub.add_parser(name)
        if name != "judge":
            p.add_argument("--processes", type=item8c.process_count, default=1)
        if name != "switches":
            p.add_argument("--option", type=int, choices=run.OPTIONS, required=True)
        if name in ("explore", "confirm"):
            p.add_argument("--part", type=int, choices=range(1, max(PARTS.values()) + 1), required=True)
        if name == "explore":
            p.add_argument("--delay", type=int, choices=run.DELAYS, required=True)
    sub.add_parser("select")
    args = parser.parse_args(argv)
    if args.tiny == (args.out.resolve() == OUT.resolve()):
        raise SystemExit("--tiny needs its own --out folder, and a full run writes to results/repeat_lesson.")
    if args.tiny and SIM in (args.out.resolve(), *args.out.resolve().parents):
        raise SystemExit("--tiny must write outside research/sim, where the real results are.")
    if args.command in ("explore", "confirm") and args.part > PARTS[args.option]:
        raise SystemExit(f"Option {args.option} has {PARTS[args.option]} part(s).")
    args.pins = {"code": None} if args.tiny else pins()

    if args.command == "benchmark":
        return benchmark(args)
    if args.command == "switches":
        return make("switches.json", args, "switches")
    if args.command == "explore":
        if (args.out / "selection.json").exists():
            raise SystemExit("selection.json exists: the exploration is closed.")
        return make(name_of("exploration", args.option, args.delay, args.part), args, "exploration", args.option, args.delay, args.part)
    if args.command == "select":
        if (args.out / "selection.json").exists():
            raise SystemExit("selection.json exists: the selection is made once.")
        selection = selected(args)
        once(args, "selection.json", selection)
        return print("picks, option to delay:", selection["picks"])
    if not args.tiny:
        item8c.require_committed(f"{WHERE}/selection.json")
    selection = item8c.load(args, "selection.json")
    if selection["code"] != args.pins["code"]:
        raise SystemExit("The code or the pre-registration changed after the selection: put it back first.")
    if selection != selected(args):
        raise SystemExit("selection.json is not what the exploration files say.")
    pick = selection["picks"][str(args.option)]
    if args.command == "sensitivity":  # at the delay picked, or 8 when the option did not hold
        for name in run.SENSITIVITY:
            file = f"sensitivity_option{args.option}_{name}.json"
            if run.sensitivity_cells(args.option, name) and not (args.out / file).exists():
                make(file, args, "sensitivity", args.option, int(pick or 8), None, name)
        return None
    if pick is None:
        raise SystemExit(f"Option {args.option} did not hold: it has no hold-out run.")
    if args.command == "confirm":
        return make(name_of("holdout", args.option, int(pick), args.part), args, "holdout", args.option, int(pick), args.part)
    if (args.out / f"confirmation_option{args.option}.json").exists():
        raise SystemExit(f"confirmation_option{args.option}.json exists: each option is judged once.")
    result = judged("holdout", args, args.option, int(pick))
    word = {"holds": "confirmed", "fails": "failed"}.get(result["as_built"]["result"], "cannot tell")
    once(args, f"confirmation_option{args.option}.json", {"code": args.pins["code"], "delay": int(pick), "result": word, **result})
    return print(f"option {args.option} at {pick} sessions: {word}")


if __name__ == "__main__":
    main()
