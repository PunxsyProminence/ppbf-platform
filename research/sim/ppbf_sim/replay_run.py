"""Day-by-day replay of a made-up gym through the twins of the app's joined decision makers.

Each row is one athlete, stage and day, judged at the end of that gym day on the records made up to
then; a coach can first see that day's tier the next morning. ``check`` comes from the plain counter
(replay_check.py). Three kinds of row it does not judge say so: the held lesson step, an athlete with
no gap to follow, and the load cards while a recovery gap is open. For the gap outcome it counts readings; it does not judge the verdict, or ruling C's silence.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

from . import gap_outcome, ladder, replay_check, replay_gym
from .day_windows import weekly_load_coverage, weekly_session_loads, wellness_windows
from .js_compat import iso_from_ms, parse_ms
from .lesson_series import session_rates
from .load_jumps import read_load_jumps, read_load_waiting
from .pattern_tiers import evaluate_pattern_tiers, judged_pairs, last_closed_review_point, observation_from_stored
from .progression_rules import derive_suggestions
from .synth import derive_seed
from .wellness_trend import read_wellness_declines

# The approved bars as the app's own test wrote them (learningPolicyApprovedV1.ts).
BARS = json.loads((Path(__file__).resolve().parent.parent / "golden" / "ladder.json").read_text(encoding="utf-8"))["parameters"]

COLUMNS = ("day", "date", "athlete", "track", "stage", "state", "answer", "reasons", "evidence", "previous_answer",
           "changed", "check", "joined_in_app", "code_path", "bars")
# stage: track, is it joined in the app (why not: a switch, or the audit codes still open), the code it copies (under apps/web/src/server/pilot/)
STAGES = {
    "tier": ("A", "yes", "patterns/tiers.ts evaluatePatternTiers"),
    "ladder": ("A", "no: switched off", "knowledgeLadderWriter.ts attemptSubject; knowledgeLadderReader.ts stateOf"),
    "suggestion": ("B", "yes", "progressionSuggestions.ts deriveSuggestions; suggestionBoard.ts blockedLoadCards"),
    "gap outcome": ("B", "yes", "gapOutcome.ts assessGapOutcome"),
    "lesson": ("A", "no: SIA-04, SIA-22", "patterns/lessons.ts evaluateValidatedAthleteLesson; patterns/inference/drift.ts buildSessionRateSeries"),
}
# The bar behind each step's rows. The suggestion rules read none: their floors are in the app's code.
PATTERN_BARS, LESSON_BAR = "pattern and coach-check bars", "lesson bar held, not in force"
STAGE_BARS = {"tier": PATTERN_BARS, "ladder": PATTERN_BARS, "gap outcome": "gap-outcome bar"}
NO_BAR_YET = "not judged: no bar in force"  # an answer of its own, apart from a judged "none"
ENOUGH, CORRECT, NOTHING, RULING_C = "enough on file", "correct silence", "no card called for", "ruling C"
BY_DESIGN, NOT_JUDGED = "off by design", "not judged"
THIN, UNEXPLAINED = "THIN EVIDENCE", "UNEXPLAINED SILENCE"
CHECKS = (ENOUGH, CORRECT, NOTHING, RULING_C, BY_DESIGN, NOT_JUDGED, THIN, UNEXPLAINED)
TIER_RANK = {None: 0, "emerging": 1, "pattern": 2, "established": 3}


def review_point(day: int) -> str:
    """The end of a replay day, as the ladder writer works it out the next morning."""
    return last_closed_review_point(f"{replay_gym.day_date(day + 1)}T15:00:00.000Z")["asOf"]


def _policies() -> list:
    return [{"policy_id": f"fake-{kind}-1", "policy_kind": kind, "version": 1, "status": "active", "parameters": parameters}
            for kind, parameters in BARS.items()]


def _gap_bar() -> dict:
    return {"policyVersion": gap_outcome.APPROVED_BAR["version"], "ratifiedByAccountId": "FAKE-ADMIN",
            "ratifiedByRole": "organization_admin", "bar": gap_outcome.APPROVED_BAR, "citations": ["fake"],
            "ratifiedAt": iso_from_ms(parse_ms(f"{replay_gym.day_date(replay_gym.BARS_FROM_DAY)}T12:00:00.000Z"))}


def _silence(found) -> str:
    return CORRECT if found else UNEXPLAINED


def _tier_check(answer, counted) -> str:
    if TIER_RANK[answer] > TIER_RANK[counted["tier"]]:
        return THIN
    if answer != counted["tier"]:
        return UNEXPLAINED
    return ENOUGH if answer else _silence(counted["why"])


def _track_a(taps, athlete, day, state, observations, pairs, counted) -> list:
    """The tier and ladder rows of one athlete and day."""
    if day < replay_gym.BARS_FROM_DAY:
        return [("tier", "not judged", NO_BAR_YET, ["no_pattern_bar_in_force"], "", _silence(counted["why"])),
                ("ladder", "not judged", NO_BAR_YET, ["no_pattern_bar_in_force"], "", _silence(counted["why"]))]
    as_of, policies = review_point(day), _policies()
    own = [o for o in observations if o["athleteId"] == athlete]
    evaluation = evaluate_pattern_tiers(replay_gym.GYM, athlete, replay_gym.BEHAVIOUR, own, observations,
                                        BARS["pattern_formation"], BARS["observer_calibration"], as_of, pairs=pairs)
    tier, counts = evaluation["tier"], evaluation["counts"]
    # Without a checked pair nothing counts, so every floor is missed: that is the one reason worth giving.
    checked = any(pair["calibrated"] for pair in evaluation["pairCalibrations"])
    held, disputed = ([f"{word} {evaluation[field]['attempts']}"] if evaluation[field]["attempts"] else []
                      for word, field in (("held", "heldForRulingConflict"), ("disputed", "disputed")))
    short = [] if tier else evaluation["standings"]["emerging"]["shortfalls"] if checked else ["no calibrated coach pair"]
    reasons = held + (short + disputed if counts["codedChances"] else disputed + short)  # nothing counted: the dispute is why
    share = "none" if counts["share"] is None else f"{counts['share']:.2f}"
    evidence = (f"sessions {counts['sessions']}; chances {counts['codedChances']}; share {share}; settings {counts['contexts']}; "
                f"days {counts['spanDays'] or 0}; coaches {counts['coaches']}; not counted {len(evaluation['unverifiedObservationIds'])}")
    rows = [("tier", "answers" if tier else "abstains", tier or "none", reasons, evidence, _tier_check(tier, counted))]

    bars = {name: {"policyId": f"fake-{kind}-1", "version": 1} for name, kind in
            (("pattern", "pattern_formation"), ("calibration", "observer_calibration"))}
    standing = {"organizationId": replay_gym.GYM, "athleteId": athlete, "behaviourKey": replay_gym.BEHAVIOUR, "asOf": as_of,
                "bars": bars, "notEvaluated": None, "evaluation": evaluation}
    admitted = ladder.admitted_ids(replay_gym.GYM, athlete, replay_gym.BEHAVIOUR, taps, as_of)
    saved = ladder.save_standing(state["ladder"], standing, admitted)["outcome"]
    newest = next((s for s in ladder.ladder_states(state["ladder"], policies) if s["athleteId"] == athlete), None)
    counts_now = bool(newest and newest["counted"])
    enough = counted["tier"] == "established"
    check = (ENOUGH if enough else THIN) if counts_now else (UNEXPLAINED if enough else CORRECT)
    rows.append(("ladder", "answers" if counts_now else "abstains", "counted" if counts_now else "not counted",
                 newest["reasons"] if newest else ["no snapshot"], f"snapshot {newest['sequence'] if newest else 'none'}; {saved}", check))
    return rows


def _lesson(taps) -> tuple:
    """The held lesson row. Its evidence is the fault rate a session, from one athlete's taps, judged by nothing."""
    rates = session_rates([{"sessionId": t["session_key"], "at": parse_ms(t["observed_at"]), "occurrence": t["polarity"] == "occurrence"}
                           for t in taps])
    evidence = f"sessions {len(rates)}; last session {rates[-1]['occurrences']} of {rates[-1]['trials']} readings show the fault" if rates else ""
    return "lesson", "held", "none", ["LESSON_BAR_HELD"], evidence, BY_DESIGN


