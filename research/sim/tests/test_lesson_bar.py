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
        judged = run_lesson.judge(tuple(before), tuple(after))
        run_lesson.check_with_twin(before, after, judged)
        for f, floor in enumerate(run_lesson.FLOORS):
            for c, ceiling in enumerate(run_lesson.CEILINGS):
                policy = {**run_a.CONTROL_POLICY, "minimumNonoverlap": floor, "maximumBaselineTrend": ceiling}
                twin = single_case.assess_ruling_c({"baseline": before, "treatment": after, "direction": "decrease"},
                                                   policy, run_a.CONTROL_RULE)["verdict"]
                assert run_lesson.verdict(judged, f, c) == twin
                words.add(twin)
    assert words == {"effect_supported", "no_effect_detected", "baseline_unstable"}


def test_a_shortcut_that_differs_from_the_twin_stops_the_run():
    with pytest.raises(AssertionError, match="differs from the twin"):
        run_lesson.check_with_twin([1.0, 0.9, 1.0, 0.9, 1.0], [0.1] * 5, (0, len(run_lesson.CEILINGS)))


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
    assert sizes == {"record": 864, "last_5": 864, "fresh_5": 432}
    assert run_lesson.GRID == {"chances": (2, 10), "level": (0.9, 0.95), "phi": (0, 0.3, 0.6), "trend": (0, 0.02, 0.05)}
    assert run_lesson.NEAR == {"chances": (2, 10), "level": (0.9, 0.95), "phi": (0, 0.6), "trend": (0, 0.05), "lag": (0, 5)}
    assert (run_lesson.BASE, run_lesson.LAGS, run_lesson.AFTER, run_lesson.LOOKS, run_lesson.POWER_SHARE, lesson_series.HORIZON) == (
        {"sd": 1.0, "per_week": 2, "observer": 1}, (0, 3, 5, 8), (5, 6, 7, 8, 9, 10), (5, 6, 7, 8, 9, 10, 11, 12), 0.5, 36)
    assert run_lesson.CHECK_EVERY == 100 and run_lesson.SENSITIVITY == {
        "base": {}, "chances_5": {"chances": 5}, "sd_half": {"sd": 0.5}, "level_85": {"level": 0.85}, "trend_10": {"trend": 0.1},
        "per_week_1": {"per_week": 1}, "per_week_3": {"per_week": 3}, "observer_80": {"observer": 0.8},
        "observer_60": {"observer": 0.6}, "falls_to_70": {"effect": 0.7}, "falls_to_20": {"effect": 0.2}}
    assert len(report_lesson.CANDIDATES) == 80 and run_lesson.FLOORS[1:] == run_b.FLOORS
    assert [len(run_lesson.sensitivity_cells(n)) for n in ("base", "chances_5", "falls_to_20")] == [32, 16, 32]


def test_every_factor_of_a_cell_reaches_the_series():
    def rates(**change):
        rng, found = random.Random(3), []
        while len(found) < 5:
            case = lesson_series.lesson_case(rng, {**CELL, "chances": 10, **change}, 10)
            found += [case] if case else []
        return found
    base = rates()
    for change in ({"phi": 0.6}, {"sd": 0.5}, {"per_week": 1}, {"level": 0.95}, {"lag": 5}, {"trend": 0.05}):
        assert rates(**change) != base, change


def test_a_chunks_tallies_match_a_full_recount_by_the_twin(monkeypatch):
    monkeypatch.setattr(run_lesson, "check_with_twin", lambda *_: None)
    cell = {**CELL, "chances": 10, "lag": 0, "effect": 0.5}
    out = run_lesson.run_chunk(("sensitivity", cell, 9, "test", 0, 40))[2]
    rng = random.Random(run_lesson.synth.derive_seed(9, "test", run_a.cell_key("sensitivity", cell), 0))
    cases = []
    while len(cases) < 40:
        case = lesson_series.lesson_case(rng, cell, 12)
        cases += [case] if case else []
    for f, c in ((6, 3), (1, 1), (10, 8), (10, 1), (4, 8)):
        policy = {**run_a.CONTROL_POLICY, "minimumNonoverlap": run_lesson.FLOORS[f], "maximumBaselineTrend": run_lesson.CEILINGS[c]}
        for rule in run_lesson.RULES:
            words = {n: [single_case.assess_ruling_c({"baseline": b[rule], "treatment": after[:n], "direction": "decrease"},
                                                     policy, run_a.CONTROL_RULE)["verdict"] for b, after in cases]
                     for n in range(5, 13)}
            for n in range(5, 11):
                for word in run_a.VERDICTS:
                    assert run_lesson.count(out["tally"][f"{rule}|{n}"], f, c, word) == words[n].count(word)
            any_look = sum("effect_supported" in seen for seen in zip(*words.values()))
            assert out["tally"][f"{rule}|looks"].get(f"{f},{c}", 0) == any_look
    pairs = {tuple(map(int, key.split(","))) for rule in run_lesson.RULES for key in out["tally"][f"{rule}|looks"]}
    assert max(f for f, _ in pairs) < len(run_lesson.FLOORS) and max(c for _, c in pairs) < len(run_lesson.CEILINGS)
    assert out["tally"]["record|ties"] != out["tally"]["last_5|ties"] and sum(out["tally"]["last_5|ties"].values()) == 40


