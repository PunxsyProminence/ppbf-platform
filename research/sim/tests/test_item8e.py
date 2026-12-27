"""Item 8e: the made-up gyms, the two estimators of K, the scorer, the choice, the tables and the command line."""

import argparse
import itertools
import json
import math
import random
import sys
from fractions import Fraction
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import item8e  # noqa: E402
from ppbf_sim import recurrence, report_8e, run_e  # noqa: E402

CELL = {"shape": "beta", "athletes": 10, "chances": 8, "k": 5, "rate": 0.5}


@pytest.mark.parametrize("k, rate", [(1, 0.2), (1, 0.5), (2, 0.5), (5, 0.2), (5, 0.8), (50, 0.5)])
def test_true_rates_follow_the_asked_beta(k, rate):
    rng, n = random.Random(4), 20000
    drawn = sorted(run_e.true_rate(rng, "beta", k, rate) for _ in range(n))
    gap = max(abs((i + 0.5) / n - recurrence.regularized_incomplete_beta(k * rate, k * (1 - rate), x)) for i, x in enumerate(drawn))
    assert gap * math.sqrt(n) < 1.95  # Kolmogorov-Smirnov, passed by 999 of 1,000 right samplers


@pytest.mark.parametrize("shape", [0.2, 0.9, 1.5, 7, 40])
def test_gamma_draws_are_cpythons(shape):
    ours, theirs = random.Random(5), random.Random(5)
    for _ in range(2000):
        assert run_e._gamma(ours, shape) == pytest.approx(theirs.gammavariate(shape, 1), rel=1e-9)


@pytest.mark.parametrize("k, rate", list(itertools.product(run_e.GRID["ks"], run_e.GRID["rates"])))
def test_two_kinds_have_the_betas_mean_and_variance(k, rate):
    class Rigged:
        def __init__(self, u):
            self.u = u

        def random(self):
            return self.u
    high, low = (run_e.true_rate(Rigged(u), "two_kinds", k, rate) for u in (rate - 1e-9, rate))
    assert 0 < low < rate < high < 1
    assert rate * high + (1 - rate) * low == pytest.approx(rate, abs=1e-12)
    assert rate * (high - rate) ** 2 + (1 - rate) * (low - rate) ** 2 == pytest.approx(rate * (1 - rate) / (k + 1), abs=1e-12)


def test_a_gym_holds_the_asked_athletes_and_chances():
    rates, n, hits = run_e.gym(random.Random(1), {**CELL, "chances": "mixed", "athletes": 12})
    assert n == [2, 4, 8, 16, 30, 2, 4, 8, 16, 30, 2, 4] and len(rates) == len(hits) == 12
    _, n, hits = run_e.gym(random.Random(1), {**CELL, "athletes": 4000, "rate": 0.2})
    assert set(n) == {8} and abs(sum(hits) / sum(n) - 0.2) < 0.02 and max(hits) > 6


def test_the_moment_estimates_are_right_on_average():
    """Every outcome of a three-athlete gym with uneven chances, weighed by its exact probability."""
    n = [2, 3, 5]
    rate, k = Fraction(1, 5), 3  # two kinds at K 3: rates 1/5 + 4/5 * 1/2 and 1/5 * 1/2, in shares 1/5 and 4/5
    kinds = ((rate, Fraction(3, 5)), (1 - rate, Fraction(1, 10)))
    within = between = total = Fraction(0)
    for hits in itertools.product(*(range(m + 1) for m in n)):
        chance = Fraction(1)
        for m, h in zip(n, hits):
            chance *= math.comb(m, h) * sum(w * p**h * (1 - p) ** (m - h) for w, p in kinds)
        a, b = run_e.variances(n, hits)
        within, between, total = within + chance * a, between + chance * b, total + chance
    assert total == 1 and between == rate * (1 - rate) / (k + 1) and within / between == k


def test_the_moment_estimates_of_one_uneven_gym():
    """Worked out in review 8124540037 on #3110 with the formulas of actuar's ``bstraub.R``."""
    n, hits = [2, 3, 5, 8], [1, 0, 4, 3]
    assert run_e.variances(n, hits) == (Fraction(127, 560), Fraction(2969, 62160))
    assert run_e.moments(n, hits) == pytest.approx(14097 / 2969, rel=1e-15)


def test_a_between_variance_of_exactly_0_gives_no_k():
    assert run_e.variances([5, 5, 5], [1, 0, 0])[1] == 0 and run_e.moments([5, 5, 5], [1, 0, 0]) == math.inf


