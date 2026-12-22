"""Item 8a: the generator, the gap-trigger process and the run machinery, on tiny grids (seconds, CI-safe)."""

import random
from math import isclose

from ppbf_sim import gap_trigger, report_8a, run_a, single_case, synth


def _lag1(series):
    n = len(series)
    mean = sum(series) / n
    var = sum((x - mean) ** 2 for x in series) / n
    return sum((series[i] - mean) * (series[i + 1] - mean) for i in range(n - 1)) / (n * var), var


def test_seed_derivation_is_fixed_and_cell_specific():
    assert synth.derive_seed(1, "exploration", "plain:a", 0) == synth.derive_seed(1, "exploration", "plain:a", 0)
    assert synth.derive_seed(1, "exploration", "plain:a", 0) != synth.derive_seed(1, "confirmation-8a", "plain:a", 0)
    # Pinned so a change to the derivation cannot pass silently.
    assert synth.derive_seed(2026122201, "exploration", "x", 0) == int.from_bytes(
        __import__("hashlib").sha256(b"2026122201|exploration|x|0").digest()[:8], "big")


def test_ar1_has_unit_variance_and_the_asked_autocorrelation():
    for phi in (0.0, 0.4, 0.6):
        rho, var = _lag1(synth.latent_ar1(random.Random(7), 40000, phi))
        assert abs(rho - phi) < 0.03 and abs(var - 1) < 0.05


def test_scales_make_ties_inside_their_range():
    rng = random.Random(3)
    values = [synth.to_scale(synth.normal(rng), "int_1_5") for _ in range(2000)]
    assert set(values) <= {1, 2, 3, 4, 5} and len(set(values)) == 5
    assert synth.to_scale(0.37, "continuous") == 0.37
    assert synth.to_scale(-9, "int_1_10") == 1 and synth.to_scale(9, "int_1_10") == 10


def test_effect_and_trend_land_where_asked():
    flat = synth.single_case_series(random.Random(5), 5, 5, 0.0, 0.0, 0.0, "continuous")
    stepped = synth.single_case_series(random.Random(5), 5, 5, 0.0, 0.0, 2.0, "continuous")
    assert stepped[0] == flat[0] and all(isclose(a + 2.0, b) for a, b in zip(flat[1], stepped[1]))
    tilted = synth.single_case_series(random.Random(5), 5, 5, 0.0, 0.1, 0.0, "continuous")
    assert isclose(tilted[0][0] - flat[0][0], -0.45) and isclose(tilted[1][4] - flat[1][4], 0.45)


def test_triggers_fire_on_the_rules_own_edges():
    assert gap_trigger.fires("R1_readiness_falling", [4] * 6 + [3] * 6)
    assert not gap_trigger.fires("R1_readiness_falling", [4] * 6 + [3] * 5 + [4])
    assert gap_trigger.fires("R7_energy_decline", [4] * 12 + [3, 3, 3])
    assert not gap_trigger.fires("R7_energy_decline", [4] * 12 + [3, 3, 4])


def test_baseline_variants_drop_the_points_the_rule_read():
    values = list(range(40))  # value = index
    bases = gap_trigger.baselines(values, 30, "R7_energy_decline", 0, 5)
    assert bases["include"] == [26, 27, 28, 29, 30]
    assert bases["exclude_trigger"] == [23, 24, 25, 26, 27]  # 28-30 fired
    assert bases["exclude_window"] == [11, 12, 13, 14, 15]  # 16-30 read
    lagged = gap_trigger.baselines(values, 30, "R1_readiness_falling", 3, 5)
    assert lagged["exclude_trigger"] == [23, 24, 31, 32, 33]  # 25-30 fired; lag points kept
    assert gap_trigger.baselines(values, 12, "R7_energy_decline", 0, 5)["exclude_window"] is None


def test_null_gap_trigger_selects_low_points():
    rng = random.Random(11)
    include = window = 0.0
    cases = 0
    while cases < 150:
        case = gap_trigger.gap_trigger_case(rng, "R7_energy_decline", 0.0, "int_1_5", 0.0, 0, 5, 5, 36)
        if case is None:
            continue
        bases, after = case
        include += sum(bases["include"]) / 5
        window += sum(bases["exclude_window"]) / 5
        cases += 1
    assert include / cases < window / cases - 0.2  # regression to the mean is present in the null


def test_tallies_are_the_same_for_any_process_count_and_rerun():
    grid = {"phases": [(5, 5)], "phis": [0.4], "trends": [0.0], "scales": ["int_1_5"], "effects": [0.0, 1.0]}
    rtm = {"triggers": ["R1_readiness_falling"], "phis": [0.2], "scales": ["int_1_5"], "effects": [0.0], "lags": [0]}
    tasks = (run_a.build_tasks("plain", list(run_a.plain_cells(grid)), 9, "exploration", 60, 40, 25)
             + run_a.build_tasks("rtm", list(run_a.rtm_cells(rtm)), 9, "exploration", 30, 30, 25))
    one = run_a.run_tasks(tasks, 1)
    assert one == run_a.run_tasks(list(reversed(tasks)), 1) == run_a.run_tasks(tasks, 2)
    null = one["plain:baseline=5,effect=0.0,phi=0.4,scale=int_1_5,treatment=5,trend=0.0"]["tally"]
    assert null["cases"] == 60 and sum(null[v] for v in run_a.VERDICTS) == 60
    for tally in (null, one["plain:baseline=5,effect=1.0,phi=0.4,scale=int_1_5,treatment=5,trend=0.0"]["tally"]):
        # The exclusive-or tallied directly equals the one recovered from the aggregates, and it
        # counts at least every SCD_TESTS_DISAGREE case.
        assert tally["effects_differ"] == report_8a.effects_differ(tally) >= tally["disagree"]
    assert one["rtm:effect=0.0,lag=0,phi=0.2,scale=int_1_5,trigger=R1_readiness_falling"]["tally"]["include"]["cases"] == 30


def test_control_is_the_approved_bar_with_open_floors():
    single_case.assert_dual_criterion_rule(run_a.CONTROL_RULE)
    single_case.assert_single_case_design_policy(run_a.CONTROL_POLICY)
    assert run_a.CONTROL_RULE == {"baselinePoints": 5, "afterPoints": 5, "shiftSd": 0.25, "alpha": 0.05,
                                  "immediacyFirstPoints": 3, "baselineTrendScreenMaxNap": 0.85}
    # At 5 v 5 with no ties the exact test alone needs NAP >= 21/25 (OD-2026-12-20-004 D2 fact check).
    assert single_case.exact_mann_whitney_p(5, 5, 21) <= 0.05 < single_case.exact_mann_whitney_p(5, 5, 20)


def test_wilson_interval():
    low, high = run_a.wilson(50, 1000)
    assert isclose(low, 0.03813, abs_tol=1e-4) and isclose(high, 0.06531, abs_tol=1e-4)
    assert run_a.wilson(0, 0) == (None, None)
