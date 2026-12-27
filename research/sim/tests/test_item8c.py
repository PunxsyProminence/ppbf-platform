"""Item 8c: random check-in days, the variant scorer, the selection rule and the command line, on tiny grids."""

import hashlib
import json
import random
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import item8c  # noqa: E402
from ppbf_sim import day_series, report_8c, run_a, run_c, synth, wellness_trend  # noqa: E402

TODAY = run_c.VARIANTS.index(run_c.TODAY)


def _row(energy=(3.0, 3.0), soreness=(3.0, 3.0), counts=(3, 12)):
    row = {"athlete_id": "FAKE"}
    for item, (recent, prior) in (("energy", energy), ("soreness", soreness)):
        row.update({f"{item}_recent_avg": recent, f"{item}_prior_avg": prior,
                    f"{item}_recent_count": counts[0], f"{item}_prior_count": counts[1]})
    return row


def test_check_ins_come_at_the_asked_rate_with_whole_answers():
    record = day_series.check_ins(random.Random(1), 20000, 3, 0.3, 1.0)
    assert abs(len(record) / 20000 - 3 / 7) < 0.015
    days = [r["date"] for r in record]
    assert days == sorted(set(days))
    assert {r["energy"] for r in record} == {r["soreness"] for r in record} == {1, 2, 3, 4, 5}


def test_the_two_items_are_independent_and_spread_as_asked():
    def spread(points, item="energy"):
        values = [r[item] for r in day_series.check_ins(random.Random(4), 40000, 7, 0.0, points)]
        mean = sum(values) / len(values)
        return mean, sum((v - mean) ** 2 for v in values) / len(values), values
    (e_mean, e_var, energy), (s_mean, s_var, soreness) = spread(0.7), spread(0.7, "soreness")
    assert abs(e_mean - 3) < 0.03 and abs(s_mean - 3) < 0.03  # centred on 3
    # Whole answers of a 0.7 SD normal: its variance plus a twelfth, less a little for the ends at 1 and 5.
    assert abs(e_var - 0.57) < 0.03 and abs(s_var - 0.57) < 0.03 and spread(1.3)[1] > 1.3
    both = sum((a - e_mean) * (b - s_mean) for a, b in zip(energy, soreness)) / len(energy)
    assert abs(both) < 0.02


def test_phi_is_the_correlation_at_the_8a_reading_gap():
    values = [r["energy"] for r in day_series.check_ins(random.Random(2), 60000, 7, 0.6, 1.0)]
    mean = sum(values) / len(values)

    def corr(lag):
        pairs = list(zip(values, values[lag:]))
        return sum((a - mean) * (b - mean) for a, b in pairs) / len(pairs)
    # The phi at 7/3 days is between the correlations at 2 and 3 days (rounding to whole answers lowers both a little).
    assert corr(3) / corr(0) < 0.6 < corr(2) / corr(0) + 0.03
    assert day_series.READING_GAP_DAYS == 7 / 3


def test_a_change_moves_each_item_its_own_bad_way_from_its_day_only():
    make = lambda change: day_series.check_ins(random.Random(3), 400, 7, 0.0, 0.7, change, 200)  # noqa: E731
    plain, worse = make(None), make({"energy": 1.0})
    assert plain[:200] == worse[:200] and [r["soreness"] for r in plain] == [r["soreness"] for r in worse]
    assert all(b["energy"] == max(1, a["energy"] - 1) or a["energy"] == 5 for a, b in zip(plain[200:], worse[200:]))
    assert day_series.answer("energy", 1.0) == 2 and day_series.answer("soreness", 1.0) == 4


def test_the_scorer_reads_direction_minimum_and_item_set():
    day = dict(zip(run_c.SETTINGS, run_c.read_row(_row(energy=(2.0, 3.25), soreness=(3.5, 3.0)))))
    assert day[("either", 2)] == day[("energy", 3)] == 1.25 and day[("soreness", 2)] == 0.5
    assert day[("either", 4)] is None  # three recent check-ins
    few_before = dict(zip(run_c.SETTINGS, run_c.read_row(_row(energy=(2.0, 3.0), counts=(5, 2)))))
    assert few_before[("either", 2)] == 1.0 and few_before[("either", 3)] is None  # the older side counts too
    gone = dict(zip(run_c.SETTINGS, run_c.read_row({**_row(), "energy_recent_avg": None, "energy_recent_count": 0})))
    assert gone[("energy", 2)] is None and gone[("either", 2)] == 0.0