def test_one_athlete_is_refused():
    with pytest.raises(ValueError, match="two athletes or more"):
        run_e.moments([4], [2])


def test_no_spread_gives_no_k():
    assert run_e.variances([4, 4], [2, 2])[1] < 0
    assert run_e.moments([4, 4], [2, 2]) == run_e.likelihood([4, 4], [2, 2]) == math.inf
    assert run_e.moments([4] * 4, [0, 4, 0, 4]) == 0 and run_e.likelihood([4] * 4, [0, 4, 0, 4]) < run_e.LOWEST


def _log_likelihood(n, hits, k, rate):
    """The beta-binomial by its gamma functions, a second way to write what the search climbs."""
    a, b, g = k * rate, k * (1 - rate), math.lgamma
    return sum(g(a + h) - g(a) + g(b + m - h) - g(b) - g(k + m) + g(k) for m, h in zip(n, hits))


def test_the_likelihood_search_finds_the_top():
    rng, compared = random.Random(8), 0
    for cell in run_e.cells()[::23]:
        _, n, hits = run_e.gym(rng, cell)
        if sum(hits) in (0, sum(n)):
            continue
        found = run_e.likelihood(n, hits)
        compared += found < math.inf
        k = min(found, 1e5)
        top = max(_log_likelihood(n, hits, k, i / 400) for i in range(1, 400))
        around = [_log_likelihood(n, hits, 10 ** (e / 8), i / 100) for e in range(-8, 33) for i in range(1, 100)]
        assert top >= max(around) - 0.01, cell
        if found < 1000:  # and the top is sharp: a tenth either way is no better
            for other in (found / 1.1, found * 1.1):
                if other > 0.05:
                    assert max(_log_likelihood(n, hits, other, i / 400) for i in range(1, 400)) <= top + 1e-3, cell
    assert compared > 15


def test_the_likelihoods_k_is_exact_not_only_near():
    """All with 2 chances: the best mean is the share, and P(1 hit) = 2 m (1 - m) K / (K + 1) fits the counts exactly."""
    for none, one, both in ((30, 40, 30), (35, 45, 20), (2510, 4990, 2500), (5001, 9998, 5001)):  # the last has K 4,999
        n, share = none + one + both, (one / 2 + both) / (none + one + both)
        x = one / n / (2 * share * (1 - share))
        assert run_e.likelihood([2] * n, [0] * none + [1] * one + [2] * both) == pytest.approx(x / (1 - x), rel=2e-3)


def test_both_estimators_come_close_in_a_big_gym():
    for k in (2, 10):
        _, n, hits = run_e.gym(random.Random(3), {**CELL, "athletes": 20000, "chances": "mixed", "k": k, "rate": 0.2})
        assert run_e.moments(n, hits) == pytest.approx(k, rel=0.1) and run_e.likelihood(n, hits) == pytest.approx(k, rel=0.1)


def test_the_scorer_is_the_apps_answer_over_the_whole_domain():
    for k in (run_e.LOWEST, 0.25, 5, 200, run_e.HIGHEST):
        for rate in (1 / 1600, 0.3, 1599 / 1600):
            for n, hits in ((2, 0), (5, 5), (30, 0), (30, 13), (30, 30)):
                for p in (1e-6, 0.05, 0.3, 0.6, 0.999):
                    run_e.check_against_the_twin(k, rate, p, n, hits)
    mean, held = run_e.score(4, 0.25, 0.4, 6, 3)
    assert mean == 0.4 and held and not run_e.score(4, 0.25, 0.95, 6, 3)[1] and not run_e.score(4, 0.25, 0.01, 6, 3)[1]


def test_an_interval_holds_a_rate_only_if_the_apps_interval_does():
    a, b = 0.1 * 0.1, 0.1 * 0.9 + 5  # the case of review 8124552427 on #3110: K 0.1, gym rate 0.1, 0 hits of 5
    ends = recurrence.beta_credible_interval(a, b, 0.9)
    assert ends["lower"] > 1e-14 and 0.05 < recurrence.regularized_incomplete_beta(a, b, 1e-14) < 0.95
    assert run_e.score(0.1, 0.1, 1e-14, 5, 0)[1] is False
    for k, rate, n, hits in itertools.product((0.1, 1, 20, 500), (1 / 1600, 0.2, 0.8), (2, 8, 30), (0, 1, 2)):
        ends = recurrence.beta_credible_interval(k * rate + hits, k * (1 - rate) + (n - hits), 0.9)  # added up as the scorer does
        for end in (ends["lower"], ends["upper"]):
            for p in (0, 1, end, end - 1e-15, end + 1e-15, end - 1e-12, end + 1e-12, end * (1 - 1e-9), end * (1 + 1e-9), 1e-300, 1 - 1e-15):
                if 0 <= p <= 1:
                    assert run_e.score(k, rate, p, n, hits)[1] == (ends["lower"] <= p <= ends["upper"]), (k, rate, n, hits, p)


