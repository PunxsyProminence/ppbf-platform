"""Python twin of the episodes of the improvement options (SHADOW item 21, slice 2; design section 4.1).

Source of truth: ``apps/web/src/server/pilot/improvementEpisodes.ts``, all of it, with ``baselinePoints`` and
``afterPoints`` of ``APPROVED_ATHLETE_LESSON_V1`` (``learningPolicyApprovedV1.ts``) and ``WELLNESS_SCALE_MIN`` and
``WELLNESS_SCALE_MAX`` (``apps/web/src/shared/wellnessScales.ts``). Copied line for line; when the TypeScript changes,
this changes to match. ``golden/improvement_episodes.json`` shows that the two agree on every case it holds, with no
tolerance: agreement on those inputs, not proof that the rules are right. Research only: nothing in the app calls it.
The design's words, and why each rule reads as it does, are in the TypeScript's header.

Parity details that matter:

* Inputs are what ``JSON.parse`` gives, so read the file with
  ``json.loads(text, object_hook=golden_compare.decode, parse_int=float)``: every number is a double, and NaN,
  Infinity and -0 come back from their markers. A key that is left out is ``js_compat.UNDEFINED``, never ``None``.
  Results keep the TypeScript's key names.
* A day is ``YYYY-MM-DD`` in the digits 0-9 with nothing after it, as JavaScript's ``\\d`` and ``$`` read it (Python's
  ``\\d`` takes full-width digits, and its ``$`` lets a trailing newline through), and a real day of the calendar as
  ``Date`` reads it: 0000-01-01 is one (``js_compat.parse_ms``), 2026-02-30 is not. A clock is ``HH:MM:SS`` the same way.
* JavaScript's rules, from ``js_compat``: a list is an object, so a reading or an execution given as a list is read on
  and found unreadable; ``?.`` reads nothing from null or undefined; a ``Set`` of ids keeps two objects apart unless
  they are the same object; true and false are not numbers; blank text is ``String.prototype.trim``; ``3.0`` is a whole
  number, and a ``lastN`` of 3.0 keeps 3 readings.
* The arithmetic is the TypeScript's, in its order: a mean is a running total divided by the count, and a day is
  ``Date.parse`` divided by the milliseconds in a day. So the numbers come out the same to the bit.
* A bad rule value, null rules included, raises ``TypeError`` with the TypeScript's message,
  ``EPISODE_RULES_INVALID: ...``. The TypeScript means a part of the input that cannot be read to be a reason, not a
  throw ("A missing part is unreadable, not a thrown error"); no golden case throws on its input.
"""

from __future__ import annotations

import math
import re

from .js_compat import UNDEFINED, is_integer, js_get, js_is_number, js_is_object, js_same_value_zero, js_strict_equal, \
    js_trim, js_truthy, parse_ms

DELIVERED_ADHERENCE = ("delivered_as_planned", "delivered_with_deviations", "under_delivered")
UNDELIVERED_ADHERENCE = ("not_delivered", "unknown")

TARGET_REASONS = (
    "NO_DIRECTION", "UNREADABLE_TARGET", "UNREADABLE_READING", "READINGS_OUT_OF_ORDER", "UNREADABLE_EXECUTION",
    "UNREADABLE_SESSIONS",
)

EPISODE_REASONS = (
    "OPTION_NOT_RECORDED", "NOT_DELIVERED", "NO_SESSION_DAYS", "NO_START_DAY", "TOO_FEW_BEFORE", "TOO_FEW_AFTER",
    "TRIGGER_IN_AFTER", "DAY_SPLIT", "SESSION_ON_TWO_DAYS", "OTHER_WORK_NOT_PLACED", "OTHER_WORK_IN_SPAN", "CONFOUNDED",
    "OBSERVER_UNRECORDED", "OBSERVERS_DIFFER", "TIMING_UNDEFINED", "TIMING_DIFFERS", "READING_SHARED",
)

BEFORE_POINTS = 5  # APPROVED_ATHLETE_LESSON_V1.baselinePoints
AFTER_POINTS = 5  # APPROVED_ATHLETE_LESSON_V1.afterPoints
WELLNESS_SCALE_MIN = 1
WELLNESS_SCALE_MAX = 5
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}", re.ASCII)
_CLOCK = re.compile(r"([01]\d|2[0-3]):[0-5]\d:[0-5]\d", re.ASCII)
_MS_PER_DAY = 86_400_000


