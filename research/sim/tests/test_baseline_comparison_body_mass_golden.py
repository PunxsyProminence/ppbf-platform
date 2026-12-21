"""The MVP-09 comparison and body-mass twins must give the TypeScript's answers on every golden vector.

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
sys.path.insert(0, str(Path(__file__).resolve().parent))

from golden_compare import decode, make_mismatch  # noqa: E402
from ppbf_sim import baseline_comparison, body_mass, js_compat  # noqa: E402

GOLDEN_FILE = SIM_ROOT / "golden" / "baseline_comparison_body_mass.json"
GOLDEN = json.loads(GOLDEN_FILE.read_text(encoding="utf-8"), object_hook=decode)
_mismatch = make_mismatch(GOLDEN["tolerance"]["relative"], GOLDEN["tolerance"]["absolute"])

TWINS = {
    "calculatePersonalBaselineComparison": lambda a: baseline_comparison.calculate_personal_baseline_comparison(a),
    "summarizeBodyMass": lambda a: body_mass.summarize_body_mass(a["rows"], a["now"]),
}


def test_every_golden_function_has_a_twin():
    assert {c["fn"] for c in GOLDEN["cases"]} == set(TWINS)


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=[c["id"] for c in GOLDEN["cases"]])
def test_twin_matches_golden(case):
    twin = TWINS[case["fn"]]
    assert "error" not in case
    assert _mismatch(case["expected"], twin(case["input"])) is None


def test_the_comparison_itself_catches_drift():
    assert _mismatch({"flagged": True}, {"flagged": False})
    assert _mismatch(5.7, 5.8)
    assert _mismatch(["a", "b"], ["b", "a"])
    assert _mismatch(math.inf, 1.0)


def test_javascript_rounding_and_printing():
    assert js_compat.js_round(-62.5) == -62 and js_compat.js_round(62.5) == 63 and js_compat.js_round(2.5) == 3
    assert js_compat.number_text(150.0) == "150" and js_compat.number_text(150.5) == "150.5"
    assert js_compat.iso_from_ms(1767312000000) == "2026-01-02T00:00:00.000Z"
    assert body_mass.to_kilograms(150, "lb") == 68.04
