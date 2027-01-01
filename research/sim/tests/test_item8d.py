"""Item 8d: the made-up load series, the Rule 6 and 7 scorer, the tables and the command line, on tiny grids."""

import itertools
import json
import math
import random
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import item8d  # noqa: E402
from ppbf_sim import day_series, progression_rules, report_8d, run_a, run_d, synth  # noqa: E402


def _sessions(seed=1, days=70, cv=0.3, missing=0.0, jump=1.0, change_day=35, sessions=3):
    return run_d.train(random.Random(seed), days, sessions, cv, missing, jump, change_day)


@pytest.mark.parametrize("sessions, weekdays", [(3, [0, 2, 4]), (4, [0, 2, 4, 5])])
def test_every_seven_days_hold_the_asked_sessions(sessions, weekdays):
    dates = [r["date"] for r in _sessions(sessions=sessions)]
    assert dates == [day_series.day_name(d) for d in range(70) if d % 7 in weekdays]
    for first in range(64):
        assert sum(1 for d in range(first, first + 7) if day_series.day_name(d) in dates) == sessions


def drawn_factor(rng, cv):
    sigma = math.log(1 + cv * cv) ** 0.5
    return math.exp(sigma * synth.normal(rng) - sigma * sigma / 2)


def test_a_week_shares_one_factor_with_the_asked_spread():
    minutes = [r["minutes"] for r in _sessions(days=7 * 20000, cv=0.5)]
    weeks = [minutes[i:i + 3] for i in range(0, len(minutes), 3)]
    assert all(len(set(week)) == 1 for week in weeks)
    values = [week[0] for week in weeks]
    mean = sum(values) / len(values)
    cv = (sum((v - mean) ** 2 for v in values) / len(values)) ** 0.5 / mean
    assert abs(mean - 30) < 0.5 and abs(cv - 0.5) < 0.012
    exact = [30 * drawn_factor(random.Random(seed), 0.3) for seed in range(8)]
    assert [_sessions(seed, days=7)[0]["minutes"] for seed in range(8)] == [round(x) for x in exact]
    assert any(x % 1 > 0.5 for x in exact)  # rounded, not cut
    assert min(r["minutes"] for r in _sessions(days=7000, jump=0.001, change_day=0)) == 1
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
    four = [{**r, "rpe": None} if r["date"] in (day_series.day_name(9), day_series.day_name(16)) else r
            for r in _sessions(cv=0.0, sessions=4)]
    today_unrated = [{**r, "rpe": None} if r["date"] == day_series.day_name(39) else r for r in steady]
    assert run_d.read_day(_checks(3), today_unrated, 39) == (None, False, None)  # silent from today, not from tomorrow
    first_unrated = [{**r, "rpe": None} if r["date"] == day_series.day_name(2) else r for r in steady]
    assert run_d.read_day(_checks(3), first_unrated, 36)[0] is None  # and still silent on the last day it counts
    assert run_d.read_day(_checks(3), four, 41) == (4 / 3.5, True, None)  # 3 of 4 is, and the ratio reads high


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
    assert tally["first_load_0"] == [2, 0, 0, 0, 0, 0] and tally["first_is7_0"] == [0] * 6
    assert tally["first_is7_2"] == [0, 0, 1, 0, 0, 0] and tally["first_is7_3"] == [0, 0, 1, 1, 0, 0]
    assert tally["rule6"] == [2, 1, 1, 0] and tally["turned"] == [2, 1, 1, 0]
    after = run_d.new_tally(3)
    run_d.add_athlete(after, [seven, six, quiet])
    assert after["rule6"][2] == 1 and after["turned"][2] == 0  # Rule 6 came after Rule 7


def test_the_scorer_stops_when_it_differs_from_the_twin():
    for day in ((2.0, True, "load_jumped"), (2.0, False, None), (1.9, False, "load_jumped"),
                (2.0, False, "other_rule"), (2.0, False, "load_up_wellness_down")):
        with pytest.raises(AssertionError):
            run_d.add_athlete(run_d.new_tally(1), [day])


