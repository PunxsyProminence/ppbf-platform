"""Golden parity for the episodes of the improvement options: improvement_episodes.py against improvementEpisodes.ts.

Every case in golden/improvement_episodes.json is run, and the whole answer is compared with no tolerance: every key,
every reason, every index and the sign of every zero. A case of a kind this file does not know fails, never passes
unread. The file is read as JSON.parse reads it, every number a double (parse_int=float). The null input and null
rules are golden cases (input-null, rules-null).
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
from ppbf_sim import improvement_episodes as twin  # noqa: E402

GOLDEN_FILE = SIM_ROOT / "golden" / "improvement_episodes.json"
GOLDEN = json.loads(GOLDEN_FILE.read_text(encoding="utf-8"), object_hook=decode, parse_int=float)
CASES = GOLDEN["cases"]
MISMATCH = make_mismatch(0, 0, signed_zero=True)


def run(case_input, rules):
    try:
        return twin.build_episodes(case_input, rules)
    except TypeError as error:
        # A bad rule value is the one throw the module makes on purpose; the file keeps the code before the colon.
        code = str(error).split(":")[0]
        if code == "EPISODE_RULES_INVALID":
            return {"throws": code}
        raise


def test_header_matches_the_twin():
    assert set(GOLDEN) == {"note", "episode_reasons", "target_reasons", "cases"}
    assert GOLDEN["episode_reasons"] == list(twin.EPISODE_REASONS)
    assert GOLDEN["target_reasons"] == list(twin.TARGET_REASONS)
    reasons = GOLDEN["episode_reasons"]
    assert reasons.index("SESSION_ON_TWO_DAYS") == reasons.index("DAY_SPLIT") + 1
    assert GOLDEN["target_reasons"][-1] == "UNREADABLE_SESSIONS"


def test_every_case_is_one_this_file_reads():
    assert len(CASES) >= 379
    assert len({case["id"] for case in CASES}) == len(CASES)
    for case in CASES:
        assert set(case) == {"id", "why", "input", "rules", "expected"}, case["id"]
        expected = case["expected"]
        assert set(expected) == {"throws"} or expected["state"] in ("read", "unreadable"), case["id"]


def test_the_cases_reach_every_answer():
    """The golden file still reaches every reason of both lists, both states, rule 4's count and the thrown rules."""
    results = [case["expected"] for case in CASES]
    episodes = [e for r in results if r.get("state") == "read" for e in r["episodes"]]
    assert {reason for e in episodes for reason in e["reasons"]} == set(twin.EPISODE_REASONS)
    assert {reason for r in results if r.get("state") == "unreadable" for reason in r["reasons"]} == set(twin.TARGET_REASONS)
    assert {e["usable"] for e in episodes} == {True, False}
    assert {e["chosenThroughOptions"] for e in episodes} == {True, False}
    assert any(r.get("removedByRule4", 0) > 0 for r in results)
    changes = [e["change"] for e in episodes if e["usable"]]
    assert any(c < 0 for c in changes) and any(c == 0 for c in changes) and any(c > 0 for c in changes)
    assert [r for r in results if "throws" in r] == [{"throws": "EPISODE_RULES_INVALID"}] * 10


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_golden_case(case):
    assert MISMATCH(case["expected"], run(case["input"], case["rules"])) is None
