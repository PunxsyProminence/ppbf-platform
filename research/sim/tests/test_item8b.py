"""Item 8b: the extended gap-trigger process, the candidate shortcut and the selection rule (tiny, CI-safe)."""

import random

from ppbf_sim import gap_trigger, report_8b, run_a, run_b, single_case, synth

R7, R1 = "R7_energy_decline", "R1_readiness_falling"


def test_fires_halves_is_fires_and_reads_short_windows():
    for window in ([4] * 12 + [3, 3, 3], [4] * 12 + [3, 3, 4], [5] * 10 + [2, 2, 2, 2, 2]):
        assert gap_trigger.fires(R7, window) == gap_trigger.fires_halves(R7, window[:12], window[12:])
    assert gap_trigger.fires_halves(R7, [5, 5], [3, 3, 3])  # 2 older points are enough
    assert not gap_trigger.fires_halves(R7, [5], [3, 3, 3])  # 1 is not (the rule's own minimum)
    assert not gap_trigger.fires_halves(R1, [], [1, 1])


def test_baselines_b_extends_8a_and_drops_the_lag_too():
    values = list(range(60))
    for trigger in (R1, R7):
        for fired_at, lag in ((30, 0), (30, 3), (40, 6), (12, 0)):
            old = gap_trigger.baselines(values, fired_at, trigger, lag, 5)
            new = gap_trigger.baselines_b(values, fired_at, trigger, lag, 5)
            assert {v: new[v] for v in gap_trigger.VARIANTS} == old
            if lag == 0:
                assert new["exclude_window_lag"] == old["exclude_window"]
    assert gap_trigger.baselines_b(values, 30, R7, 3, 5)["exclude_window_lag"] == [11, 12, 13, 14, 15]
    assert gap_trigger.baselines_b(values, 30, R7, 3, 5)["exclude_window"] == [14, 15, 31, 32, 33]


def test_rtm_case_b_is_8a_case_with_no_trend_and_an_open_gate():
    for seed in range(40):
        old = gap_trigger.gap_trigger_case(random.Random(seed), R7, 0.4, "int_1_5", 0.5, 3, 5, 5, 36)
        new = gap_trigger.rtm_case_b(random.Random(seed), R7, 0.4, "int_1_5", 0.0, 0.5, 3, 1.0, "long", 36)
        if old is None:
            assert new is None
            continue
        bases, after = new["selected"]
        assert after == old[1] and {v: bases[v] for v in gap_trigger.VARIANTS} == old[0]


def test_trend_is_zero_at_the_first_monitored_point(monkeypatch):
    monkeypatch.setattr(synth, "latent_ar1", lambda rng, length, phi: [0.0] * length)
    case = gap_trigger.rtm_case_b(random.Random(1), R7, 0.0, "continuous", -1.0, 2.0, 0, 1.0, "long", 36)
    start = 15 + 5 - 1
    assert case["fired_at"] == start  # a falling line fires at once
    bases, after = case["selected"]
    assert after == [2.0 - k for k in range(1, 6)] and bases["include"] == [4.0, 3.0, 2.0, 1.0, 0.0]


def test_record_from_first_point_leaves_variants_unassessed():
    unassessed, fired = {v: 0 for v in gap_trigger.VARIANTS_B}, 0
    for seed in range(150):
        case = gap_trigger.rtm_case_b(random.Random(seed), R7, 0.0, "int_1_5", 0.0, 0.0, 0, 1.0, "first_point", 36)
        if case is None:
            continue
        fired += 1
        assert case["fired_at"] >= 4 and case["selected"][0]["include"] is not None
        for v, base in case["selected"][0].items():
            unassessed[v] += base is None
    assert fired > 50 and 0 < unassessed["exclude_trigger"] < unassessed["exclude_window"] == unassessed["exclude_window_lag"]