def test_a_change_starts_on_the_first_watched_day(monkeypatch):
    asked, days = [], []
    checks, trained, read = day_series.check_ins, run_d.train, run_d.read_day
    monkeypatch.setattr(day_series, "check_ins", lambda *a: asked.append(a[1:]) or checks(*a))
    monkeypatch.setattr(run_d, "train", lambda *a: asked.append(a[1:]) or trained(*a))
    monkeypatch.setattr(run_d, "read_day", lambda c, t, day: days.append(day) or read(c, t, day))
    base = {"sessions": 4, "load_cv": 0.3, "missing": 0.1, "phi": 0.6}
    run_d.run_chunk(("rule7", {**base, "jump": 1.0, "worse": 0.0, "effect": 0.0}, 1, "test", 0, 1))
    run_d.run_chunk(("rule7", {**base, "jump": 2.5, "worse": 1.5, "effect": 1.0}, 1, "test", 0, 1))
    assert asked == [(119, 3, 0.6, 1.0, {"energy": 0.0, "soreness": 0.0}, 35), (119, 4, 0.3, 0.1, 1.0, 35),
                     (63, 3, 0.6, 1.0, {"energy": 1.5, "soreness": 1.5}, 35), (63, 4, 0.3, 0.1, 2.5, 35)]
    assert days == [*range(35, 119), *range(35, 63)]


def test_results_do_not_depend_on_order_or_processes_and_chunks_differ():
    tasks = run_a.build_tasks("rule7", run_d.cells(run_d.TINY_GRID), 1, "test", 20, 20, 10)
    one = run_d.run_tasks(tasks, 1)
    assert one == run_d.run_tasks(list(reversed(tasks)), 1) == run_d.run_tasks(tasks, 2)
    assert [r["tally"]["athletes"] for r in one] == [20] * 4
    assert run_d.run_chunk(tasks[0])[2] != run_d.run_chunk(tasks[1])[2]


