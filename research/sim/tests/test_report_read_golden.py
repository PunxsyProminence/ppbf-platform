"""The copy of the tier engine's read must return the reports the real SQL returns, in its order.

Run from the repository root:  python3 -m pytest research/sim
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SIM_ROOT))

from ppbf_sim.pattern_tiers import observation_from_stored, readings_for_evaluation  # noqa: E402

GOLDEN = json.loads((SIM_ROOT / "golden" / "report_read.json").read_text(encoding="utf-8"))
STEPS = GOLDEN["steps"]


@pytest.mark.parametrize("step", STEPS, ids=[s["id"] for s in STEPS])
def test_twin_matches_golden(step):
    reports = [dict(zip(GOLDEN["reportFields"], values, strict=True)) for values in step["input"]["reports"]]
    for order in (reports, reports[::-1]):  # the order they are given in does not matter
        for asked in step["expected"]:
            rows = readings_for_evaluation(order, step["input"]["windows"], asked["gym"], asked["behaviour"])
            assert [r["observation_id"] for r in rows] == asked["ids"]


def test_the_golden_file_leaves_something_out_for_each_reason():
    asked = {s["id"]: [len(read["ids"]) for read in s["expected"]] for s in STEPS}
    assert len(asked) == 6 and asked["open-window"][0] == asked["revised"][0]
    assert asked["closed-window"][0] == asked["other-windows"][0] + 4 and asked["purged"][0] == asked["closed-window"][0] - 1


def test_a_word_the_database_refuses_is_refused():
    """Counted, it would be a chance not shown in both; only the twin would also count it towards a lapse."""
    with pytest.raises(ValueError, match="polarity must be occurrence or counterexample: 'other'"):
        observation_from_stored({"polarity": "other", "observed_at": "2026-05-22T22:00:00.000Z"})


def test_a_replaced_report_is_left_out_whichever_behaviour_replaced_it():
    """The table refuses such a pair (an episode has one behaviour), so no golden step can hold it. The app's
    query looks for the replacement in the gym alone (``readBehaviourReadingsForEvaluation``), and so must the copy."""
    first = {"observation_id": "r1", "organization_id": "g", "behaviour_key": "a", "episode_id": "e1", "deidentified": False,
             "observed_at": "2026-05-22T22:00:00.000Z", "supersedes_observation_id": None}
    second = {**first, "observation_id": "r2", "behaviour_key": "b", "supersedes_observation_id": "r1"}
    assert [r["observation_id"] for r in readings_for_evaluation([first], [], "g", "a")] == ["r1"]
    assert readings_for_evaluation([first, second], [], "g", "a") == []
    assert len(readings_for_evaluation([first, {**second, "organization_id": "h"}], [], "g", "a")) == 1
