"""Item 8d: the made-up load series, the Rule 6 and 7 scorer, the tables and the command line, on tiny grids."""

import json
import random
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import item8d  # noqa: E402
from ppbf_sim import day_series, progression_rules, report_8d, run_a, run_d, synth  # noqa: E402


def _sessions(seed=1, days=70, cv=0.3, missing=0.0, jump=1.0, change_day=35):
    return run_d.sessions(random.Random(seed), days, cv, missing, jump, change_day)


def test_every_seven_days_hold_three_sessions():
    record = _sessions()
    dates = [r["date"] for r in record]
    for first in range(64):
        assert sum(1 for d in range(first, first + 7) if day_series.day_name(d) in dates) == 3


def test_a_week_shares_one_factor_with_the_asked_spread():
    minutes = [r["minutes"] for r in _sessions(days=7 * 6000)]
    weeks = [minutes[i:i + 3] for i in range(0, len(minutes), 3)]
    assert all(len(set(week)) == 1 for week in weeks)
    values = [week[0] for week in weeks]
    mean = sum(values) / len(values)
    cv = (sum((v - mean) ** 2 for v in values) / len(values)) ** 0.5 / mean
    assert abs(mean - 30) < 0.5 and abs(cv - 0.3) < 0.015
    assert max(r["minutes"] for r in _sessions(days=7 * 3000, cv=0.5, jump=2.5, change_day=0)) == 300


def test_the_jump_starts_on_its_day_and_changes_no_draw():
    plain, jumped = _sessions(missing=0.25), _sessions(missing=0.25, jump=2.0)
    assert plain[:15] == jumped[:15] and [r["rpe"] for r in plain] == [r["rpe"] for r in jumped]
    assert all(abs(b["minutes"] - 2 * a["minutes"]) <= 1 for a, b in zip(plain[15:], jumped[15:]))
    unrated = sum(1 for r in _sessions(days=70000, missing=0.25) if r["rpe"] is None)
    assert abs(unrated / 30000 - 0.25) < 0.01


def _checks(energy_late):
    return [{"athlete_id": day_series.ATHLETE, "date": day_series.day_name(d), "energy": 4 if d < 35 else energy_late,
             "soreness": 3} for d in range(1, 42, 2)]


def test_a_day_goes_through_the_apps_rules():
    steady, jumped = _sessions(cv=0.0), _sessions(cv=0.0, jump=2.0)
    assert run_d.read_day(_checks(3), steady, 41) == (1.0, True, None)
    assert run_d.read_day(_checks(4), jumped, 41) == (2.0, False, "load_jumped")
    assert run_d.read_day(_checks(3), jumped, 41) == (2.0, True, "load_up_wellness_down")
    one_unrated = [{**r, "rpe": None} if r["date"] == day_series.day_name(9) else r for r in jumped]
    assert run_d.read_day(_checks(3), one_unrated, 41) == (None, True, None)  # 2 of 3 rated is not a logged week


def test_tally_counts_days_firsts_and_the_rule_of_the_first_prompt():
    quiet, six = (1.6, False, None), (2.0, False, "load_jumped")
    seven, silent = (2.6, True, "load_up_wellness_down"), (None, True, None)
    tally = run_d.new_tally(6)
    run_d.add_athlete(tally, [quiet, six, silent, seven, seven, quiet])
    run_d.add_athlete(tally, [silent] * 6)
    run_d.add_athlete(tally, [quiet, quiet, seven, quiet, quiet, quiet])
    assert (tally["athletes"], tally["days"], tally["silent_days"], tally["never_read"], tally["down_days"]) == (3, 18, 7, 1, 10)
    assert tally["load_days"] == [11, 4, 4, 3] and tally["rule7_days"] == [3, 3, 3, 3]
    assert tally["first_load_2"] == [0, 1, 1, 0, 0, 0] and tally["first_rule7_2"] == [0, 0, 1, 1, 0, 0]
    assert tally["first_load_0"] == [2, 0, 0, 0, 0, 0] and tally["first_is_rule7"] == [0, 1, 1, 2]


def test_the_scorer_stops_when_it_differs_from_the_twin():
    for day in ((2.0, True, "load_jumped"), (2.0, False, None), (1.9, False, "load_jumped")):
        with pytest.raises(AssertionError):
            run_d.add_athlete(run_d.new_tally(1), [day])