def test_a_day_is_read_through_the_apps_own_windows():
    def record(*days):
        return [{"athlete_id": day_series.ATHLETE, "date": day_series.day_name(d), "energy": e, "soreness": 3} for d, e in days]
    # Day 40 reads days 34-40 against days 6-33: the 5s on days 5 and 41 are outside both windows.
    seen = record((5, 5), (6, 4), (33, 4), (34, 2), (40, 3), (41, 5))
    day = dict(zip(run_c.SETTINGS, run_c.read_day(seen, 40)))
    assert day[("energy", 2)] == 1.5 and day[("soreness", 2)] == 0.0 and day[("either", 3)] is None
    assert run_c.read_day(seen, 80) == run_c.read_day([], 40) == [None] * 9


def test_the_cut_keeps_the_apps_tolerance():
    assert run_c.flagged(13 / 3 - 10 / 3, 1.0) and not run_c.flagged(0.99, 1.0) and not run_c.flagged(None, 0.75)


def test_the_scorer_stops_when_it_differs_from_the_twin(monkeypatch):
    monkeypatch.setattr(wellness_trend, "read_wellness_declines", lambda rows: [])
    with pytest.raises(AssertionError):
        run_c.read_row(_row(energy=(2.0, 3.0)))


def test_tally_counts_first_flag_days_and_unread_days():
    tally = run_c.new_tally(84)
    quiet, high, unread = [0.0] * 9, [1.0] * 9, [None] * 9
    run_c.add_athlete(tally, [quiet] * 7 + [high] + [unread] * 6 + [high] + [quiet] * 69)
    assert (tally["soon"][TODAY], tally["late"][TODAY], tally["ever"][TODAY], tally["flag_days"][TODAY]) == (0, 1, 1, 2)
    assert tally["ever"][TODAY + 1] == 0 and tally["ever"][TODAY - 1] == 1  # 1.25 and 0.75 points
    assert tally["unread_days"] == [6] * 9 and tally["days"] == 84
    edge = run_c.new_tally(84)
    run_c.add_athlete(edge, [quiet] * 14 + [high] + [quiet] * 69)
    assert (edge["late"][TODAY], edge["ever"][TODAY]) == (0, 1)  # day 15 is not within 14


def test_tally_counts_where_a_variant_and_todays_rule_differ():
    tally = run_c.new_tally(14)
    for points in (0.8, 1.0, None):  # 0.75 alone; 0.75 and today's; nobody
        run_c.add_athlete(tally, [[points] * 9] * 14)
    assert tally["late"][:3] == [2, 1, 0]
    assert tally["late_gained"][:3] == [1, 0, 0] and tally["late_lost"][:3] == [0, 0, 1]


def _tasks():
    return run_a.build_tasks("wellness", run_c.cells(run_c.TINY_GRID), 1, "test", 30, 30, 10)


def test_results_do_not_depend_on_order_or_processes():
    one = run_c.run_tasks(_tasks(), 1)
    assert one == run_c.run_tasks(list(reversed(_tasks())), 1) == run_c.run_tasks(_tasks(), 2)
    assert sorted(r["tally"]["athletes"] for r in one) == [30, 30]
    changed, unchanged = (next(r["tally"] for r in one if bool(r["cell"]["effect"]) == e) for e in (True, False))
    assert changed["watched"] == 14 and unchanged["watched"] == 84
    assert changed["late"][TODAY] > unchanged["late"][TODAY]


def test_every_chunk_draws_its_own_athletes():
    cell = run_c.null_cells(run_c.TINY_GRID)[0]
    one, two = (run_c.run_chunk(("wellness", cell, 1, "test", chunk, 40))[2] for chunk in (0, 1))
    assert one != two


def test_a_change_starts_on_the_first_watched_day(monkeypatch):
    asked = []
    real = day_series.check_ins
    monkeypatch.setattr(day_series, "check_ins", lambda *args: asked.append(args[1:]) or real(*args))
    days = []
    read = run_c.read_day
    monkeypatch.setattr(run_c, "read_day", lambda record, today: days.append(today) or read(record, today))
    for cell in ({"effect": 0.0}, {"effect": 1.5, "changed": "energy"}, {"effect": 1.5, "changed": "both"}):
        run_c.run_chunk(("wellness", {"per_week": 3, "phi": 0.3, "spread": 1.0, **cell}, 1, "test", 0, 1))
    assert asked == [(119, 3, 0.3, 1.0, None, 35), (49, 3, 0.3, 1.0, {"energy": 1.5}, 35),
                     (49, 3, 0.3, 1.0, {"energy": 1.5, "soreness": 1.5}, 35)]
    assert days == [*range(35, 119), *range(35, 49), *range(35, 49)]


