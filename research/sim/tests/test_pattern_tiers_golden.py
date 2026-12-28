"""The pattern-tier twin must give the TypeScript's answers on every golden vector.

Run from the repository root:  python3 -m pytest research/sim
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SIM_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from golden_compare import make_mismatch  # noqa: E402

from ppbf_sim import pattern_tiers as twin  # noqa: E402

GOLDEN = json.loads((SIM_ROOT / "golden" / "pattern_tiers.json").read_text(encoding="utf-8"))
CASES = GOLDEN["cases"]
GYM, BEHAVIOUR = GOLDEN["gym"], GOLDEN["behaviour"]


def _stored(values) -> dict:
    r = dict(zip(GOLDEN["readingFields"], values, strict=True))
    return {
        "observation_id": r["id"], "organization_id": r["gym"], "athlete_id": r["athlete"], "behaviour_key": r["behaviour"],
        "episode_id": r["key"], "session_key": r["session"], "task_context_key": r["context"],
        "polarity": "occurrence" if r["shown"] else "counterexample", "attribution_target": r["target"],
        "attribution_certainty": r["certainty"], "source_type": r["source"], "source_quality": r["quality"],
        "interpretation": r["interpretation"], "observer_account_id": r["coach"],
        "supersedes_observation_id": r["supersedes"], "observed_at": r["at"],
    }


def _run(case):
    a = case["input"]
    if case["fn"] == "lastClosedReviewPoint":
        return twin.last_closed_review_point(a["now"])
    rows = [_stored(values) for values in a["readings"]]
    if case["fn"] == "evaluateStoredPatternStanding":
        return twin.evaluate_stored_pattern_standing(GYM, a["athleteId"], BEHAVIOUR, a["asOf"], a["policies"], rows)
    readings = [twin.observation_from_stored(row) for row in rows]
    if case["fn"] == "admitObservations":
        scope = {"organizationId": GYM, "athleteId": a["athleteId"], "behaviourKey": BEHAVIOUR}
        answer = twin.admit_observations(scope, readings, a["asOf"])
        return {"admitted": [r["observationId"] for r in answer["admitted"]], "excluded": answer["excluded"]}
    return twin.evaluate_pattern_tiers(
        GYM, a["athleteId"], BEHAVIOUR, [r for r in readings if r["athleteId"] == a["athleteId"]], readings,
        a["bar"], a["calibration"], a["asOf"], a.get("calibrationPhases", "window"))


def test_the_golden_file_is_strict_and_not_empty():
    assert GOLDEN["tolerance"] == {"relative": 0, "absolute": 0}
    assert len(CASES) >= 60


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_twin_matches_golden(case):
    assert make_mismatch(0, 0)(case["expected"], _run(case)) is None


def test_pairs_judged_once_give_the_same_answer():
    """The replay judges the coach pairs once a day and passes them on for every athlete."""
    a = next(c for c in CASES if c["id"] == "established")["input"]
    readings = [twin.observation_from_stored(_stored(values)) for values in a["readings"]]
    pairs = twin.judged_pairs(GYM, BEHAVIOUR, readings, a["bar"], a["calibration"], a["asOf"])
    for athlete in ("fake-a1", "fake-a9"):
        own = [r for r in readings if r["athleteId"] == athlete]
        args = (GYM, athlete, BEHAVIOUR, own, readings, a["bar"], a["calibration"], a["asOf"])
        assert twin.evaluate_pattern_tiers(*args, pairs=pairs) == twin.evaluate_pattern_tiers(*args)
        assert twin.evaluate_pattern_tiers(*args, pairs={})["counts"]["codedChances"] == 0  # what is passed is used


@pytest.mark.parametrize("written", ["2026-05-22T22:00:00.123456Z", "2026-05-22 22:00:00+00", "2026-05-22"])
def test_a_time_the_app_could_read_and_the_twin_cannot_is_refused(written):
    """Read as unreadable, it would drop out of the counts without a word."""
    row = _stored(CASES[1]["input"]["readings"][0])
    with pytest.raises(ValueError, match="full ISO instant"):
        twin.observation_from_stored({**row, "observed_at": written})
    with pytest.raises(ValueError, match="full ISO instant"):
        twin.apply_ongoing_double_coding({}, [], [{"from": written, "to": None}], {}, "2026-06-01T00:00:00.000Z")


def test_pairs_count_for_nothing_without_a_calibration_bar():
    a = next(c for c in CASES if c["id"] == "established")["input"]
    readings = [twin.observation_from_stored(_stored(values)) for values in a["readings"]]
    pairs = twin.judged_pairs(GYM, BEHAVIOUR, readings, a["bar"], a["calibration"], a["asOf"])
    own = [r for r in readings if r["athleteId"] == a["athleteId"]]
    answer = twin.evaluate_pattern_tiers(GYM, a["athleteId"], BEHAVIOUR, own, readings, a["bar"], None, a["asOf"], pairs=pairs)
    assert answer["tier"] is None and answer["counts"]["codedChances"] == 0


def test_an_unreadable_as_of_is_refused():
    with pytest.raises(TypeError):
        twin.evaluate_pattern_tiers(GYM, "fake-a1", BEHAVIOUR, [], [], {}, None, "not a time")


# Every whole number of the two bars that the twin reads, with the least the app allows (learningPolicies.ts).
WHOLE = [("calibration", ("minimumPairedJudgments",), 2), ("bar", ("currentWithinDays",), 1)] + [
    ("bar", ("tiers", tier, *path), least) for tier in twin.TIERS
    for path, least in ((("minimumSessions",), 1), (("minimumCodedChances",), 1), (("minimumContexts",), 1), (("minimumSpanDays",), 0),
                        (("lapseAfterMisses",), 1), (("observers", "minimumCoaches"), 1), (("observers", "minimumSessionsPerCoach"), 1))]


def _with(bars, which, path, change):
    changed = copy.deepcopy(bars)
    holder = changed[which]
    for key in path[:-1]:
        holder = holder[key]
    holder[path[-1]] = change(holder[path[-1]])
    return changed


def _evaluate(a, bars, readings=None, **more):
    readings = [twin.observation_from_stored(_stored(values)) for values in a["readings"]] if readings is None else readings
    own = [r for r in readings if r["athleteId"] == a["athleteId"]]
    return twin.evaluate_pattern_tiers(GYM, a["athleteId"], BEHAVIOUR, own, readings, bars["bar"], bars["calibration"], a["asOf"], **more)


def test_a_whole_number_written_as_a_float_gives_the_same_full_answer():
    a = next(c for c in CASES if c["id"] == "established")["input"]
    floats = {"bar": a["bar"], "calibration": a["calibration"]}
    answer = _evaluate(a, floats)
    assert answer["tier"] == "established"
    for which, path, _ in WHOLE:
        floats = _with(floats, which, path, lambda n: None if n is None else float(n))
    assert json.dumps(_evaluate(a, floats)) == json.dumps(answer)


def test_thirty_paired_judgments_of_the_approved_bar_may_be_30_or_30_point_0_but_not_30_point_5():
    case = copy.deepcopy(next(c for c in CASES if c["id"] == "stored-approved"))
    bar = next(p for p in case["input"]["policies"] if p["policy_kind"] == "observer_calibration" and p["status"] == "active")["parameters"]
    answer = _run(case)
    assert bar["minimumPairedJudgments"] == 30 and answer["evaluation"]["tier"] == "established"
    bar["minimumPairedJudgments"] = 30.0
    assert json.dumps(_run(case)) == json.dumps(answer)
    bar["minimumPairedJudgments"] = 30.5
    with pytest.raises(ValueError, match="minimumPairedJudgments must be a whole number of at least 2: 30.5"):
        _run(case)


@pytest.mark.parametrize("which, path, least", WHOLE, ids=[".".join(path) for _, path, _ in WHOLE])
def test_a_part_of_a_whole_number_is_refused_and_never_cut(which, path, least):
    a = next(c for c in CASES if c["id"] == "established")["input"]
    bars = {"bar": a["bar"], "calibration": a["calibration"]}
    for wrong in (30.5, least - 1, float("nan"), True, "30"):
        broken = _with(bars, which, path, lambda _, wrong=wrong: wrong)
        for more in ({}, {"pairs": {}}):  # also when the pairs were judged before
            with pytest.raises(ValueError, match=rf"parameters\.{'.'.join(path)} must be a whole number of at least {least}"):
                _evaluate(a, broken, **more)
        with pytest.raises(ValueError, match="whole number"):
            twin.judged_pairs(GYM, BEHAVIOUR, [], broken["bar"], broken["calibration"], a["asOf"])
    _evaluate(a, _with(bars, which, path, lambda _: least))


def test_the_steps_that_take_a_bar_themselves_refuse_a_part_too():
    with pytest.raises(ValueError, match="whole number"):
        twin.assess_pair_calibration([], {"minimumPairedJudgments": 30.5})
    with pytest.raises(ValueError, match="whole number"):
        twin.pattern_window_phase({"currentWithinDays": 84.5}, "2026-05-22T22:00:00.000Z")
    with pytest.raises(ValueError, match="at least 1: 0"):
        twin.pattern_window_phase({"currentWithinDays": 0}, "2026-05-22T22:00:00.000Z")
