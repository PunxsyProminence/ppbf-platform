"""ALGO-LESSON-BAR-V2: twins against the golden file, the generator, the shortcut and the rule (tiny, CI-safe)."""

import json
import random
from pathlib import Path

import pytest
from golden_compare import make_mismatch

import lesson_bar
from ppbf_sim import lesson_series, report_lesson, run_a, run_b, run_lesson, single_case

GOLDEN = json.loads((Path(__file__).parent.parent / "golden" / "lesson_series.json").read_text(encoding="utf-8"))
mismatch = make_mismatch(GOLDEN["tolerance"]["relative"], GOLDEN["tolerance"]["absolute"])
CELL = {**run_lesson.BASE, "chances": 2, "level": 0.9, "phi": 0.3, "trend": 0.02, "lag": 3, "effect": 0.0}


def _rates(sessions):
    return [shown.count(True) / len(shown) for _, shown in sessions]


def test_the_constants_are_the_approved_bars():
    established = GOLDEN["approved"]["established"]
    assert lesson_series.ESTABLISHED == {k: established[k] for k in lesson_series.ESTABLISHED}
    assert lesson_series.CURRENT_WITHIN_DAYS == GOLDEN["approved"]["currentWithinDays"]
    lesson = GOLDEN["approved"]["lesson"]
    rule = {"baselinePoints": lesson["baselinePoints"], "afterPoints": lesson["afterPoints"],
            "shiftSd": lesson["effectRule"]["shiftSd"], "alpha": lesson["effectRule"]["alpha"],
            "immediacyFirstPoints": lesson["effectRule"]["immediacyFirstPoints"],
            "baselineTrendScreenMaxNap": lesson["baselineTrendScreenMaxNap"]}
    assert run_a.CONTROL_RULE == rule
    policy = run_a.CONTROL_POLICY
    assert (policy["minimumBaselineObservations"], policy["minimumTreatmentObservations"],
            policy["significanceLevel"]) == (lesson["baselinePoints"], lesson["afterPoints"], rule["alpha"])


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=lambda c: c["id"])
def test_golden(case):
    given = case["input"]
    if case["fn"] == "buildSessionRateSeries":
        actual = lesson_series.session_rates(given["readings"])
    elif case["fn"] == "evaluatePatternTiers":
        actual = lesson_series.established_counts([tuple(s) for s in given["sessions"]], given["asOfDay"])
    else:
        actual = single_case.assess_ruling_c({"baseline": _rates(given["before"]), "treatment": _rates(given["after"]),
                                              "direction": "decrease"}, given["policy"], run_a.CONTROL_RULE)
    assert mismatch(case["expected"], actual) is None


def test_a_lesson_starts_only_on_an_established_pattern(monkeypatch):
    seen, real = [], lesson_series.established_counts
    monkeypatch.setattr(lesson_series, "established_counts",
                        lambda s, day: seen.append((list(s), real(s, day))) or seen[-1][1])
    started = lapsed = 0
    for seed in range(300):
        seen.clear()
        case = lesson_series.lesson_case(random.Random(seed), CELL, 10)
        met = [counts for _, counts in seen if not counts["shortfalls"]]
        if case is None:
            lapsed += bool(met)  # the tier was reached and lost again before the lesson
            continue
        started += 1
        sessions, last = seen[-1]
        assert not last["shortfalls"] and len(met) == 2 and len(sessions) == len(seen[-2][0]) + CELL["lag"]
        baselines, after = case
        assert baselines["record"] == _rates(sessions)[-last["sessions"]:] and len(after) == 10
        assert baselines["last_5"] == baselines["record"][-5:]
        readings = [{"sessionId": f"s{i:03}", "at": day * 86_400_000 + k, "occurrence": shown}
                    for i, (day, session) in enumerate(sessions) for k, shown in enumerate(session)]
        assert [p["rate"] for p in lesson_series.session_rates(readings)] == _rates(sessions)
    assert started > 50 and lapsed > 10


