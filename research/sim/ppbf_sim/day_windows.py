"""Dated records to the rows Rules 6 and 7 read: a Python copy of three SQL reads.

Source of truth: ``getWellnessWindows`` (apps/web/src/server/pilot/wellnessTrend.ts),
``getWeeklySessionLoads`` and ``getWeeklyLoadCoverage`` (weeklySessionLoad.ts). They are SQL, so
this is a copy of what they answer, not of their lines. The real queries write its golden files
(golden/wellness_windows.json, golden/load_windows.json) in wellnessTrend.pg.test.ts and
weeklySessionLoad.pg.test.ts.

Every function takes ``gym_today``, the gym's calendar day as ``YYYY-MM-DD``; ``gym_day`` gives it
for an instant. Rows come back sorted by athlete as asked for, then by week; the SQL promises no
order. Not copied: the organization filter (pass one gym's records) and the
``pilot.attendance_reconciled`` view (pass its answer: one status per athlete and day).

Records:
  check-in      {"athlete_id", "date", "energy", "soreness"}                      None = skipped
  session       {"athlete_id", "date", "rpe", "minutes", "method", "completed"}
  register day  {"athlete_id", "date", "status"}
  rest mark     {"athlete_id", "first_day", "last_day", "cleared"}
Every day is ``YYYY-MM-DD``; any other form is refused where it is read. Minutes and answers are
whole numbers (``90.0`` is read as 90); a part of one is refused where it
is added up, as the columns are integers. Asking for one athlete twice is refused
too: the SQL would count that athlete's coverage twice.

Numbers equal the SQL's to the last bit. Postgres adds up ``numeric`` load exactly and rounds an
average to 16 decimals before it becomes a double, so plain float arithmetic can miss both, and
Rule 6 compares its ratio with 2.0 without a tolerance.
"""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta, timezone
from fractions import Fraction
from functools import lru_cache

from .js_compat import parse_ms
from .load_jumps import LOAD_JUMP_PRIOR_WEEKS
from .wellness_trend import WELLNESS_TREND_ITEMS

WELLNESS_RECENT_DAYS = 7
WELLNESS_PRIOR_DAYS = LOAD_JUMP_PRIOR_WEEKS * 7
SELF_REPORT = "athlete_post_session_self_report"
WEEKS = LOAD_JUMP_PRIOR_WEEKS + 1


def _sunday(year: int, month: int, nth: int) -> date:
    first = date(year, month, 1)
    return first + timedelta(days=(6 - first.weekday()) % 7 + 7 * (nth - 1))


def gym_day(instant: str) -> str:
    """The calendar day in America/New_York (GYM_TIME_ZONE) at a full ISO instant.

    The clock change is written out (second Sunday of March to first Sunday of November, at 2:00
    local) because ``zoneinfo`` has no time zone data on Windows without an extra package. That
    rule holds from 2007; earlier instants are refused.
    """
    ms = parse_ms(instant)
    if math.isnan(ms):
        raise ValueError(f"not a full ISO instant: {instant!r}")
    at = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=ms)
    if at.year < 2007:
        raise ValueError(f"gym_day knows the clock rule from 2007 on, not {instant}")
    start = datetime.combine(_sunday(at.year, 3, 2), datetime.min.time(), timezone.utc) + timedelta(hours=7)
    end = datetime.combine(_sunday(at.year, 11, 1), datetime.min.time(), timezone.utc) + timedelta(hours=6)
    return (at - timedelta(hours=4 if start <= at < end else 5)).date().isoformat()


@lru_cache(maxsize=None)
def _ordinal(day: str) -> int:
    parsed = date.fromisoformat(day)
    if parsed.isoformat() != day:
        raise ValueError(f"not a YYYY-MM-DD day: {day!r}")
    return parsed.toordinal()


def _days_back(gym_today: str, day: str) -> int:
    return _ordinal(gym_today) - _ordinal(day)


def _asked(athlete_ids) -> list:
    asked = list(athlete_ids)
    if len(set(asked)) != len(asked):
        raise ValueError("an athlete is asked for twice")
    return asked


def _by_athlete(records) -> dict:
    groups: dict = {}
    for record in records:
        groups.setdefault(record["athlete_id"], []).append(record)
    return groups


def _whole(value) -> int:
    if value != int(value):
        raise ValueError(f"not a whole number: {value!r}")
    return int(value)


