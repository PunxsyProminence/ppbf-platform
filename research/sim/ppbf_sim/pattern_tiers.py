"""Python twin of the pattern tiers: stored taps to emerging, pattern, established, or none.

Source of truth, under apps/web/src/server/pilot/patterns/: ``fromStore.ts``
(``observationFromStored``, ``standingBars``, ``evaluateStoredPatternStanding``), ``evidence.ts``
(``admitObservations``, ``detectVideoContradiction``, ``summarizeAttribution``), ``episodes.ts``
(``collapseToEpisodes``), ``inference/reliability.ts`` (``assessPairCalibration``,
``applyOngoingDoubleCoding``) and ``tiers.ts`` (``evaluatePatternTiers``); and
``lastClosedReviewPoint`` of knowledgeLadderWriter.ts; and ``readBehaviourReadingsForEvaluation`` of
behaviourObservations.ts, held to the real SQL by behaviourSampleWindows.pg.test.ts. Copied step by step; see single_case.py for
the twin rules. Readings and results keep the TypeScript's own key names.

Not copied:
- the refusal of an unreadable bar (``barFor``: its shape, tiers that rise, a window as long as the
  longest span), except its whole numbers: 30.0 is read as 30, and 30.5 or a number below the app's
  minimum is refused, never cut. A caller that tries bars of its own must give only bars the app would accept;
- ``placementReadings``, which only the held lesson path would pass;
- the fields the tiers never read (task constraint, fatigue context, the source's reference id);
- when a report was written. ``readings_for_evaluation`` answers for the rows it is given, as they
  stand. A revision keeps the time of the report it revises, so ``as_of`` does not hide it: a caller
  that replays day by day must hold back each revision until the day it was written.

Ids: in the collapse, readings at one instant are ordered by episode key, then by id, here by code
point and in the app by UTF-16 unit, which differ only above U+FFFF. Admission still orders by the
text ``observedAt|observationId``, here by code point and in the app by ``localeCompare``. Use uuids,
or zero-padded lower-case letters, digits and hyphens: other ids (``a1_5`` beside ``a10_2``) can
order differently there.
Times: whole ISO instants to the millisecond, from 2007 on. A time that starts like a date but is
written another way (six decimals, no ``T``) is refused, though the app may read it. The refusal is
in ``observation_from_stored``, so build every reading with it. ``24:00:00`` is refused before Python 3.14
and read as the next midnight from it on. A gym-day phase edge is ``YYYY-MM-DD``.
"""

from __future__ import annotations

import json
import math
from datetime import date, timedelta
from functools import lru_cache

from .day_windows import gym_day
from .js_compat import iso_from_ms, is_integer, parse_ms

TIERS = ("emerging", "pattern", "established")
ATTRIBUTION_TARGETS = ("athlete", "coach_cue", "task_design", "partner_role", "environment", "equipment", "unresolved")
CERTAINTY_ORDER = ("stated", "probable", "uncertain")
HUMAN_JUDGEMENT_SOURCE_TYPES = ("coach_tag", "manual")

_ms = lru_cache(maxsize=None)(parse_ms)


@lru_cache(maxsize=None)
def _gym_day_number(instant: str) -> int:
    return date.fromisoformat(gym_day(instant)).toordinal()


@lru_cache(maxsize=None)
def _key(*parts) -> str:
    """``JSON.stringify`` of an array of strings: ties between attempts are broken on this text."""
    return json.dumps(parts, separators=(",", ":"), ensure_ascii=False)


def _sort_key(reading):
    return f"{reading['observedAt']}|{reading['observationId']}"


def _instant(at: str) -> float:
    """``instantOf`` (episodes.ts): a time that cannot be read goes last."""
    ms = _ms(at)
    return math.inf if math.isnan(ms) else ms


def _by_human(reading) -> bool:
    return reading["interpretation"] == "human_observed"


# ── learningPolicies.ts: the whole numbers of a bar, with the least each may be ──
WHOLE_IN_TIER = {"minimumSessions": 1, "minimumCodedChances": 1, "minimumContexts": 1, "minimumSpanDays": 0,
                 "lapseAfterMisses": 1}


def _whole(holder, name, minimum, at) -> int:
    value = holder[name]
    if not is_integer(value) or value < minimum:
        raise ValueError(f"{at}.{name} must be a whole number of at least {minimum}: {value!r}")
    return int(value)