def test_gate_fires_only_in_open_weeks():
    closed = 0
    for seed in range(120):
        case = gap_trigger.rtm_case_b(random.Random(seed), R7, 0.2, "int_1_5", 0.0, 0.0, 0, 0.25, "long", 36)
        if case is None:
            continue
        assert case["open_weeks"][case["fired_at"] // gap_trigger.POINTS_PER_WEEK]
        closed += case["open_weeks"].count(False)
    assert closed > 0


def _series(rng):
    phase = rng.choice([(5, 5), (6, 6), (10, 5), (5, 10)])
    return synth.single_case_series(rng, *phase, rng.choice([0.0, 0.6]), rng.choice([0.0, 0.1]),
                                    rng.choice([0.0, 1.0, 2.0]), rng.choice(["continuous", "int_1_5", "int_1_10"]))


def test_verdict_under_is_the_twin_for_every_candidate():
    rng = random.Random(8)
    policies = [(f, c) for f in run_b.FLOORS for c in (0.9, 0.5, 0.2)] + [(0.84, c) for c in run_b.CEILINGS] + [run_b.OPEN]
    for _ in range(70):
        baseline, treatment = _series(rng)
        tally = run_b.new_tally()
        result = run_a.assess(baseline, treatment)
        run_b.add_case(tally, baseline, treatment, result, check=True)
        n, m = len(baseline), len(treatment)
        for floor, ceiling in policies:
            twin = single_case.assess_ruling_c({"baseline": baseline, "treatment": treatment, "direction": "increase"},
                                               {**run_a.CONTROL_POLICY, "minimumNonoverlap": floor,
                                                "maximumBaselineTrend": ceiling}, run_a.CONTROL_RULE)["verdict"]
            u = run_b.under(tally, n, m, floor, ceiling)
            assert (u["effect"], u["unstable"]) == (twin == "effect_supported", twin == "baseline_unstable")


def test_tallies_give_the_twin_counts_and_8a_counts():
    cell = {"baseline": 5, "treatment": 5, "phi": 0.4, "trend": 0.1, "scale": "int_1_5", "effect": 1.0}
    _, _, tally = run_b.run_chunk(("plain", cell, 9, "exploration", 0, 120))
    old = run_a.run_chunk(("plain", cell, 9, "exploration", 0, 120))[2]
    assert {k: tally[k] for k in old} == old and tally["twin_checks"] == 2
    u = run_b.under(tally, 5, 5, *run_b.OPEN)
    assert (u["effect"], u["unstable"]) == (tally["effect_supported"], tally["baseline_unstable"])
    rng = random.Random(synth.derive_seed(9, "exploration", run_a.cell_key("plain", cell), 0))
    series = [synth.single_case_series(rng, 5, 5, 0.4, 0.1, 1.0, "int_1_5") for _ in range(120)]
    for floor, ceiling in ((0.92, 0.9), (0.84, 0.4)):
        policy = {**run_a.CONTROL_POLICY, "minimumNonoverlap": floor, "maximumBaselineTrend": ceiling}
        verdicts = [single_case.assess_ruling_c({"baseline": b, "treatment": t, "direction": "increase"}, policy,
                                                run_a.CONTROL_RULE)["verdict"] for b, t in series]
        u = run_b.under(tally, 5, 5, floor, ceiling)
        assert (u["effect"], u["unstable"]) == (verdicts.count("effect_supported"), verdicts.count("baseline_unstable"))


def test_runs_are_the_same_for_any_process_count():
    plain = {**run_b.PLAIN_GRID_B, "phases": [(6, 6)], "phis": [0.2], "trends": [0.05], "scales": ["int_1_5"],
             "effects": [0.0]}
    rtm = {"phis": [0.4], "trends": [0.05], "lags": [3]}
    tasks = (run_a.build_tasks("plain", list(run_a.plain_cells(plain)), 9, "exploration", 40, 40, 25)
             + run_a.build_tasks("rtm_b", list(run_b.rtm_cells([(R7, "int_1_5", 0.25)], [0.0], rtm)), 9, "exploration", 30, 30, 25)
             + run_a.build_tasks("d26_b", list(run_b.rtm_cells([(R7, "int_1_5", 1.0)], [1.0], rtm)), 9, "exploration", 30, 30, 25))
    one = run_b.run_tasks(tasks, 1)
    assert one == run_b.run_tasks(list(reversed(tasks)), 1) == run_b.run_tasks(tasks, 2)
    rtm_tally = one["rtm_b:effect=0.0,gate=0.25,lag=3,phi=0.4,scale=int_1_5,trend=0.05,trigger=R7_energy_decline"]["tally"]
    assert rtm_tally["include"]["cases"] == rtm_tally["unselected_include"]["cases"] == 30
    d26 = one["d26_b:effect=1.0,gate=1.0,lag=3,phi=0.4,scale=int_1_5,trend=0.05,trigger=R7_energy_decline"]["tally"]
    assert "unselected_include" not in d26 and all(d26[v]["cases"] + d26[v]["unassessed"] == 30 for v in gap_trigger.VARIANTS_B)


def test_selection_rule_order():
    def row(variant, floor, ceiling, upper, power, point=0.03):
        return {"variant": variant, "floor": floor, "ceiling": ceiling, "holds": upper <= 0.05, "worst_upper": upper,
                "worst_point": point, "power": power}
    rows = [row("include", 0.8, 0.9, 0.07, 0.30), row("exclude_trigger", 0.8, 0.9, 0.04, 0.10),
            row("exclude_window", 0.9, 0.5, 0.049, 0.20), row("exclude_window", 0.8, 0.7, 0.05, 0.20, 0.02)]
    pick = report_8b.best(rows)
    assert (pick["variant"], pick["floor"], pick["ceiling"], pick["holders"]) == ("exclude_window", 0.8, 0.7, 3)
    closest = report_8b.best([row("include", 0.8, 0.9, 0.07, 0.3), row("include", 0.9, 0.2, 0.06, 0.1)])
    assert closest["closest_only"] and closest["ceiling"] == 0.2