def _opt(value, key):
    """``value?.key``: undefined from null or undefined, else ``value.key``."""
    return UNDEFINED if value is None or value is UNDEFINED else js_get(value, key)


def _text_in(value, texts) -> bool:
    """``texts.includes(value)`` for a list of text."""
    return isinstance(value, str) and value in texts


def is_day(day) -> bool:
    """A real calendar day: 2026-02-30 is not one."""
    return isinstance(day, str) and _DAY.fullmatch(day) is not None and math.isfinite(parse_ms(f"{day}T00:00:00Z"))


def _day_number(day: str) -> float:
    return parse_ms(f"{day}T00:00:00Z") / _MS_PER_DAY


def _raised_the_gap(target, day: str) -> bool:
    """A rule gap only: whether the day is one of the gym days, ending on the evaluation day, that raised it."""
    trigger = js_get(target, "trigger")
    if not js_truthy(trigger):
        return False
    evaluation_day, firing_side_days = trigger["evaluationDay"], trigger["firingSideDays"]
    return _day_number(day) >= _day_number(evaluation_day) - (firing_side_days - 1) and day <= evaluation_day


def _latest(days):
    last = None
    for day in days:
        last = day if day is not None and (last is None or day > last) else last
    return last


def _is_whole(value, minimum) -> bool:
    return is_integer(value) and value >= minimum


def _is_text(value) -> bool:
    return isinstance(value, str) and len(js_trim(value)) > 0


def _clocks_readable(times) -> bool:
    """Not known (null or absent), or a non-empty list of gym clock times."""
    return (times is UNDEFINED or times is None
            or (isinstance(times, list) and len(times) > 0
                and all(isinstance(t, str) and _CLOCK.fullmatch(t) is not None for t in times)))


def _mean(values) -> float:
    total = 0.0
    for value in values:
        total += value
    return total / len(values)


def _clock_seconds(clock: str) -> int:
    """A gym clock time ("HH:MM:SS") as seconds since midnight (lessons.ts clockSeconds)."""
    total = 0
    for part in clock.split(":"):
        total = total * 60 + int(part)
    return total


_GYM_NOON = _clock_seconds("12:00:00")