def _calibration_bar(bar) -> dict:
    return {**bar, "minimumPairedJudgments": _whole(bar, "minimumPairedJudgments", 2, "parameters")}


def _pattern_bar(bar) -> dict:
    tiers = {}
    for name in TIERS:
        tier, at = bar["tiers"][name], f"parameters.tiers.{name}"
        rule = {**tier["observers"], "minimumCoaches": _whole(tier["observers"], "minimumCoaches", 1, f"{at}.observers")}
        if rule["minimumSessionsPerCoach"] is not None:
            rule["minimumSessionsPerCoach"] = _whole(rule, "minimumSessionsPerCoach", 1, f"{at}.observers")
        tiers[name] = {**tier, **{key: _whole(tier, key, least, at) for key, least in WHOLE_IN_TIER.items()}, "observers": rule}
    return {**bar, "currentWithinDays": _whole(bar, "currentWithinDays", 1, "parameters"), "tiers": tiers}


# ── evidence.ts ──
def _scope_failure(scope, reading):
    if reading["organizationId"] != scope["organizationId"]:
        return "ORGANIZATION_SCOPE_MISMATCH"
    if reading["athleteId"] != scope["athleteId"]:
        return "ATHLETE_SCOPE_MISMATCH"
    if reading["behaviourKey"] != scope["behaviourKey"]:
        return "BEHAVIOUR_KEY_MISMATCH"
    return "INVALID_TIMESTAMP" if math.isnan(_ms(reading["observedAt"])) else None


def admit_observations(scope, observations, as_of) -> dict:
    as_of_ms = _ms(as_of)
    if math.isnan(as_of_ms):
        raise TypeError("admitObservations requires asOf, when given, to be a valid timestamp.")
    ordered = sorted((o for o in observations if not _ms(o["observedAt"]) > as_of_ms), key=_sort_key)
    revisions: dict = {}
    standing = set()
    for o in ordered:
        if o["observationId"] in standing:
            continue
        standing.add(o["observationId"])
        if _scope_failure(scope, o) is not None or o["source"]["quality"] == "failed":
            continue
        if o["supersedesObservationId"] and o["observerAccountId"]:
            revisions.setdefault(o["supersedesObservationId"], set()).add(o["observerAccountId"])
    admitted, excluded, seen = [], [], set()
    for o in ordered:
        oid = o["observationId"]
        if oid in seen:
            reason = "DUPLICATE_OBSERVATION_ID"
        else:
            seen.add(oid)
            reason = _scope_failure(scope, o)
            if reason is None and (o["supersedesObservationId"] == oid or (
                    o["observerAccountId"] is not None and o["observerAccountId"] in revisions.get(oid, ()))):
                reason = "SUPERSEDED_OBSERVATION"
            if reason is None and o["source"]["quality"] == "failed":
                reason = "SOURCE_QUALITY_FAIL"
        if reason is None:
            admitted.append(o)
        else:
            excluded.append({"observationId": oid, "reason": reason})
    return {"admitted": admitted, "excluded": excluded}


def _detect_video_contradiction(readings) -> bool:
    groups: dict = {}
    for r in readings:
        if r["opportunityKey"]:
            groups.setdefault((r["sessionId"], r["taskContextKey"], r["opportunityKey"]), []).append(r)
    for group in groups.values():
        video = {r["polarity"] for r in group if r["source"]["type"] == "computer_vision"}
        human = {r["polarity"] for r in group if r["source"]["type"] in HUMAN_JUDGEMENT_SOURCE_TYPES}
        if any(v != h for v in video for h in human):
            return True
    return False


def _summarize_attribution(episodes) -> dict:
    shown = [e for e in episodes if e["polarity"] == "occurrence"]
    tally = {target: 0 for target in ATTRIBUTION_TARGETS}
    for e in shown:
        tally[e["attribution"]["target"]] += 1
    ranked = sorted((t for t in ATTRIBUTION_TARGETS if tally[t] > 0), key=lambda t: -tally[t])
    leads = len(ranked) == 1 or (len(ranked) > 1 and tally[ranked[0]] > tally[ranked[1]])
    return {
        "tally": tally,
        "leading": ranked[0] if leads else None,
        "athleteShare": tally["athlete"] / len(shown) if shown else None,
        "nonAthleteImplicated": any(tally[t] > 0 for t in ATTRIBUTION_TARGETS if t not in ("athlete", "unresolved")),
        "uncertainCount": len([e for e in shown if e["attribution"]["certainty"] == "uncertain"]),
    }


