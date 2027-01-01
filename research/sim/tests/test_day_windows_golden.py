"""day_windows.py must give the real SQL's answers on every golden case.

The golden files are written by the two database suites (wellnessTrend.pg.test.ts,
weeklySessionLoad.pg.test.ts). Run from the repository root:  python3 -m pytest research/sim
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

from ppbf_sim import day_windows, load_jumps, wellness_trend  # noqa: E402

WELLNESS = json.loads((SIM_ROOT / "golden" / "wellness_windows.json").read_text(encoding="utf-8"))
LOAD = json.loads((SIM_ROOT / "golden" / "load_windows.json").read_text(encoding="utf-8"))


def _ids(golden):
    return [case["id"] for case in golden["cases"]]


@pytest.mark.parametrize("case", WELLNESS["cases"], ids=_ids(WELLNESS))
def test_wellness_windows_match_the_sql(case):
    mismatch = make_mismatch(WELLNESS["tolerance"]["relative"], WELLNESS["tolerance"]["absolute"])
    today = day_windows.gym_day(case["asOf"])
    assert today == case["gymToday"]
    assert mismatch(case["windows"], day_windows.wellness_windows(case["checkIns"], case["ask"], today)) is None


@pytest.mark.parametrize("case", LOAD["cases"], ids=_ids(LOAD))
def test_load_windows_match_the_sql(case):
    mismatch = make_mismatch(LOAD["tolerance"]["relative"], LOAD["tolerance"]["absolute"])
    today = day_windows.gym_day(case["asOf"])
    assert today == case["gymToday"]
    assert mismatch(case["loads"], day_windows.weekly_session_loads(case["sessions"], case["ask"], today)) is None
    assert mismatch(case["coverage"], day_windows.weekly_load_coverage(
        case["sessions"], case["register"], case["marks"], case["ask"], today)) is None


def test_the_golden_files_are_strict_and_not_empty():
    """No SQL runs on a pull request that changes only research/sim, so the files' own strictness is checked here."""
    for golden in (WELLNESS, LOAD):
        assert golden["tolerance"] == {"relative": 0, "absolute": 0}
        assert len(golden["cases"]) >= 17


def test_whole_floats_read_as_integers_and_parts_are_refused():
    case = next(c for c in LOAD["cases"] if c["id"] == "tenths-on-the-line")
    floats = [{**s, "minutes": float(s["minutes"])} for s in case["sessions"]]
    assert day_windows.weekly_session_loads(floats, case["ask"], case["gymToday"]) == case["loads"]
    answers = [{"athlete_id": "FAKE-A1", "date": f"2025-01-1{i}", "energy": e, "soreness": 3.0} for i, e in enumerate((1.0, 1.0, 2.0), 1)]
    assert day_windows.wellness_windows(answers, ["FAKE-A1"], "2025-01-15")[0]["energy_recent_avg"] == 1.3333333333333333
    with pytest.raises(ValueError, match="whole number"):
        day_windows.weekly_session_loads([{**case["sessions"][0], "minutes": 90.5}], ["FAKE-A1"], case["gymToday"])
    with pytest.raises(ValueError, match="whole number"):
        day_windows.wellness_windows([{**answers[0], "energy": 2.5}], ["FAKE-A1"], "2025-01-15")


def test_the_rows_feed_the_reader_twins():
    """The shapes join up: dated records, windows, then the readers Rules 6 and 7 use."""
    today = "2025-01-15"
    days = lambda *back: [day_windows.date.fromisoformat(today) - day_windows.timedelta(days=b) for b in back]  # noqa: E731
    sessions = [{"athlete_id": "FAKE-A1", "date": d.isoformat(), "rpe": 5, "minutes": 100,
                 "method": day_windows.SELF_REPORT, "completed": True} for d in days(1, 2, 9, 16, 23)]
    check_ins = [{"athlete_id": "FAKE-A1", "date": d.isoformat(), "energy": e, "soreness": 3}
                 for d, e in zip(days(1, 3, 10, 15), (2, 3, 4, 4))]
    jumps = load_jumps.read_load_jumps(
        day_windows.weekly_session_loads(sessions, ["FAKE-A1"], today),
        day_windows.weekly_load_coverage(sessions, [], [], ["FAKE-A1"], today))
    assert [(j["athlete_id"], j["ratio"]) for j in jumps] == [("FAKE-A1", 2)]
    declines = wellness_trend.read_wellness_declines(day_windows.wellness_windows(check_ins, ["FAKE-A1"], today))
    assert [(d["item"], d["prior_avg"], d["recent_avg"]) for d in declines] == [("energy", 4, 2.5)]


def test_a_doubled_week_in_tenths_still_reads_as_double():
    """Rule 6 compares the ratio with 2.0 and has no tolerance, so 1.9999999999999998 would be silent."""
    case = next(c for c in LOAD["cases"] if c["id"] == "tenths-on-the-line")
    today = case["gymToday"]
    jumps = load_jumps.read_load_jumps(
        day_windows.weekly_session_loads(case["sessions"], ["FAKE-A1"], today),
        day_windows.weekly_load_coverage(case["sessions"], [], [], ["FAKE-A1"], today))
    assert [j["ratio"] for j in jumps] == [2.0]


@pytest.mark.parametrize("instant", ["2006-06-01T12:00:00.000Z", "2025-01-15", "not a time"])
def test_gym_day_refuses_what_it_cannot_read(instant):
    with pytest.raises(ValueError, match="clock rule|full ISO instant"):
        day_windows.gym_day(instant)


def test_other_day_forms_and_repeated_athletes_are_refused():
    session = {"athlete_id": "FAKE-A1", "date": "20250114", "rpe": 5, "minutes": 60,
               "method": day_windows.SELF_REPORT, "completed": True}
    for read in (lambda ask: day_windows.weekly_session_loads([session], ask, "2025-01-15"),
                 lambda ask: day_windows.weekly_load_coverage([session], [], [], ask, "2025-01-15")):
        with pytest.raises(ValueError, match="YYYY-MM-DD"):
            read(["FAKE-A1"])
        with pytest.raises(ValueError, match="twice"):
            read(["FAKE-A2", "FAKE-A2"])