def test_effect_trend_and_observer_move_the_after_rates_down():
    def mean_after(**change):
        rng, total = random.Random(5), []
        while len(total) < 300:
            case = lesson_series.lesson_case(rng, {**CELL, "chances": 10, "lag": 0, "trend": 0.0, **change}, 5)
            total += [sum(case[1]) / 5] if case else []
        return sum(total) / len(total)
    same = mean_after()
    assert mean_after(effect=0.2) < mean_after(effect=0.5) < mean_after(effect=0.7) < same
    assert mean_after(trend=0.1) < same and mean_after(observer=0.6) < mean_after(observer=0.8) < same


def test_observer_60_sits_on_the_calibration_bars_floors():
    q = run_lesson.SENSITIVITY["observer_60"]["observer"]
    agreement, shown = 1 - 0.5 * (1 - q), 0.5 * q  # half of the paired chances show the fault
    by_chance = 0.5 * shown + 0.5 * (1 - shown)
    bar = GOLDEN["approved"]["calibration"]
    assert agreement == pytest.approx(bar["minimumAgreement"])
    assert (agreement - by_chance) / (1 - by_chance) == pytest.approx(bar["minimumKappa"])


def test_the_shortcut_is_the_twin_for_every_candidate():
    rng, words = random.Random(11), set()
    for _ in range(60):
        n, m, k = rng.choice([(5, 5), (7, 5), (9, 6), (16, 10)]) + (rng.choice([2, 10]),)
        before = [sum(rng.random() < 0.9 for _ in range(k)) / k for _ in range(n)]
        after = [sum(rng.random() < 0.3 for _ in range(k)) / k for _ in range(m)]
        run_lesson.check_with_twin(before, after)
        judged = run_lesson.judge(tuple(before), tuple(after))
        for f, floor in enumerate(run_lesson.FLOORS):
            for c, ceiling in enumerate(run_lesson.CEILINGS):
                policy = {**run_a.CONTROL_POLICY, "minimumNonoverlap": floor, "maximumBaselineTrend": ceiling}
                twin = single_case.assess_ruling_c({"baseline": before, "treatment": after, "direction": "decrease"},
                                                   policy, run_a.CONTROL_RULE)["verdict"]
                assert run_lesson.verdict(judged, f, c) == twin
                words.add(twin)
    assert words == {"effect_supported", "no_effect_detected", "baseline_unstable"}


def test_a_shortcut_that_differs_from_the_twin_stops_the_run(monkeypatch):
    monkeypatch.setattr(run_lesson, "judge", lambda baseline, after: (0, len(run_lesson.CEILINGS)))
    with pytest.raises(AssertionError, match="differs from the twin"):
        run_lesson.check_with_twin([1.0, 0.9, 1.0, 0.9, 1.0], [0.1] * 5)


def test_tallies_are_the_same_for_any_process_count_and_count_every_lesson():
    for kind in ("lesson", "sensitivity"):
        cells = [{**CELL, "lag": 0}, {**CELL, "lag": 0, "effect": 0.2}]
        tasks = run_a.build_tasks(kind, cells, 9, "test", 60, 40, 25)
        one = run_lesson.run_tasks(tasks, 1)
        assert one == run_lesson.run_tasks(list(reversed(tasks)), 2)
        assert [r["lessons"] for r in one] == [60, 40]
        for r in one:
            for rule in run_lesson.RULES:
                for n in run_lesson.AFTER:
                    counts = r["tally"][f"{rule}|{n}"]
                    words = [run_lesson.count(counts, 5, 3, w) for w in run_a.VERDICTS]
                    assert sum(words) == sum(counts.values()) == r["lessons"]
                    if kind == "sensitivity":
                        assert words[0] <= r["tally"][f"{rule}|looks"].get("5,3", 0)
        assert one[1]["twin_checks"] > 0