# ── episodes.ts ──
def _episode_key(reading) -> str:
    if reading["opportunityKey"]:
        return _key("attempt", reading["sessionId"], reading["taskContextKey"], reading["opportunityKey"])
    return _key("reading", reading["observationId"])


def _merged_attribution(readings) -> dict:
    if len({r["attribution"]["target"] for r in readings}) != 1:
        return {"target": "unresolved", "certainty": "uncertain"}
    return {"target": readings[0]["attribution"]["target"],
            "certainty": max((r["attribution"]["certainty"] for r in readings), key=CERTAINTY_ORDER.index)}


def _collapse_to_episodes(readings):
    """(episodes, every reading of each by its representative's id, disputed episode keys)."""
    groups: dict = {}
    for r in sorted(readings, key=lambda r: (_instant(r["observedAt"]), _episode_key(r), r["observationId"])):
        groups.setdefault(_episode_key(r), []).append(r)
    episodes, readings_of, disputed = [], {}, []
    for key, group in groups.items():
        if len({r["polarity"] for r in group}) > 1:
            disputed.append(key)
            continue
        first = next((r for r in group if _by_human(r)), group[0])
        if len(group) > 1:
            first = {**first, "attribution": _merged_attribution(group)}
        episodes.append(first)
        readings_of[first["observationId"]] = group
    return episodes, readings_of, disputed


# ── inference/reliability.ts ──
def _agreement_of(judgments) -> dict:
    both = neither = first_only = second_only = 0
    for _, _, first, second in judgments:
        if first and second:
            both += 1
        elif not first and not second:
            neither += 1
        elif first:
            first_only += 1
        else:
            second_only += 1
    n = len(judgments)
    split = first_only + second_only
    observed = (both + neither) / n if n else None
    p_first = (both + first_only) / n if n else 0
    p_second = (both + second_only) / n if n else 0
    chance = p_first * p_second + (1 - p_first) * (1 - p_second)
    return {
        "pairedJudgments": n,
        "observedAgreement": observed,
        "kappa": None if observed is None or chance >= 1 else (observed - chance) / (1 - chance),
        "presentAgreement": None if 2 * both + split == 0 else (2 * both) / (2 * both + split),
        "absentAgreement": None if 2 * neither + split == 0 else (2 * neither) / (2 * neither + split),
    }


def _standing_window(ordered, size, latest):
    if latest["kappa"] is not None:
        return latest
    for end in range(len(ordered) - 1, size - 1, -1):
        window = _agreement_of(ordered[end - size:end])
        if window["kappa"] is not None:
            return window
    return None


def _verdict(verdicts, reading):
    coach = reading["observerAccountId"]
    same = verdicts.get(coach, reading["polarity"]) == reading["polarity"]
    verdicts[coach] = reading["polarity"] if same else "both"


def _attempt_key(reading) -> str:
    return _key(reading["organizationId"], reading["athleteId"], reading["behaviourKey"], _episode_key(reading))


def assess_pair_calibration(readings, bar) -> dict:
    """Pairs keyed by their two sorted observers."""
    bar = _calibration_bar(bar)
    attempts: dict = {}
    for r in readings:
        if r["observerAccountId"] and _by_human(r) and r["opportunityKey"]:
            verdicts, at = attempts.setdefault(_attempt_key(r), ({}, {}))
            _verdict(verdicts, r)
            at[r["observerAccountId"]] = max(at.get(r["observerAccountId"], -math.inf), _ms(r["observedAt"]))
    by_pair: dict = {}
    for attempt, (verdicts, at) in attempts.items():
        coaches = sorted(c for c in verdicts if verdicts[c] != "both")
        for i, a in enumerate(coaches):
            for b in coaches[i + 1:]:
                by_pair.setdefault((a, b), []).append(
                    (max(at[a], at[b]), attempt, verdicts[a] == "occurrence", verdicts[b] == "occurrence"))
    pairs = {}
    size = bar["minimumPairedJudgments"]
    for pair, judgments in by_pair.items():
        ordered = sorted(judgments, key=lambda j: (j[0], j[1]))
        pooled = _agreement_of(ordered)
        recent = _agreement_of(ordered[-size:])
        standing = _standing_window(ordered, size, recent)
        pairs[pair] = {
            "observers": list(pair), **pooled, "recent": recent,
            "calibrated": pooled["pairedJudgments"] >= bar["minimumPairedJudgments"] and standing is not None
            and standing["observedAgreement"] >= bar["minimumAgreement"] and standing["kappa"] >= bar["minimumKappa"],
        }
    return pairs