def _track_b(gym, athlete, day, state) -> list:
    """The suggestion and gap-outcome rows of one athlete and day. A Rule 7 card is confirmed the day it appears."""
    today, gap = replay_gym.day_date(day), state["gaps"].get(athlete)
    started = gap and gap["started"]
    check_ins = [(d, c) for d in range(1, day + 1) if (c := replay_gym.check_in(gym, athlete, d, started)) is not None]
    sessions = [s for s in gym["sessions"][athlete] if s["day"] <= day]
    loads = weekly_session_loads(sessions, [athlete], today)
    coverage = weekly_load_coverage(sessions, [], [], [athlete], today)
    jumps = read_load_jumps(loads, coverage)
    windows = wellness_windows([c for _, c in check_ins], [athlete], today)
    cards = derive_suggestions({"rollup": [], "loadJumps": jumps, "wellnessDeclines": read_wellness_declines(windows),
                                "openGapTypes": {athlete: ["recovery"]} if gap else {}, "today": today})
    waiting = read_load_waiting(loads, coverage)
    counted = replay_check.suggestion(sessions, check_ins, day)
    evidence = f"load ratio {jumps[0]['ratio']:.2f}" if jumps else "load ratio none"
    if windows and windows[0]["energy_recent_avg"] is not None and windows[0]["energy_prior_avg"] is not None:
        evidence += f"; energy {windows[0]['energy_prior_avg']:.1f} to {windows[0]['energy_recent_avg']:.1f}"

    answer, reasons, called_for = "+".join(c["rule"] for c in cards) or "none", [], counted["card"]
    if cards:
        row_state, check = "flags", ENOUGH if answer == called_for and gap is None else THIN
    elif gap:
        row_state, reasons, check = "quiet", ["recovery gap already open"], NOT_JUDGED
    elif jumps:
        row_state, check = "quiet", UNEXPLAINED if called_for or counted["why"] else NOTHING
    elif waiting:  # blockedLoadCards: the board shows a card that cannot be confirmed
        row_state, answer, reasons, check = "waits", "waiting on data", waiting[0]["missing"], _silence("sessions without a rating" in counted["why"])
    else:
        row_state, reasons, check = "abstains", ["load cannot be compared"], _silence(counted["why"])
    rows = [("suggestion", row_state, answer, reasons, evidence, check)]

    card = next((c for c in cards if c["rule"] == "load_up_wellness_down"), None)
    if card:
        gap = state["gaps"][athlete] = {"confirmed": day, "starts": day + replay_gym.WORK_STARTS_AFTER_DAYS, "started": None,
                                        "detectionData": card["evidence"], "energy_fell": "energy" in counted.get("worse", [])}
    if gap is None:
        return [*rows, ("gap outcome", "quiet", "none", ["no gap"], "", NOT_JUDGED)]
    if day >= gap["starts"]:
        gap["started"] = gap["starts"]
    delivered = gap["started"] and replay_gym.day_date(gap["started"])
    result = gap_outcome.assess_gap_outcome({
        "gapId": f"fake-gap-{athlete.lower()}", "detectedFrom": f"{gap_outcome.DETECTED_FROM_RULE_PREFIX}load_up_wellness_down",
        "detectionData": gap["detectionData"], "evaluationDay": replay_gym.day_date(gap["confirmed"]), "deliveredDay": delivered,
        "readings": [{"observedAt": c["date"], "value": c["energy"]} for _, c in check_ins],
    }, _gap_bar() if day >= replay_gym.BARS_FROM_DAY else None)
    answered = result["outcome"] in ("improvement_supported", "no_improvement_shown")
    before, after = replay_check.gap_readings(check_ins, gap["confirmed"], gap["started"], day) if delivered else (0, 0)
    enough = gap["energy_fell"] and before == after == 5 and day >= replay_gym.BARS_FROM_DAY
    if answered:
        check = ENOUGH if enough else THIN
    else:
        check = CORRECT if not enough else RULING_C if "RULING_C_ABSTAINED" in result["reasons"] else UNEXPLAINED
    return [*rows, ("gap outcome", "answers" if answered else "abstains", result["outcome"], result["reasons"],
                    f"confirmed day {gap['confirmed']}; work from day {gap['starts']}; before {result['baseline']}; after {result['after']}", check)]


