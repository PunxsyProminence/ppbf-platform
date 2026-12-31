"""Python twin of the limits of the improvement options (SHADOW item 21, slice 1; design section 6).

Source of truth, in apps/web/src/server/pilot/: ``improvementLimits.ts`` (all but ``WHERE_LIMIT_IS_SET``, which no
function reads), ``limitsStopReason`` of ``shadowCoachRecommendation.ts``, ``CONTACT_STAGES`` (from
``contentImport/vocabularies.ts``) and ``contactStageRank`` of ``athleteContactCaps.ts``, ``MINOR_LIMIT_TYPES`` of
``athleteMinorLimits.ts`` and ``isGatedContactLevel`` of ``medicalRestrictions.ts``. Copied line for line; when the
TypeScript changes, this changes to match. ``golden/improvement_limits.json`` shows that the two agree on every case it
holds: agreement on those inputs, not proof that the limits are right. Research only: nothing in the app calls it.

Parity details that matter:

* Inputs are what ``JSON.parse`` gives, and results keep the TypeScript's key names. Its numbers are doubles, so read
  JSON with ``json.loads(text, parse_int=float)``: a Python int keeps 2**53 + 1 apart from 2**53, and holds a
  401-digit number that no float can. A key that is left out is
  ``js_compat.UNDEFINED``, never ``None``; a result field that holds it is left out when written, as
  ``JSON.stringify`` leaves it out.
* JavaScript's rules, from ``js_compat``: ``typeof x === 'object'`` is true for a list, so a step or a limit row
  given as a list is read on and found unreadable; every object is truthy, an empty one too; ``===`` keeps
  ``true`` apart from ``1``, so option keys and ids that are not text compare as in the app; blank text is
  ``String.prototype.trim``; true and false are not numbers; ``3.0`` is a whole number.
* NaN and the infinities are refused wherever the TypeScript asks for a finite number (a limit's number, the 7-day
  number, the count of days); minus zero is read as 0 there, and a 7-day number of minus zero comes out as it went in.
* The one deliberate throw, ``duplicate_option_key``, is a ``ValueError`` with that message. At these places the
  TypeScript throws a ``TypeError``, and so does the copy, each held by a golden case: ``minorLimits``, an option or a
  confirmation that is null, and ``options`` or ``confirmations`` that is no list. ``options`` given as text is read as
  ``for ... of`` reads it, one code point at a time: two letters or more share one key, since no letter has a key, and
  throw ``duplicate_option_key`` before ``map`` is reached; shorter text is refused at ``map``. ``confirmations`` given
  as text is refused at ``filter``. A null reading throws nothing: the list stops.
"""

from __future__ import annotations

import math

from .js_compat import (
    UNDEFINED,
    is_integer,
    js_array,
    js_for_of,
    js_get,
    js_is_number,
    js_is_object,
    js_same_value_zero,
    js_strict_equal,
    js_trim,
    js_truthy,
)

CONTACT_STAGES = ("none", "light_technical", "conditioned", "controlled_sparring", "open_sparring")
GATED_CONTACT_LEVELS = ("controlled_sparring", "open_sparring")
MINOR_LIMIT_TYPES = ("heat_exposure_minutes_per_session", "weight_cut_max_percent_body_weight", "supervision")
SCALE_LEVELS = ("A", "B", "C")
LIMIT_NAMES = (*MINOR_LIMIT_TYPES, "highest_allowed_stage", "max_hard_open_sessions_per_7_days")
CONFIRMED_LIMITS = ("heat_exposure_minutes_per_session", "supervision")


def _text_in(value, words) -> bool:
    """``words.includes(value)`` for a list of text."""
    return isinstance(value, str) and value in words


def contact_stage_rank(stage) -> int:
    """``CONTACT_STAGES.indexOf(stage)``: -1 when it is not a rung."""
    return CONTACT_STAGES.index(stage) if _text_in(stage, CONTACT_STAGES) else -1


def is_gated_contact_level(level) -> bool:
    return _text_in(level, GATED_CONTACT_LEVELS)