def test_ties():
    count = len(run_lesson.CEILINGS)
    assert run_lesson.ties((1.0,) * 5) == f"flat,{count},{count}"  # tau-b undefined: counted as 0
    assert run_lesson.ties((1.0, 0.9, 0.8, 0.7, 0.6)) == "untied,0,0"  # tau 1: even OPEN refuses it
    # 5 falling pairs of 6 with one tie: tau-a 0.833 passes 0.9, tau-b 0.913 does not.
    assert run_lesson.ties((1.0, 0.9, 0.9, 0.8)) == "tied,2,1"


def _records(null_effects, power_effects, lessons=40000):
    """Every cell alike: ``effects`` cases reach floor 0.90 under every ceiling, the rest find nothing."""
    f = run_lesson.FLOORS.index(0.90) + 1
    out = []
    for lag in run_lesson.LAGS:
        for cell in run_lesson.decision_cells(lag):
            hits = power_effects if cell["effect"] else null_effects(cell)
            tally = {f"{r}|{n}": {f"{f},9": hits, "0,9": lessons - hits} for r in run_lesson.RULES for n in run_lesson.AFTER}
            tally.update({f"{r}|ties": {"tied,2,1": lessons - 150, "flat,9,9": 50, "untied,9,9": 100} for r in run_lesson.RULES})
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


def test_one_bad_cell_is_enough_and_each_rule_reads_its_own_tally():
    records = _records(lambda c: 400, 8000)
    bad = next(r for r in records if r["cell"]["effect"] == 0 and r["cell"]["lag"] == 8)
    bad["tally"]["record|8"] = {"11,9": 1900, "0,9": 38100}
    rows = {b: report_lesson.judge(records, b, 1, 1) for b in report_lesson.BASELINES}
    assert {b: r["holds"] for b, r in rows.items()} == {"record": False, "last_5": True, "fresh_5": True}
    assert rows["record"]["worst_rate"] == 1900 / 40000 and rows["record"]["worst_cell"] == {**bad["cell"], "after": 8}
    assert report_lesson.select(records)["pick"]["baseline"] == "last_5"
    for hits, confirmed in ((1914, True), (1915, False)):  # the hold-out: each cell's own two-sided 95% bound
        bad["tally"]["record|8"] = {"11,9": hits, "0,9": 40000 - hits}
        selected = {"result": "selected", "pick": rows["record"]}
        assert report_lesson.confirm(selected, records)["confirmed"] is confirmed
    # The bound is one-sided, 0.05 shared over the cells: 1,831 of 40,000 is the most that holds with 864.
    for hits, holds in ((1831, True), (1832, False)):
        bad["tally"]["record|8"] = {"11,9": hits, "0,9": 40000 - hits}
        assert report_lesson.judge(records, "record", 1, 1)["holds"] is holds


def test_ties_between_holders_and_the_closest_when_none_holds():
    # last_5 holds everywhere; its worst cells are at lags fresh_5 never reads. The simpler rule still wins.
    records = _records(lambda c: 500 if c["lag"] < 5 else 400, 8000)
    for r in records:
        r["tally"] = {k: {"0,9": 40000} if k.startswith("record|") and not k.endswith("ties") else v for k, v in r["tally"].items()}
    assert report_lesson.select(records)["pick"]["baseline"] == "last_5"
    row = {"baseline": "record", "power": 0.2, "worst_rate": 0.02, "floor": 0.9, "ceiling": 0.5, "holds": True}
    assert report_lesson.best([{**row, "floor": 0.8}, {**row, "worst_rate": 0.01}])["floor"] == 0.9
    near = {**row, "holds": False, "worst_upper_adjusted": 0.06}
    assert report_lesson.best([{**near, "worst_upper_adjusted": 0.07, "power": 0.9}, {**near, "floor": 0.8},
                               {**near, "power": 0.3}]) == {**near, "power": 0.3, "holders": 0}


