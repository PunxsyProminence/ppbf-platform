"""One made-up athlete, session by session, with a coach who starts a lesson whenever the rules allow and never gives up.

The fault's log-odds in a session are a start level plus AR(1) noise, less a trend toward better and less a step while a
lesson works (as ppbf_sim/lesson_series.py). Each chance falls in one of three settings. A lesson is given right after a
session, ends the same day, and gets one look, after its 5th session. Every number here is made up, not a gym's reading.
"""

from __future__ import annotations

import math
from random import Random

from ppbf_sim import synth
from ppbf_sim.lesson_series import CURRENT_WITHIN_DAYS, established_counts, logit

from . import rules

HOUR_MS = 3_600_000
SETTINGS = 3
AWAY_SHARE = 0.1  # the fault's share while it is gone by itself
AWAY = {"goes_fast": (12, 6), "goes_slow": (30, 10)}  # mean sessions with the fault, and without it
COACH = {"coach_80": 0.8, "coach_60": 0.6}  # the share of shown faults the stricter coach's colleague records
COLLEAGUE = (0.2, 0.8)  # the share of sessions that colleague takes: usually, and from a lesson's start to its look
NONE = {n: [[0.0] * SETTINGS] * n for n in (1, 2, 3)}
CONTEXTS = 3  # learningPolicyApprovedV1.ts tiers.established.minimumContexts: settings the fault showed in
SWITCHES = ("d23", "snapshot", "limit", "overlap", "baseline", "trend", "probe", "one_fault")


def ar1(rng, phi: float):
    """synth.latent_ar1, one session at a time, so an athlete whose coach is done costs no more draws."""
    value, innovation = synth.normal(rng), math.sqrt(1.0 - phi * phi)
    while True:
        yield value
        value = phi * value + innovation * synth.normal(rng)


def away(rng, story: str):
    """Whether the fault is gone by itself, session by session; it starts there."""
    gone = False
    while True:
        yield gone
        gone = gone != (story in AWAY and rng.random() < 1 / AWAY[story][gone])


class Unit:
    """What one lesson is aimed at: a behaviour, or in option 3 one setting of it, with its own standing and series."""

    def __init__(self, behaviour: int, only, trained: int):
        self.behaviour, self.only, self.trained = behaviour, only, trained
        self.tier_sessions, self.saves = [], []  # (day, faults shown) and SIA-23's saved snapshots
        self.reached = None  # len(tier_sessions) when the 8-session count began
        self.passed = None  # the last lesson that passed and has not been taken back
        self.since = 0  # option 2: the first session the pattern and the baseline may read


def _works(cell: dict, turn: int) -> bool:
    """Whether the drill does anything for this lesson; in options 3 and 4 its turn is its setting or behaviour."""
    return bool(cell["effect"]) and {"none": False, "all": True, "first": turn == 0, "not_first": turn != 0, "not_third": turn != 2}[cell["works"]]


def _shifts(effects: list, day: int, cell: dict, behaviours: int) -> list:
    if not effects:
        return NONE[behaviours]
    shifts = [[0.0] * SETTINGS for _ in range(behaviours)]
    for until, behaviour, trained, *_ in effects:
        if day < until:
            for b in range(behaviours):
                for s in range(SETTINGS):
                    part = (1 if s == trained else cell["spread"]) * (1 if b == behaviour else cell["carry"])
                    shifts[b][s] = max(shifts[b][s], part * cell["step"])
    return shifts


