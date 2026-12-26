"""Item 8c: random check-in days, the variant scorer, the selection rule and the command line, on tiny grids."""

import json
import random
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import item8c  # noqa: E402
from ppbf_sim import day_series, report_8c, run_a, run_c, wellness_trend  # noqa: E402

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


def test_phi_is_the_correlation_at_the_8a_reading_gap():
    values = [r["energy"] for r in day_series.check_ins(random.Random(2), 60000, 7, 0.6, 1.0)]
    mean = sum(values) / len(values)

    def corr(lag):
        pairs = list(zip(values, values[lag:]))
        return sum((a - mean) * (b - mean) for a, b in pairs) / len(pairs)
    # The phi at 7/3 days is between the correlations at 2 and 3 days (rounding to whole answers lowers both a little).
    assert corr(3) / corr(0) < 0.6 < corr(2) / corr(0) + 0.03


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


def _tasks():
    return run_a.build_tasks("wellness", run_c.cells(run_c.TINY_GRID), 1, "test", 30, 30, 10)


def test_results_do_not_depend_on_order_or_processes():
    one = run_c.run_tasks(_tasks(), 1)
    assert one == run_c.run_tasks(list(reversed(_tasks())), 1) == run_c.run_tasks(_tasks(), 2)
    assert sorted(r["tally"]["athletes"] for r in one) == [30, 30]
    changed, unchanged = (next(r["tally"] for r in one if bool(r["cell"]["effect"]) == e) for e in (True, False))
    assert changed["watched"] == 14 and unchanged["watched"] == 84
    assert changed["late"][TODAY] > unchanged["late"][TODAY]


def test_a_change_starts_on_the_first_watched_day(monkeypatch):
    asked = []
    real = day_series.check_ins
    monkeypatch.setattr(day_series, "check_ins", lambda *args: asked.append(args[1:]) or real(*args))
    for cell in ({"effect": 0.0}, {"effect": 1.5, "changed": "energy"}, {"effect": 1.5, "changed": "both"}):
        run_c.run_chunk(("wellness", {"per_week": 3, "phi": 0.3, "spread": 1.0, **cell}, 1, "test", 0, 1))
    assert asked == [(119, 3, 0.3, 1.0, None, 35), (49, 3, 0.3, 1.0, {"energy": 1.5}, 35),
                     (49, 3, 0.3, 1.0, {"energy": 1.5, "soreness": 1.5}, 35)]


def test_the_full_grid_is_the_pre_registered_one():
    assert (len(run_c.null_cells()), len(run_c.cells()), len(run_c.VARIANTS)) == (27, 270, 45)
    text = (item8c.OUT / "PREREGISTRATION.md").read_text(encoding="utf-8")
    assert all(f"| {seed} |" in text for seed in item8c.SEEDS.values())
    assert run_c.TODAY == ("either", 2, 1.0)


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
    both = report_8c.select(_records([(2, "late", 7, 60), (2, "late", 9, 70)]))
    assert both["pick"] == list(run_c.VARIANTS[9]) and len(both["beats_today"]) == 2
    tied = _records([(2, "late", 7, 60), (2, "late", 9, 60), (0, "ever", 9, 40), (1, "ever", 9, 40)])
    assert report_8c.select(tied)["pick"] == list(run_c.VARIANTS[9])  # the lower worst false rate


def test_the_hold_out_applies_the_same_rule_to_the_pick_only():
    pick = {"pick": list(run_c.VARIANTS[7])}
    assert report_8c.confirm(pick, _records([(2, "late", 7, 51)]))["result"] == "CONFIRMED"
    assert report_8c.confirm(pick, _records([(2, "late", 9, 99)]))["result"] == "FAILED"


def test_every_command_runs_on_a_tiny_grid(monkeypatch, tmp_path):
    monkeypatch.setattr(item8c, "pins", lambda: {"head": "test", "code": ["same"]})  # the real one runs this suite
    tiny = ["--tiny", "--out", str(tmp_path)]
    for command in (["benchmark", "--processes", "1"], ["explore"], ["select"], ["report"]):
        item8c.main([*tiny, *command])
    assert json.loads((tmp_path / "benchmark.json").read_text())["results"][0]["projected_minutes"] > 0
    assert (tmp_path / "tables.md").read_text().count("(today)") == 2
    with pytest.raises(SystemExit, match="made once"):
        item8c.main([*tiny, "explore"])
    chosen = {"result": "proposed", "pick": list(run_c.VARIANTS[7]), "code": ["same"]}
    (tmp_path / "selection.json").write_text(json.dumps({**chosen, "result": "nothing proposed"}))
    with pytest.raises(SystemExit, match="no hold-out"):
        item8c.main([*tiny, "confirm"])
    (tmp_path / "selection.json").write_text(json.dumps({**chosen, "code": ["other"]}))
    with pytest.raises(SystemExit, match="changed after the selection"):
        item8c.main([*tiny, "confirm"])
    (tmp_path / "selection.json").write_text(json.dumps(chosen))
    item8c.main([*tiny, "confirm"])
    assert json.loads((tmp_path / "confirmation.json").read_text())["result"] in ("CONFIRMED", "FAILED")
    with pytest.raises(SystemExit, match="closed"):
        item8c.main([*tiny, "select"])


def test_tiny_and_full_runs_never_share_a_folder(tmp_path):
    for argv in (["--tiny", "explore"], ["--out", str(tmp_path), "explore"]):
        with pytest.raises(SystemExit, match="--tiny"):
            item8c.main(argv)