def test_the_check_stops_when_the_scorer_differs(monkeypatch):
    good = run_e.score
    for wrong in (lambda *a: (good(*a)[0] + 1e-9, good(*a)[1]), lambda *a: (good(*a)[0], not good(*a)[1])):
        monkeypatch.setattr(run_e, "score", wrong)
        with pytest.raises(AssertionError, match="differs from the twin"):
            run_e.check_against_the_twin(5, 0.5, 0.5, 8, 4)


def test_the_true_k_and_rate_give_the_stated_coverage():
    rng, held, n = random.Random(6), 0, 20000
    for _ in range(n):
        p = run_e.true_rate(rng, "beta", 5, 0.2)
        held += run_e.score(5, 0.2, p, 8, sum(rng.random() < p for _ in range(8)))[1]
    assert abs(held / n - 0.9) < 0.008


def test_the_tie_band_changes_no_answer_for_this_runs_policy():
    for n in range(1, max(run_e.MIXED) + 1):
        for hits in range(n + 1):
            for k in (run_e.LOWEST, run_e.HIGHEST):
                policy = run_e.policy(k, 0.5)
                assert policy["sequentialTest"] == run_e.policy(5, 0.2)["sequentialTest"]
                r = recurrence.assess_recurrence({"trials": n, "occurrences": hits}, policy)
                gap = min(abs(r["logLikelihoodRatio"] - r[b]) for b in ("upperBoundary", "lowerBoundary"))
                assert gap > 0.001 > recurrence.TIE_BAND * 10


def _score_with(monkeypatch, moments, likelihood, cell=CELL):
    monkeypatch.setattr(run_e, "moments", lambda n, h: moments)
    monkeypatch.setattr(run_e, "likelihood", lambda n, h: likelihood)
    tally, errors = run_e.new_tally(), dict.fromkeys(("own", "gym", *run_e.ARMS), 0.0)
    run_e.add_gym(tally, errors, cell, [0.25, 0.75], [4, 4], [0, 4], 2)
    return tally, errors


def test_each_k_is_counted_once_and_held_to_the_domain(monkeypatch):
    fields = ("under", "near", "over", "none", "high", "low")
    for k, want in ((0.0, "under low"), (2.49, "under"), (2.5, "near"), (10, "near"), (10.1, "over"), (501, "over high"), (math.inf, "over none")):
        tally, _ = _score_with(monkeypatch, k, 5)
        assert {f for f in fields if tally[f"{f}_moments"]} == set(want.split()), k
        assert {f for f in fields if tally[f"{f}_likelihood"]} == {"near"}
    used = []
    good = run_e.score
    monkeypatch.setattr(run_e, "score", lambda k, *a: used.append(k) or good(k, *a))
    _score_with(monkeypatch, 0.0, math.inf)
    assert {0.1, 500, 5, 1.25, 20} == set(used)


def test_errors_are_squared_distances_from_the_true_rate(monkeypatch):
    tally, errors = _score_with(monkeypatch, 4, 5)
    assert (tally["gyms"], tally["flat"], tally["athletes"]) == (1, 0, 2)
    assert errors["own"] == pytest.approx(2 * 0.25**2) and errors["gym"] == pytest.approx(2 * 0.25**2)
    assert errors["moments"] == pytest.approx(0)  # (4 * 0.5 + 0) / 8 = 0.25, the true rate
    assert errors["true"] == errors["likelihood"] == pytest.approx(2 * (2.5 / 9 - 0.25) ** 2)


