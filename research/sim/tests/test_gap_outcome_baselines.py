"""Item 17: the app's gap outcome adapter and the 8b twin pick the same exclude_trigger baseline."""

import json
import sys
from pathlib import Path

SIM = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SIM))

from ppbf_sim.gap_trigger import baselines_b  # noqa: E402

GOLDEN = SIM / "golden" / "gap_outcome_baselines.json"


def test_exclude_trigger_baseline_matches_the_adapter():
    cases = json.loads(GOLDEN.read_text(encoding="utf-8"))["cases"]
    assert cases
    for case in cases:
        values, fired_at, lag = case["values"], case["fired_at"], case["lag"]
        twin = baselines_b(values, fired_at, case["trigger"], lag, 5)["exclude_trigger"]
        assert twin == case["baseline"], case
        first_after = fired_at + lag + 1
        assert values[first_after:first_after + 5] == case["after"], case