def _medians_within_each_other(before, after) -> bool:
    """TIMING-4 rule (b2): each side's median within the other side's range, inclusive. Neither side is empty here:
    each holds at least five readings, and every one carries a clock."""
    def median_within(of, other) -> bool:
        in_order = sorted(of)
        median = (in_order[(len(in_order) - 1) // 2] + in_order[len(in_order) // 2]) / 2
        return min(other) <= median <= max(other)
    return median_within(after, before) and median_within(before, after)


def _is_option(option) -> bool:
    return (js_is_object(option) and _is_text(js_get(option, "kind")) and _is_text(js_get(option, "lineage"))
            and _is_whole(js_get(option, "version"), 1)
            and (js_get(option, "demandLevel") is None or _is_text(js_get(option, "demandLevel"))))


def _same_option(a, b) -> bool:
    return all(js_strict_equal(a[key], b[key]) for key in ("kind", "lineage", "version", "demandLevel"))


def assert_episode_rules(rules) -> None:
    """A bad rule value is a caller's bug, not an abstention."""
    version = _opt(_opt(rules, "rule2"), "version")
    if not js_strict_equal(version, "strict") and not js_strict_equal(version, "lighter"):
        raise TypeError("EPISODE_RULES_INVALID: rule2 must be strict or lighter.")
    if js_strict_equal(version, "lighter") and not _is_whole(js_get(rules["rule2"], "lastN"), 0):
        raise TypeError("EPISODE_RULES_INVALID: the lighter rule 2 needs lastN, a whole number of readings, at least 0.")
    if js_get(rules, "afterWithinDays") is not None and not _is_whole(js_get(rules, "afterWithinDays"), 1):
        raise TypeError("EPISODE_RULES_INVALID: afterWithinDays is null or a whole number of days, at least 1.")


def _distinct(values) -> int:
    """``new Set(values).size``: SameValueZero, so two objects are two values unless they are the same object."""
    seen = []
    for value in values:
        if not any(js_same_value_zero(value, other) for other in seen):
            seen.append(value)
    return len(seen)


def _target_reasons(input_) -> list:
    # A missing part is unreadable, not a thrown error.
    if not js_is_object(input_):
        return ["UNREADABLE_TARGET"]
    target, readings, executions = js_get(input_, "target"), js_get(input_, "readings"), js_get(input_, "executions")
    if not js_is_object(target):
        return ["UNREADABLE_TARGET"]
    reasons = []
    if not _text_in(js_get(target, "better"), ("increase", "decrease")):
        reasons.append("NO_DIRECTION")
    trigger = js_get(target, "trigger")
    kind = js_get(target, "kind")
    ask_days = js_get(target, "askDays")
    if (not _text_in(kind, ("energy", "behaviour"))
            or (js_get(target, "chosenDay") is not None and not is_day(js_get(target, "chosenDay")))
            or not isinstance(ask_days, list) or not all(is_day(day) for day in ask_days)
            or (trigger is not None and (not is_day(_opt(trigger, "evaluationDay"))
                                         or not _is_whole(_opt(trigger, "firingSideDays"), 1)))):
        reasons.append("UNREADABLE_TARGET")

    def readable(r) -> bool:
        if not (js_is_object(r) and is_day(js_get(r, "day")) and _clocks_readable(js_get(r, "times"))):
            return False
        observers, value = js_get(r, "observers"), js_get(r, "value")
        if not (observers is None or (isinstance(observers, list) and all(isinstance(o, str) for o in observers))):
            return False
        if js_strict_equal(kind, "energy"):
            return is_integer(value) and WELLNESS_SCALE_MIN <= value <= WELLNESS_SCALE_MAX
        return js_is_number(value) and math.isfinite(value) and 0 <= value <= 1
    if not isinstance(readings, list) or not all(readable(r) for r in readings):
        reasons.append("UNREADABLE_READING")
    # Energy is one answer a gym day, so two on a day are out of order too.
    elif any(i > 0 and (r["day"] < readings[i - 1]["day"]
                        or (js_strict_equal(kind, "energy") and r["day"] == readings[i - 1]["day"]))
             for i, r in enumerate(readings)):
        reasons.append("READINGS_OUT_OF_ORDER")
    adherence = DELIVERED_ADHERENCE + UNDELIVERED_ADHERENCE

    def readable_execution(e) -> bool:
        if not (js_is_object(e) and _is_text(js_get(e, "id")) and _text_in(js_get(e, "adherence"), adherence)):
            return False
        acceptance, session_days = js_get(e, "acceptance"), js_get(e, "sessionDays")
        return ((js_get(e, "startDay") is None or is_day(js_get(e, "startDay")))
                and (js_get(e, "option") is None or _is_option(js_get(e, "option")))
                and (js_get(e, "recordedDay") is None or is_day(js_get(e, "recordedDay")))
                and (acceptance is None or (_is_option(_opt(acceptance, "option")) and is_day(_opt(acceptance, "day"))))
                and isinstance(session_days, list) and all(is_day(day) for day in session_days)
                and not (e["adherence"] == "not_delivered" and len(session_days) > 0)
                and isinstance(js_get(e, "confounded"), bool))
    if (not isinstance(executions, list)
            or _distinct([js_get(e, "id") if js_is_object(e) else None for e in executions]) < len(executions)
            or not all(readable_execution(e) for e in executions)):
        reasons.append("UNREADABLE_EXECUTION")
    # As improvementRawFacts.ts gives them: two different days or more, a times field on each, and no session listed
    # twice. A JSON list has no holes, so the TypeScript's spread copies read the same list.
    split_sessions, all_disputed = js_get(input_, "splitSessions"), js_get(input_, "allDisputedSessions")

    def readable_split(s) -> bool:
        days = js_get(s, "days") if js_is_object(s) else UNDEFINED
        return (js_is_object(s) and _is_text(js_get(s, "sessionId")) and isinstance(days, list)
                and all(is_day(day) for day in days) and len(set(days)) > 1)

    def readable_disputed(s) -> bool:
        if not (js_is_object(s) and _is_text(js_get(s, "sessionId")) and is_day(js_get(s, "day"))):
            return False
        times, observers = js_get(s, "times"), js_get(s, "observers")
        return (times is not UNDEFINED and _clocks_readable(times) and isinstance(observers, list)
                and all(isinstance(o, str) for o in observers))
    if (not isinstance(split_sessions, list) or not all(readable_split(s) for s in split_sessions)
            or not isinstance(all_disputed, list) or not all(readable_disputed(s) for s in all_disputed)
            or len({s["sessionId"] for s in [*split_sessions, *all_disputed]}) != len(split_sessions) + len(all_disputed)):
        reasons.append("UNREADABLE_SESSIONS")
    return reasons


def _first_of(execution):
    """The first of its session days, or null."""
    days = sorted(execution["sessionDays"])
    return days[0] if days else None


def _placed_days(execution) -> list:
    """The days that place a piece of work: its session days, and its start day unless a session came before it."""
    start = execution["startDay"]
    first = _first_of(execution)
    dated = start is not None and (first if first is not None else start) >= start
    return sorted([*execution["sessionDays"], *([start] if dated else [])])


def _known_start(execution):
    """Its start day, unless a session came before it or it came before the acceptance the work came from (7.2)."""
    day = execution["startDay"]
    first = _first_of(execution)
    accepted = execution["acceptance"]["day"] if execution["acceptance"] is not None else None
    return (day if day is not None and (first if first is not None else day) >= day
            and (accepted if accepted is not None else day) <= day else None)


def _accepted_before(execution):
    """The day of the acceptance the work came from, unless a session came on a day before it."""
    day = execution["acceptance"]["day"] if execution["acceptance"] is not None else None
    first = _first_of(execution)
    return day if day is not None and (first if first is not None else day) >= day else None


def _splits_day(readings, indexes, at) -> bool:
    """True when cutting ``indexes`` before position ``at`` puts readings of one day on both sides."""
    return 0 < at < len(indexes) and readings[indexes[at - 1]]["day"] == readings[indexes[at]]["day"]


def _left_out(input_, rules, execution, first_session_day, chosen_through_options):
    """Indexes rule 2 leaves out of "before" for one execution, or None when none of its days is known."""
    target, readings = input_["target"], input_["readings"]
    out = {i for i, r in enumerate(readings) if _raised_the_gap(target, r["day"])}
    last_ask = _latest([day for day in target["askDays"] if day <= first_session_day])
    # Choosing the target is asking for options on it (section 5), so it too counts only up to the first session.
    chosen_day = target["chosenDay"] if target["chosenDay"] is not None and target["chosenDay"] <= first_session_day else None
    hand_picked_day = None if chosen_through_options else execution["recordedDay"]
    if rules["rule2"]["version"] == "strict":
        anchor = _latest([chosen_day, last_ask,
                          execution["acceptance"]["day"] if chosen_through_options else hand_picked_day])
        if anchor is None:
            return None
        out.update(i for i, r in enumerate(readings) if r["day"] <= anchor)
        return out
    # Lighter: see the TypeScript.
    others = [other for other in input_["executions"] if other["id"] != execution["id"]]
    mine = _known_start(execution)

    def began_by(other):
        start = _known_start(other)
        if start is None:
            start = _first_of(other)
        return mine if start is None else start
    earlier = mine is not None and any(other["adherence"] != "not_delivered" and began_by(other) < mine for other in others)

    def may_have_begun(other) -> bool:
        placed = _placed_days(other)
        began = placed[0] if placed else None
        if began is not None and began <= (mine if mine is not None else first_session_day):
            return True
        bound = _accepted_before(other)
        return _known_start(other) is None and (bound is None or bound <= (mine if mine is not None else first_session_day))
    unsure = not earlier and any(may_have_begun(other) for other in others)
    n = rules["rule2"]["lastN"]

    def last_n(anchor):
        if anchor is None:
            return None
        up_to = [i for i, r in enumerate(readings) if r["day"] <= anchor and r["day"] < first_session_day]
        cut = int(max(0, len(up_to) - n))
        while _splits_day(readings, up_to, cut):
            cut -= 1
        return set(up_to[cut:])
    # An ask, or the chosen day, on the first session day may have come after that session: what either anchor
    # leaves out goes.
    ask_before = _latest([day for day in target["askDays"] if day < first_session_day])
    chosen_before = chosen_day if chosen_day is not None and chosen_day < first_session_day else None
    as_first = ([set()] if js_truthy(target["trigger"])
                else [last_n(anchor) for anchor in (_latest([chosen_day, last_ask, hand_picked_day]),
                                                    _latest([chosen_before, ask_before, hand_picked_day]))])
    as_second = [last_n(anchor) for anchor in ([last_ask, ask_before] if chosen_through_options
                                               else [execution["recordedDay"]])]
    sets = as_second if earlier else [*as_first, *as_second] if unsure else as_first
    if any(s is None for s in sets):
        return None
    for s in sets:
        out.update(s)
    return out


def _read_episode(input_, rules, execution) -> dict:
    """Rules 1, 2, 4 and 5 for one execution; rule 3 needs every episode and is applied after."""
    target, readings = input_["target"], input_["readings"]
    reasons = []
    option = execution["option"]
    if option is None or execution["recordedDay"] is None:
        reasons.append("OPTION_NOT_RECORDED")
    if execution["adherence"] not in DELIVERED_ADHERENCE:
        reasons.append("NOT_DELIVERED")
    session_days = sorted(execution["sessionDays"])
    # An acceptance after the first session does not make the work chosen through "Show options" (8226857496, ruling 2).
    acceptance = execution["acceptance"]
    chosen_through_options = (option is not None and acceptance is not None and _same_option(acceptance["option"], option)
                              and (len(session_days) == 0 or acceptance["day"] <= session_days[0]))
    empty = {
        "executionId": execution["id"], "option": option, "chosenThroughOptions": chosen_through_options,
        "sessions": len(session_days), "lastFiveBeforeFirstSession": [], "before": [], "after": [],
        "spanStart": None, "spanEnd": None, "startingLevel": None, "change": None,
    }

    def finish(fields: dict) -> dict:
        ordered = [reason for reason in EPISODE_REASONS if reason in reasons]
        episode = {**empty, "firstSessionDay": None, "lastSessionDay": None, "daysFirstToLast": None, **fields}
        return {**episode, "usable": len(ordered) == 0, "reasons": ordered,
                "beforeValues": [readings[i]["value"] for i in episode["before"]],
                "afterValues": [readings[i]["value"] for i in episode["after"]]}
    if len(session_days) == 0:
        reasons.append("NO_SESSION_DAYS")
        if execution["confounded"]:
            reasons.append("CONFOUNDED")
        return finish({})
    first, last = session_days[0], session_days[-1]
    session_fields = {"firstSessionDay": first, "lastSessionDay": last,
                      "daysFirstToLast": _day_number(last) - _day_number(first)}
    indexes = list(range(len(readings)))
    last_five_before_first_session = [i for i in indexes if readings[i]["day"] < first][-BEFORE_POINTS:]
    left = _left_out(input_, rules, execution, first, chosen_through_options)
    if left is None:
        reasons.append("NO_START_DAY")
    can_before = [] if left is None else [i for i in indexes if readings[i]["day"] < first and i not in left]
    before = can_before[-BEFORE_POINTS:]
    within = rules["afterWithinDays"]
    can_after = [i for i in indexes if readings[i]["day"] > last
                 and (within is None or _day_number(readings[i]["day"]) - _day_number(last) <= within)]
    after = can_after[:AFTER_POINTS]
    if left is not None and len(before) < BEFORE_POINTS:
        reasons.append("TOO_FEW_BEFORE")
    if len(after) < AFTER_POINTS:
        reasons.append("TOO_FEW_AFTER")
    if any(_raised_the_gap(target, readings[i]["day"]) for i in after):
        reasons.append("TRIGGER_IN_AFTER")
    day_split = (_splits_day(readings, can_before, len(can_before) - BEFORE_POINTS)
                 or _splits_day(readings, can_after, AFTER_POINTS))
    if day_split:
        reasons.append("DAY_SPLIT")
    # The candidate span (see the TypeScript's header): placing the session on a day outside it changes nothing here.
    from_ = readings[before[0]]["day"] if len(before) == BEFORE_POINTS else None
    to = readings[after[AFTER_POINTS - 1]]["day"] if len(after) == AFTER_POINTS else None

    def in_candidate_span(day: str) -> bool:
        return (from_ is None or day >= from_) and (day <= to if to is not None
                                                    else within is None or _day_number(day) - _day_number(last) <= within)
    if any(any(in_candidate_span(day) for day in s["days"]) for s in input_["splitSessions"]):
        reasons.append("SESSION_ON_TWO_DAYS")
    if execution["confounded"]:
        reasons.append("CONFOUNDED")
    phases = {**session_fields, "lastFiveBeforeFirstSession": last_five_before_first_session,
              "before": before, "after": after}
    if len(before) < BEFORE_POINTS or len(after) < AFTER_POINTS:
        return finish(phases)

    span_start, span_end = readings[before[0]]["day"], readings[after[-1]]["day"]
    for other in input_["executions"]:
        if other["id"] == execution["id"]:
            continue
        days = _placed_days(other)
        may_have_sessions = other["adherence"] != "not_delivered"
        if not may_have_sessions and len(days) == 0:
            continue
        bound = _accepted_before(other)
        if len(days) == 0:
            if bound is None or bound <= span_end:
                reasons.append("OTHER_WORK_NOT_PLACED")
        elif days[0] <= span_end and days[-1] >= span_start:
            reasons.append("OTHER_WORK_IN_SPAN")
        elif ((may_have_sessions and len(other["sessionDays"]) == 0 and days[0] < span_start)
              or (_known_start(other) is None and days[0] > span_end and (bound is None or bound <= span_end))):
            reasons.append("OTHER_WORK_NOT_PLACED")
    # Rule 5 on a split day would read whichever of its readings the input order put in the phase.
    if js_strict_equal(target["kind"], "behaviour") and not day_split:
        # A session with only disputed reports joins a phase on a day a reading there could have joined it (8243843244).
        def left_out_day(day: str) -> bool:
            at = len([r for r in readings if r["day"] <= day])
            placed = [*readings[:at], {"day": day, "value": 0, "observers": None}, *readings[at:]]
            left_there = _left_out({**input_, "readings": placed}, rules, execution, first, chosen_through_options)
            return True if left_there is None else at in left_there

        def marks(side, joins) -> list:
            return [*(readings[i] for i in side), *(s for s in input_["allDisputedSessions"] if joins(s["day"]))]
        marks_before = marks(before, lambda day: span_start <= day < first and not left_out_day(day))
        marks_after = marks(after, lambda day: last < day <= span_end)
        phase = [*marks_before, *marks_after]

        def named(coach: str) -> bool:
            return len(js_trim(coach)) > 0
        if not all(m["observers"] is not None and len(m["observers"]) > 0 and all(named(c) for c in m["observers"])
                   for m in phase):
            reasons.append("OBSERVER_UNRECORDED")

        def coaches(side) -> set:
            return {coach for m in side for coach in (m["observers"] if m["observers"] is not None else []) if named(coach)}
        coaches_before, coaches_after = coaches(marks_before), coaches(marks_after)
        if len(coaches_before) != len(coaches_after) or any(coach not in coaches_after for coach in coaches_before):
            reasons.append("OBSERVERS_DIFFER")
        # TIMING-4, as lessons.ts seriesTimingBlockers, on every clock of the same two phases.
        if not all(isinstance(js_get(m, "times"), list) for m in phase):
            reasons.append("TIMING_UNDEFINED")
        else:
            def clocks(side) -> list:
                return [_clock_seconds(clock) for m in side for clock in m["times"]]
            clocks_before, clocks_after = clocks(marks_before), clocks(marks_after)
            same_half_of_day = len({clock < _GYM_NOON for clock in [*clocks_before, *clocks_after]}) == 1
            if not (same_half_of_day and _medians_within_each_other(clocks_before, clocks_after)):
                reasons.append("TIMING_DIFFERS")
    if len(reasons) > 0:
        return finish({**phases, "spanStart": span_start, "spanEnd": span_end})
    starting_level = _mean([readings[i]["value"] for i in before])
    rise = _mean([readings[i]["value"] for i in after]) - starting_level
    return finish({**phases, "spanStart": span_start, "spanEnd": span_end, "startingLevel": starting_level,
                   "change": 0 - rise if js_strict_equal(target["better"], "decrease") else rise})


def build_episodes(input_, rules) -> dict:
    """``buildEpisodes``."""
    assert_episode_rules(rules)
    reasons = _target_reasons(input_)
    if len(reasons) > 0:
        return {"state": "unreadable", "reasons": reasons, "better": None, "episodes": [], "removedByRule4": 0}
    read = [_read_episode(input_, rules, execution) for execution in input_["executions"]]
    # Rule 3: a reading two otherwise usable episodes would use makes both unusable.
    uses: dict = {}
    for episode in (e for e in read if e["usable"]):
        for i in [*episode["before"], *episode["after"]]:
            uses[i] = uses.get(i, 0) + 1
    episodes = [{**episode, "usable": False, "reasons": ["READING_SHARED"], "startingLevel": None, "change": None}
                if episode["usable"] and any(uses.get(i, 0) > 1 for i in [*episode["before"], *episode["after"]])
                else episode for episode in read]
    rule4 = ("OTHER_WORK_NOT_PLACED", "OTHER_WORK_IN_SPAN", "CONFOUNDED")
    return {
        "state": "read", "reasons": [], "better": input_["target"]["better"], "episodes": episodes,
        # Rule 4 is read only once both phases are complete; a confounded episode too short to read is not counted.
        "removedByRule4": len([e for e in episodes if len(e["before"]) == BEFORE_POINTS
                               and len(e["after"]) == AFTER_POINTS and any(reason in rule4 for reason in e["reasons"])]),
    }
