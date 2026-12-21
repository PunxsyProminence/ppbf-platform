"""The progression-rules twin must give the TypeScript's answers on every golden vector.

Run from the repository root:  python3 -m pytest research/sim
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SIM_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from golden_compare import decode, make_mismatch  # noqa: E402
from ppbf_sim import js_compat, progression_rules  # noqa: E402

GOLDEN = json.loads((SIM_ROOT / "golden" / "progression_rules.json").read_text(encoding="utf-8"), object_hook=decode)
_mismatch = make_mismatch(GOLDEN["tolerance"]["relative"], GOLDEN["tolerance"]["absolute"])


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=[c["id"] for c in GOLDEN["cases"]])
def test_twin_matches_golden(case):
    assert _mismatch(case["expected"], progression_rules.derive_suggestions(case["input"])) is None


def test_the_comparison_itself_catches_drift():
    assert _mismatch([{"rule": "load_jumped"}], [{"rule": "load_up_wellness_down"}])
    assert _mismatch([], [{"rule": "load_jumped"}])


def test_to_fixed_is_javascripts():
    # Halves go away from zero (Python's "%.1f" gives 0.2, 2.2 and 3.2 here).
    assert js_compat.to_fixed(0.25, 1) == "0.3" and js_compat.to_fixed(2.25, 1) == "2.3" and js_compat.to_fixed(3.25, 1) == "3.3"
    assert js_compat.to_fixed(-0.25, 1) == "-0.3"
    assert js_compat.to_fixed(2.05, 1) == "2.0"  # 2.05 is just under a half in binary
    assert js_compat.to_fixed(4, 1) == "4.0"