def test_a_change_starts_on_the_first_watched_day(monkeypatch):
    asked, days = [], []
    checks, trained, read = day_series.check_ins, run_d.sessions, run_d.read_day
    monkeypatch.setattr(day_series, "check_ins", lambda *a: asked.append(a[1:]) or checks(*a))
    monkeypatch.setattr(run_d, "sessions", lambda *a: asked.append(a[1:]) or trained(*a))
    monkeypatch.setattr(run_d, "read_day", lambda c, t, day: days.append(day) or read(c, t, day))
    base = {"load_cv": 0.3, "missing": 0.1, "phi": 0.6}
    run_d.run_chunk(("rule7", {**base, "jump": 1.0, "worse": 0.0, "effect": 0.0}, 1, "test", 0, 1))
    run_d.run_chunk(("rule7", {**base, "jump": 2.5, "worse": 1.5, "effect": 1.0}, 1, "test", 0, 1))
    assert asked == [(119, 3, 0.6, 1.0, {"energy": 0.0, "soreness": 0.0}, 35), (119, 0.3, 0.1, 1.0, 35),
                     (63, 3, 0.6, 1.0, {"energy": 1.5, "soreness": 1.5}, 35), (63, 0.3, 0.1, 2.5, 35)]
    assert days == [*range(35, 119), *range(35, 63)]


def test_results_do_not_depend_on_order_or_processes_and_chunks_differ():
    tasks = run_a.build_tasks("rule7", run_d.cells(run_d.TINY_GRID), 1, "test", 20, 20, 10)
    one = run_d.run_tasks(tasks, 1)
    assert one == run_d.run_tasks(list(reversed(tasks)), 1) == run_d.run_tasks(tasks, 2)
    assert [r["tally"]["athletes"] for r in one] == [20] * 4
    assert run_d.run_chunk(tasks[0])[2] != run_d.run_chunk(tasks[1])[2]


def test_the_full_run_is_the_pre_registered_one():
    assert run_d.GRID == {"load_cvs": [0.15, 0.3, 0.5], "missing": [0.0, 0.1, 0.25], "phis": [0.0, 0.3, 0.6],
                          "jumps": [1.0, 1.5, 2.0, 2.5], "worse": [0.0, 1.0, 1.5]}
    assert (run_d.RPE, run_d.MINUTES, run_d.LONGEST, run_d.CHECK_INS, run_d.SPREAD) == (5, 30, 300, 3, 1.0)
    assert run_d.RATIOS[run_d.TODAY] == progression_rules.LOAD_JUMP_RATIO == 2.0
    assert item8d.SEEDS == {"benchmark": 2026122710, "exploration": 2026122711, "holdout": 2026122712}
    text = (item8d.OUT / "PREREGISTRATION.md").read_text(encoding="utf-8")
    assert "| `exploration` | 2026122711 |" in text and "| `holdout` | 2026122712 |" in text
    seeds = {}
    for tiny in (False, True):
        for split in ("exploration", "holdout"):
            tasks = item8d.build_tasks(split, tiny, run_d.cells())
            if not tiny:
                assert {t[2:4] for t in tasks} == {(item8d.SEEDS[split], split)} and {t[5] for t in tasks} == {250}
                sizes = {}
                for _, cell, _, _, _, reps in tasks:
                    sizes[run_a.cell_key("rule7", cell)] = sizes.get(run_a.cell_key("rule7", cell), 0) + reps
                assert sorted(sizes.values()) == [2000] * 297 + [10000] * 27
            seeds[tiny, split] = {synth.derive_seed(s, name, run_a.cell_key(k, c), n) for k, c, s, name, n, _ in tasks}
    assert len(set.union(*seeds.values())) == sum(map(len, seeds.values()))  # no athlete is drawn twice


def _record(cell, athletes=100, load=(), rule7=(), **counts):
    watched = 28 if cell["effect"] else 84
    tally = {**run_d.new_tally(watched), "athletes": athletes, "days": athletes * watched, **counts}
    for what, firsts in (("load", load), ("rule7", rule7)):
        for day, count in firsts:
            tally[f"first_{what}_{run_d.TODAY}"][day] = count
    return {"cell": cell, "tally": tally}


def _cell(jump=1.0, worse=0.0, phi=0.0):
    return {"load_cv": 0.3, "missing": 0.0, "phi": phi, "jump": jump, "worse": worse, "effect": float(jump != 1 or worse != 0)}


def test_the_hold_out_takes_the_five_worst_unchanged_cells():
    records = [_record(_cell(phi=n / 10), rule7=[(80, count)]) for n, count in enumerate((5, 9, 9, 1, 7, 6, 8))]
    records.append(_record(_cell(jump=2.0), rule7=[(3, 99)]))
    assert [c["phi"] for c in report_8d.worst_unchanged(records)] == [0.1, 0.2, 0.6, 0.4, 0.5]