def test_power_is_the_mean_on_the_lags_every_rule_shares():
    records = _records(lambda c: 400, 8000)
    for r in records:
        if r["cell"]["effect"]:
            hits = {0: 8000, 3: 8000, 5: 12000, 8: 9600}[r["cell"]["lag"]]
            r["tally"] = {k: v if k.endswith("ties") else {"11,9": hits, "0,9": 40000 - hits} for k, v in r["tally"].items()}
    picked = report_lesson.select(records)
    pick = picked["pick"]
    assert (pick["baseline"], pick["power_min"], pick["power_max"]) == ("record", 0.2, 0.3)
    assert pick["power"] == pytest.approx(0.27) and pick["power_all_lags"] == pytest.approx(0.235)
    assert picked["open"]["record"]["floor"] == run_a.OPEN_NAP_FLOOR
    tied, untied = picked["ties"]["fresh_5"][:2]
    assert (tied["chances"], tied["baselines"], tied["lessons"], untied["lessons"]) == (2, "tied", 36 * 39900, 3600)
    assert (tied["flat"], untied["flat"]) == (36 * 50, 0)
    assert tied["refused"]["0.9"] == {"tau_a": 0, "tau_b": 36 * 39850}
    assert tied["refused"]["0.8"]["tau_a"] == 36 * 39850 and untied["refused"]["0.2"] == {"tau_a": 0, "tau_b": 0}


def _part(name, hits, looks=0):
    return [{"cell": c, "lessons": 1000, "tally": {**{f"{r}|{n}": {"11,9": hits(c), "0,9": 1000 - hits(c)}
             for r in run_lesson.RULES for n in run_lesson.AFTER}, **{f"{r}|looks": {"1,1": looks} for r in run_lesson.RULES}}}
            for c in run_lesson.sensitivity_cells(name)]


@pytest.mark.parametrize("same,changed,reading", [
    (lambda c: 40, lambda c: 60 if c["phi"] else 45, "keep"),
    (lambda c: 40, lambda c: 50, "dropping defensible"),
    (lambda c: 60 if c["phi"] else 40, lambda c: 90 if c["phi"] else 45, "no evidence either way"),
    (lambda c: 40, lambda c: 45 if c["lag"] else 900, "dropping defensible"),  # lag 0 is outside fresh_5's scope
])
def test_the_change_of_coach_reading(same, changed, reading):
    selection = {"pick": {"baseline": "fresh_5", "floor": 0.8, "ceiling": 0.9, "holds": True}}
    parts = {"base": _part("base", same, 51), "observer_60": _part("observer_60", changed), "observer_80": _part("observer_80", same)}
    read = report_lesson.read_sensitivity(selection, parts)
    assert read["coach_change_60"]["reading"] == reading and read["coach_change_60"]["cells"] == 16 * 6
    assert read["any_look"] == {"worst": 0.051, "reading": "judge at one look, fixed beforehand"}
    parts["base"] = _part("base", same, 50)
    assert report_lesson.read_sensitivity(selection, parts)["any_look"]["reading"] == "holds"


def test_nothing_is_proposed_when_no_candidate_holds():
    records = _records(lambda c: 4000, 8000)
    for r in records:  # a false effect at every floor
        r["tally"] = {k: v if k.endswith("ties") else {"11,9": 4000, "0,9": 36000} for k, v in r["tally"].items()}
    selection = report_lesson.select(records)
    assert selection["result"] == "none supportable" and selection["pick"]["holders"] == 0
    assert report_lesson.confirm(selection, records)["confirmed"] is None


def test_runs_refuse_without_their_commits(monkeypatch, tmp_path):
    monkeypatch.setattr(lesson_bar, "OUT", tmp_path)
    monkeypatch.setattr(lesson_bar, "committed", lambda path: False)
    for command in (["confirm", "--lag", "0"], ["sensitivity"], ["judge"], ["read"]):
        with pytest.raises(SystemExit, match="selection.json must be committed"):
            lesson_bar.main(command)
    with pytest.raises(SystemExit, match="before a run"):
        lesson_bar.main(["explore", "--lag", "0"])
    states = {"ls-files": "x", "status": ""}
    monkeypatch.undo()
    monkeypatch.setattr(lesson_bar.item8a, "_git", lambda *args: states[args[0]])
    assert lesson_bar.committed("x")
    states["status"] = " M x"
    assert not lesson_bar.committed("x")