def _bars(stage, in_force) -> str:
    if stage == "lesson":
        return LESSON_BAR
    return f"{STAGE_BARS[stage]} {'assumed ratified' if in_force else 'not in force'}" if stage in STAGE_BARS else "uses no bar"


def replay(gym) -> list:
    """Every row of one gym, in the order of day, athlete and stage."""
    state = {"ladder": [], "gaps": {}}
    observations = [observation_from_stored(t) for t in gym["taps"]]
    previous: dict = {}
    rows = []
    for day in range(1, gym["days"] + 1):
        bars = BARS if day >= replay_gym.BARS_FROM_DAY else None
        # A plain cut by day: the twin applies its own cut-off at the review point too.
        known = [o for o, t in zip(observations, gym["taps"]) if t["day"] <= day]
        taps = [t for t in gym["taps"] if t["day"] <= day]
        pairs = judged_pairs(replay_gym.GYM, replay_gym.BEHAVIOUR, known, bars["pattern_formation"],
                             bars["observer_calibration"], review_point(day)) if bars else {}
        good = replay_check.checked_coaches(taps, day, bars)
        for athlete in gym["athletes"]:
            own = [t for t in taps if t["athlete_id"] == athlete]
            counted = replay_check.tier(own, day, bars, good)
            found = _track_a(taps, athlete, day, state, known, pairs, counted) + _track_b(gym, athlete, day, state)
            found.append(_lesson(own))
            for stage, row_state, answer, reasons, evidence, check in found:
                track, joined, code = STAGES[stage]
                before = previous.get((athlete, stage), "none yet")
                previous[athlete, stage] = answer
                rows.append(dict(zip(COLUMNS, (
                    day, replay_gym.day_date(day), athlete, track, stage, row_state, answer, reasons, evidence, before,
                    before not in ("none yet", answer), check, joined, code,
                    _bars(stage, bars is not None)), strict=True)))
    return rows