def test_the_full_run_is_the_pre_registered_one():
    assert run_c.GRID == {"per_week": [2, 3, 5], "phis": [0.0, 0.3, 0.6], "spreads": [0.7, 1.0, 1.3],
                          "changed": ["energy", "soreness", "both"], "effects": [0.5, 1.0, 1.5]}
    assert (run_c.CUTS, run_c.MINIMUMS, list(run_c.ITEM_SETS)) == (
        (0.75, 1.0, 1.25, 1.5, 2.0), (2, 3, 4), ["either", "energy", "soreness"])
    assert (len(run_c.null_cells()), len(run_c.cells()), len(run_c.VARIANTS)) == (27, 270, 45)
    assert run_c.TODAY == ("either", 2, 1.0) and item8c.CHUNK == 500
    assert item8c.SEEDS == {"benchmark": 2026122700, "exploration": 2026122701, "holdout": 2026122702}
    text = (item8c.OUT / "PREREGISTRATION.md").read_text(encoding="utf-8")
    assert "| `exploration` | 2026122701 |" in text and "| `holdout` | 2026122702 |" in text
    for split, seed in (("exploration", 2026122701), ("holdout", 2026122702)):
        tasks = item8c.build_tasks(split, False)
        assert {t[2:4] for t in tasks} == {(seed, split)} and {t[5] for t in tasks} == {500}
        athletes = {}
        for _, cell, _, _, _, reps in tasks:
            athletes[run_a.cell_key("wellness", cell)] = athletes.get(run_a.cell_key("wellness", cell), 0) + reps
        assert sorted(athletes.values()) == [2000] * 243 + [20000] * 27


def test_a_trial_never_draws_an_athlete_of_the_real_run():
    def seeds(tiny):
        return {synth.derive_seed(seed, split, run_a.cell_key(kind, cell), chunk) for which in ("exploration", "holdout")
                for kind, cell, seed, split, chunk, _ in item8c.build_tasks(which, tiny)}
    assert len(seeds(False)) == 2 * 2052 and len(seeds(True)) == 4 and not seeds(False) & seeds(True)


def _records(change=None):
    """Two unchanged cells and one changed cell where every variant scores like today's, then ``change``."""
    n = len(run_c.VARIANTS)
    out = []
    for phi, effect in ((0.0, 0.0), (0.6, 0.0), (0.0, 1.0)):
        tally = {**run_c.new_tally(84), "athletes": 100, "days": 8400}
        for field in ("soon", "late", "ever", "flag_days"):
            tally[field] = [50] * n
        cell = {"per_week": 3, "phi": phi, "spread": 1.0, "effect": effect}
        out.append({"cell": {**cell, "changed": "both"} if effect else cell, "tally": tally})
    for record, field, variant, value in change or []:
        out[record]["tally"][field][variant] = value
    return out


def test_a_variant_must_be_no_worse_in_every_cell_and_find_more():
    assert report_8c.select(_records())["result"] == "nothing proposed"  # equal is not better
    assert report_8c.select(_records([(2, "late", 7, 51)]))["pick"] == list(run_c.VARIANTS[7])
    assert report_8c.select(_records([(2, "late", 7, 90), (1, "ever", 7, 51), (0, "ever", 7, 0)]))["pick"] is None
    for field in ("late", "flag_days"):  # no more flags by chance, and no more flagged days, in any unchanged cell
        assert report_8c.select(_records([(2, "late", 7, 90), (1, field, 7, 51), (0, field, 7, 0)]))["pick"] is None
    both = report_8c.select(_records([(2, "late", 7, 60), (2, "late", 9, 70)]))
    assert both["pick"] == list(run_c.VARIANTS[9]) and len(both["beats_today"]) == 2
    # Tied on found: variant 9 has the lower worst false rate, 7 the lower mean.
    tied = _records([(2, "late", 7, 60), (2, "late", 9, 60), (0, "ever", 9, 40), (1, "ever", 9, 40), (0, "ever", 7, 0)])
    assert report_8c.select(tied)["pick"] == list(run_c.VARIANTS[9])  
    assert report_8c.select(_records([(2, "late", 7, 60)]))["note"] is None
    alone = run_c.VARIANTS.index(("energy", 2, 0.75))
    assert "which one is not determined" in report_8c.select(_records([(2, "late", alone, 60)]))["note"]


def test_cells_of_unequal_size_are_refused():
    records = _records()
    records[0]["tally"]["athletes"] = 99
    with pytest.raises(ValueError, match="same number of athletes"):
        report_8c.rates(records)


def test_the_hold_out_applies_the_same_rule_to_the_pick_only():
    pick = {"pick": list(run_c.VARIANTS[7]), "note": None}
    assert report_8c.confirm(pick, _records([(2, "late", 7, 51)]))["result"] == "CONFIRMED"
    assert report_8c.confirm(pick, _records([(2, "late", 9, 99)]))["result"] == "FAILED"