def athlete(rng: Random, cell: dict, option: int, delay: int, off=()) -> list:
    """The lessons looked at, in order, each with its ``label``, the lessons ``behind`` it, its ``week`` and ``worked``."""
    behaviours, length = cell["behaviours"] if option == 4 else 1, cell["sessions"]
    cell = {**cell, "step": logit(cell["level"]) - logit(cell["effect"]) if cell["effect"] else 0.0}
    common, own = math.sqrt(cell["link"]), math.sqrt(1 - cell["link"])
    noises = [ar1(rng, cell["phi"]) for _ in range(behaviours + 1)]  # each behaviour's own, then the one they share
    absences = [away(rng, cell["story"]) for _ in range(1 if cell["together"] else behaviours)]
    edges = (cell["trained"], cell["trained"] + (1 - cell["trained"]) / 2)
    colleague = COACH.get(cell["story"])
    units = [Unit(0, s, s) for s in range(SETTINGS)] if option == 3 else [Unit(b, None, 0) for b in range(behaviours)]
    history = [[] for _ in range(behaviours)]
    lessons, running, effects = [], [], []

    def ended(unit) -> bool:
        """No lesson on it can start again."""
        return ("limit" not in off and unit.reached is not None and not (option in (1, 2) and unit.passed)
                and len(unit.tier_sessions) - unit.reached >= delay)

    for t in range(length):
        if not running and all(ended(unit) for unit in units):
            break
        day = t * 7 // cell["per_week"]
        at = day * rules.DAY_MS
        shifts = _shifts(effects, day, cell, behaviours)
        second = colleague is not None and rng.random() < COLLEAGUE[bool(running)]
        noise, gone = [next(each) for each in noises[:behaviours]], [next(each) for each in absences]
        month = common * next(noises[-1]) if common else 0.0
        seen = []  # the units with a chance today
        for b in range(behaviours):
            mine = [unit for unit in units if unit.behaviour == b]
            if t < b * cell["onset"] or all(ended(u) and all(each["unit"] is not u for each in running) for u in mine):
                continue
            level = logit(AWAY_SHARE if gone[b % len(gone)] else cell["level"])
            odds = level + own * noise[b] + month - cell["trend"] * (t - b * cell["onset"])
            p = [1 / (1 + math.exp(shift - odds)) for shift in shifts[b]]
            chances = []
            for _ in range(cell["chances"]):
                where = rng.random()
                setting = (where >= edges[0]) + (where >= edges[1])
                chances.append((rng.random() < p[setting] and (not second or rng.random() < colleague), setting))
            history[b].append((at, "b" if second else "a", chances))
            for unit in mine:
                shown = [fault for fault, setting in chances if unit.only is None or unit.only == setting]
                if shown:
                    unit.tier_sessions.append((day, shown))
                    seen.append(unit)

        for lesson in [each for each in running if each["unit"] in seen and len(each["unit"].tier_sessions) == each["due"]]:
            running = [each for each in running if each is not lesson]
            _look(lesson, lessons, history[lesson["unit"].behaviour], at + HOUR_MS, off)
            lesson["worked"] = _changed(lesson, effects, cell, behaviours)
            if lesson["eligible"]:
                lesson["unit"].passed = lesson
        for unit in seen:
            sessions = history[unit.behaviour]
            if option in (1, 2) and unit.passed:
                recent = sessions[max(unit.passed["looked_after"], len(sessions) - rules.FAULTS_IN_A_ROW):]
                if rules.relapsed_at(recent, unit.passed["best"], unit.only) is not None:
                    unit.passed = unit.reached = None
                    unit.since = len(sessions) - 1 if option == 2 else 0
            if unit.reached is None or not running or "overlap" in off:  # else nothing can start on it today
                established = not established_counts(unit.tier_sessions[unit.since:], day)["shortfalls"] and (
                    unit.only is not None or _settings(sessions[unit.since:], at) >= CONTEXTS)
                if established and unit.reached is None:
                    unit.reached = len(unit.tier_sessions)
                if "snapshot" not in off or not any(standing for standing, _ in unit.saves):
                    unit.saves.append((established, at + HOUR_MS))

        # First the one whose count runs out first.
        able = [] if running and "overlap" not in off else sorted(
            (unit for unit in seen if unit.reached is not None
             and ("limit" in off or rules.within_limit(len(unit.tier_sessions) - unit.reached, delay))),
            key=lambda u: u.reached - len(u.tier_sessions))
        for unit in able:
            waited, start = len(unit.tier_sessions) - unit.reached, at + 2 * HOUR_MS
            # A coach who waits: to the last session allowed, but early enough to fit in the others waiting too.
            if cell["waits"] and waited < delay - rules.POINTS * (len(able) - 1):
                continue
            if "d23" in off or rules.snapshot_when_begun(unit.saves, start, start):
                sessions = history[unit.behaviour]
                first = unit.since
                if "baseline" in off:
                    first = max((o["looked_after"] for o in lessons if o["unit"] is unit and o["look"]), default=0)
                before = [s for s in sessions[first:] if s[0] >= at - CURRENT_WITHIN_DAYS * rules.DAY_MS]
                if len(before) < rules.POINTS:  # only with the baseline or D23 switched off: `established` needs 7
                    continue
                turn = units.index(unit) if option in (3, 4) else len(lessons)
                lessons.append({"unit": unit, "drill": 0, "start": start, "end": start, "look": None, "eligible": False,
                                "standing": True, "probe": None, "before": before, "begun_after": len(sessions),
                                "due": len(unit.tier_sessions) + rules.POINTS, "worked": False, "waited": waited, "label": None, "behind": []})
                running.append(lessons[-1])
                unit.passed = None  # #3125 call L: the next lesson ends the watch on the last one
                if _works(cell, turn):
                    effects.append((day + cell["lasts"], unit.behaviour, unit.trained, lessons[-1]))
                if "overlap" not in off:
                    break
    return [lesson for lesson in lessons if lesson["look"] is not None]