def test_the_commands_from_exploration_to_the_readings(monkeypatch, tmp_path):
    """Every command on a stubbed simulation: seeds, sizes, order of steps, and what each refuses."""
    asked, code, hits = [], ["a"], {"exploration": 400, "holdout": 400, "sensitivity": 400}

    def tasks(kind, cells, seed, split, *reps):
        asked.append((kind, split, seed, reps))
        return split, cells

    def simulate(task, processes):
        split, cells = task
        out = []
        for cell in cells:
            size = 5000 if cell["effect"] else 40000
            tally = {f"{r}|{n}": {"11,9": hits[split], "0,9": size - hits[split]} for r in run_lesson.RULES for n in run_lesson.AFTER}
            tally.update({f"{r}|ties": {"tied,9,9": size} for r in run_lesson.RULES})
            tally.update({f"{r}|looks": {"1,1": size} for r in run_lesson.RULES} if split == "sensitivity" else {})
            out.append({"cell": cell, "lessons": size, "tally": tally})
        return out

    monkeypatch.setattr(lesson_bar, "OUT", tmp_path)
    monkeypatch.setattr(lesson_bar, "committed", lambda path: True)
    monkeypatch.setattr(lesson_bar.item8a, "pins", lambda: {"head": "h"})
    monkeypatch.setattr(lesson_bar.item8a, "_git", lambda *args: code[0])
    monkeypatch.setattr(run_a, "build_tasks", tasks)
    monkeypatch.setattr(run_lesson, "run_tasks", simulate)
    go = lambda *args: lesson_bar.main([str(a) for a in args])  # noqa: E731
    read = lambda name: json.loads((tmp_path / name).read_text())  # noqa: E731

    for lag in (0, 3, 5):
        go("explore", "--lag", lag)
    with pytest.raises(SystemExit, match="exploration_lag8.json is missing"):
        go("select")
    code[0] = "b"
    go("explore", "--lag", 8)
    with pytest.raises(SystemExit, match="not a full exploration run of the same code"):
        go("select")
    code[0] = "a"
    (tmp_path / "exploration_lag8.json").unlink()
    go("explore", "--lag", 8)
    whole = read("exploration_lag8.json")
    for wrong in ({"null_reps": 1}, {"power_reps": 1}, {"split": "holdout"}, {"master_seed": 1}):
        (tmp_path / "exploration_lag8.json").write_text(json.dumps({**whole, **wrong}))
        with pytest.raises(SystemExit, match="not a full exploration run"):
            go("select")
    cells, other = whole["results"], read("exploration_lag0.json")["results"]

    def changed(index=0, **tally):
        return [{**r, "tally": {**r["tally"], **tally}} if i == index else r for i, r in enumerate(cells)]

    def recelled(**field):
        return [{**cells[0], "cell": {**cells[0]["cell"], **field}}] + cells[1:]

    assert cells[0]["cell"]["lag"] == 8 and cells[0]["cell"]["effect"] == 0
    effect = next(i for i, r in enumerate(cells) if r["cell"]["effect"])
    for wrong in (recelled(lag="8"), recelled(effect="0"), recelled(effect="0.0"), recelled(extra=1),
                  cells[1:], cells + cells[:1], cells[1:] + cells[1:2], cells[1:] + other[:1], cells + other[:1], other,
                  [{**cells[0], "lessons": 39999}] + cells[1:], changed(**{"record|5": {"0,9": 39999}}),
                  changed(**{"last_5|ties": {"tied,9,9": 40001}}), changed(effect, **{"last_5|10": {"0,9": 40000}}),
                  changed(**{"record|11": {"0,9": 40000}}),
                  [{**r, "cell": {**r["cell"], "effect": "0.5"}} if i == effect else r for i, r in enumerate(cells)],
                  [{**cells[0], "tally": {k: v for k, v in cells[0]["tally"].items() if k != "last_5|8"}}] + cells[1:]):
        (tmp_path / "exploration_lag8.json").write_text(json.dumps({**whole, "results": wrong}))
        with pytest.raises(SystemExit, match="exploration_lag8.json does not hold its pre-registered cells"):
            go("select")
    (tmp_path / "exploration_lag8.json").write_text(json.dumps(whole))
    lag3 = (tmp_path / "exploration_lag3.json").read_text()
    (tmp_path / "exploration_lag3.json").write_text((tmp_path / "exploration_lag0.json").read_text())
    with pytest.raises(SystemExit, match="exploration_lag3.json does not hold its pre-registered cells"):
        go("select")
    (tmp_path / "exploration_lag3.json").write_text(lag3)

    def refused_after_a_change(*command):
        files = sorted(tmp_path.iterdir())
        code[0] = "changed"
        with pytest.raises(SystemExit, match="same code|changed after the selection"):
            go(*command)
        code[0] = "a"
        assert sorted(tmp_path.iterdir()) == files

    refused_after_a_change("select")
    go("select")
    for command in (["confirm", "--lag", 0], ["sensitivity"]):
        refused_after_a_change(*command)
    assert read("selection.json")["result"] == "selected"
    assert read("selection.json")["exploration_heads"] == {f"exploration_lag{n}.json": "h" for n in (0, 3, 5, 8)}
    with pytest.raises(SystemExit, match="made once"):
        go("explore", "--lag", 0)
    for lag in (0, 3, 5, 8):
        go("confirm", "--lag", lag)
    with pytest.raises(SystemExit, match="made once"):
        go("confirm", "--lag", 0)
    with pytest.raises(SystemExit, match="the selection is closed"):
        go("select")
    refused_after_a_change("judge")
    go("judge")
    assert read("confirmation.json")["confirmed"] is True
    go("sensitivity")
    (tmp_path / "sensitivity_observer_60.json").unlink()  # as if the run had stopped there
    before = len(asked)
    go("sensitivity")
    assert len(asked) == before + 1
    refused_after_a_change("read")
    good = read("sensitivity_base.json")
    good["results"][0]["tally"]["record|looks"] = {"1,1": 40001}
    (tmp_path / "sensitivity_base.json").write_text(json.dumps(good))
    with pytest.raises(SystemExit, match="sensitivity_base.json does not hold"):
        go("read")
    good["results"][0]["tally"]["record|looks"] = {"1,1": 40000}
    (tmp_path / "sensitivity_base.json").write_text(json.dumps(good))
    go("read")
    assert read("sensitivity_readings.json")["coach_change_60"]["reading"] == "dropping defensible"
    assert set(asked) == {("lesson", "exploration", 2026122611, (40000, 5000, 500)),
                          ("lesson", "holdout", 2026122612, (40000, 5000, 500)),
                          ("sensitivity", "sensitivity", 2026122613, (40000, 5000, 500))}
    selection = {**read("selection.json"), "result": "none supportable"}
    (tmp_path / "selection.json").write_text(json.dumps(selection))
    with pytest.raises(SystemExit, match="there is no hold-out"):
        go("confirm", "--lag", 0)


