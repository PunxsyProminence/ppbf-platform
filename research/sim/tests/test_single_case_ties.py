"""Exact conditional Mann-Whitney p with ties: the twin against brute force."""

from itertools import combinations
from math import isclose

from ppbf_sim import single_case as sc


def _brute_force(baseline, treatment, direction):
    sign = -1 if direction == "decrease" else 1
    pooled = list(baseline) + list(treatment)

    def u_of(b, t):
        u = 0.0
        for x in b:
            for y in t:
                d = sign * (y - x)
                u += 1 if d > 0 else 0.5 if d == 0 else 0
        return u

    observed = u_of(baseline, treatment)
    total = atleast = 0
    for chosen in combinations(range(len(pooled)), len(treatment)):
        t = [pooled[i] for i in chosen]
        b = [pooled[i] for i in range(len(pooled)) if i not in chosen]
        total += 1
        atleast += u_of(b, t) >= observed
    return atleast / total


COUNTEREXAMPLE = ([0.5, 0.5, 1, 0.5, 0.5], [0.5, 0.5, 0, 0, 0], "decrease")


def test_counterexample_is_15_over_252_not_the_untied_12_over_252():
    assert sc.nonoverlap_of_all_pairs(*COUNTEREXAMPLE)["improvedPairs"] == 21
    assert isclose(sc.exact_mann_whitney_p(5, 5, 21), 12 / 252, rel_tol=1e-12)
    assert isclose(sc.exact_conditional_mann_whitney_p(*COUNTEREXAMPLE), 15 / 252, rel_tol=1e-12)


def test_matches_brute_force_with_ties():
    cases = [
        COUNTEREXAMPLE,
        ([1, 2, 2, 3], [2, 3, 3, 4, 4], "increase"),
        ([3, 3, 3], [3, 1, 1], "decrease"),
        ([0, 0, 1, 1, 2], [0, 1, 2, 2], "increase"),
        ([5, 4, 4, 5], [1, 4, 2, 1, 1, 4], "decrease"),
    ]
    for b, t, d in cases:
        assert isclose(sc.exact_conditional_mann_whitney_p(b, t, d), _brute_force(b, t, d), rel_tol=1e-12)


def test_all_tied_is_one_and_empty_is_one():
    assert sc.exact_conditional_mann_whitney_p([2] * 4, [2] * 5, "decrease") == 1
    assert sc.exact_conditional_mann_whitney_p([], [1, 2], "decrease") == 1


def test_no_ties_equals_untied_exact():
    for b, t in [([1, 2, 3, 4, 5], [6, 7, 8, 9, 10]), ([6, 7, 8, 9, 10], [1, 2, 3, 4, 5]),
                 ([1, 6, 2, 7], [3, 8, 4, 9, 5])]:
        u = sc.nonoverlap_of_all_pairs(b, t, "increase")["improvedPairs"]
        assert isclose(sc.exact_conditional_mann_whitney_p(b, t, "increase"),
                       sc.exact_mann_whitney_p(len(b), len(t), u), rel_tol=1e-12)


def test_symmetry_negate_and_flip_direction():
    b, t, _ = COUNTEREXAMPLE
    assert isclose(sc.exact_conditional_mann_whitney_p([-x for x in b], [-x for x in t], "increase"),
                   sc.exact_conditional_mann_whitney_p(b, t, "decrease"), rel_tol=1e-12)