def _settings(sessions: list, at: int) -> int:
    """tiers.ts's contexts: the settings the fault showed in, over the 84 days."""
    return len({setting for s in sessions if s[0] >= at - CURRENT_WITHIN_DAYS * rules.DAY_MS for fault, setting in s[2] if fault})


def _changed(lesson: dict, effects: list, cell: dict, behaviours: int) -> bool:
    """Whether the lesson lowered the fault, where it is measured, in any session up to its look.

    One given while an earlier gain already does all it could do has done nothing: crediting it counts one change twice."""
    unit, before = lesson["unit"], [each for each in effects if each[3]["start"] < lesson["start"]]
    mine = [each for each in effects if each[3] is lesson]
    where = slice(None) if unit.only is None else slice(unit.only, unit.only + 1)
    return bool(mine) and any(
        _shifts(before + mine, day, cell, behaviours)[unit.behaviour][where] != _shifts(before, day, cell, behaviours)[unit.behaviour][where]
        for day in {at // rules.DAY_MS for at, _, _ in lesson["after"]})


def _passes(lesson: dict, off) -> bool:
    return not [word for word in lesson["blockers"] if word != "POST_INTERVENTION_REGRESSION" or "one_fault" not in off]


def one_fault_off(lessons: list) -> list:
    """The same lessons with the one-fault rule off. Not for options 1 and 2, where a pass changes what happens next."""
    copies = []
    for lesson in lessons:
        copies.append({**lesson, "eligible": _passes(lesson, ("one_fault",))})
        copies[-1]["label"], copies[-1]["behind"] = rules.label(copies[-1], copies)
    return copies


def _look(lesson: dict, lessons: list, sessions: list, now: int, off) -> None:
    after = lesson["after"] = sessions[lesson["begun_after"]:]
    unit = lesson["unit"]
    lesson["blockers"] = rules.engine_blockers(lesson["before"], after, lesson["start"], lesson["end"], now, unit.trained,
                                               unit.only, 0 if "trend" in off else rules.CEILING)
    failure = None if "probe" in off else rules.probe_failure(lesson["before"], after, lesson["start"], lesson["end"], unit.only)
    lesson.update(look=now, eligible=_passes(lesson, off), probe=failure, looked_after=len(sessions),
                  best=min(rules.rates(lesson["before"], unit.only), default=0.0), week=now // (7 * rules.DAY_MS) + 1)
    lesson["label"], lesson["behind"] = rules.label(lesson, lessons, "overlap" not in off)