def test_the_pins_need_this_file_and_the_pre_registration(monkeypatch):
    for missing in ("research/sim/lesson_bar.py", "research/sim/results/lesson_bar_v2/PREREGISTRATION.md"):
        monkeypatch.setattr(lesson_bar, "committed", lambda path, missing=missing: path != missing)
        with pytest.raises(SystemExit, match=missing):
            lesson_bar.pins()
    monkeypatch.setattr(lesson_bar, "committed", lambda path: True)
    monkeypatch.setattr(lesson_bar.item8a, "pins", lambda: (_ for _ in ()).throw(SystemExit("item 8a's checks")))
    for command in (lesson_bar.pins, lesson_bar.benchmark):
        with pytest.raises(SystemExit, match="item 8a's checks"):
            command()


def test_a_real_run_passes_the_file_check(monkeypatch):
    """The commands above are stubbed; this holds the check to what the runner really writes, through JSON."""
    monkeypatch.setattr(lesson_bar, "REPS", (30, 20))
    for kind, looks in (("lesson", False), ("sensitivity", True)):
        cells = [{**CELL, "lag": 0}, {**CELL, "lag": 0, "effect": 0.5}]
        records = json.loads(json.dumps(run_lesson.run_tasks(run_a.build_tasks(kind, cells, 9, "test", 30, 20, 25), 1)))
        assert lesson_bar.whole(records, cells, looks)
        assert not lesson_bar.whole(records, cells, not looks) and not lesson_bar.whole(records, cells[:1], looks)


def test_the_pinned_code_is_everything_a_run_uses(monkeypatch):
    blobs = {"research/sim/ppbf_sim": "p", "research/sim/lesson_bar.py": "l", "research/sim/item8a.py": "i",
             "research/sim/results/lesson_bar_v2/PREREGISTRATION.md": "r"}
    monkeypatch.setattr(lesson_bar, "committed", lambda path: True)
    monkeypatch.setattr(lesson_bar.item8a, "pins", lambda: {"head": "h"})
    monkeypatch.setattr(lesson_bar.item8a, "_git", lambda command, ref: blobs[ref.removeprefix("HEAD:")])
    before = lesson_bar.pins()["code"]
    assert sorted(before) == sorted(blobs.values())
    for path in blobs:
        blobs[path] += " changed"
        assert lesson_bar.pins()["code"] != before
        before = lesson_bar.pins()["code"]
