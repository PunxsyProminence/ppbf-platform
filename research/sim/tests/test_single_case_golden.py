"""The Python twins must give the TypeScript's answers on every golden vector.

Run from the repository root:  python3 -m pytest research/sim
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SIM_ROOT))

from ppbf_sim import single_case as sc  # noqa: E402

GOLDEN_FILE = SIM_ROOT / "golden" / "single_case_verdicts.json"


def _decode(obj):
    if set(obj) == {"$nonFinite"}:
        return float(obj["$nonFinite"].replace("Infinity", "inf"))
    return obj


GOLDEN = json.loads(GOLDEN_FILE.read_text(encoding="utf-8"), object_hook=_decode)
RELATIVE = GOLDEN["tolerance"]["relative"]
ABSOLUTE = GOLDEN["tolerance"]["absolute"]


def _series(a):
    return a["baseline"], a["treatment"], a["direction"]


TWINS = {
    "kendallTau": lambda a: sc.kendall_tau(a["values"]),
    "nonoverlapOfAllPairs": lambda a: sc.nonoverlap_of_all_pairs(*_series(a)),
    "tauU": lambda a: sc.tau_u(*_series(a)),
    "exactMannWhitneyP": lambda a: sc.exact_mann_whitney_p(a["baselineSize"], a["treatmentSize"], a["improvedPairs"]),
    "exactConditionalMannWhitneyP": lambda a: sc.exact_conditional_mann_whitney_p(*_series(a)),
    "binomialUpperTail": lambda a: sc.binomial_upper_tail(a["successes"], a["trials"]),
    "assessSingleCaseDesign": lambda a: sc.assess_single_case_design(a, a["policy"]),
    "conservativeDualCriterion": lambda a: sc.conservative_dual_criterion(*_series(a), a["rule"]),
    "assessRulingC": lambda a: sc.assess_ruling_c(a, a["policy"], a["rule"]),
}


def _mismatch(expected, actual, where="$"):
    """None when equal: exact for words, flags, nulls and shape; tolerance for numbers."""
    if isinstance(expected, bool) or expected is None or isinstance(expected, str):
        return None if (type(actual) is type(expected) and actual == expected) else f"{where}: {actual!r} != {expected!r}"
    if isinstance(expected, (int, float)):
        if isinstance(actual, bool) or not isinstance(actual, (int, float)):
            return f"{where}: {actual!r} is not a number"
        if math.isclose(actual, expected, rel_tol=RELATIVE, abs_tol=ABSOLUTE):
            return None
        return f"{where}: {actual!r} != {expected!r}"
    if isinstance(expected, list):
        if not isinstance(actual, list) or len(actual) != len(expected):
            return f"{where}: {actual!r} != {expected!r}"
        for i, (e, a) in enumerate(zip(expected, actual)):
            found = _mismatch(e, a, f"{where}[{i}]")
            if found:
                return found
        return None
    if isinstance(expected, dict):
        if not isinstance(actual, dict) or set(actual) != set(expected):
            return f"{where}: keys {sorted(actual) if isinstance(actual, dict) else actual!r} != {sorted(expected)}"
        for key in expected:
            found = _mismatch(expected[key], actual[key], f"{where}.{key}")
            if found:
                return found
        return None
    return f"{where}: unexpected golden value {expected!r}"


def test_every_golden_function_has_a_twin():
    assert {c["fn"] for c in GOLDEN["cases"]} <= set(TWINS)


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=[c["id"] for c in GOLDEN["cases"]])
def test_twin_matches_golden(case):
    twin = TWINS[case["fn"]]
    if "error" in case:
        with pytest.raises(TypeError) as raised:
            twin(case["input"])
        assert str(raised.value) == case["error"]
        return
    assert _mismatch(case["expected"], twin(case["input"])) is None


def test_the_comparison_itself_catches_drift():
    # A comparison that passes everything proves nothing.
    assert _mismatch({"verdict": "effect"}, {"verdict": "no_effect"})
    assert _mismatch(0.05, 0.0500001)
    assert _mismatch(True, 1)
    assert _mismatch(["A", "B"], ["B", "A"])
    assert _mismatch({"a": 1}, {"a": 1, "b": 2})
    assert _mismatch(None, 0)
    assert _mismatch(0.1, 0.1 + 1e-15) is None


def test_whole_float_counts_behave_as_integers():
    # JavaScript has one number type, so a rule or size of 3.0 is 3 (ChatGPT review F2).
    rule = {"baselinePoints": 5, "afterPoints": 5, "shiftSd": 0.25, "alpha": 0.05,
            "immediacyFirstPoints": 3, "baselineTrendScreenMaxNap": 0.75}
    as_floats = {**rule, "baselinePoints": 5.0, "afterPoints": 5.0, "immediacyFirstPoints": 3.0}
    series = ([6, 7, 6, 7, 6, 7], [2, 3, 2, 2, 3], "decrease")
    assert sc.conservative_dual_criterion(*series, as_floats) == sc.conservative_dual_criterion(*series, rule)
    assert sc.exact_mann_whitney_p(3.0, 3.0, 9) == sc.exact_mann_whitney_p(3, 3, 9)
    assert sc.binomial_upper_tail(4, 5.0) == sc.binomial_upper_tail(4, 5)


@pytest.mark.parametrize("stamp,readable", [
    ("2026-01-01T00:00:00Z", True),
    ("2026-01-01T00:00:00.123+05:30", True),
    ("20260101", False),             # Python's fromisoformat reads it; JavaScript refuses it
    ("2026-01-01", False),           # JavaScript reads it; the twin asks for a full date-time
    ("2026-02-30T00:00:00Z", False), # not a real day
    # JavaScript reads 24:00:00 as the next midnight. Python 3.14 does too; earlier versions refuse it.
    ("2026-01-01T24:00:00Z", sys.version_info >= (3, 14)),
    ("2026-01-01T00:00:00+00:60", False),  # fromisoformat reads it as +01:00; JavaScript refuses it
    ("2026-01-01T00:00:00+23:59", True),
    ("2026-01-01T00:00:00+24:00", False),
])
def test_ratified_at_is_a_full_date_time(stamp, readable):
    assert sc._readable_timestamp(stamp) is readable