def limits_stop_reason(reading):
    """``limitsStopReason`` of shadowCoachRecommendation.ts."""
    if not js_truthy(reading) or js_strict_equal(js_get(reading, "minorLimits"), "unavailable"):
        return "limits_unavailable"
    minor_limits = js_get(reading, "minorLimits")
    if not js_truthy(js_get(minor_limits, "athleteIsMinor")):
        return None
    contact_cap = js_get(reading, "contactCap")
    if js_strict_equal(contact_cap, "unavailable"):
        return "limits_unavailable"
    limits = js_get(minor_limits, "limits")
    missing = (any(js_get(limits, limit_type) is None for limit_type in MINOR_LIMIT_TYPES)
               or contact_cap is None
               or js_get(contact_cap, "highest_allowed_stage") is None)
    return "limits_not_set" if missing else None


def _on_ladder(value) -> bool:
    return _text_in(value, CONTACT_STAGES)


def _highest(levels):
    """The highest of these levels; not known when there are none or any is off the ladder."""
    top = None
    for level in levels:
        if not _on_ladder(level):
            return "not_known"
        if top is None or contact_stage_rank(level) > contact_stage_rank(top):
            top = level
    return "not_known" if top is None else top


def _drill_parts(drill) -> list:
    """The drill's level and its demand level's; with no demand level chosen, every one it has."""
    record = js_get(drill, "demandLevels")
    # A record that is missing, or names a demand level that is not A to C, cannot be read: never "no demand levels".
    if not isinstance(record, dict) or any(scale not in SCALE_LEVELS for scale in record):
        return [js_get(drill, "drillLevel"), UNDEFINED]

    def own(scale):
        return record[scale] if scale in record else UNDEFINED

    scale_level = js_get(drill, "scaleLevel")
    if scale_level is None:
        # Every demand level the record holds, by key: a key whose value cannot be read is kept, never dropped.
        return [js_get(drill, "drillLevel"), *[own(scale) for scale in SCALE_LEVELS if scale in record]]
    # A demand level named with no row behind it cannot be read.
    return [js_get(drill, "drillLevel"), own(scale_level) if _text_in(scale_level, SCALE_LEVELS) else UNDEFINED]


def _workout_steps(option) -> list:
    """A workout's steps, every place in the list visited. A step that is not an object is None: it cannot be read."""
    items = js_get(option, "items")
    if not isinstance(items, list):
        return [None]
    return [item if js_is_object(item) else None for item in items]


def option_contact_level(option):
    """``optionContactLevel``: the level the limits compare an option at; 'not_known'; None for nutrition."""
    kind = js_get(option, "kind")
    if js_strict_equal(kind, "nutrition"):
        return None
    if js_strict_equal(kind, "drill"):
        return _highest(_drill_parts(option))
    steps = _workout_steps(option)
    if len(steps) == 0 or any(step is None or js_get(step, "freeText") is not False for step in steps):
        return "not_known"
    return _highest([part for step in steps for part in (js_get(step, "storedLevel"), *_drill_parts(step))])


def _known_floor(option):
    """For an option whose level is not known, the highest of the parts that can be read."""
    kind = js_get(option, "kind")
    if js_strict_equal(kind, "nutrition"):
        return None
    if js_strict_equal(kind, "drill"):
        parts = _drill_parts(option)
    else:
        parts = [part for step in _workout_steps(option) if step is not None
                 for part in (js_get(step, "storedLevel"), *_drill_parts(step))]
    readable = [part for part in parts if _on_ladder(part)]
    return _highest(readable) if len(readable) > 0 else None


def _is_whole_from_0(value) -> bool:
    return js_is_number(value) and is_integer(value) and value >= 0


def _has_row_record(minor_limits) -> bool:
    return js_is_object(js_get(minor_limits, "limits"))