def test_the_grid_is_the_pre_registered_one():
    cells = [c for lag in run_lesson.LAGS for c in run_lesson.decision_cells(lag)]
    keys = {run_a.cell_key("lesson", c) for c in cells}
    assert len(cells) == len(keys) == 288 and sum(c["effect"] == 0 for c in cells) == 144
    records = [{"cell": c, "tally": {f"{r}|{n}": {"0,9": 100} for r in run_lesson.RULES for n in run_lesson.AFTER},
                "lessons": 100} for c in cells]
    sizes = {b: len(report_lesson.scope(records, b, 0.0)) for b in report_lesson.BASELINES}
    assert sizes == {"record": 432, "last_5": 432, "fresh_5": 216}
    assert len(report_lesson.CANDIDATES) == 80 and run_lesson.FLOORS[1:] == run_b.FLOORS
    assert len(set(lesson_bar.SEEDS.values())) == 4
    assert [len(run_lesson.sensitivity_cells(n)) for n in ("base", "chances_5", "falls_to_20")] == [32, 16, 32]


def _records(null_effects, power_effects, lessons=40000):
    """Every cell alike: ``effects`` cases reach floor 0.90 under every ceiling, the rest find nothing."""
    f = run_lesson.FLOORS.index(0.90) + 1
    out = []
    for lag in run_lesson.LAGS:
        for cell in run_lesson.decision_cells(lag):
            hits = power_effects if cell["effect"] else null_effects(cell)
            tally = {f"{r}|{n}": {f"{f},9": hits, "0,9": lessons - hits} for r in run_lesson.RULES for n in run_lesson.AFTER}
            out.append({"cell": cell, "lessons": lessons, "tally": tally})
    return out


def test_selection_rule_and_confirmation():
    picked = report_lesson.select(_records(lambda c: 400, 8000))
    pick = picked["pick"]
    # Every floor up to 0.90 ties: the simplest baseline rule, the lowest floor, the highest ceiling.
    assert (picked["result"], pick["baseline"], pick["floor"], pick["ceiling"], pick["power"]) == ("selected", "record", 0.8, 0.9, 0.2)
    # A false effect only when the lesson follows quickly: just the fresh baseline can keep a useful floor.
    late = report_lesson.select(_records(lambda c: 4000 if c["lag"] < 5 else 400, 8000))["pick"]
    assert (late["baseline"], late["floor"], late["power"]) == ("fresh_5", 0.8, 0.2)
    # 4.6% passes a plain 95% bound and not the bound shared over the scope's cells.
    close = _records(lambda c: 1840, 8000)
    row = report_lesson.judge(close, "record", 1, 1)
    assert row["worst_upper_95"] < 0.05 < row["worst_upper_adjusted"] and not row["holds"]
    assert report_lesson.confirm(picked, close)["confirmed"] is True
    assert report_lesson.confirm(picked, _records(lambda c: 1960, 8000))["confirmed"] is False


def test_nothing_is_proposed_when_no_candidate_holds():
    records = _records(lambda c: 4000, 8000)
    for r in records:  # a false effect at every floor
        r["tally"] = {name: {"11,9": 4000, "0,9": 36000} for name in r["tally"]}
    selection = report_lesson.select(records)
    assert selection["result"] == "none supportable" and selection["pick"]["holders"] == 0
    assert report_lesson.confirm(selection, records)["confirmed"] is None


def test_runs_refuse_without_their_commits(monkeypatch, tmp_path):
    monkeypatch.setattr(lesson_bar, "committed", lambda path: False)
    with pytest.raises(SystemExit, match="selection.json must be committed"):
        lesson_bar.main(["confirm", "--lag", "0"])
    with pytest.raises(SystemExit, match="before a run"):
        lesson_bar.main(["explore", "--lag", "0"])
    monkeypatch.setattr(lesson_bar, "committed", lambda path: True)
    monkeypatch.setattr(lesson_bar, "OUT", tmp_path)
    (tmp_path / "holdout_lag0.json").write_text("{}")
    with pytest.raises(SystemExit, match="made once"):
        lesson_bar.main(["confirm", "--lag", "0"])