def _phase_edge(phase, value, open_end):
    if value is None:
        return open_end
    if phase.get("gymDays"):
        return date.fromisoformat(value).toordinal()
    if math.isnan(_ms(value)):
        raise ValueError(f"a phase edge must be a full ISO instant: {value!r}")
    return _ms(value)


def apply_ongoing_double_coding(pairs, readings, phases, bar, as_of) -> dict:
    as_of_ms = _ms(as_of)

    def position(phase, instant):
        return _gym_day_number(instant) if phase.get("gymDays") else _ms(instant)

    spans = [(p, _phase_edge(p, p["from"], -math.inf), _phase_edge(p, p["to"], math.inf)) for p in phases or []]
    usable = bool(spans) and all(end > start for _, start, end in spans)
    started = [s for s in spans if s[1] <= position(s[0], as_of)] if usable else []
    sessions: dict = {}
    for r in readings:
        at = _ms(r["observedAt"])
        if math.isnan(at) or at > as_of_ms or r["source"]["quality"] == "failed":
            continue
        record = sessions.setdefault(r["sessionId"], {"instants": [], "coaches": set(), "attempts": {}})
        record["instants"].append((at, r["observedAt"]))
        if r["observerAccountId"] and _by_human(r):
            record["coaches"].add(r["observerAccountId"])
            if r["opportunityKey"]:
                _verdict(record["attempts"].setdefault(_attempt_key(r), {}), r)
    placed = []
    for record in sessions.values():
        low, high = min(record["instants"])[1], max(record["instants"])[1]
        index = next((i for i, (phase, start, end) in enumerate(started)
                      if start <= position(phase, low) < end and start <= position(phase, high) < end), None)
        if index is not None:
            placed.append((index, record))
    result = {}
    for (first, second), pair in pairs.items():
        ongoing = {"current": False, "reason": "abstained", "shares": []}
        if started:
            tallies = [[0, 0] for _ in started]
            for index, record in placed:
                if first in record["coaches"] or second in record["coaches"]:
                    tallies[index][0] += 1
                    if any(v.get(first, "both") != "both" and v.get(second, "both") != "both"
                           for v in record["attempts"].values()):
                        tallies[index][1] += 1
            if bar["ongoingDoubleCodedScope"] == "overall":
                tallies = [[sum(t[0] for t in tallies), sum(t[1] for t in tallies)]]
            empty = any(either == 0 for either, _ in tallies)
            shares = [both / either for either, both in tallies if either > 0]
            current = not empty and all(share >= bar["ongoingDoubleCodedShare"] for share in shares)
            ongoing = {"current": current, "shares": shares,
                       "reason": "abstained" if empty else "met" if current else "share_missed"}
        result[(first, second)] = {**pair, "ongoing": ongoing, "calibrated": pair["calibrated"] and ongoing["current"]}
    return result


# ── tiers.ts ──
def _observers_of(readings) -> list:
    return sorted({r["observerAccountId"] for r in readings if _by_human(r) and r["observerAccountId"]})


def _calibrated(pairs, a, b) -> bool:
    return pairs.get((a, b) if a < b else (b, a), {}).get("calibrated", False)


def _pairs_calibrated(coaches, pairs) -> bool:
    return all(_calibrated(pairs, a, b) for i, a in enumerate(coaches) for b in coaches[i + 1:])


def _has_calibrated_group(coaches, size, pairs, chosen=()) -> bool:
    if len(chosen) >= size:
        return True
    return any(all(_calibrated(pairs, other, coach) for other in chosen)
               and _has_calibrated_group(coaches[i + 1:], size, pairs, (*chosen, coach))
               for i, coach in enumerate(coaches))


def _coded_chances(episodes, readings_of) -> list:
    return sorted((e for e in episodes if any(_by_human(r) for r in readings_of[e["observationId"]])),
                  key=lambda e: _instant(e["observedAt"]))


