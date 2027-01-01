"""Python twin of the knowledge ladder: what is saved of a standing, and which saved standing counts.

Source of truth, under apps/web/src/server/pilot/: ``knowledgeLadderWriter.ts`` (``ladderEvaluation``,
``sameStanding`` and the choice between outcomes in ``attemptSubject``), ``knowledgeLadderReader.ts``
(``LADDER_SQL``, ``stateOf``) and ``pilot.knowledge_ladder_established_in_context`` in
infra/azure/pilot_slice_postgres_knowledge_ladder_migration.sql. The golden file is written by the
real writer and reader on the disposable database of knowledgeLadderWriter.pg.test.ts.

A ladder is a list, in the order of writing. ``save_standing`` appends to it and marks what it replaces.
A current row's ``asOf`` is the first review point that found its standing, not the last that checked it.

For a day-by-day replay, give the reports as the app's read returned them that day
(``readings_for_evaluation`` in pattern_tiers.py), each revision held back until the day it was
written. Never save a review point that has not ended: the database refuses a cutoff in the future,
and this twin does not.

Not copied: the switches, both off by default; roles; locks, retries and the ``busy`` outcome (one
writer at a time here); the nightly job's dry run (``would_write``), which saves nothing; the payload
checks; lesson rows, which the app refuses to save, and the snapshot a lesson stands on (the newest
saved when its intervention began, not the one that counts now; a row here does not keep the day it
was saved); deleted athletes; and the read's limit of 500 current rows. One gym and one engine version to a ladder.
The app compares stored lists whatever their order; the engine always writes them in one order, so
``==`` does here. No step holds a ``withheld`` code: it takes film evidence, which the app does not store.
"""

from __future__ import annotations

from copy import deepcopy

from .pattern_tiers import TIERS, admit_observations, observation_from_stored
from .js_compat import parse_ms

ID_LISTS = {
    "disputedObservationIds": "disputed",
    "uncountedDissentObservationIds": "uncountedDissent",
    "heldForRulingConflictObservationIds": "heldForRulingConflict",
}


def ladder_evaluation(evaluation) -> dict:
    """What a snapshot keeps of the engine's answer: ids, codes and flags."""
    return {
        "standings": {t: {k: evaluation["standings"][t][k] for k in ("met", "shortfalls")} for t in TIERS},
        "withheld": evaluation["withheld"], "singleObserver": evaluation["singleObserver"],
        **{name: evaluation[source]["observationIds"] for name, source in ID_LISTS.items()},
        "unverifiedObservationIds": evaluation["unverifiedObservationIds"],
    }


def admitted_ids(organization_id, athlete_id, behaviour_key, gym_readings, as_of) -> list:
    """The athlete's own reports the engine admits, from the stored rows the standing was made from."""
    own = [observation_from_stored(r) for r in gym_readings
           if r["behaviour_key"] == behaviour_key and r["athlete_id"] == athlete_id]
    scope = {"organizationId": organization_id, "athleteId": athlete_id, "behaviourKey": behaviour_key}
    return [o["observationId"] for o in admit_observations(scope, own, as_of)["admitted"]]


def _subject(row) -> tuple:
    return row["athleteId"], row["behaviourKey"]


def current_snapshots(ladder, athlete_id, behaviour_key) -> list:
    """The subject's snapshots that no other replaces, oldest first. More than one is a fork."""
    return [s for s in ladder if _subject(s) == (athlete_id, behaviour_key) and s["supersededBy"] is None]


STORED = ("patternBar", "calibrationBar", "admittedObservationIds", "tier", "evaluation")


def save_standing(ladder, standing, admitted) -> dict:
    """Saves one standing (``evaluate_stored_pattern_standing``'s answer) unless the ladder already says it."""
    if standing["evaluation"] is None:
        return {"notEvaluated": standing["notEvaluated"]}
    row = {
        "sequence": len(ladder) + 1, "athleteId": standing["athleteId"], "behaviourKey": standing["behaviourKey"],
        "asOf": standing["asOf"], "patternBar": standing["bars"]["pattern"], "calibrationBar": standing["bars"]["calibration"],
        "admittedObservationIds": admitted, "tier": standing["evaluation"]["tier"],
        "evaluation": ladder_evaluation(standing["evaluation"]), "supersededBy": None,
    }
    current = current_snapshots(ladder, *_subject(row))
    if any(parse_ms(s["asOf"]) > parse_ms(row["asOf"]) for s in current):
        return {"outcome": "later_review_point_stands", "superseded": 0}
    if not admitted and not current:
        return {"outcome": "no_readings", "superseded": 0}
    if len(current) == 1 and all(current[0][k] == row[k] for k in STORED):
        return {"outcome": "unchanged", "superseded": 0}
    for earlier in current:
        earlier["supersededBy"] = row["sequence"]
    ladder.append(deepcopy(row))  # a saved snapshot never changes with the lists it was made from
    return {"outcome": "written", "superseded": len(current)}


def ladder_states(ladder, policies) -> list:
    """Every current snapshot, newest first: whether it counts and, when it does not, why."""
    active = {p["policy_id"] for p in policies if p["status"] == "active"}
    states = []
    for s in reversed([s for s in ladder if s["supersededBy"] is None]):
        reasons = [code for code, applies in (
            ("TIER_NOT_ESTABLISHED", s["tier"] != "established"),
            ("NEWER_SNAPSHOT", current_snapshots(ladder, *_subject(s))[-1] is not s),
            ("PATTERN_BAR_NOT_IN_FORCE", s["patternBar"]["policyId"] not in active),
            ("CALIBRATION_BAR_NOT_IN_FORCE", s["calibrationBar"] is None or s["calibrationBar"]["policyId"] not in active),
        ) if applies]
        # The database's own rule (D23) is these four conditions, so NOT_IN_CONTEXT never stands alone here.
        states.append({"sequence": s["sequence"], "athleteId": s["athleteId"], "behaviourKey": s["behaviourKey"],
                       "tier": s["tier"], "counted": not reasons, "reasons": reasons})
    return states