def _first(rows, wanted):
    return next((r["day"] for r in rows if r["answer"] in wanted), None)


def expectations(rows) -> dict:
    """What PREREGISTRATION.md says each script should show: name -> did it. Only for athletes in the replay."""
    of: dict = {}
    for r in rows:
        of.setdefault((r["athlete"], r["stage"]), []).append(r)
    last = {key: found[-1] for key, found in of.items()}
    tiers = ("emerging", "pattern", "established")
    third = replay_gym.THIRD_COACH_FROM_DAY

    def tier(a):
        return of[a, "tier"]

    def rule7(a):
        return _first(of[a, "suggestion"], ["load_up_wellness_down"]) is not None

    def outcomes(a):
        return {r["answer"] for r in of[a, "gap outcome"]}

    def silent(a):
        return ({r["state"] for r in of[a, "tier"] + of[a, "ladder"] + of[a, "suggestion"]} <= {"abstains", "not judged"}
                and outcomes(a) == {"none"})

    tests = {
        "FAKE-A1": ("reaches established, and the ladder counts it",
                    lambda a: _first(tier(a), ["established"]) is not None and _first(of[a, "ladder"], ["counted"]) is not None),
        "FAKE-A2": ("never gets a tier", lambda a: _first(tier(a), tiers) is None),
        "FAKE-A3": ("never gets a tier; the disputed chances are listed on some day",
                    lambda a: _first(tier(a), tiers) is None and any(x.startswith("disputed") for r in tier(a) for x in r["reasons"])),
        "FAKE-A4": ("gets a tier before the fault stops, and has none at the end",
                    lambda a: (_first(tier(a), tiers) or 999) < replay_gym.FADE_FROM_DAY and last[a, "tier"]["answer"] == "none"),
        "FAKE-A5": (f"gets a tier before day {third}, and none from then on",
                    lambda a: (_first(tier(a), tiers) or 999) < third and _first([r for r in tier(a) if r["day"] >= third], tiers) is None),
        "FAKE-B1": ("Rule 7 card, then `improvement_supported`", lambda a: rule7(a) and "improvement_supported" in outcomes(a)),
        "FAKE-B2": ("Rule 7 card, and never `improvement_supported`", lambda a: rule7(a) and "improvement_supported" not in outcomes(a)),
        "FAKE-B3": ("Rule 7 card, and still too few check-ins at the end",
                    lambda a: rule7(a) and "TOO_FEW_AFTER_POINTS" in last[a, "gap outcome"]["reasons"]),
        "FAKE-B4": ("load card first, then Rule 7; never `improvement_supported`, since back to usual is not above usual",
                    lambda a: rule7(a) and (_first(of[a, "suggestion"], ["load_jumped"]) or 999)
                    < _first(of[a, "suggestion"], ["load_up_wellness_down"]) and "improvement_supported" not in outcomes(a)),
        "FAKE-B5": ("never a card of any kind", lambda a: all(r["state"] not in ("flags", "waits") for r in of[a, "suggestion"])),
        "FAKE-B6": ("never a card a coach can confirm; the board shows a card waiting on ratings",
                    lambda a: all(r["state"] != "flags" for r in of[a, "suggestion"])
                    and any(r["state"] == "waits" for r in of[a, "suggestion"])),
        "FAKE-N1": ("silent on every day", silent),
    }
    return {a: {"expected": text, "happened": bool(test(a))} for a, (text, test) in tests.items() if (a, "tier") in of}


def count(rows) -> dict:
    """Counts of one gym that add up over gyms, by ``stage|...``."""
    tally: Counter = Counter()
    for r in rows:
        tally[f"check|{r['stage']}|{r['check']}"] += 1
        tally[f"state|{r['stage']}|{r['state']}"] += 1
        if r["changed"]:
            tally[f"changed|{r['stage']}"] += 1
        if r["state"] in ("abstains", "not judged", "waits"):
            for reason in r["reasons"]:
                word = reason.split(":")[0].rstrip("0123456789 ")
                tally[f"reason|{r['stage']}|{word}"] += 1
    for athlete, found in expectations(rows).items():
        tally[f"expected|{athlete}"] += found["happened"]
    return dict(tally)


def gym_counts(task) -> dict:
    """One gym of the many, by number: the unit of work of a process pool."""
    master, number, athletes, days = task
    return count(replay(replay_gym.make_gym(derive_seed(master, "gym", number), athletes, days)))