def pattern_window_phase(bar, as_of) -> list:
    first = date.fromisoformat(gym_day(as_of)) - timedelta(days=_whole(bar, "currentWithinDays", 1, "parameters"))
    return [{"from": first.isoformat(), "to": None, "gymDays": True}]


def judged_pairs(organization_id, behaviour_key, readings, bar, calibration, as_of, phases="window") -> dict:
    """The coach pairs as ``evaluatePatternTiers`` judges them. They are the same for every athlete of
    a gym for one behaviour at one instant, under the same bar, calibration and phases, so a caller may
    compute them once and pass them on."""
    bar = _pattern_bar(bar)
    if calibration is None:
        return {}
    by_athlete: dict = {}
    for r in readings:
        by_athlete.setdefault(r["athleteId"], []).append(r)
    admitted = []
    for athlete_id in sorted(by_athlete):
        scope = {"organizationId": organization_id, "athleteId": athlete_id, "behaviourKey": behaviour_key}
        admitted += admit_observations(scope, by_athlete[athlete_id], as_of)["admitted"]
    if phases == "window":
        phases = pattern_window_phase(bar, as_of)
    return apply_ongoing_double_coding(assess_pair_calibration(admitted, calibration), admitted, phases, calibration, as_of)


# tiers.ts's order of the reasons.
SHORTFALLS = ("sessions", "coded_chances", "share", "contexts", "span", "observers", "lapsed")


def chance_counts(shown, sessions, days, at=None) -> dict:
    """The counts of a tier that need only the chances. lesson_series.py uses them too.

    ``shown``: every counted chance in time order, True where the fault showed. ``sessions``: how many
    sessions they came from. ``days``: the day numbers they fell on, in any order. ``at``: their
    instants; left out, each chance has its own. The trailing misses go an instant at a time, and an
    instant that holds a hit ends them.
    """
    occurrences = shown.count(True)
    at = range(len(shown)) if at is None else at
    trailing, end = 0, len(shown)
    while end > 0 and not shown[end - 1]:
        start = end - 1
        while start > 0 and at[start - 1] == at[end - 1]:
            start -= 1
        if any(shown[start:end]):
            break
        trailing, end = trailing + end - start, start
    return {"sessions": sessions, "codedChances": len(shown), "occurrences": occurrences,
            "share": occurrences / len(shown) if shown else None,
            "spanDays": max(days) - min(days) if days else None, "trailingMisses": trailing}


def chance_shortfalls(counts, tier) -> list:
    """The floors of one tier that those counts miss."""
    return [word for word, missed in (
        ("sessions", counts["sessions"] < tier["minimumSessions"]),
        ("coded_chances", counts["codedChances"] < tier["minimumCodedChances"]),
        ("share", counts["share"] is None or counts["share"] < tier["minimumShare"]),
        ("span", counts["spanDays"] is None or counts["spanDays"] < tier["minimumSpanDays"]),
        ("lapsed", counts["trailingMisses"] >= tier["lapseAfterMisses"])) if missed]