def _unreadable_limits(reading) -> list:
    """The limits this reading holds but cannot be read: a part that failed, or a stored value that is not one."""
    found = []
    minor_limits = js_get(reading, "minorLimits")
    if (js_strict_equal(minor_limits, "unavailable") or not isinstance(js_get(minor_limits, "athleteIsMinor"), bool)
            or not _has_row_record(minor_limits)):
        found.extend(MINOR_LIMIT_TYPES)
    else:
        for limit_type in MINOR_LIMIT_TYPES:
            row = js_get(js_get(minor_limits, "limits"), limit_type)
            if row is None:
                continue
            # An omitted row, or one with no id to match a confirmation to, cannot be read.
            if not js_is_object(row):
                found.append(limit_type)
                continue
            limit_id, text, number = js_get(row, "limit_id"), js_get(row, "value_text"), js_get(row, "value_number")
            readable = isinstance(limit_id, str) and limit_id != "" and (
                isinstance(text, str) and js_trim(text) != ""
                if limit_type == "supervision"
                else js_is_number(number) and math.isfinite(number) and number >= 0)
            if not readable:
                found.append(limit_type)
    cap = js_get(reading, "contactCap")
    if js_strict_equal(cap, "unavailable"):
        found.extend(("highest_allowed_stage", "max_hard_open_sessions_per_7_days"))
    elif cap is not None:
        if js_get(cap, "highest_allowed_stage") is not None and not _on_ladder(js_get(cap, "highest_allowed_stage")):
            found.append("highest_allowed_stage")
        most = js_get(cap, "max_hard_open_sessions_per_7_days")
        if most is not None and not _is_whole_from_0(most):
            found.append("max_hard_open_sessions_per_7_days")
    return found


def _missing_limits(reading) -> list:
    """For a minor, the four coach-set limits that are not set: the same test limitsStopReason makes."""
    minor_limits = js_get(reading, "minorLimits")
    if js_strict_equal(minor_limits, "unavailable") or js_get(minor_limits, "athleteIsMinor") is not True:
        return []
    limits = js_get(minor_limits, "limits")
    missing = [limit_type for limit_type in MINOR_LIMIT_TYPES if js_get(limits, limit_type) is None]
    cap = js_get(reading, "contactCap")
    if cap is None or (not js_strict_equal(cap, "unavailable") and js_get(cap, "highest_allowed_stage") is None):
        missing.append("highest_allowed_stage")
    return missing


def _may_touch(limit, level) -> bool:
    """Whether a limit may touch an option at this level: a level not known may be any."""
    if level is None:
        return False
    if limit == "highest_allowed_stage":
        return level == "not_known" or level != "none"
    if limit == "max_hard_open_sessions_per_7_days":
        return level == "not_known" or is_gated_contact_level(level)
    # Heat and supervision touch every drill and workout; no option is a weight cut.
    return limit != "weight_cut_max_percent_body_weight"


def _check_option(option, reading, athlete_is_minor: bool, unreadable: list, limits_input) -> dict:
    level = option_contact_level(option)
    at = _known_floor(option) if level == "not_known" else level
    past_limits, not_ordered, to_confirm = [], [], []
    kind = js_get(option, "kind")

    # A free-text step is never trusted, nor is a step that cannot be read. Any other level that is not known matters
    # only where a contact limit applies.
    contact_cap = js_get(reading, "contactCap")
    contact_limit_applies = (athlete_is_minor or js_strict_equal(contact_cap, "unavailable")
                             or (contact_cap is not None
                                 and (js_get(contact_cap, "highest_allowed_stage") is not None
                                      or js_get(contact_cap, "max_hard_open_sessions_per_7_days") is not None)))
    if js_strict_equal(kind, "workout") and any(step is not None and js_get(step, "freeText") is not False
                                                for step in _workout_steps(option)):
        not_ordered.append({"reason": "free_text_item"})
    elif level == "not_known" and (contact_limit_applies
                                   or (js_strict_equal(kind, "workout") and None in _workout_steps(option))):
        not_ordered.append({"reason": "contact_level_not_known"})
    for limit in unreadable:
        if _may_touch(limit, level):
            not_ordered.append({"reason": "limit_not_read", "limit": limit})

    cap = None if js_strict_equal(contact_cap, "unavailable") else contact_cap
    if (js_truthy(cap) and "highest_allowed_stage" not in unreadable
            and js_get(cap, "highest_allowed_stage") is not None
            and at is not None and contact_stage_rank(at) > contact_stage_rank(js_get(cap, "highest_allowed_stage"))):
        past_limits.append({"limit": "highest_allowed_stage", "limitId": js_get(cap, "cap_id"),
                            "highestAllowedStage": js_get(cap, "highest_allowed_stage"), "optionLevel": at})

    most = (js_get(cap, "max_hard_open_sessions_per_7_days")
            if js_truthy(cap) and "max_hard_open_sessions_per_7_days" not in unreadable else None)
    if _may_touch("max_hard_open_sessions_per_7_days", level):
        if most is not None and js_truthy(cap):
            # "Would pass it": the option counted as one more hard or open day.
            days = js_get(limits_input, "hardOpenDaysIn7")
            if not _is_whole_from_0(days):
                not_ordered.append({"reason": "hard_open_days_not_counted"})
            elif at is not None and is_gated_contact_level(at) and days + 1 > most:
                past_limits.append({"limit": "max_hard_open_sessions_per_7_days", "limitId": js_get(cap, "cap_id"),
                                    "most": most})
        elif athlete_is_minor:
            # A minor's list stops on an unreadable cap, so here the cap was read and holds no 7-day number.
            not_ordered.append({"reason": "no_7_day_number"})

    minor_limits = js_get(reading, "minorLimits")
    if not js_strict_equal(minor_limits, "unavailable") and not js_strict_equal(kind, "nutrition"):
        for limit in CONFIRMED_LIMITS:
            row = js_get(js_get(minor_limits, "limits"), limit)
            if row is None or limit in unreadable:
                continue
            answers = [c for c in js_array(js_get(limits_input, "confirmations"), "filter")
                       if js_strict_equal(js_get(c, "optionKey"), js_get(option, "key"))
                       and js_strict_equal(js_get(c, "limitType"), limit)
                       and js_strict_equal(js_get(c, "limitId"), js_get(row, "limit_id"))]
            answer = js_get(answers[-1], "answer") if len(answers) > 0 else None
            if js_strict_equal(answer, "does_not_fit"):
                past_limits.append({"limit": limit, "limitId": js_get(row, "limit_id"), "answer": answer})
            elif not js_strict_equal(answer, "fits"):
                to_confirm.append({"limit": limit, "limitId": js_get(row, "limit_id")})

    status = ("past_limit" if len(past_limits) > 0
              else "not_ordered" if len(not_ordered) > 0
              else "confirm_first" if len(to_confirm) > 0 else "clear")
    return {"key": js_get(option, "key"), "kind": kind, "contactLevel": level, "status": status,
            "pastLimits": past_limits, "notOrdered": not_ordered, "toConfirm": to_confirm}


