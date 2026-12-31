"""Golden parity for the comparison of the improvement options: improvement_comparison.py against improvementComparison.ts.

Every case in golden/improvement_comparison.json is run and the whole answer compared: numbers within the file's
tolerance (1e-12, relative or absolute), and every answer, reason, name, option key, list order and yes or no exactly,
with the sign of every zero. A case of a kind this file does not know fails, never passes unread. The file is read as
JSON.parse reads it: json.loads(text, object_hook=decode, parse_int=float), every number a double. A throw is compared
up to its colon there, and in whole, with the error's name, against golden/improvement_comparison_errors.json, which also
holds tMultiple's own refusals.
"""

from __future__ import annotations

import copy
import json
import math
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SIM_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from golden_compare import decode, make_mismatch  # noqa: E402
from ppbf_sim import improvement_comparison as twin  # noqa: E402

GOLDEN_FILE = SIM_ROOT / "golden" / "improvement_comparison.json"
GOLDEN = json.loads(GOLDEN_FILE.read_text(encoding="utf-8"), object_hook=decode, parse_int=float)
ERRORS = json.loads((SIM_ROOT / "golden" / "improvement_comparison_errors.json").read_text(encoding="utf-8"),
                    object_hook=decode, parse_int=float)
NAMES = {TypeError: "TypeError", ValueError: "RangeError"}
CASES = GOLDEN["cases"]
TOLERANCE = GOLDEN["tolerance"]
MISMATCH = make_mismatch(TOLERANCE["relative"], TOLERANCE["absolute"], signed_zero=True)
INPUT_KEYS = ("episodes", "standings", "settings", "values", "arms", "kind")


def run(case_input):
    try:
        return twin.compare_options(*(case_input[key] for key in INPUT_KEYS))
    except (TypeError, ValueError) as error:
        # The file keeps what the TypeScript threw, up to its colon; a Python error of its own does not match it.
        return {"throws": str(error).split(":")[0]}


def test_header_matches_the_twin():
    assert set(GOLDEN) == {"note", "answers", "not_known_reasons", "abstain_reasons", "tolerance", "t_multiples", "cases"}
    assert GOLDEN["answers"] == list(twin.ANSWERS)
    assert GOLDEN["not_known_reasons"] == list(twin.NOT_KNOWN_REASONS)
    assert GOLDEN["abstain_reasons"] == list(twin.ABSTAIN_REASONS)
    assert TOLERANCE == {"relative": 1e-12, "absolute": 1e-12}


def test_t_multiples():
    assert len(GOLDEN["t_multiples"]) >= 7
    for row in GOLDEN["t_multiples"]:
        assert set(row) == {"df", "confidence", "t"}
        assert MISMATCH(row["t"], twin.t_multiple(row["df"], row["confidence"])) is None, row


def test_every_case_is_one_this_file_reads():
    assert len(CASES) >= 222
    assert len({case["id"] for case in CASES}) == len(CASES)
    for case in CASES:
        assert set(case) == {"id", "why", "input", "expected"}, case["id"]
        assert set(case["input"]) == set(INPUT_KEYS), case["id"]
        expected = case["expected"]
        assert set(expected) == {"throws"} or expected["state"] in ("read", "unreadable"), case["id"]


def test_the_cases_reach_every_answer():
    """The golden file still reaches every abstention, every answer, every reason "not known" and both of 3.3's words."""
    results = [case["expected"] for case in CASES if "throws" not in case["expected"]]
    assert {r["abstain"] for r in results} == {*twin.ABSTAIN_REASONS, None}
    options = [o for r in results for b in r["bands"] for o in b["options"]]
    episodes = [e for r in results for e in r["episodes"]]
    assert {o["answer"] for o in options} == set(twin.ANSWERS)
    assert {reason for o in [*options, *episodes] for reason in o["reasons"]} == set(twin.NOT_KNOWN_REASONS)
    assert {e["improvedAfter"] for e in episodes} == {True, False}
    # The sign check meets a zero of each sign in the answers, not only +0.
    assert {math.copysign(1.0, zero) for zero in _zeros(results)} == {1.0, -1.0}
    assert any(b["named"] is not None for r in results for b in r["bands"])
    assert {case["id"] for case in CASES if "throws" in case["expected"]} >= {
        "pull-missing", "pull-on-other-arm", "confidence-just-above-bound", "confidence-above-bound",
        "allowance-below-one", "edges-not-ascending"}