def evaluate_pattern_tiers(organization_id, athlete_id, behaviour_key, observations, calibration_readings, bar,
                           calibration, as_of, phases="window", pairs=None) -> dict:
    if math.isnan(_ms(as_of)):
        raise TypeError("evaluatePatternTiers requires a valid asOf timestamp.")
    bar = _pattern_bar(bar)
    calibration = None if calibration is None else _calibration_bar(calibration)
    scope = {"organizationId": organization_id, "athleteId": athlete_id, "behaviourKey": behaviour_key}
    admitted = admit_observations(scope, observations, as_of)["admitted"]
    if pairs is None or calibration is None:
        pairs = judged_pairs(organization_id, behaviour_key, calibration_readings, bar, calibration, as_of, phases)
    first_day = _gym_day_number(as_of) - bar["currentWithinDays"]
    current = [r for r in admitted if _gym_day_number(r["observedAt"]) >= first_day]

    trusted = {coach for pair in pairs.values() if pair["calibrated"] for coach in pair["observers"]}

    def by_trusted(r):
        return _by_human(r) and r["observerAccountId"] in trusted

    attempts: dict = {}
    for r in current:
        attempts.setdefault(_episode_key(r), []).append(r)
    unverified, held = set(), set()
    for attempt, readings in attempts.items():
        coaches = _observers_of(readings)
        together = _pairs_calibrated(coaches, pairs)
        unverified |= {r["observationId"] for r in readings if _by_human(r) and not (together and by_trusted(r))}
        calibrated = [r for r in readings if by_trusted(r)]
        would_count = (bool(calibrated) and _pairs_calibrated(_observers_of(calibrated), pairs)
                       and all(r["polarity"] == calibrated[0]["polarity"] for r in calibrated))
        if would_count and (any(c not in trusted for c in coaches)
                            or any(not by_trusted(r) and r["polarity"] != calibrated[0]["polarity"] for r in readings)):
            held.add(attempt)
    counting = [r for r in current if _by_human(r) and r["observationId"] not in unverified]

    left_out = set(_collapse_to_episodes(counting)[2])
    dissent = {k for k in _collapse_to_episodes(current)[2]
               if k not in left_out and any(_by_human(r) for r in attempts[k])}

    def listed(keys):
        return {"attempts": len(keys),
                "observationIds": sorted(r["observationId"] for r in current if _episode_key(r) in keys)}

    film_contradicts = _detect_video_contradiction(current) or any(
        film["source"]["type"] == "computer_vision" and not _by_human(film)
        and any(_by_human(person) and person["polarity"] != film["polarity"] for person in readings)
        for readings in attempts.values() for film in readings)
    withheld = ["VIDEO_CONTRADICTS_OBSERVER"] if film_contradicts else []
    counted = [r for r in counting if _episode_key(r) not in left_out]
    collapsed, readings_of, _ = _collapse_to_episodes(counted)
    shown_only = _coded_chances(*_collapse_to_episodes([r for r in current if r["observationId"] in unverified])[:2])

    episodes = _coded_chances(collapsed, readings_of)
    occurrences = [e for e in episodes if e["polarity"] == "occurrence"]

    sessions_by_coach: dict = {}
    saw_it = set()
    for r in counted:
        sessions_by_coach.setdefault(r["observerAccountId"], set()).add(r["sessionId"])
        if r["polarity"] == "occurrence":
            saw_it.add(r["observerAccountId"])
    coaches = sorted(saw_it)
    sessions = {e["sessionId"] for e in episodes}
    double_coded = {e["sessionId"] for e in episodes if len(_observers_of(readings_of[e["observationId"]])) >= 2}
    counts = {
        **chance_counts([e["polarity"] == "occurrence" for e in episodes], len(sessions),
                        [_gym_day_number(e["observedAt"]) for e in episodes], [_instant(e["observedAt"]) for e in episodes]),
        "contexts": len({e["taskContextKey"] for e in occurrences}),
        "coaches": len(coaches),
        "doubleCodedShare": len(double_coded) / len(sessions) if sessions else None,
    }

    def observers_met(rule):
        qualifying = [c for c in coaches if len(sessions_by_coach[c]) >= (rule["minimumSessionsPerCoach"] or 0)]
        route = (_has_calibrated_group(qualifying, rule["minimumCoaches"], pairs) if rule["coachesMustAgree"]
                 else len(qualifying) >= rule["minimumCoaches"])
        return route or (rule["orDoubleCodedShare"] is not None and counts["doubleCodedShare"] is not None
                         and counts["doubleCodedShare"] >= rule["orDoubleCodedShare"])

    standings = {}
    for name in TIERS:
        tier = bar["tiers"][name]
        missed = chance_shortfalls(counts, tier)
        missed += ["contexts"] if counts["contexts"] < tier["minimumContexts"] else []
        missed += [] if observers_met(tier["observers"]) else ["observers"]
        shortfalls = [word for word in SHORTFALLS if word in missed]
        standings[name] = {"met": not shortfalls and not withheld and not held, "shortfalls": shortfalls}

    return {
        **scope,
        "tier": next((name for name in reversed(TIERS) if standings[name]["met"]), None),
        "standings": standings,
        "counts": counts,
        "withheld": withheld,
        "disputed": listed(left_out),
        "uncountedDissent": listed(dissent),
        "heldForRulingConflict": listed(held),
        "singleObserver": len(coaches) == 1,
        "calibrationBarInForce": calibration is not None,
        "unverifiedObservationIds": sorted(unverified),
        "unverifiedCounts": {"codedChances": len(shown_only),
                             "occurrences": len([e for e in shown_only if e["polarity"] == "occurrence"])},
        "pairCalibrations": list(pairs.values()),
        "attribution": _summarize_attribution(collapsed),
        "asOf": as_of,
        "humanReviewRequired": True,
    }


