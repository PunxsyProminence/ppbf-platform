"""The wellness, load-jump and baseline twins must give the TypeScript's answers on every golden vector.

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

from ppbf_sim import baseline, js_compat, load_jumps, wellness_trend  # noqa: E402

GOLDEN_FILE = SIM_ROOT / "golden" / "wellness_load_baseline.json"


def _decode(obj):
    if set(obj) == {"$nonFinite"}:
        return float(obj["$nonFinite"].replace("Infinity", "inf"))
    return obj


GOLDEN = json.loads(GOLDEN_FILE.read_text(encoding="utf-8"), object_hook=_decode)
RELATIVE = GOLDEN["tolerance"]["relative"]
ABSOLUTE = GOLDEN["tolerance"]["absolute"]

TWINS = {
    "readWellnessDeclines": lambda a: wellness_trend.read_wellness_declines(a["rows"]),
    "classifyLoadWeek": lambda a: load_jumps.classify_load_week(a["attended"], a["rated"], a["markedDays"]),
    "readLoadWeekCoverage": lambda a: load_jumps.read_load_week_coverage(a["rows"], a["athleteId"]),
    "readLoadJumps": lambda a: load_jumps.read_load_jumps(a["rows"], a["coverage"]),
    "buildPersonalBaselineSnapshot": lambda a: baseline.build_personal_baseline_snapshot(a),
}


def _mismatch(expected, actual, where="$"):
    """None when equal: exact for words, flags, nulls and shape; tolerance for numbers (NaN equals NaN)."""
    if isinstance(expected, bool) or expected is None or isinstance(expected, str):
        return None if (type(actual) is type(expected) and actual == expected) else f"{where}: {actual!r} != {expected!r}"
    if isinstance(expected, (int, float)):
        if isinstance(actual, bool) or not isinstance(actual, (int, float)):
            return f"{where}: {actual!r} is not a number"
        if isinstance(expected, float) and math.isnan(expected):
            return None if math.isnan(actual) else f"{where}: {actual!r} != NaN"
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
    assert {c["fn"] for c in GOLDEN["cases"]} == set(TWINS)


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
    assert _mismatch({"ratio": 2}, {"ratio": 2.5})
    assert _mismatch(["a", "b"], ["b", "a"])
    assert _mismatch({"a": 1}, {"a": 1, "b": 2})
    assert _mismatch(None, 0)
    assert _mismatch(True, 1)
    assert _mismatch(math.nan, 1.0)
    assert _mismatch(math.nan, math.nan) is None


@pytest.mark.parametrize("stamp,ms", [
    ("1970-01-01T00:00:00.000Z", 0),
    ("2026-03-01T12:00:00.001Z", 1772366400001),
    ("2026-03-01T12:00:00+05:30", 1772366400000 - 19_800_000),
])
def test_parse_ms_is_date_parse(stamp, ms):
    assert js_compat.parse_ms(stamp) == ms


def test_js_number_reads_what_the_golden_vectors_use():
    assert js_compat.js_number("2.5") == 2.5 and js_compat.js_number(None) == 0 and js_compat.js_number("") == 0
    assert math.isnan(js_compat.js_number("abc"))
