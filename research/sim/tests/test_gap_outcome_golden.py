"""The gap-outcome and load-waiting twins must give the TypeScript's answers on every golden vector.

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

from golden_compare import make_mismatch  # noqa: E402

from ppbf_sim import gap_outcome, load_jumps  # noqa: E402

GOLDEN = json.loads((SIM_ROOT / "golden" / "gap_outcome.json").read_text(encoding="utf-8"))
CASES = GOLDEN["cases"]


def _run(case):
    a = case["input"]
    if case["fn"] == "readLoadWaiting":
        return load_jumps.read_load_waiting(a["rows"], a["coverage"])
    ratified = a["ratified"]
    if ratified is not None and ratified["bar"] == "approved":
        ratified = {**ratified, "bar": GOLDEN["approvedBar"]}
    return gap_outcome.assess_gap_outcome(a["gap"], ratified)


def test_the_golden_file_is_strict_and_not_empty():
    assert GOLDEN["tolerance"] == {"relative": 0, "absolute": 0}
    assert len(CASES) >= 100


def test_the_twin_holds_the_approved_bar():
    assert gap_outcome.APPROVED_BAR == GOLDEN["approvedBar"]
    assert gap_outcome.APPROVED_AT == GOLDEN["approvedAt"]


@pytest.mark.parametrize("instant", ["2026-03-19T12:00Z", "2026-03-19T12:00:00.123456Z", "2026-03-19T24:00:00Z"])
def test_an_instant_the_twin_cannot_place_is_refused_not_called_unreadable(instant):
    gap = next(c for c in CASES if c["id"] == "any-order")["input"]["gap"]
    with pytest.raises(ValueError, match="observedAt"):
        gap_outcome.assess_gap_outcome({**gap, "readings": [{"observedAt": instant, "value": 3}]})


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_twin_matches_golden(case):
    assert make_mismatch(0, 0)(case["expected"], _run(case)) is None