# ── behaviourObservations.ts ──
def readings_for_evaluation(reports, windows, organization_id, behaviour_key) -> list:
    """The stored reports the app reads for one behaviour of one gym, oldest first.

    Left out: a report another one replaces, a de-identified report, and every tap of a sampled window
    still open. A report has the stored columns and ``deidentified``; a window has ``organization_id``,
    ``behaviour_key``, ``closed`` and ``episode_ids``, one for each of its chances. Times are written
    in one form, whole UTC instants to the millisecond, so they sort as text.
    """
    gym = [r for r in reports if r["organization_id"] == organization_id]
    replaced = {r["supersedes_observation_id"] for r in gym}
    hidden = {episode for w in windows if w["organization_id"] == organization_id and w["behaviour_key"] == behaviour_key
              and not w["closed"] for episode in w["episode_ids"]}
    return sorted((r for r in gym if r["behaviour_key"] == behaviour_key and not r["deidentified"]
                   and r["episode_id"] not in hidden and r["observation_id"] not in replaced),
                  key=lambda r: (r["observed_at"], r["observation_id"]))


# ── fromStore.ts ──
def observation_from_stored(row) -> dict:
    if row["polarity"] not in ("occurrence", "counterexample"):  # the database's own check
        raise ValueError(f"polarity must be occurrence or counterexample: {row['polarity']!r}")
    ms = _ms(row["observed_at"])
    if math.isnan(ms) and row["observed_at"][:4].isdecimal():
        raise ValueError(f"observed_at must be a full ISO instant to the millisecond: {row['observed_at']!r}")
    return {
        "observationId": row["observation_id"], "organizationId": row["organization_id"],
        "athleteId": row["athlete_id"], "behaviourKey": row["behaviour_key"], "sessionId": row["session_key"],
        "taskContextKey": row["task_context_key"],
        "observedAt": row["observed_at"] if math.isnan(ms) else iso_from_ms(ms),
        "opportunityKey": row["episode_id"], "source": {"type": row["source_type"], "quality": row["source_quality"]},
        "observerAccountId": row["observer_account_id"], "interpretation": row["interpretation"],
        "polarity": row["polarity"],
        "attribution": {"target": row["attribution_target"], "certainty": row["attribution_certainty"]},
        "supersedesObservationId": row["supersedes_observation_id"],
    }


def bar_in_force(policies, kind):
    active = [p for p in policies if p["policy_kind"] == kind and p["status"] == "active"]
    return max(active, key=lambda p: p["version"], default=None)


def evaluate_stored_pattern_standing(organization_id, athlete_id, behaviour_key, as_of, active_policies, gym_readings) -> dict:
    pattern, calibration = (bar_in_force(active_policies, k) for k in ("pattern_formation", "observer_calibration"))
    evaluation = None
    if pattern is not None:
        readings = [observation_from_stored(r) for r in gym_readings if r["behaviour_key"] == behaviour_key]
        evaluation = evaluate_pattern_tiers(
            organization_id, athlete_id, behaviour_key, [r for r in readings if r["athleteId"] == athlete_id], readings,
            pattern["parameters"], calibration["parameters"] if calibration else None, as_of)
    return {
        "organizationId": organization_id, "athleteId": athlete_id, "behaviourKey": behaviour_key, "asOf": as_of,
        "bars": {name: {"policyId": p["policy_id"], "version": p["version"]} if p else None
                 for name, p in (("pattern", pattern), ("calibration", calibration))},
        "notEvaluated": None if pattern is not None else "no_pattern_bar_in_force",
        "evaluation": evaluation,
    }


# ── knowledgeLadderWriter.ts ──
def last_closed_review_point(now: str) -> dict:
    """The last millisecond, on the gym's clock, of the last gym day that has ended."""
    today = gym_day(now)
    midnight = next(f"{today}T0{hour}:00:00.000Z" for hour in (4, 5) if gym_day(f"{today}T0{hour}:00:00.000Z") == today)
    return {"reviewDate": (date.fromisoformat(today) - timedelta(days=1)).isoformat(),
            "asOf": iso_from_ms(parse_ms(midnight) - 1)}