def check_improvement_limits(limits_input) -> dict:
    """``checkImprovementLimits``: stopped, with what is missing or unreadable, or each option's standing."""
    reading = js_get(limits_input, "reading")
    # Minor limits read with no record of rows are read as minor limits that failed, which stops the list for anyone.
    if (js_truthy(reading) and not js_strict_equal(js_get(reading, "minorLimits"), "unavailable")
            and not _has_row_record(js_get(reading, "minorLimits"))):
        return {"kind": "stopped", "reason": "limits_unavailable", "missing": [], "unreadable": _unreadable_limits(reading)}
    stop = limits_stop_reason(reading)
    if not js_truthy(reading):
        return {"kind": "stopped", "reason": "limits_unavailable", "missing": [], "unreadable": []}
    unreadable = _unreadable_limits(reading)
    missing = _missing_limits(reading)
    # An age that is not true or false says nobody's age, so none of the minor limits can be read.
    minor_limits = js_get(reading, "minorLimits")
    age = None if js_strict_equal(minor_limits, "unavailable") else js_get(minor_limits, "athleteIsMinor")
    if not isinstance(age, bool):
        return {"kind": "stopped", "reason": "limits_unavailable", "missing": missing, "unreadable": unreadable}
    if js_truthy(stop):
        return {"kind": "stopped", "reason": stop, "missing": missing, "unreadable": unreadable}
    athlete_is_minor = age
    if athlete_is_minor and len(unreadable) > 0:
        return {"kind": "stopped", "reason": "limits_unavailable", "missing": missing, "unreadable": unreadable}
    # A confirmation is matched by key, so two options under one key would share the coach's answers.
    keys = []
    for option in js_for_of(js_get(limits_input, "options")):
        key = js_get(option, "key")
        if any(js_same_value_zero(key, seen) for seen in keys):
            raise ValueError("duplicate_option_key")
        keys.append(key)

    options = [_check_option(option, reading, athlete_is_minor, unreadable, limits_input)
               for option in js_array(js_get(limits_input, "options"), "map")]
    ask_for = (["max_hard_open_sessions_per_7_days"]
               if any(any(r["reason"] == "no_7_day_number" for r in o["notOrdered"]) for o in options) else [])
    return {"kind": "listed", "athleteIsMinor": athlete_is_minor, "askFor": ask_for, "options": options}
