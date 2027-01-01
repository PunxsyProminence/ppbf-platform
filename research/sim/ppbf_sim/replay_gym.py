"""A made-up gym for the replay: twelve scripted athletes, three coaches, one behaviour (synthetic data only).

Everything comes from the seed and the scripts below. Days are numbered from 1; day 1 is a Monday.
Each athlete draws from its own generator, so leaving athletes out changes nobody else's records.
Check-ins come from ``day_series.py``. The numbers here are assumptions, not readings of any gym's data.
"""

from __future__ import annotations

import random
from datetime import date, timedelta
from functools import lru_cache

from . import day_series
from .day_windows import SELF_REPORT
from .synth import derive_seed

GYM = "FAKE-GYM"
BEHAVIOUR = "fake-low-guard"
COACHES = ("FAKE-COACH-1", "FAKE-COACH-2", "FAKE-COACH-3")
FIRST_DAY = date(2027, 1, 4)
DAYS = 112
BARS_FROM_DAY = 15  # assumed ratified by an admin from this day on

# Track A. Coach 1 reads on Mondays, coach 2 on Wednesdays, both on Fridays.
READERS = {0: COACHES[:1], 2: COACHES[1:2], 4: COACHES[:2]}
CONTEXTS = ("sparring", "mitts", "bag")
MISREAD = 1 / 20
THIN_DAYS = (22, 36)
FADE_FROM_DAY = 57
THIRD_COACH_FROM_DAY = 50

# Track B.
JUMP_FROM_DAY = 36
JUMP_DAYS = 14
LATE_DROP_FROM_DAY = 41
LAST_CHECK_IN_DAY = 45
CHECK_INS_PER_WEEK = 4
PHI, SPREAD = 0.3, 0.4
RATED_CHANCE = 1 / 3
USUAL, LOW, HIGHER = 0.0, 1.5, -2.0  # scale points of energy worse than the centre
WORK_STARTS_AFTER_DAYS = 3

STORIES = {
    "FAKE-A1": "shows the fault at every chance",
    "FAKE-A2": "seen in two sessions only",
    "FAKE-A3": "two coaches read the same chances and always disagree",
    "FAKE-A4": f"shows the fault, then stops on day {FADE_FROM_DAY}",
    "FAKE-A5": f"shows the fault; from day {THIRD_COACH_FROM_DAY} a third coach, never checked against the others, reads some of the same chances",
    "FAKE-B1": "load jumps and energy drops; after the start day, energy goes above its old usual",
    "FAKE-B2": "load jumps and energy drops, and stays low",
    "FAKE-B3": f"load jumps and energy drops; checks in for the last time by day {LAST_CHECK_IN_DAY}",
    "FAKE-B4": "load jumps first and energy drops days later; after the start day, energy goes back to its old usual",
    "FAKE-B5": "steady load and steady energy",
    "FAKE-B6": "the same jump and drop, but most sessions have no rating",
    "FAKE-N1": "no records at all",
}
ATHLETES = tuple(STORIES)
LEFT_OUT = (
    "No attendance register is kept. With one, Rule 2 (training days dropping) could also raise a card, for example when the "
    "two heavy weeks end.",
    "No readiness scores, assignments, transfer checks or competitions, so Rules 1, 3, 4 and 5 have nothing to read. Rule 1 is off in the app anyway.",
    "A load-jumped card (Rule 6) is never confirmed; only a load-up, wellness-down card (Rule 7) is.",
    "No revised or deleted reports, no film and no rest weeks.",
)
AFTER_WORK = {"FAKE-B1": HIGHER, "FAKE-B4": USUAL}


@lru_cache(maxsize=None)
def day_date(day: int) -> str:
    return (FIRST_DAY + timedelta(days=day - 1)).isoformat()


