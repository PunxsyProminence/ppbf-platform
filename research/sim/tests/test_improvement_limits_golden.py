"""Golden parity for the limits of the improvement options: improvement_limits.py against improvementLimits.ts.

Every case in golden/improvement_limits.json is run, and the whole answer is compared with no tolerance: every key,
every reason and the sign of every zero. A case of a kind this file does not know fails, never passes unread. The file
is read as JSON.parse reads it, every number a double (parse_int=float). {"jsError": "TypeError"} is an answer: the
TypeScript throws a TypeError there, and the copy must raise one.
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
from ppbf_sim import improvement_limits as twin  # noqa: E402
from ppbf_sim.js_compat import UNDEFINED  # noqa: E402

GOLDEN_FILE = SIM_ROOT / "golden" / "improvement_limits.json"
GOLDEN = json.loads(GOLDEN_FILE.read_text(encoding="utf-8"), object_hook=decode, parse_int=float)
CASES = GOLDEN["cases"]
CASES_BY_ID = {case["id"]: case for case in CASES}
MISMATCH = make_mismatch(0, 0, signed_zero=True)

FUNCTIONS = {
    "checkImprovementLimits": twin.check_improvement_limits,
    "optionContactLevel": lambda case_input: twin.option_contact_level(case_input["option"]),
}


def as_json(value):
    """What ``JSON.stringify`` keeps: a key holding undefined is left out, and undefined in a list is null."""
    if isinstance(value, dict):
        return {key: as_json(item) for key, item in value.items() if item is not UNDEFINED}
    if isinstance(value, list):
        return [None if item is UNDEFINED else as_json(item) for item in value]
    return value


TYPE_ERROR_CASES = ["options-an-object", "options-an-object-two-keys", "options-one-letter", "confirmations-an-object",
                    "confirmations-text"]


def run(fn: str, case_input):
    try:
        return as_json(FUNCTIONS[fn](case_input))
    except ValueError as error:
        # The one throw the module makes on purpose is an answer; any other is a fault.
        if str(error) == "duplicate_option_key":
            return {"throws": str(error)}
        raise
    except TypeError:
        # Compared with the case's answer: it is one only where the TypeScript throws a TypeError too.
        return {"jsError": "TypeError"}


def test_header_matches_the_twin():
    assert set(GOLDEN) == {"schema", "sources", "generatedBy", "note", "tolerance", "contactStages", "sparringLevels",
                           "scaleLevels", "limitNames", "cases"}
    assert GOLDEN["schema"] == 1
    assert GOLDEN["tolerance"] == {"relative": 0, "absolute": 0}
    assert GOLDEN["contactStages"] == list(twin.CONTACT_STAGES)
    assert GOLDEN["sparringLevels"] == list(twin.GATED_CONTACT_LEVELS)
    assert GOLDEN["scaleLevels"] == list(twin.SCALE_LEVELS)
    assert GOLDEN["limitNames"] == list(twin.LIMIT_NAMES)


def test_every_case_is_one_this_file_reads():
    assert len(CASES) >= 191
    assert len({case["id"] for case in CASES}) == len(CASES)
    for case in CASES:
        assert set(case) == {"id", "fn", "covers", "input", "expected"}, case["id"]
        assert case["fn"] in FUNCTIONS, case["id"]


def test_the_cases_reach_every_answer():
    """The golden file still reaches both stops, every status, every reason and every limit passed."""
    checked = [case["expected"] for case in CASES if case["fn"] == "checkImprovementLimits"]
    listed = [option for result in checked if result.get("kind") == "listed" for option in result["options"]]
    assert {r["reason"] for r in checked if r.get("kind") == "stopped"} == {"limits_not_set", "limits_unavailable"}
    assert {o["status"] for o in listed} == {"clear", "confirm_first", "not_ordered", "past_limit"}
    assert {r["reason"] for o in listed for r in o["notOrdered"]} == {
        "contact_level_not_known", "free_text_item", "hard_open_days_not_counted", "limit_not_read", "no_7_day_number"}
    assert {p["limit"] for o in listed for p in o["pastLimits"]} == {
        "heat_exposure_minutes_per_session", "highest_allowed_stage", "max_hard_open_sessions_per_7_days", "supervision"}
    assert [r for r in checked if "throws" in r] == [{"throws": "duplicate_option_key"}] * 5
    thrown = [case["id"] for case in CASES if isinstance(case["expected"], dict) and "jsError" in case["expected"]]
    assert thrown == TYPE_ERROR_CASES
    assert all(CASES_BY_ID[i]["expected"] == {"jsError": "TypeError"} for i in TYPE_ERROR_CASES)


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_golden_case(case):
    assert MISMATCH(case["expected"], run(case["fn"], case["input"])) is None


def test_minus_zero_comes_out_as_it_went_in():
    """A 7-day number of -0 comes out as -0: its sign is the TypeScript's, not only equal to 0.

    A key or an id that is a number is passed through too; key-minus-zero-confirmed-by-zero holds a key of -0.
    """
    case = next(case for case in CASES if case["id"] == "seven-day-most-minus-zero")
    mosts = [p["most"] for o in case["expected"]["options"] for p in o["pastLimits"]]
    assert mosts and all(str(most) == "-0.0" for most in mosts)
    assert MISMATCH(case["expected"], run(case["fn"], json.loads(json.dumps(case["input"]).replace("-0.0", "0")))) is not None


def test_numbers_are_read_as_doubles():
    """2**53 + 1 is 2**53 to JavaScript; read as a Python int, the 7-day case below would be past its most."""
    case = next(case for case in CASES if case["id"] == "seven-day-beyond-2-53")
    exact = json.loads(json.dumps(case["input"]).replace("9007199254740992.0", "9007199254740992"), object_hook=decode)
    assert MISMATCH(case["expected"], run(case["fn"], case["input"])) is None
    assert MISMATCH(case["expected"], run(case["fn"], exact)) is not None


def test_null_minor_limits_or_option_raises_as_the_app_throws():
    """A null reading stops the list (the golden case "refused"); null minorLimits or a null option throws."""
    with pytest.raises(TypeError):
        twin.check_improvement_limits({"reading": {"minorLimits": None, "contactCap": None}, "hardOpenDaysIn7": 0,
                                       "options": [], "confirmations": []})
    with pytest.raises(TypeError):
        twin.option_contact_level(None)