def _zeros(value):
    if isinstance(value, float) and value == 0:
        yield value
    for item in value.values() if isinstance(value, dict) else value if isinstance(value, list) else ():
        yield from _zeros(item)


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_golden_case(case):
    given = json.dumps(case["input"])
    assert MISMATCH(case["expected"], run(case["input"])) is None
    assert json.dumps(case["input"]) == given, "the call changed its input"


def test_an_index_longer_than_javascripts_reads_as_not_there():
    """Object.hasOwn takes no text of 4,301 ones as an index of a list, so settings given as a list hold nothing for that
    execution id, as for "2" past the list's end. Python's int() refuses text that long; the copy must not ask it."""
    case = next(case for case in CASES if case["id"] == "settings-as-list")
    given = copy.deepcopy(case["input"])
    episode = next(e for e in given["episodes"]["episodes"] if e["executionId"] == "2")
    episode["executionId"] = "1" * 4301
    got = json.loads(json.dumps(run(given)).replace("1" * 4301, "2"))
    assert MISMATCH(case["expected"], got) is None


def thrown(call, *args):
    try:
        call(*args)
    except (TypeError, ValueError) as error:
        return {"name": NAMES[type(error)], "message": str(error)}
    return None


def test_every_throw_is_the_typescripts_whole_error():
    assert set(ERRORS) == {"note", "cases", "t_multiple"}
    throwing = [case for case in CASES if "throws" in case["expected"]]
    assert [row["id"] for row in ERRORS["cases"]] == [case["id"] for case in throwing]
    for case, row in zip(throwing, ERRORS["cases"]):
        assert set(row) == {"id", "name", "message"}, row["id"]
        got = thrown(twin.compare_options, *(case["input"][key] for key in INPUT_KEYS))
        assert got == {"name": row["name"], "message": row["message"]}, row["id"]


def test_t_multiple_refuses_as_the_typescript_does():
    assert len(ERRORS["t_multiple"]) >= 9
    for row in ERRORS["t_multiple"]:
        assert set(row) == {"df", "confidence", "name", "message"}
        got = thrown(twin.t_multiple, row["df"], row["confidence"])
        assert got == {"name": row["name"], "message": row["message"]}, row


def test_option_key_is_javascripts_json():
    """Numbers as JavaScript prints them, and a lone surrogate escaped; Python's json.dumps differs on both."""
    key = twin.option_key({"kind": "drill", "lineage": "a\ud83d\u00e9", "version": 2.0 ** 60, "demandLevel": None})
    assert key == '["drill","a\\ud83d\u00e9",1152921504606847000,null]'
    assert [twin._number_text(x) for x in (1.0, 1e21, 1.5e-7, 0.000001, 123.0e-2)] == ["1", "1e+21", "1.5e-7", "0.000001", "1.23"]
    # A negative reaches the text only through a confidence given as a list; Node's String() gives these.
    assert [twin._number_text(x) for x in (-1.5, -1e21, -1.5e-7, -0.000001)] == ["-1.5", "-1e+21", "-1.5e-7", "-0.000001"]
    # A list's text as String() writes it: items joined by commas, null and undefined as nothing.
    assert [twin._text(["", 0.9]), twin._text([None, 0.9])] == [",0.9", ",0.9"]
    assert math.isnan(float("nan")) and twin._json_text(float("nan")) == "null"