def test_the_full_run_is_the_pre_registered_one():
    assert run_d.GRID == {"sessions": [3, 4], "load_cvs": [0.15, 0.3, 0.5], "missing": [0.0, 0.1, 0.25], "phis": [0.0, 0.3, 0.6],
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
                assert sorted(sizes.values()) == [2000] * 594 + [10000] * 54
            seeds[tiny, split] = {synth.derive_seed(s, name, run_a.cell_key(k, c), n) for k, c, s, name, n, _ in tasks}
    assert len(set.union(*seeds.values())) == sum(map(len, seeds.values()))  # no athlete is drawn twice


def _cell(jump=1.0, worse=0.0, phi=0.0, missing=0.0, sessions=3, cv=0.3):
    return {"sessions": sessions, "load_cv": cv, "missing": missing, "phi": phi, "jump": jump, "worse": worse,
            "effect": float(jump != 1 or worse != 0)}


def _record(cell, load=(), rule7=(), is7=(), k=2, **counts):
    watched = 28 if cell["effect"] else 84
    tally = {**run_d.new_tally(watched), "athletes": 100, "days": 100 * watched, **counts}
    for what, firsts in (("load", load), ("rule7", rule7), ("is7", is7)):
        for day, count in firsts:
            tally[f"first_{what}_{k}"][day] = count
    return {"cell": cell, "tally": tally}


def test_the_hold_out_takes_the_five_worst_unchanged_cells():
    records = [_record(_cell(phi=n / 10), rule7=[(80, count)]) for n, count in enumerate((5, 9, 9, 1, 7, 6, 8))]
    records.append(_record(_cell(jump=2.0), rule7=[(3, 99)]))
    assert [c["phi"] for c in report_8d.worst_unchanged(records)] == [0.1, 0.2, 0.6, 0.4, 0.5]


def _made_up():
    """Every cell of a small grid, each factor adding its own amount, so a wrong group or column shows."""
    records = []
    for sessions, missing, cv, phi, (jump, worse) in itertools.product(
            (3, 4), (0.0, 0.1), (0.3, 0.5), (0.0, 0.6), ((1.0, 0.0), (1.0, 1.5), (1.5, 0.0), (1.5, 1.5), (2.0, 0.0), (2.0, 1.5))):
        n = 10 + (sessions == 4) + 2 * (missing > 0) + 4 * (cv > 0.3) + 8 * (phi > 0) + 16 * (worse > 0) + int(8 * (jump - 1))
        r = _record(_cell(jump, worse, phi, missing, sessions, cv), load=[(6, n), (13, 2), (27, 4)],
                    rule7=[(6, n - 5), (7, 1), (14, 2)], is7=[(6, 5), (27, 1)], load_days=[0, 0, 42 * n, 0],
                    rule7_days=[0, 0, 84 * n, 0], rule6=[0, 0, n + 1, 0],
                    down_days=84 * (n + 2), silent_days=84 * (n + 3), never_read=n + 4, turned=[0, 0, 3, 0])
        if not r["cell"]["effect"]:
            r["tally"]["first_load_2"][80], r["tally"]["first_is7_2"][80] = 6, 3
        records.append(r)
    return records


def test_the_tables_put_each_number_under_its_own_heading(tmp_path):
    records = _made_up()
    report_8d.write_tables(tmp_path, {"pins": {"head": "test"}, "results": records},
                           {"results": [_record(_cell(phi=0.6), load=[(5, 10)], rule7=[(9, 2)])]})
    text = (tmp_path / "tables.md").read_text()
    low, high = run_a.wilson(2, 100)
    # Unchanged, 3 sessions, none missing, CV 0.3: n is 10 and 18 over phi, so 14 on average.
    assert """
| sessions a week | ratings missing | load spread (CV) | any load prompt | Rule 6 | Rule 7 | days with Rule 7 | days wellness is down | days the load reader is silent | never read | load prompt, of the days read | Rule 6 first, then Rule 7 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 3 | 0.0 | 0.3 | 26.0 | 15.0 | 12.0 | 14.0 | 16.0 | 17.0 | 18.0 | 8.4 (13944) | 17.6 (34) |
| 3 | 0.0 | 0.5 | 30.0 | 19.0 | 16.0 | 18.0 | 20.0 | 21.0 | 22.0 | 11.4 (13272) | 14.3 (42) |
| 3 | 10.0 | 0.3 | 28.0 | 17.0 | 14.0 | 16.0 | 18.0 | 19.0 | 20.0 | 9.9 (13608) | 15.8 (38) |
| 3 | 10.0 | 0.5 | 32.0 | 21.0 | 18.0 | 20.0 | 22.0 | 23.0 | 24.0 | 13.0 (12936) | 13.0 (46) |
| 4 | 0.0 | 0.3 | 27.0 | 16.0 | 13.0 | 15.0 | 17.0 | 18.0 | 19.0 | 9.1 (13776) | 16.7 (36) |
""" in text
    assert """
| phi | any load prompt | Rule 7 |
|---|---|---|
| 0.0 | 24.5 | 10.5 |
| 0.6 | 32.5 | 18.5 |
""" in text
    # From the change: n is 16, 32, 24 and 40 on average over CV and phi, at 3 sessions with none missing.
    assert """
| sessions a week | ratings missing | load x | wellness worse by | load prompt in 7 days | in 14 | in 28 | Rule 7 in 7 days | in 14 | in 28 | first is Rule 7 |
|---|---|---|---|---|---|---|---|---|---|---|
| 3 | 0.0 | 1.0 | 0.0 | 16.0 | 18.0 | 22.0 | 11.0 | 12.0 | 14.0 | 27.3 (88) |
| 3 | 0.0 | 1.0 | 1.5 | 32.0 | 34.0 | 38.0 | 27.0 | 28.0 | 30.0 | 15.8 (152) |
| 3 | 0.0 | 1.5 | 0.0 | 20.0 | 22.0 | 26.0 | 15.0 | 16.0 | 18.0 | 23.1 (104) |
| 3 | 0.0 | 1.5 | 1.5 | 36.0 | 38.0 | 42.0 | 31.0 | 32.0 | 34.0 | 14.3 (168) |
| 3 | 0.0 | 2.0 | 0.0 | 24.0 | 26.0 | 30.0 | 19.0 | 20.0 | 22.0 | 20.0 (120) |
| 3 | 0.0 | 2.0 | 1.5 | 40.0 | 42.0 | 46.0 | 35.0 | 36.0 | 38.0 | 13.0 (184) |
| 3 | 10.0 | 1.0 | 0.0 | 18.0 | 20.0 | 24.0 | 13.0 | 14.0 | 16.0 | 25.0 (96) |
""" in text
    assert """
| ratio | unchanged: any load prompt, 12 weeks | unchanged: Rule 7, 12 weeks | unchanged: Rule 7 in 14 days | load 2x or more and wellness worse: Rule 7 in 14 days |
|---|---|---|---|---|
| 1.5 | 0.0 | 0.0 | 0.0 | 0.0 |
| 1.75 | 0.0 | 0.0 | 0.0 | 0.0 |
| 2.0 | 28.5 | 14.5 | 12.5 | 36.5 |
""" in text
    assert f"""
| sessions a week | ratings missing | load spread (CV) | phi | Rule 7 in 12 weeks, exploration | hold-out (95%) |
|---|---|---|---|---|---|
| 3 | 0.0 | 0.3 | 0.6 | 16.0 | 2.0 ({100 * low:.1f}-{100 * high:.1f}) |
""" in text
    assert report_8d.pooled(records, lambda t: 0, lambda t: 0) == "- (0)"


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
    (tmp_path / "tables.md").unlink()
    for change, message in (({"master_seed": 1}, "master_seed"), ({"pins": {"head": "abc", "code": ["other"]}}, "of abc")):
        (tmp_path / "exploration.json").write_text(json.dumps({**doc, **change}))
        for command in ("confirm", "report"):
            with pytest.raises(SystemExit, match=message):
                item8d.main([*tiny, command])
    (tmp_path / "holdout.json").unlink()
    with pytest.raises(SystemExit, match="of abc"):  # without a hold-out file too
        item8d.main([*tiny, "report"])
    assert not (tmp_path / "tables.md").exists()
    for rows in (doc["results"][1:], doc["results"] + doc["results"][-1:],
                 [{**r, "tally": {**r["tally"], "watched": 84, "days": 84 * r["tally"]["athletes"]}} for r in doc["results"]], [{**r, "tally": {**r["tally"], "athletes": 40}} for r in doc["results"]]):
        (tmp_path / "exploration.json").write_text(json.dumps({**doc, "results": rows}))
        for command in ("confirm", "report"):
            with pytest.raises(SystemExit, match="does not hold the pre-registered cells"):
                item8d.main([*tiny, command])
    (tmp_path / "exploration.json").write_text(json.dumps(doc))
    changed = [r for r in doc["results"] if r["cell"]["effect"]][:1]
    for change, message in (({"results": changed}, "does not hold the pre-registered cells"), ({"ratios": [2.0]}, "ratios differ"),
                            ({"pins": {"head": "abc", "code": ["other"]}}, "not that of the earlier step")):
        (tmp_path / "holdout.json").write_text(json.dumps({**held, **change}))
        with pytest.raises(SystemExit, match=message):
            item8d.main([*tiny, "report"])


def _tally(watched: int, *athletes) -> dict:
    """What ``add_athlete`` writes. An athlete is {day: (load ratio or None, wellness down)}; other days are read and quiet."""
    tally = run_d.new_tally(watched)
    for named in athletes:
        days = [named.get(d, (1.0, False)) for d in range(watched)]
        run_d.add_athlete(tally, [(r, down, None if r is None or r < 2 else "load_up_wellness_down" if down else "load_jumped")
                                  for r, down in days])
    return tally


FOUR = range(4)
SEVEN, SIX, NEVER = {5: (3.0, True)}, {5: (3.0, False)}, {d: (None, False) for d in range(84)}
MIXED = _tally(84, SEVEN, SIX, {5: (3.0, False), 20: (3.0, True)}, NEVER, {})


def _first(what, *moves):
    """The same change at every ratio: (day, how many more athletes had their first one then)."""
    return [(f"first_{what}_{k}", [d], n) for k in FOUR for d, n in moves]


# Each case: a tally a run writes, and (field, places, what is added); no places for a field that is one number.
IMPOSSIBLE = {
    "half a silent day": (MIXED, ("silent_days", None, 0.5)),
    "a whole number written as a fraction": (MIXED, ("load_days", FOUR, 0.0)),
    "less than none": (MIXED, ("never_read", None, -2)),
    "never read, but not silent on every day": (MIXED, ("silent_days", None, -1)),
    "more silent days than days": (_tally(84, NEVER), ("silent_days", None, 1)),
    "more days down than days": (_tally(84, {}), ("down_days", None, 85)),
    "a prompt for an athlete never read": (
        _tally(84, NEVER, {5: (3.0, True), 6: (3.0, True)}), *_first("load", (5, 1)), ("rule6", FOUR, 1), ("rule7_days", FOUR, -1)),
    "fewer days with a prompt than athletes": (_tally(84, SIX, SIX), ("load_days", FOUR, -1)),
    "a prompt on a silent day": (_tally(84, {**NEVER, 0: (3.0, False), 1: (3.0, False)}), ("load_days", FOUR, 1)),
    "more prompts than days since the first": (_tally(84, {80: (3.0, False)}), ("load_days", FOUR, 4)),
    "fewer days of Rule 7 than athletes": (
        _tally(84, *[{5: (3.0, True), 6: (3.0, False)}] * 2), ("rule7_days", FOUR, -1)),
    "Rule 7 on more days than wellness was down": (_tally(84, SEVEN, {}), ("down_days", None, -1)),
    "more Rule 7 than days since the first": (
        _tally(84, {0: (3.0, False), **{d: (3.0, False) for d in range(1, 9)}, 83: (3.0, True), 1: (1.0, True), 2: (1.0, True)}),
        ("rule7_days", FOUR, 1)),
    "prompts and days down that need more days than there are": (
        _tally(14, {d: (3.0, d > 0) for d in range(14)}), ("rule7_days", FOUR, -1)),
    "the first Rule 7 before the first prompt": (
        _tally(84, {5: (3.0, False), 20: (3.0, True)}), *_first("rule7", (20, -1), (4, 1))),
    "Rule 7 was the first prompt on a day without a first prompt": (
        _tally(84, SEVEN, {0: (3.0, False), 7: (3.0, True)}), *_first("is7", (5, -1), (7, 1))),
    "Rule 7 was the first prompt on a day without a first Rule 7": (
        _tally(84, SEVEN, {0: (3.0, False)}, {6: (3.0, False)}), *_first("is7", (5, -1), (6, 1))),
    "turned is not the difference": (MIXED, ("turned", FOUR, 1)),
    "fewer saw Rule 6 than began with it": (MIXED, ("rule6", FOUR, -1)),
    "more saw Rule 6 than had a prompt": (_tally(84, {d: (3.0, False) for d in range(9)}), ("rule6", FOUR, 1)),
    "Rule 6 without a day of its own": (_tally(84, SEVEN), ("rule6", FOUR, 1)),
    "a higher ratio is reached sooner": (
        _tally(84, SIX), ("first_load_3", [5], -1), ("first_load_3", [4], 1)),
    "a higher ratio reaches Rule 7 sooner": (
        _tally(84, {5: (3.0, False), 20: (3.0, True)}), ("first_rule7_3", [20], -1), ("first_rule7_3", [19], 1)),
    "a higher ratio on more days": (_tally(84, SIX), ("load_days", [3], 1)),
    "a higher ratio has more Rule 7 days": (
        _tally(84, {5: (3.0, True), 6: (3.0, False), 7: (3.0, False), 8: (1.0, True)}), ("rule7_days", [3], 1)),
    "a higher ratio shows more athletes Rule 6": (
        _tally(84, {5: (3.0, True), 6: (3.0, True), 7: (3.0, False), 8: (3.0, False)}, {5: (3.0, True), 6: (3.0, True)}),
        ("rule6", [3], 1)),
    "a first Rule 7 with the first prompt, but not counted as it": (
        _tally(84, {5: (3.0, True), 6: (3.0, False)}), *_first("is7", (5, -1)), ("turned", FOUR, 1)),
    "never read, but not counted as such": (_tally(84, NEVER, {}), ("silent_days", None, 84)),
    "Rule 6 on more days than its athletes have": (
        _tally(14, {d: (3.0, False) for d in range(14)}, {0: (3.0, True), 1: (3.0, False)}), ("rule6", FOUR, -1)),
    "a lower ratio is reached sooner on no day more": (_tally(84, SIX), ("first_load_0", [5], -1), ("first_load_0", [4], 1)),
    "a lower ratio reaches Rule 7 sooner on no day more": (
        _tally(84, {5: (3.0, False), 20: (3.0, True)}), ("first_rule7_0", [20], -1), ("first_rule7_0", [19], 1)),
    "a lower ratio finds one more on no day more": (
        _tally(84, {d: (3.0, False) for d in range(5, 9)}, {30: (1.6, False)}), ("load_days", [0], -1)),
}


@pytest.mark.parametrize("case", IMPOSSIBLE)
def test_a_tally_no_run_can_write_is_refused(case):
    good, *changes = IMPOSSIBLE[case]
    assert report_8d.adds_up(good)
    bad = json.loads(json.dumps(good))
    for field, where, more in changes:
        if where is None:
            bad[field] += more
        for at in where or ():
            bad[field][at] += more
    assert not report_8d.adds_up(bad)


def test_a_count_must_be_a_whole_number_and_have_its_field():
    for change in ({"athletes": 5.0}, {"other": 1}, {"turned": MIXED["turned"][:3]},
                   {"first_load_1": MIXED["first_load_1"][:-1]}):
        assert not report_8d.adds_up({**MIXED, **change})
    quiet = _tally(84, {})
    assert report_8d.adds_up(quiet) and not report_8d.adds_up({**quiet, "turned": [False] * 4})
    assert not report_8d.adds_up({key: value for key, value in MIXED.items() if key != "turned"})


def test_every_count_a_run_writes_is_accepted():
    for n, cell in enumerate(run_d.cells()[::7]):
        assert report_8d.adds_up(run_d.run_chunk(("rule7", cell, 1, "test", 0, 1 + n % 3))[2]), cell


def test_confirm_and_report_refuse_counts_that_do_not_add_up(monkeypatch, tmp_path):
    monkeypatch.setattr(item8d, "pins", lambda: {"head": "test", "code": ["same"]})
    tiny = ["--tiny", "--out", str(tmp_path)]
    item8d.main([*tiny, "explore"])
    doc = json.loads((tmp_path / "exploration.json").read_text())
    doc["results"][0]["tally"]["down_days"] = -1
    (tmp_path / "exploration.json").write_text(json.dumps(doc))
    for command in ("confirm", "report"):
        with pytest.raises(SystemExit, match="do not add up"):
            item8d.main([*tiny, command])


def test_a_run_and_a_benchmark_pin_the_code_and_use_the_processes_asked_for(monkeypatch, tmp_path):
    asked = []
    monkeypatch.setattr(item8d, "pins", lambda: asked.append("pins") or {"head": "pinned", "code": []})
    monkeypatch.setattr(run_d, "run_tasks", lambda tasks, processes: asked.append(processes) or [])
    monkeypatch.setattr(run_d, "benchmark", lambda *args: asked.append(args) or [])
    for command in (["explore", "--processes", "3"], ["benchmark", "--processes", "1,6"]):
        item8d.main(["--tiny", "--out", str(tmp_path), *command])
    assert asked == ["pins", 3, "pins", ([1, 6], 2, 2026122710, 10000, 2000)]
    for name in ("exploration", "benchmark"):
        assert json.loads((tmp_path / f"{name}.json").read_text())["pins"]["head"] == "pinned"


def test_the_benchmark_weighs_unchanged_and_changed_cells_as_the_full_grid_does(monkeypatch):
    clock, ran = [0.0], []

    def fake(tasks, processes):
        ran.append(tasks[0][1])
        clock[0] += 60.0 if tasks[0][1]["effect"] else 1.0
    monkeypatch.setattr(run_d, "run_tasks", fake)
    monkeypatch.setattr(run_d.time, "perf_counter", lambda: clock[0])
    rows = run_d.benchmark([2], 5, 1, 1000, 100)
    # An unchanged athlete takes 1/10 s and a changed one 6 s: 54 cells of 1000 and 594 of 100.
    assert rows == [{"processes": 2, "projected_minutes": round((54 * 1000 * 0.1 + 594 * 100 * 6) / 60, 1)}]
    assert len(ran) == 12


def test_a_full_confirm_needs_the_committed_exploration(monkeypatch, tmp_path):
    def refuse(path):
        raise SystemExit(f"asked for {path}")
    monkeypatch.setattr(item8d, "OUT", tmp_path)
    monkeypatch.setattr(item8d.item8c, "require_committed", refuse)
    with pytest.raises(SystemExit, match="asked for research/sim/results/item8d/exploration.json"):
        item8d.main(["confirm"])
    assert not list(tmp_path.iterdir())


def test_a_trial_never_writes_among_the_real_results(tmp_path):
    for argv in (["--tiny", "explore"], ["--out", str(tmp_path), "explore"], ["--tiny", "--out", str(item8d.SIM), "explore"]):
        with pytest.raises(SystemExit, match="--tiny"):
            item8d.main(argv)


@pytest.mark.parametrize("module", [item8d, item8d.item8c])
@pytest.mark.parametrize("argv", [["explore", "--processes", "0"], ["confirm", "--processes", "-1"], ["benchmark", "--processes", "1,0"]])
def test_a_process_count_below_one_is_refused(module, argv, tmp_path, capsys):
    with pytest.raises(SystemExit):
        module.main(["--tiny", "--out", str(tmp_path), *argv])
    assert "at least 1 process is needed" in capsys.readouterr().err


def test_the_pins_need_committed_files_and_hash_the_code(monkeypatch):
    asked = []
    monkeypatch.setattr(item8d.item8c, "require_committed", asked.append)
    monkeypatch.setattr(item8d.item8a, "pins", lambda: {"head": "h"})
    monkeypatch.setattr(item8d.item8a, "_git", lambda *args: args[-1])
    pinned = item8d.pins()
    assert pinned["head"] == "h" and pinned["code"] == ["HEAD:research/sim/ppbf_sim", *(f"HEAD:{p}" for p in asked)]
    assert [p.split("/")[-1] for p in asked] == ["item8a.py", "item8c.py", "item8d.py", "PREREGISTRATION.md"]