def _tap(athlete, day, slot, coach, shown) -> dict:
    """One coach's answer about one chance, as ``fromStore.ts`` reads it. 22:00 UTC is the gym's late afternoon."""
    chance = f"{athlete.lower()}-{day:03d}-{slot}"
    return {
        "day": day, "observation_id": f"{chance}-{coach[-1]}", "organization_id": GYM, "athlete_id": athlete,
        "behaviour_key": BEHAVIOUR, "episode_id": f"ep-{chance}", "session_key": f"fake-class-{day:03d}",
        "task_context_key": CONTEXTS[(day // 7 + slot) % 3], "polarity": "occurrence" if shown else "counterexample",
        "attribution_target": "athlete", "attribution_certainty": "probable", "source_type": "coach_tag",
        "source_quality": "moderate", "interpretation": "human_observed", "observer_account_id": coach,
        "supersedes_observation_id": None, "observed_at": f"{day_date(day)}T22:{10 + slot}:00.000Z",
    }


def _taps(rng, athlete, days) -> list:
    taps = []
    for day in range(1, days + 1):
        coaches = READERS.get((day - 1) % 7)
        if coaches is None or athlete == "FAKE-N1":
            continue
        if athlete == "FAKE-A3":
            if len(coaches) == 2:
                taps += [_tap(athlete, day, 0, coaches[0], True), _tap(athlete, day, 0, coaches[1], False)]
            continue
        if athlete == "FAKE-A2" and day not in THIN_DAYS:
            continue
        if athlete.startswith("FAKE-B") and len(coaches) < 2:
            continue
        shows = athlete.startswith("FAKE-A") and not (athlete == "FAKE-A4" and day >= FADE_FROM_DAY)
        for slot in range(2):
            third = athlete == "FAKE-A5" and day >= THIRD_COACH_FROM_DAY and slot == 0 and coaches == READERS[0]
            for coach in (*coaches, COACHES[2]) if third else coaches:
                taps.append(_tap(athlete, day, slot, coach, shows != (rng.random() < MISREAD)))
    return taps


def _sessions(rng, athlete, days) -> list:
    out = []
    for day in range(1, days + 1):
        jump = athlete != "FAKE-B5" and JUMP_FROM_DAY <= day < JUMP_FROM_DAY + JUMP_DAYS
        weekday = (day - 1) % 7
        if weekday == 6 or (not jump and weekday not in READERS):
            continue
        rpe = 8 if jump else 4 + int(rng.random() * 3)
        rated = athlete != "FAKE-B6" or rng.random() < RATED_CHANCE
        out.append({"day": day, "athlete_id": athlete, "date": day_date(day), "rpe": rpe if rated else None,
                    "minutes": (90 if jump else 60) if rated else None, "method": SELF_REPORT if rated else None,
                    "completed": True})
    return out


def energy_level(athlete, day, work_started) -> float:
    """``work_started``: the day the coach's work began, or None."""
    if athlete == "FAKE-B5" or day < (LATE_DROP_FROM_DAY if athlete == "FAKE-B4" else JUMP_FROM_DAY):
        return USUAL
    if work_started is not None and day > work_started:
        return AFTER_WORK.get(athlete, LOW)
    return LOW


def _check_ins(seed, athlete, days) -> dict:
    """day -> level -> check-in. The draws do not depend on the level, so every level has the same days."""
    by_day: dict = {}
    for level in (USUAL, LOW, HIGHER):
        rows = day_series.check_ins(random.Random(seed), days, CHECK_INS_PER_WEEK, PHI, SPREAD, {"energy": level})
        for row in rows:
            day = date.fromisoformat(row["date"]).toordinal() - day_series.FIRST_DAY.toordinal() + 1
            if athlete != "FAKE-B3" or day <= LAST_CHECK_IN_DAY:
                by_day.setdefault(day, {})[level] = {**row, "athlete_id": athlete, "date": day_date(day)}
    return by_day


def make_gym(seed: int, athletes=ATHLETES, days: int = DAYS) -> dict:
    """The raw records. Taps and sessions carry their ``day``; energy depends on when the work starts."""
    gym = {"days": days, "athletes": list(athletes), "taps": [], "sessions": {}, "check_ins": {}}
    for athlete in athletes:
        gym["taps"] += _taps(random.Random(derive_seed(seed, athlete, "taps")), athlete, days)
        on_track_b = athlete.startswith("FAKE-B")
        gym["sessions"][athlete] = (
            _sessions(random.Random(derive_seed(seed, athlete, "sessions")), athlete, days) if on_track_b else [])
        gym["check_ins"][athlete] = _check_ins(derive_seed(seed, athlete, "check-ins"), athlete, days) if on_track_b else {}
    return gym


def check_in(gym, athlete, day, work_started):
    """The athlete's check-in on a day, or None."""
    levels = gym["check_ins"][athlete].get(day)
    return levels and levels[energy_level(athlete, day, work_started)]
