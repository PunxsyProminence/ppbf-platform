"""Seeded made-up athletes on calendar days: check-ins on random days (synthetic data only).

Items 8a and 8b read exactly 3 points a week. The app reads calendar days, so here an athlete checks in
on each day with a fixed chance (at most once a day, as the app allows) and answers energy and soreness,
each a whole number 1-5. ``day_windows.py`` turns those days into the rows the app's SQL returns.

Each item is its own latent AR(1) process with unit variance, positive = worse, run over every day and
read only on check-in days. ``phi`` is the correlation between two readings ``READING_GAP_DAYS`` apart,
the spacing of 8a's 3 a week, so a phi here means what it meant there. Every draw is ``rng.random()``.
Centre, spread and chance of a check-in are assumptions, not readings of any gym's data.
"""

from __future__ import annotations

import math
from datetime import date, timedelta
from functools import lru_cache

from . import synth

READING_GAP_DAYS = 7 / 3
CENTRE = 3.0
ATHLETE = "FAKE"
FIRST_DAY = date(2001, 1, 1)  # day 0; the windows count days, so no result depends on it
ITEMS = ("energy", "soreness")
WORSE_SIGN = {"energy": -1, "soreness": 1}  # wellnessScales.ts: energy higher is better, soreness higher is worse


@lru_cache(maxsize=None)
def day_name(day: int) -> str:
    """Day number to the ``YYYY-MM-DD`` that ``day_windows.py`` reads."""
    return (FIRST_DAY + timedelta(days=day)).isoformat()


def answer(item: str, worse_points: float) -> int:
    """The 1-5 answer when the item sits ``worse_points`` scale points on the bad side of the centre."""
    return min(5, max(1, math.floor(CENTRE + WORSE_SIGN[item] * worse_points + 0.5)))


def check_ins(rng, days: int, per_week: float, phi: float, spread: float, change: dict | None = None,
              change_day: int = 0) -> list:
    """One athlete's check-ins, oldest first, for days 0 to days - 1, as ``day_windows.py``'s records.

    ``spread``: scale points per latent SD. ``change``: item -> scale points worse from ``change_day`` on,
    added before rounding to a whole answer. The draws do not depend on the change.
    """
    change = change or {}
    latent = {item: synth.latent_ar1(rng, days, phi ** (1 / READING_GAP_DAYS)) for item in ITEMS}
    out = []
    for day in range(days):
        if rng.random() < per_week / 7:
            row = {"athlete_id": ATHLETE, "date": day_name(day)}
            for item in ITEMS:
                shift = change.get(item, 0.0) if day >= change_day else 0.0
                row[item] = answer(item, spread * latent[item][day] + shift)
            out.append(row)
    return out