def _average(values):
    """``avg(integer)::float8`` for answers of 1 to 5: the quotient rounded half up at 16 decimals."""
    if not values:
        return None
    total = 0
    for value in values:
        total += _whole(value)
    return (2 * total * 10**16 + len(values)) // (2 * len(values)) / 10**16


def wellness_windows(check_ins, athlete_ids, gym_today: str) -> list:
    """``getWellnessWindows``: an athlete with no check-in in the 35 days has no row."""
    rows = []
    records = _by_athlete(check_ins)
    for athlete_id in _asked(athlete_ids):
        inside = [(back, record) for record in records.get(athlete_id, [])
                  for back in (_days_back(gym_today, record["date"]),)
                  if 0 <= back < WELLNESS_RECENT_DAYS + WELLNESS_PRIOR_DAYS]
        if not inside:
            continue
        row = {"athlete_id": athlete_id}
        for item in WELLNESS_TREND_ITEMS:
            answered = [(back, record) for back, record in inside if record[item] is not None]
            for side, values in (("recent", [r[item] for back, r in answered if back < WELLNESS_RECENT_DAYS]),
                                 ("prior", [r[item] for back, r in answered if back >= WELLNESS_RECENT_DAYS])):
                row[f"{item}_{side}_avg"] = _average(values)
                row[f"{item}_{side}_count"] = len(values)
            row[f"{item}_newest_day"] = max((record["date"] for _, record in answered), default=None)
        rows.append(row)
    return rows


def _rated(session) -> bool:
    return session["method"] == SELF_REPORT and session["rpe"] is not None and session["minutes"] is not None


def weekly_session_loads(sessions, athlete_ids, gym_today: str) -> list:
    """``getWeeklySessionLoads``: only weeks with a rated session have a row. A session still open
    today counts here when it is rated, unlike in the coverage read."""
    rows = []
    records = _by_athlete(sessions)
    for athlete_id in _asked(athlete_ids):
        weeks: dict = {}
        for session in records.get(athlete_id, []):
            back = _days_back(gym_today, session["date"])
            if _rated(session) and 0 <= back < WEEKS * 7:
                weeks.setdefault(back // 7, []).append(session)
        for week in sorted(weeks):
            load = minutes = 0
            for session in weeks[week]:
                rpe, lasted = session["rpe"], _whole(session["minutes"])
                load += (rpe if isinstance(rpe, int) else Fraction(str(rpe))) * lasted
                minutes += lasted
            rows.append({"athlete_id": athlete_id, "week_index": week, "week_load": float(load),
                         "session_count": len(weeks[week]), "week_minutes": minutes,
                         "newest_day": max(session["date"] for session in weeks[week])})
    return rows


def weekly_load_coverage(sessions, register_days, rest_marks, athlete_ids, gym_today: str) -> list:
    """``getWeeklyLoadCoverage``: every athlete asked for has a row for every week, zeros included."""
    today = date.fromordinal(_ordinal(gym_today))
    days = [(today - timedelta(days=back)).isoformat() for back in range(WEEKS * 7)]
    sessions_of, register_of, marks_of = _by_athlete(sessions), _by_athlete(register_days), _by_athlete(rest_marks)
    rows = []
    for athlete_id in _asked(athlete_ids):
        by_day: dict = {}
        for session in sessions_of.get(athlete_id, []):
            by_day.setdefault(_ordinal(session["date"]), []).append(session)
        present = {_ordinal(r["date"]) for r in register_of.get(athlete_id, []) if r["status"] == "present"}
        marks = [(_ordinal(m["first_day"]), _ordinal(m["last_day"]))
                 for m in marks_of.get(athlete_id, []) if not m["cleared"]]
        for week in range(WEEKS):
            attended = rated = marked_days = 0
            newest_day = None
            for back in range(week * 7 + 6, week * 7 - 1, -1):
                day = today.toordinal() - back
                if day in by_day:
                    # A day with a session row is that session, even when the only one is still
                    # open today and so counts as nothing yet: the register does not add it back.
                    counted = [s for s in by_day[day] if s["completed"] or back > 0]
                    here = len(counted)
                    rated += len([s for s in counted if _rated(s)])
                else:
                    here = 1 if day in present else 0
                attended += here
                if here > 0:
                    newest_day = days[back]
                if any(first <= day <= last for first, last in marks):
                    marked_days += 1
            rows.append({"athlete_id": athlete_id, "week_index": week, "attended": attended, "rated": rated,
                         "marked_days": marked_days, "newest_day": newest_day})
    return rows