def test_errors_in_an_uneven_gym(monkeypatch):
    monkeypatch.setattr(run_e, "gym", lambda rng, cell: ([0.4, 0.2], [2, 8], [1, 2]))  # 3 of 10, own shares 0.5 and 0.25
    _, tally = run_e.run_chunk((CELL, 1, "test", 0, 2))
    assert tally["error_own"] == round(2e9 * (0.1**2 + 0.05**2)) and tally["error_gym"] == round(2e9 * (0.1**2 + 0.1**2))
    assert tally["error_true"] == round(2e9 * ((2.5 / 7 - 0.4) ** 2 + (3.5 / 13 - 0.2) ** 2))  # (5 * 0.3 + hits) / (5 + n)


def test_each_k_has_its_own_coverage_and_error():
    """Two athletes with 2 and 8 chances and 1 and 2 hits, so the gym's share is 0.3; K 5, so K / 4 is 1.25 and K x 4 is 20."""
    truth = [0.12, 0.5]
    tally, errors = run_e.new_tally(), dict.fromkeys(("own", "gym", *run_e.ARMS), 0.0)
    run_e.add_gym(tally, errors, CELL, truth, [2, 8], [1, 2])
    seen = set()
    for arm, k in (("true", 5), ("quarter", 1.25), ("four_times", 20)):
        spans = [recurrence.beta_credible_interval(k * 0.3 + h, k * (1 - 0.3) + (n - h), 0.9) for n, h in ((2, 1), (8, 2))]
        assert tally[f"held_{arm}"] == sum(s["lower"] <= p <= s["upper"] for s, p in zip(spans, truth)), arm
        assert errors[arm] == pytest.approx(sum(((k * 0.3 + h) / (k + n) - p) ** 2 for (n, h), p in zip(((2, 1), (8, 2)), truth)))
        seen.add(tally[f"held_{arm}"])
    assert seen == {0, 1, 2}


def test_a_gym_with_only_hits_or_misses_is_counted_and_not_scored():
    for hits in ([0, 0], [4, 4]):
        tally, errors = run_e.new_tally(), {}
        run_e.add_gym(tally, errors, CELL, [0.1, 0.1], [4, 4], hits)
        assert tally == {**run_e.new_tally(), "gyms": 1, "flat": 1}


def test_results_do_not_depend_on_order_or_processes_and_chunks_differ():
    tasks = item8e.build_tasks("exploration", True)
    one = run_e.run_tasks(tasks, 1)
    assert one == run_e.run_tasks(list(reversed(tasks)), 1) == run_e.run_tasks(tasks, 2)
    assert len(one) == 16 and {r["tally"]["gyms"] for r in one} == {20}
    cell, seed, split, chunk, gyms = tasks[0]
    for other in ((cell, seed, split, chunk + 1, gyms), (cell, seed, "other", chunk, gyms), (cell, seed + 1, split, chunk, gyms)):
        assert run_e.run_chunk(tasks[0])[1] != run_e.run_chunk(other)[1]
    assert all(report_8e.adds_up(r["tally"], r["cell"]["athletes"]) for r in one)


def test_five_athletes_of_each_chunks_first_gym_meet_the_twin(monkeypatch):
    asked = []
    monkeypatch.setattr(run_e, "check_against_the_twin", lambda *a: asked.append(a))
    run_e.run_chunk((CELL, 1, "test", 0, 3))
    assert len(asked) == 5 * len(run_e.ARMS)
    gyms = iter([([0.1] * 6, [4] * 6, [0] * 6), ([0.1] * 6, [4] * 6, [1] * 6), ([0.1] * 6, [4] * 6, [2] * 6)])
    monkeypatch.setattr(run_e, "gym", lambda rng, cell: next(gyms))
    asked.clear()
    run_e.run_chunk((CELL, 1, "test", 0, 3))  # the first gym has only misses, so the second is checked
    assert len(asked) == 5 * len(run_e.ARMS) and {a[4] for a in asked} == {1}


