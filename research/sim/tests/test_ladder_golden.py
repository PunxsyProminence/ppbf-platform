"""The ladder twin must save and answer what the app's writer and reader do, step by step.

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

from ppbf_sim import ladder as twin  # noqa: E402
from ppbf_sim.pattern_tiers import evaluate_stored_pattern_standing  # noqa: E402

GOLDEN = json.loads((SIM_ROOT / "golden" / "ladder.json").read_text(encoding="utf-8"))
STEPS = GOLDEN["steps"]
GYM = GOLDEN["gym"]


def _stored(values) -> dict:
    r = dict(zip(GOLDEN["readingFields"], values, strict=True))
    return {
        "observation_id": r["id"], "organization_id": GYM, "athlete_id": r["athlete"], "behaviour_key": r["behaviour"],
        "episode_id": r["key"], "session_key": r["session"], "task_context_key": r["context"],
        "polarity": "occurrence" if r["shown"] else "counterexample", "attribution_target": "athlete",
        "attribution_certainty": "probable", "source_type": "coach_tag", "source_quality": "moderate",
        "interpretation": "human_observed", "observer_account_id": r["coach"],
        "supersedes_observation_id": r["supersedes"], "observed_at": r["at"],
    }


def _policy(name, status) -> dict:
    kind, version = name.rsplit("-", 1)
    return {"policy_id": name, "policy_kind": kind, "version": int(version), "status": status,
            "parameters": GOLDEN["parameters"][kind]}


def _replay():
    ladder, rows = [], {}
    for step in STEPS:
        a = step["input"]
        rows = {k: v for k, v in rows.items() if k not in a["gone"]} | {v[0]: _stored(v) for v in a["added"]}
        policies = [_policy(*bar) for bar in a["bars"]]
        if a["fork"]:
            ladder.append({**twin.current_snapshots(ladder, "fake-a1", "fake_low_guard")[-1], "sequence": len(ladder) + 1})
        write = None
        if a["write"]:
            subject = GYM, a["write"]["athlete"], a["write"]["behaviour"]
            readings = list(rows.values())
            standing = evaluate_stored_pattern_standing(*subject, a["write"]["asOf"], policies, readings)
            write = twin.save_standing(ladder, standing, twin.admitted_ids(*subject, readings, a["write"]["asOf"]))
        newest = {k: ladder[-1][k] for k in ("asOf", *twin.STORED)} if ladder else None
        yield step, json.loads(json.dumps({
            "write": write, "replacedBy": [s["supersededBy"] for s in ladder], "newest": newest,
            "states": twin.ladder_states(ladder, policies)}))


REPLAYED = list(_replay())


@pytest.mark.parametrize(("step", "answer"), REPLAYED, ids=[s["id"] for s, _ in REPLAYED])
def test_twin_matches_golden(step, answer):
    assert make_mismatch(0, 0)(step["expected"], answer) is None


def test_the_golden_file_is_strict_and_reaches_every_answer():
    assert GOLDEN["tolerance"] == {"relative": 0, "absolute": 0}
    writes = [s["expected"]["write"] for s in STEPS if s["expected"]["write"]]
    assert {w.get("outcome", w.get("notEvaluated")) for w in writes} == {
        "no_pattern_bar_in_force", "no_readings", "written", "unchanged", "later_review_point_stands"}
    states = [state for s in STEPS for state in s["expected"]["states"]]
    assert {state["tier"] for state in states} == {None, "emerging", "pattern", "established"}
    assert {r for state in states for r in state["reasons"]} == {
        "TIER_NOT_ESTABLISHED", "NEWER_SNAPSHOT", "PATTERN_BAR_NOT_IN_FORCE", "CALIBRATION_BAR_NOT_IN_FORCE"}
    assert any(state["counted"] for state in states)
    kept = [s["expected"]["newest"]["evaluation"] for s in STEPS if s["expected"]["newest"]]
    for name in (*twin.ID_LISTS, "unverifiedObservationIds"):
        assert any(evaluation[name] for evaluation in kept), name


def test_a_saved_snapshot_does_not_change_with_what_it_was_made_from():
    ids, bars = ["r1"], {"pattern": {"policyId": "p", "version": 1}, "calibration": None}
    listed = {"attempts": 0, "observationIds": []}
    evaluation = {"tier": None, "standings": {t: {"met": False, "shortfalls": ["sessions"]} for t in ("emerging", "pattern", "established")},
                  "withheld": [], "singleObserver": True, "unverifiedObservationIds": ["r1"],
                  "disputed": listed, "uncountedDissent": listed, "heldForRulingConflict": listed}
    standing = {"athleteId": "fake-a1", "behaviourKey": "fake_low_guard", "asOf": "2026-05-02T03:59:59.999Z", "bars": bars,
                "notEvaluated": None, "evaluation": evaluation}
    ladder: list = []
    twin.save_standing(ladder, standing, ids)
    saved = json.dumps(ladder)
    ids.clear()
    bars["pattern"]["version"] = 2
    listed["observationIds"].append("r2")
    evaluation["unverifiedObservationIds"].clear()
    evaluation["standings"]["emerging"]["shortfalls"].clear()
    assert json.dumps(ladder) == saved