def test_the_tables_print_each_number_in_its_own_column(tmp_path):
    unchanged = _record(_cell(), load=[(5, 10), (80, 20)], rule7=[(9, 4)], rule7_days=[0, 0, 84, 0], silent_days=1680,
                        never_read=7, down_days=2520)
    changed = _record(_cell(2.0, 1.5), load=[(6, 40), (13, 10), (27, 30)], rule7=[(6, 5), (7, 15), (14, 30)],
                      first_is_rule7=[0, 0, 60, 0])
    again = _record(_cell(), load=[(5, 10)], rule7=[(9, 2)])
    report_8d.write_tables(tmp_path, {"pins": {"head": "test"}, "results": [unchanged, changed, _record(_cell(1.5, 1.5))]}, {"results": [again]})
    lines = (tmp_path / "tables.md").read_text().splitlines()
    assert "| 0.3 | 0.0 | 30.0 | 4.0 | 1.0 | 20.0 | 7.0 | 30.0 |" in lines
    assert "| 2.0 | 1.5 | 0.0 | 40.0 | 50.0 | 80.0 | 5.0 | 20.0 | 50.0 | 75.0 |" in lines
    assert "| 2.0 | 30.0 | 4.0 | 20.0 |" in lines and "| 1.75 | 0.0 | 0.0 | 0.0 |" in lines
    low, high = run_a.wilson(2, 100)
    assert f"| 0.3 | 0.0 | 0.0 | 4.0 | 2.0 ({100 * low:.1f}-{100 * high:.1f}) |" in lines


def test_the_committed_ruling_c_table_is_what_item_8bs_file_gives(tmp_path):
    item8d.main(["--tiny", "--out", str(tmp_path), "ruling-c"])
    made = (tmp_path / "ruling_c_by_phase.md").read_text(encoding="utf-8")
    assert made == (item8d.OUT / "ruling_c_by_phase.md").read_text(encoding="utf-8")
    whole, continuous = made.split("## Scale: ")[1:]
    assert "| 5v5 | 0.05 | 0.49 | 1.01 | 1.86 | 2.95 |" in whole and "| 5v5 | 0.05 | 1.04 | 1.95 | 3.58 | 5.13 |" in continuous


def test_every_command_runs_on_a_tiny_grid_and_refuses_what_it_should(monkeypatch, tmp_path):
    monkeypatch.setattr(item8d, "pins", lambda: {"head": "test", "code": ["same"]})  # the real one runs this suite
    tiny = ["--tiny", "--out", str(tmp_path)]
    with pytest.raises(SystemExit, match="make it first"):
        item8d.main([*tiny, "confirm"])
    for command in (["benchmark"], ["explore"], ["report"], ["confirm"], ["report"]):
        item8d.main([*tiny, *command])
    doc, held = (json.loads((tmp_path / f"{name}.json").read_text()) for name in ("exploration", "holdout"))
    assert (doc["split"], doc["master_seed"], len(doc["results"])) == ("tiny-exploration", 2026122713, 4)
    assert (held["split"], len(held["results"]), held["results"][0]["cell"]["effect"]) == ("tiny-holdout", 1, 0.0)
    assert "again on fresh athletes" in (tmp_path / "tables.md").read_text()
    for command in ("explore", "confirm"):
        with pytest.raises(SystemExit, match="made once"):
            item8d.main([*tiny, command])
    for change, message in (({"master_seed": 1}, "master_seed"), ({"pins": {"head": "abc", "code": ["other"]}}, "of abc")):
        (tmp_path / "exploration.json").write_text(json.dumps({**doc, **change}))
        with pytest.raises(SystemExit, match=message):
            item8d.main([*tiny, "confirm"])


def test_a_trial_never_writes_among_the_real_results(tmp_path):
    for argv in (["--tiny", "explore"], ["--out", str(tmp_path), "explore"], ["--tiny", "--out", str(item8d.SIM), "explore"]):
        with pytest.raises(SystemExit, match="--tiny"):
            item8d.main(argv)


def test_the_pins_need_committed_files_and_hash_the_code(monkeypatch):
    asked = []
    monkeypatch.setattr(item8d.item8c, "require_committed", asked.append)
    monkeypatch.setattr(item8d.item8a, "pins", lambda: {"head": "h"})
    monkeypatch.setattr(item8d.item8a, "_git", lambda *args: args[-1])
    pinned = item8d.pins()
    assert pinned["head"] == "h" and pinned["code"] == ["HEAD:research/sim/ppbf_sim", *(f"HEAD:{p}" for p in asked)]
    assert [p.split("/")[-1] for p in asked] == ["item8a.py", "item8c.py", "item8d.py", "PREREGISTRATION.md"]