def test_the_full_run_is_the_pre_registered_one():
    assert run_e.GRID == {"shapes": ["beta", "two_kinds"], "athletes": [10, 20, 40, 80], "chances": [5, 8, 12, 20, "mixed"],
                          "ks": [1, 2, 5, 10, 20, 50], "rates": [0.2, 0.5, 0.8]}
    assert (run_e.LOWEST, run_e.HIGHEST, run_e.MASS, run_e.FACTOR, report_8e.RECOVERABLE) == (0.1, 500, 0.9, 2, 0.9)
    assert run_e.MIXED == (2, 4, 8, 16, 30) and sum(run_e.MIXED) == 60
    assert item8e.SEEDS == {"benchmark": 2026122720, "exploration": 2026122721, "holdout": 2026122722}
    text = (item8e.OUT / "PREREGISTRATION.md").read_text(encoding="utf-8")
    for split, seed in (*item8e.SEEDS.items(), ("tiny-holdout", item8e.TINY_SEED)):
        assert any(f"`{split}`" in line and str(seed) in line for line in text.splitlines()), split
    keys = set()
    for split, count in (("exploration", 720), ("holdout", 360)):
        tasks = item8e.build_tasks(split, False)
        assert len(tasks) == count * 20 and {t[4] for t in tasks} == {100}
        assert {t[1:3] for t in tasks} == {(item8e.SEEDS[split], split)}
        keys |= {(json.dumps(t[0], sort_keys=True), *t[1:4]) for t in tasks}
    assert len(keys) == 1080 * 20
    assert all(not set(run_e.TINY_GRID[f]) & set(run_e.GRID[f]) for f in ("athletes", "ks", "rates"))  # trials show no real cell
    assert {c["shape"] for c in run_e.cells(item8e.plan("holdout", False)["grid"])} == {"beta"}


def test_the_last_chunk_holds_what_is_left():
    assert [t[4] for t in run_e.build_tasks([CELL], 1, "test", 25, 10)] == [10, 10, 5]


def _record(shape="beta", athletes=10, chances=5, k=5, rate=0.5, moments=50, likelihood=60, **more):
    tally = {**run_e.new_tally(), "gyms": 100, "flat": 10, "athletes": 90 * athletes}
    for e, near in (("moments", moments), ("likelihood", likelihood)):
        tally.update({f"near_{e}": near, f"over_{e}": 90 - near})
    return {"cell": {"shape": shape, "athletes": athletes, "chances": chances, "k": k, "rate": rate}, "tally": {**tally, **more}}


def test_the_pick_is_the_higher_mean_share_in_part_1():
    records = [_record(moments=60, likelihood=50), _record(k=10, moments=40, likelihood=55),
               _record(shape="two_kinds", moments=90, likelihood=0)]
    chosen = report_8e.select(records)
    assert chosen == {"pick": "likelihood", "near": {"moments": 0.5, "likelihood": 0.525}}
    assert report_8e.select([_record(moments=50, likelihood=50)])["pick"] == "moments"
    assert report_8e.confirm(chosen, records)["result"] == "CONFIRMED"
    assert report_8e.confirm(chosen, records)["ahead"] == pytest.approx(0.025)
    assert report_8e.verdict(report_8e.confirm(chosen, records)) == "likelihood CONFIRMED, ahead by 2.50 points"
    for ahead, words in ((-0.0312, "behind by 3.12"), (1e-6, "ahead by less than 0.01"), (-1e-6, "behind by less than 0.01"), (0, "ahead by 0.00")):
        assert report_8e.verdict({"pick": "moments", "result": "X", "ahead": ahead}) == f"moments X, {words} points"
    for moments in (60, 61):  # level, or behind
        assert report_8e.confirm(chosen, [_record(moments=moments, likelihood=60)])["result"] == "FAILED"