def test_the_tables_print_each_number_in_its_own_column(tmp_path):
    n, v = len(run_c.VARIANTS), run_c.VARIANTS.index(("either", 3, 1.25))
    records = []
    for phi, base in ((0.0, 10), (0.6, 30)):
        tally = run_c.new_tally(84)
        tally.update(athletes=100, days=8400, unread_days=[84 * k for k in range(9)])
        for field, count in (("ever", base), ("soon", 1), ("late", base // 5), ("flag_days", 84 * base // 2)):
            tally[field] = [count] * n
        tally["ever"][v] += 1
        tally["ever"][TODAY] += 2
        records.append({"cell": {"per_week": 3, "phi": phi, "spread": 1.0, "effect": 0.0}, "tally": tally})
    for which, effect, late in (("both", 0.5, 40), ("both", 1.5, 60), ("energy", 0.5, 50), ("energy", 1.5, 70)):
        tally = {**run_c.new_tally(14), "athletes": 100, "days": 1400, "soon": [late // 2] * n, "late": [late] * n,
                 "late_gained": [8] * n, "late_lost": [3] * n}
        records.append({"cell": {"per_week": 3, "phi": 0.0, "spread": 1.0, "changed": which, "effect": effect}, "tally": tally})
    report_8c.write_tables(tmp_path, {"pins": {"head": "test"}, "results": records})
    lines = (tmp_path / "tables.md").read_text().splitlines()
    low, high = run_a.wilson(31, 100)
    half = 1.96 * ((0.11 - 0.05 ** 2) / 100 / 4) ** 0.5
    assert (f"| either, 3+ check-ins, 1.25 points | 21.0 | 31.0 ({100 * low:.1f}-{100 * high:.1f}) | 10.0 | 27.5 | 55.0 | "
            f"{5 - 100 * half:.1f} to {5 + 100 * half:.1f} | 4.0 |") in lines
    assert "| variant | both 0.5 | both 1.5 | energy 0.5 | energy 1.5 |" in lines
    assert "| either, 3+ check-ins, 1.25 points | 40.0 | 60.0 | 50.0 | 70.0 |" in lines
    assert "| 3 | 0.6 | 1.0 | 30.0 | 32.0 | 30.0 | 30.0 | 30.0 |" in lines  # today's setting, by cell
    assert "| 3 | 0.0 | 1.0 | 10.0 | 12.0 | 10.0 | 10.0 | 10.0 |" in lines
    assert "| 3 | " + " | ".join(f"{k}.0" for k in range(9)) + " |" in lines  # unread days, by setting


def test_the_pins_need_committed_files_and_hash_the_code(monkeypatch):
    state = {"dirty": "", "listed": True}

    def git(command, *rest):
        if command == "ls-files":
            return rest[0] if state["listed"] else ""
        return state["dirty"] if command == "status" else "hash of " + rest[0]
    monkeypatch.setattr(item8c.item8a, "_git", git)
    monkeypatch.setattr(item8c.item8a, "pins", lambda: {"head": "h"})
    pinned = item8c.pins()
    assert pinned["head"] == "h" and [c.split("/")[-1] for c in pinned["code"]] == [
        "ppbf_sim", "item8a.py", "item8c.py", "PREREGISTRATION.md"]
    for bad in ({"dirty": " M x", "listed": True}, {"dirty": "", "listed": False}):
        state.update(bad)
        with pytest.raises(SystemExit, match="must be committed"):
            item8c.pins()


def test_every_command_runs_on_a_tiny_grid(monkeypatch, tmp_path):
    monkeypatch.setattr(item8c, "pins", lambda: {"head": "test", "code": ["same"]})  # the real one runs this suite
    tiny = ["--tiny", "--out", str(tmp_path)]
    for command in (["benchmark", "--processes", "1"], ["explore"], ["select"], ["report"]):
        item8c.main([*tiny, *command])
    assert json.loads((tmp_path / "benchmark.json").read_text())["results"][0]["projected_minutes"] > 0
    assert json.loads((tmp_path / "exploration.json").read_text())["split"] == "tiny-exploration"
    assert (tmp_path / "tables.md").read_text().count("(today)") == 2
    with pytest.raises(SystemExit, match="made once"):
        item8c.main([*tiny, "explore"])
    made_from = json.loads((tmp_path / "selection.json").read_text())["exploration_sha256"]
    assert made_from == hashlib.sha256((tmp_path / "exploration.json").read_bytes()).hexdigest()
    chosen = {"result": "proposed", "pick": list(run_c.VARIANTS[7]), "note": None, "code": ["same"], "head": "test",
              "exploration_sha256": made_from}
    (tmp_path / "selection.json").write_text(json.dumps({**chosen, "result": "nothing proposed"}))
    with pytest.raises(SystemExit, match="no hold-out"):
        item8c.main([*tiny, "confirm"])
    (tmp_path / "selection.json").write_text(json.dumps({**chosen, "code": ["other"]}))
    with pytest.raises(SystemExit, match="not that of the earlier step"):
        item8c.main([*tiny, "confirm"])
    (tmp_path / "selection.json").write_text(json.dumps(chosen))
    monkeypatch.setattr(report_8c, "select", lambda records: {"pick": list(run_c.VARIANTS[8])})
    with pytest.raises(SystemExit, match="not what the rule picks"):
        item8c.main([*tiny, "confirm"])
    assert not (tmp_path / "holdout.json").exists()
    monkeypatch.setattr(report_8c, "select", lambda records: chosen)
    item8c.main([*tiny, "confirm"])
    verdict = json.loads((tmp_path / "confirmation.json").read_text())
    assert verdict["result"] in ("CONFIRMED", "FAILED") and verdict["head"] == "test"
    with pytest.raises(SystemExit, match="used once"):
        item8c.main([*tiny, "confirm"])
    with pytest.raises(SystemExit, match="closed"):
        item8c.main([*tiny, "select"])
    # A confirm that stopped after its run finishes from the file, without a second run.
    (tmp_path / "confirmation.json").unlink()
    monkeypatch.setattr(run_c, "run_tasks", None)
    held = (tmp_path / "holdout.json").read_text()
    for change, message in (({"master_seed": 1}, "master_seed"), ({"pins": {"head": "abc", "code": ["other"]}}, "of abc")):
        (tmp_path / "holdout.json").write_text(json.dumps({**json.loads(held), **change}))
        with pytest.raises(SystemExit, match=message):
            item8c.main([*tiny, "confirm"])
    (tmp_path / "holdout.json").write_text(held)
    item8c.main([*tiny, "confirm"])
    assert json.loads((tmp_path / "confirmation.json").read_text()) == verdict


def test_select_and_report_refuse_other_code_or_another_run(monkeypatch, tmp_path):
    monkeypatch.setattr(item8c, "pins", lambda: {"head": "test", "code": ["same"]})
    tiny = ["--tiny", "--out", str(tmp_path)]
    with pytest.raises(SystemExit, match="make it first"):
        item8c.main([*tiny, "report"])
    item8c.main([*tiny, "explore"])
    doc = json.loads((tmp_path / "exploration.json").read_text())
    for change, message in (({"master_seed": 1}, "master_seed"), ({"split": "holdout"}, "split"),
                            ({"pins": {"head": "abc", "code": ["other"]}}, "use the code of abc")):
        (tmp_path / "exploration.json").write_text(json.dumps({**doc, **change}))
        for command in ("select", "report"):
            with pytest.raises(SystemExit, match=message):
                item8c.main([*tiny, command])
    assert not (tmp_path / "tables.md").exists()


def test_a_result_file_must_hold_every_cell_once_with_all_its_athletes(monkeypatch, tmp_path):
    monkeypatch.setattr(item8c, "pins", lambda: {"head": "test", "code": ["same"]})
    tiny = ["--tiny", "--out", str(tmp_path)]
    item8c.main([*tiny, "explore"])
    doc = json.loads((tmp_path / "exploration.json").read_text())
    one, two = doc["results"]

    def tally(record, **change):
        return {**record, "tally": {**record["tally"], **change}}
    other = {**two, "cell": {**two["cell"], "phi": 0.9}}
    bad = {"a missing cell": [one], "a cell twice": [one, two, two], "a cell twice for another": [one, one],
           "another cell": [one, other], "an extra cell": [one, two, other], "another kind": [one, {**two, "kind": "rule7"}],
           "too few athletes": [tally(one, athletes=one["tally"]["athletes"] - 1), two], "too few days": [tally(one, days=7), two],
           "another watch": [one, tally(two, watched=15)], "nothing": []}
    selection = {"result": "proposed", "pick": list(run_c.VARIANTS[7]), "note": None, "code": ["same"], "head": "test",
                 "exploration_sha256": item8c.digest(item8c.argparse.Namespace(out=tmp_path))}
    (tmp_path / "selection.json").write_text(json.dumps(selection))
    for results in bad.values():
        (tmp_path / "exploration.json").write_text(json.dumps({**doc, "results": results}))
        for command in ("select", "confirm", "report"):
            with pytest.raises(SystemExit, match="exploration.json does not hold the pre-registered cells"):
                item8c.main([*tiny, command])
    # The hold-out file is held to the same.
    (tmp_path / "exploration.json").write_text(json.dumps(doc))
    selection["exploration_sha256"] = item8c.digest(item8c.argparse.Namespace(out=tmp_path))
    (tmp_path / "selection.json").write_text(json.dumps(selection))
    monkeypatch.setattr(report_8c, "select", lambda records: selection)
    (tmp_path / "holdout.json").write_text(json.dumps({**doc, "split": "tiny-holdout", "results": [one]}))
    with pytest.raises(SystemExit, match="holdout.json does not hold the pre-registered cells"):
        item8c.main([*tiny, "confirm"])
    assert not (tmp_path / "confirmation.json").exists()


def test_counts_that_no_run_can_write_are_refused(monkeypatch, tmp_path):
    monkeypatch.setattr(item8c, "pins", lambda: {"head": "test", "code": ["same"]})
    tiny = ["--tiny", "--out", str(tmp_path)]
    item8c.main([*tiny, "explore"])
    doc = json.loads((tmp_path / "exploration.json").read_text())
    good = doc["results"][0]["tally"]
    assert all(report_8c.adds_up(r["tally"]) for r in doc["results"])
    n, days = good["athletes"], good["days"]

    def put(field, value):
        return {**good, field: [value, *good[field][1:]]}
    bad = [put("ever", n + 1), put("soon", -1), put("soon", good["late"][0] + 1), put("late", good["ever"][0] + 1),
           put("flag_days", days + 1), put("flag_days", good["ever"][0] - 1), put("late_gained", good["late_gained"][0] + 1),
           {**put("late_gained", good["late_gained"][0] - good["late_lost"][0] - 1), "late_lost": [-1, *good["late_lost"][1:]]},
           put("unread_days", days + 1), put("unread_days", -1), {**good, "late": good["late"][:-1]},
           {**good, "unread_days": good["unread_days"] + [0]}]
    assert not any(report_8c.adds_up(t) for t in bad)
    (tmp_path / "exploration.json").write_text(json.dumps(
        {**doc, "results": [{**doc["results"][0], "tally": bad[0]}, *doc["results"][1:]]}))
    for command in ("select", "report"):
        with pytest.raises(SystemExit, match="do not add up"):
            item8c.main([*tiny, command])


def test_confirm_needs_the_whole_selection_the_rule_makes(monkeypatch, tmp_path):
    monkeypatch.setattr(item8c, "pins", lambda: {"head": "test", "code": ["same"]})
    tiny = ["--tiny", "--out", str(tmp_path)]
    item8c.main([*tiny, "explore"])
    rule = {"result": "nothing proposed", "pick": None, "note": None, "beats_today": []}
    monkeypatch.setattr(report_8c, "select", lambda records: rule)
    (tmp_path / "selection.json").write_text(json.dumps(
        {**rule, "result": "proposed", "code": ["same"], "head": "test",
         "exploration_sha256": item8c.digest(item8c.argparse.Namespace(out=tmp_path))}))
    with pytest.raises(SystemExit, match="not what the rule picks"):
        item8c.main([*tiny, "confirm"])
    assert not (tmp_path / "holdout.json").exists()


def test_the_full_plan_passes_its_own_cell_check():
    p, records = item8c.plan("exploration", False), []
    for cell in sorted(run_c.cells(p["grid"]), key=lambda c: run_a.cell_key("wellness", c)):
        n, days = (2000, 14) if cell["effect"] else (20000, 84)
        records.append({"kind": "wellness", "cell": cell, "tally": {"athletes": n, "watched": days, "days": n * days}})
    check = ("x.json", "wellness", records, run_c.cells(p["grid"]), (p["null_reps"], p["power_reps"]), (84, 14))
    item8c.require_cells(*check)
    records[-1]["tally"]["athletes"] -= 1
    with pytest.raises(SystemExit, match="x.json"):
        item8c.require_cells(*check)


@pytest.mark.parametrize("missing", ["exploration.json", "selection.json"])
def test_a_full_confirm_needs_both_committed_files(monkeypatch, tmp_path, missing):
    def refuse(path):
        if path.endswith(missing):
            raise SystemExit(f"asked for {path}")
    monkeypatch.setattr(item8c, "OUT", tmp_path)
    monkeypatch.setattr(item8c, "require_committed", refuse)
    (tmp_path / "selection.json").write_text(json.dumps({"result": "nothing proposed"}))
    with pytest.raises(SystemExit, match=f"asked for research/sim/results/item8c/{missing}"):
        item8c.main(["confirm"])


def test_confirm_refuses_an_exploration_file_changed_after_the_selection(monkeypatch, tmp_path):
    monkeypatch.setattr(item8c, "pins", lambda: {"head": "test", "code": ["same"]})
    chosen = {"result": "proposed", "pick": list(run_c.VARIANTS[7]), "note": None}
    monkeypatch.setattr(report_8c, "select", lambda records: chosen)  # the same pick, whatever the file says
    tiny = ["--tiny", "--out", str(tmp_path)]
    item8c.main([*tiny, "explore"])
    item8c.main([*tiny, "select"])
    text = (tmp_path / "exploration.json").read_text()
    doc = json.loads(text)
    doc["results"][0]["tally"]["unread_days"] = [0] * 9  # still counts a run can write
    (tmp_path / "exploration.json").write_text(json.dumps(doc))
    with pytest.raises(SystemExit, match="not the file that selection.json was made from"):
        item8c.main([*tiny, "confirm"])
    assert not (tmp_path / "holdout.json").exists()
    (tmp_path / "exploration.json").write_bytes(text.replace("\n", "\r\n").encode())  # a Windows checkout
    item8c.main([*tiny, "confirm"])


def _tally(watched: int, *athletes) -> dict:
    """What ``add_athlete`` writes. An athlete is {day: (energy, soreness) worsening, or a reading for
    each of the nine settings}; None is a day without a reading."""
    tally = run_c.new_tally(watched)
    for flags in athletes:
        days = [flags.get(d, (0.0, 0.0)) for d in range(watched)]
        run_c.add_athlete(tally, [[None] * 9 if d is None else [*d] if len(d) == 9 else [x for x in (max(d), *d) for _ in range(3)] for d in days])
    return tally


BOTH, ENERGY, SORENESS, SILENT = {0: (3.0, 3.0)}, {0: (3.0, 0.0)}, {0: (0.0, 3.0)}, {d: None for d in range(84)}
ALL, ONE_ITEM = range(45), range(15, 45)  # all variants, and those that read one item
STILL = _tally(84, BOTH, ENERGY, SORENESS, {9: (3.0, 3.0)}, {40: (3.0, 3.0)}, SILENT, {})
MOVED = _tally(14, BOTH, ENERGY, SORENESS, {})
ONE_FLAG, EVERY_FLAG = _tally(84, BOTH, {}), _tally(84, {d: (3.0, 3.0) for d in range(84)})


def _at(items, minimum, cut):
    return run_c.VARIANTS.index((items, minimum, cut))


# Each case: a tally a run writes, and (field, variants, what is added). The first three are those of ChatGPT's review
# of fa6e85ef (comment 8107139919 on pull request 3093).
IMPOSSIBLE = {
    "today's rule gains and loses against itself": (STILL, ("late_gained", ALL, 1), ("late_lost", ALL, 1)),
    "a changed athlete found after the 14 days": (MOVED, ("ever", ALL, 1), ("flag_days", ALL, 1)),
    "half a day without a reading": (STILL, ("unread_days", range(9), 0.5)),
    "a whole number written as a fraction": (STILL, ("flag_days", ALL, 0.0)),
    "more found in 7 days than in 14": (STILL, ("soon", ALL, 2)),
    "more found in 14 days than in 84": (STILL, ("late", ALL, 2)),
    "more found than athletes": (STILL, ("ever", ALL, 3), ("flag_days", ALL, 3)),
    "gained and lost do not give the difference": (STILL, ("late_lost", [_at("energy", 4, 2.0)], 1)),
    "more gained than found": (ONE_FLAG, ("late", [_at("energy", 4, 2.0)], -1), ("soon", [_at("energy", 4, 2.0)], -1),
                               ("late_gained", [_at("energy", 4, 2.0)], 1), ("late_lost", [_at("energy", 4, 2.0)], 2)),
    "more gained than today's rule left": (EVERY_FLAG, ("late_gained", [v for v in ALL if v != TODAY], 1),
                                           ("late_lost", [v for v in ALL if v != TODAY], 1)),
    "a flag on a day without a reading": (STILL, ("unread_days", range(9), STILL["days"] - 84 - 4)),
    "more than one flag a day": (ONE_FLAG, ("flag_days", ALL, 84)),
    "fewer flagged days than athletes": (STILL, ("flag_days", ALL, -1)),
    "a lower minimum reads less": (STILL, ("unread_days", [0], 1)),
    "one item reads what either does not": (STILL, ("unread_days", [0, 1, 2], 1)),
    "either finds more than its two items, in 7 days": (ONE_FLAG, ("soon", ONE_ITEM, -1)),
    "either finds more than its two items, in 14 days": (
        _tally(84, {9: (3.0, 3.0)}), ("late", ONE_ITEM, -1), ("late_lost", ONE_ITEM, 1)),
    "either finds more than its two items, at all": (
        _tally(84, {40: (3.0, 0.0)}, {d: (3.0, 0.0) for d in range(40, 50)}, {60: (0.0, 3.0), 61: (0.0, 3.0)}),
        ("ever", range(15, 30), -1)),
    # One athlete found by energy, one by soreness, none by both: these two are LOW 1 of review 8109449310 and its like.
    "both items find more in 7 days than in 14": (
        _tally(14, {0: (3.0, 0.0)}, {1: (0.0, 3.0)}), ("soon", range(15), -1)),
    "both items find more in 14 days than at all": (
        _tally(84, {0: (3.0, 0.0)}, {1: (0.0, 3.0)}), ("soon", range(15), -1), ("late", range(15), -1), ("late_lost", range(15), 1),
        ("late_lost", ALL, -1)),
    "both items share more when stricter: late": (  # one athlete has only 2 check-ins at first, and more from day 20
        _tally(84, {8: (3.0, 3.0)}, {8: (3.0, 0.0, 0.0) * 3, 20: (3.0, 3.0)}),
        ("late", range(5, 10), 1), ("late_lost", range(5, 10), -1)),
    "either gains more than its two items": (
        _tally(84, ENERGY, SORENESS, {0: (0.8, 0.0)}),
        *((field, [_at("energy", m, 0.75) for m in (2, 3, 4)], -1) for field in ("late_gained", "late_lost"))),
    "either flags more days than its two items": (_tally(84, {d: (3.0, 3.0) for d in range(9)}),
                                                  ("flag_days", ONE_ITEM, -5)),
    **{f"a stricter variant has more: {field}, {what}": (
        _tally(84, {d: (3.0, 3.0) for d in range(9)}, {9: (3.0, 3.0)}, {}),
        (field, [v for v in ALL if run_c.VARIANTS[v][0] != "soreness" and run_c.VARIANTS[v][at] == strict], 1))
       for field in ("soon", "ever", "flag_days") for what, at, strict in (("4+ check-ins", 1, 4), ("2.0 points", 2, 2.0))},
    "a stricter variant finds an athlete, and a day, that a looser one misses": (
        _tally(84, {40: (3.0, 0.0)}), *((field, [v for v in ALL if run_c.VARIANTS[v][0] == item and run_c.VARIANTS[v][1] < 4], n)
                                        for field in ("ever", "flag_days") for item, n in (("energy", -1), ("soreness", 1)))),
    "a lower minimum reads less, for every item": (STILL, ("unread_days", [0, 3, 6], 20)),
    "first flagged after day 14, on 75 days": (_tally(84, {83: (3.0, 3.0)}), ("flag_days", ALL, 74)),
    "first flagged after day 7, on all 84 days": (_tally(84, {13: (3.0, 3.0)}), ("flag_days", ALL, 83)),
    "a looser variant finds one more on no day more": (
        _tally(84, {d: (3.0, 3.0) for d in range(20, 30)}, {40: (0.8, 0.8)}),
        ("flag_days", [v for v in ALL if run_c.VARIANTS[v][2] == 0.75], -1)),
    "either reads days that neither item does": (_tally(84, {}), ("unread_days", range(3, 9), 84)),
    **{f"both items share more when stricter: {field}": (
        _tally(84, one, other), (field, [v for v in ONE_ITEM if run_c.VARIANTS[v][2] == 0.75], less))
       for field, one, other, less in (
           ("soon", BOTH, {0: (0.8, 0.8)}, -1),
           ("ever", {20: (3.0, 3.0)}, {20: (0.8, 0.0), 21: (0.8, 0.0), 30: (0.0, 0.8), 31: (0.0, 0.8)}, -1),
           ("flag_days", {d: (3.0, 3.0) for d in range(20, 25)}, {d: (0.8, 0.8) for d in range(20, 25)}, -4))},
    "a stricter variant gains more": (STILL, *((field, [_at("energy", 4, 2.0)], 1) for field in ("late_gained", "late_lost"))),
    "a looser variant loses more": (
        STILL, *((field, [_at("either", 2, 0.75), _at("energy", 2, 0.75)], 1) for field in ("late_gained", "late_lost"))),
}


@pytest.mark.parametrize("case", IMPOSSIBLE)
def test_a_tally_no_run_can_write_is_refused(case):
    good, *changes = IMPOSSIBLE[case]
    assert report_8c.adds_up(good)
    bad = json.loads(json.dumps(good))
    for field, where, more in changes:
        for v in where:
            bad[field][v] += more
    assert not report_8c.adds_up(bad)


def test_a_count_must_be_a_whole_number_and_have_its_field():
    for change in ({"athletes": 7.0}, {"days": float(STILL["days"])}, {"other": 1}, {"unread_days": [False] * 9},
                   {"late": STILL["late"][:-1]}, {"unread_days": [*STILL["unread_days"], 0]}):
        assert not report_8c.adds_up({**STILL, **change})
    assert not report_8c.adds_up({key: value for key, value in STILL.items() if key != "soon"})


def test_every_count_a_run_writes_is_accepted():
    for n, cell in enumerate(run_c.cells()):
        assert report_8c.adds_up(run_c.run_chunk(("wellness", cell, 1, "test", 0, 1 + n % 3))[2]), cell


def test_tiny_and_full_runs_never_share_a_folder(tmp_path):
    for argv in (["--tiny", "explore"], ["--out", str(tmp_path), "explore"],
                 ["--tiny", "--out", str(item8c.SIM / "results" / "item8a"), "benchmark"],
                 ["--tiny", "--out", str(item8c.SIM), "benchmark"]):
        with pytest.raises(SystemExit, match="--tiny"):
            item8c.main(argv)