def test_the_tables_put_each_number_under_its_own_heading(tmp_path):
    grid = {"shapes": ["beta", "two_kinds"], "athletes": [10, 20], "chances": [5], "ks": [2, 20], "rates": [0.2, 0.5]}
    records = []
    for shape, athletes, k, rate in itertools.product(grid["shapes"], grid["athletes"], grid["ks"], grid["rates"]):
        near = 90 if athletes == 20 and shape == "beta" else 40 + (k == 20) * 20 + (rate == 0.5) * 6
        n = 90 * athletes
        errors = {f"error_{a}": n * (i + 1) ** 2 * 10**5 for i, a in enumerate(("own", "gym", *run_e.ARMS))}
        held = {f"held_{a}": n * (90 - 10 * i) // 100 for i, a in enumerate(run_e.ARMS)}
        records.append(_record(shape, athletes, 5, k, rate, near, 30, none_moments=0, none_likelihood=20, high_likelihood=7, **errors, **held))
    doc = {"results": records, "grid": grid, "pins": {"head": "abc"}}
    assert all(report_8e.adds_up(r["tally"], r["cell"]["athletes"]) for r in records)
    report_8e.write_tables(tmp_path, doc, report_8e.confirm(report_8e.select(records), report_8e.pick(records, shape="beta")))
    text = (tmp_path / "tables.md").read_text(encoding="utf-8")
    assert "Picked on part 1: **moments**" in text and "Hold-out: **moments CONFIRMED, ahead by 41.50 points**; near in 71.5 (moments), 30.0 (likelihood)." in text
    beta, two = report_8e.SHAPES.values()
    assert f"| {beta} | likelihood | 30.0 | 0.0 | 60.0 | 10.0 | 30.0 | 7.0 | 0.0 |" in text
    assert f"| {two} | moments | 53.0 | 0.0 | 37.0 | 10.0 | 10.0 | 0.0 | 0.0 |" in text
    part = text.split(f"## Near the true K: moments, {beta}")[1].split("## ")[0]
    assert "| athletes | chances each | K 2 | K 20 | mean | recoverable |" in part
    assert "| 10 | 5 | 40.0 | 60.0 | 53.0 | no |" in part and "| 20 | 5 | 90.0 | 90.0 | 90.0 | yes |" in part
    part = text.split(f"## Near the true K: moments, {two}")[1].split("## ")[0]
    assert "ecoverable" not in part and "| 10 | 5 | 40.0 | 60.0 | 53.0 |\n" in part
    errors, held = (text.split(f"{h}: {two}")[1].split("## ")[0] for h in ("rates are off", "holds the true rate"))
    assert "|  | own share only | gym's share only | moments | likelihood | true K | true K / 4 | true K x 4 |" in errors
    for name in ("10 athletes, 5 chances", "K 20", "all"):
        assert f"| {name} | 1.0 | 2.0 | 3.0 | 4.0 | 5.0 | 6.0 | 7.0 |" in errors
        assert f"| {name} | 90.0 | 80.0 | 70.0 | 60.0 | 50.0 |" in held
    report_8e.write_tables(tmp_path, doc)
    assert "Hold-out" not in (tmp_path / "tables.md").read_text(encoding="utf-8")


def test_the_mean_error_is_taken_before_the_root(tmp_path):
    grid = {"shapes": ["beta"], "athletes": [10], "chances": [5], "ks": [2], "rates": [0.2, 0.5]}
    records = [_record(k=2, rate=rate, error_own=900 * e) for rate, e in ((0.2, 10**7), (0.5, 7 * 10**7))]
    report_8e.write_tables(tmp_path, {"results": records, "grid": grid, "pins": {"head": "abc"}})
    assert "| all | 20.0 |" in (tmp_path / "tables.md").read_text(encoding="utf-8")  # root of the mean of 0.01 and 0.07


@pytest.mark.parametrize("change", [
    {"gyms": 9, "flat": 10}, {"flat": 11}, {"athletes": 899}, {"near_moments": 51}, {"near_likelihood": -1}, {"flat": 10.0}, {"flat": True},
    {"none_moments": 30, "high_moments": 11}, {"low_likelihood": 1}, {"low_likelihood": False}, {"held_true": 901}, {"error_own": 900 * 10**9 + 1}, {"other": 1}])
def test_a_tally_no_run_can_write_is_refused(change):
    good = _record()["tally"]
    assert report_8e.adds_up(good, 10) and not report_8e.adds_up({**good, **change}, 10)


def test_a_tally_without_a_field_is_refused():
    good = _record()["tally"]
    assert not report_8e.adds_up({key: v for key, v in good.items() if key != "low_moments"}, 10)


@pytest.fixture
def tiny(monkeypatch, tmp_path):
    monkeypatch.setattr(item8e, "pins", lambda: {"head": "test", "code": ["same"]})  # the real one runs this suite
    return lambda *command: item8e.main(["--tiny", "--out", str(tmp_path), *command])


def test_every_command_runs_on_a_tiny_grid_and_refuses_what_it_should(tiny, tmp_path):
    for command in ("select", "confirm", "report"):
        with pytest.raises(SystemExit, match="make it first"):
            tiny(command)
    for command in ("benchmark", "explore", "report", "select", "confirm", "report"):
        tiny(command)
    doc, held, selection, confirmation = (json.loads((tmp_path / f"{n}.json").read_text())
                                          for n in ("exploration", "holdout", "selection", "confirmation"))
    assert (doc["split"], doc["master_seed"], len(doc["results"])) == ("tiny-exploration", 2026122723, 16)
    assert (held["split"], len(held["results"])) == ("tiny-holdout", 8)
    assert selection["pick"] == confirmation["pick"] and confirmation["result"] in ("CONFIRMED", "FAILED")
    assert "Hold-out: **" in (tmp_path / "tables.md").read_text()
    for name, wrong in (("selection", {"pick": "x"}), ("selection", {"exploration_sha256": "0"}), ("confirmation", {"ahead": 1})):
        kept = (tmp_path / f"{name}.json").read_text()
        (tmp_path / f"{name}.json").write_text(json.dumps({**json.loads(kept), **wrong}))
        with pytest.raises(SystemExit, match=f"{name}.json is not what the rule gives"):
            tiny("report")
        (tmp_path / f"{name}.json").write_text(kept)
    for command, message in (("explore", "made once"), ("select", "selection is closed"), ("confirm", "used once")):
        with pytest.raises(SystemExit, match=message):
            tiny(command)
    (tmp_path / "holdout.json").rename(tmp_path / "away")
    with pytest.raises(SystemExit, match="holdout.json is missing"):
        tiny("report")
    (tmp_path / "away").rename(tmp_path / "holdout.json")
    (tmp_path / "confirmation.json").unlink()
    tiny("confirm")  # an earlier confirm that stopped after the run: the same hold-out file, not a new one
    assert json.loads((tmp_path / "holdout.json").read_text()) == held
    assert json.loads((tmp_path / "confirmation.json").read_text()) == confirmation


@pytest.mark.parametrize("split, commands", [("exploration", ("select", "confirm", "report")), ("holdout", ("confirm", "report"))])
def test_a_wrong_result_file_is_refused(tiny, tmp_path, split, commands):
    for command in ("explore", "select", "confirm"):
        tiny(command)
    (tmp_path / "confirmation.json").unlink()
    held = (tmp_path / "holdout.json").read_text()
    path = tmp_path / f"{split}.json"
    doc = json.loads(path.read_text())
    first, *others = doc["results"]
    broken = {**first, "tally": {**first["tally"], "flat": -1}}
    fewer = {**first, "tally": {**first["tally"], "gyms": 10}}
    for change, message in (({"master_seed": 1}, "master_seed differ"), ({"gyms": 2000}, "gyms differ"),
                            ({"results": others}, "pre-registered cells"), ({"results": [first, first, *others]}, "pre-registered cells"),
                            ({"results": [fewer, *others]}, "all its gyms"), ({"results": [broken, *others]}, "do not add up"),
                            ({"pins": {"head": "abc", "code": ["other"]}}, "of abc")):
        path.write_text(json.dumps({**doc, **change}))
        for command in commands:
            if command == "select":
                (tmp_path / "holdout.json").unlink()
            with pytest.raises(SystemExit, match=message):
                tiny(command)
            (tmp_path / "holdout.json").write_text(path.read_text() if split == "holdout" else held)


def test_confirm_refuses_a_selection_the_rule_does_not_make(tiny, tmp_path):
    tiny("explore")
    tiny("select")
    good = json.loads((tmp_path / "selection.json").read_text())
    other = {"moments": "likelihood", "likelihood": "moments"}[good["pick"]]
    for change in ({"pick": other}, {"exploration_sha256": "0"}, {"near": {}}):
        (tmp_path / "selection.json").write_text(json.dumps({**good, **change}))
        for command in ("confirm", "report"):
            with pytest.raises(SystemExit, match="not what the rule gives"):
                tiny(command)
    assert not (tmp_path / "holdout.json").exists()


def test_every_step_pins_the_code(tmp_path, monkeypatch):
    asked = []
    monkeypatch.setattr(item8e, "pins", lambda: asked.append(1) or {"head": "test", "code": ["same"]})
    for command, most in (("explore", 1), ("select", 1), ("confirm", 2), ("report", 1)):
        item8e.main(["--tiny", "--out", str(tmp_path), command])
        assert len(asked) == most, command
        asked.clear()


@pytest.mark.parametrize("command", ["select", "report"])
def test_a_full_step_needs_the_committed_exploration(command, monkeypatch, tmp_path):
    def refuse(path):
        raise SystemExit(f"asked for {path}")
    monkeypatch.setattr(item8e, "OUT", tmp_path)
    monkeypatch.setattr(item8e.item8c, "require_committed", refuse)
    with pytest.raises(SystemExit, match="asked for research/sim/results/item8e/exploration.json"):
        item8e.main([command])


def test_a_full_confirm_needs_the_committed_files(monkeypatch, tmp_path):
    asked = []

    def committed(path):
        asked.append(path.split("/")[-1])
        if len(asked) == 2:
            raise SystemExit("stop")
    monkeypatch.setattr(item8e, "OUT", tmp_path)
    monkeypatch.setattr(item8e.item8c, "require_committed", committed)
    (tmp_path / "selection.json").write_text("{}")
    with pytest.raises(SystemExit, match="stop"):
        item8e.main(["confirm"])
    assert asked == ["exploration.json", "selection.json"]


def test_a_run_and_a_benchmark_pin_the_code_and_use_the_processes_asked_for(monkeypatch, tmp_path):
    asked = []
    monkeypatch.setattr(item8e, "pins", lambda: asked.append("pins") or {"head": "pinned", "code": []})
    monkeypatch.setattr(run_e, "run_tasks", lambda tasks, processes: asked.append(processes) or [])
    monkeypatch.setattr(run_e, "benchmark", lambda *args: asked.append(args) or [])
    for command in (["explore", "--processes", "3"], ["benchmark", "--processes", "1,6"]):
        item8e.main(["--tiny", "--out", str(tmp_path), *command])
    assert asked == ["pins", 3, "pins", ([1, 6], 2026122723, 20, 10, run_e.TINY_GRID)]
    for name in ("exploration", "benchmark"):
        assert json.loads((tmp_path / f"{name}.json").read_text())["pins"]["head"] == "pinned"


def test_a_full_run_uses_its_own_splits_seed(monkeypatch, tmp_path):
    seen = []
    monkeypatch.setattr(item8e, "OUT", tmp_path)
    monkeypatch.setattr(item8e, "pins", lambda: {})
    monkeypatch.setattr(run_e, "run_tasks", lambda tasks, processes: seen.append((len(tasks), tasks[0][1:3])) or [])
    for split in ("exploration", "holdout"):
        item8e.run(split, argparse.Namespace(out=tmp_path, tiny=False, processes=1))
    assert seen == [(14400, (2026122721, "exploration")), (7200, (2026122722, "holdout"))]


def test_the_benchmark_projects_the_whole_of_explore(monkeypatch):
    clock, cells = [0.0], []

    def fake(tasks, processes):
        assert len(tasks) == processes == 2 and {t[4] for t in tasks} == {10}
        cells.append(tasks[0][0])
        clock[0] += 3.0
    monkeypatch.setattr(run_e, "run_tasks", fake)
    monkeypatch.setattr(run_e.time, "perf_counter", lambda: clock[0])
    # 20 gyms in 3 s on 2 processes; 720 cells of 1,000 gyms.
    assert run_e.benchmark([2], 1, 1000, 10) == [{"processes": 2, "projected_minutes": 720 * 1000 * 3 / 20 / 60}]
    assert cells == [c for c in run_e.cells() if c["k"] == 5 and c["rate"] == 0.5] and len(cells) == 40
    cells.clear()
    run_e.benchmark([2], 1, 1000, 10, run_e.TINY_GRID)
    assert len(cells) == 8 and not any(c in run_e.cells() for c in cells)


def test_a_trial_never_writes_among_the_real_results(tmp_path):
    for argv in (["--tiny", "explore"], ["--out", str(tmp_path), "explore"], ["--tiny", "--out", str(item8e.SIM), "explore"]):
        with pytest.raises(SystemExit, match="--tiny"):
            item8e.main(argv)


@pytest.mark.parametrize("argv", [["explore", "--processes", "0"], ["confirm", "--processes", "-1"], ["benchmark", "--processes", "1,0"]])
def test_a_process_count_below_one_is_refused(argv, tmp_path, capsys):
    with pytest.raises(SystemExit):
        item8e.main(["--tiny", "--out", str(tmp_path), *argv])
    assert "at least 1 process is needed" in capsys.readouterr().err


def test_the_pins_need_committed_files_and_hash_the_code(monkeypatch):
    asked = []
    monkeypatch.setattr(item8e.item8c, "require_committed", asked.append)
    monkeypatch.setattr(item8e.item8a, "pins", lambda: {"head": "h"})
    monkeypatch.setattr(item8e.item8a, "_git", lambda *args: args[-1])
    pinned = item8e.pins()
    assert pinned["head"] == "h" and pinned["code"] == ["HEAD:research/sim/ppbf_sim", *(f"HEAD:{p}" for p in asked)]
    assert [p.split("/")[-1] for p in asked] == ["item8a.py", "item8c.py", "item8e.py", "PREREGISTRATION.md"]
