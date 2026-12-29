"""The simulated lessons' 84-day baseline against the app's (golden/lesson_window.json, written by lessonWindowGolden.test.ts).

``lesson_series.current`` runs the designed cases. ``repeat_sim/season.py`` cuts inside its own loop, so it is held to
``current`` on the athletes it makes, and its cut is pinned as text. Made-up data only.
"""

import inspect
import json
import sys
from pathlib import Path
from random import Random

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ppbf_sim import lesson_series  # noqa: E402
from repeat_sim import run, season  # noqa: E402

GOLDEN = json.loads((Path(__file__).parent.parent / "golden" / "lesson_window.json").read_text(encoding="utf-8"))
SIMULATED = [case for case in GOLDEN["windows"] if case["simulator"]]


def _kept(sessions) -> list:
    """The simulator's baseline: the sessions `current` on the day of the last one."""
    rows = sorted((s["day"], s["sessionId"]) for s in sessions)
    return sorted(name for _, name in lesson_series.current(rows, rows[-1][0]))


def test_the_window_is_as_long():
    assert GOLDEN["baselineDays"] == lesson_series.CURRENT_WITHIN_DAYS


def test_a_case_is_left_out_only_when_it_turns_on_a_clock():
    assert len(SIMULATED) == 7 and len(GOLDEN["windows"]) == 13
    for case in GOLDEN["windows"]:
        assert all((s["day"] is not None) == case["simulator"] for s in case["sessions"])


@pytest.mark.parametrize("case", SIMULATED, ids=lambda c: c["id"])
def test_the_same_sessions_are_kept(case):
    [window] = case["expected"]
    assert window["lastDay"] == max(s["day"] for s in case["sessions"])
    assert _kept(case["sessions"]) == window["kept"]


@pytest.mark.parametrize("case", GOLDEN["judged"], ids=lambda c: c["id"])
def test_the_whole_judging_compares_the_sessions_the_simulator_keeps(case):
    """A session no counting coach coded sets the window and is not compared; the simulator has no such coach."""
    before = [s for s in case["sessions"] if s["day"] < case["startDay"]]
    counted = {s["sessionId"] for s in before if s["counted"]}
    kept = _kept(before)
    assert len(kept) < len(before) or case["id"] == "an old clear session on the 84th day"
    assert [name for name in kept if name in counted] == sorted(case["expected"]["compared"])


def test_a_season_cuts_its_baselines_the_same_way(monkeypatch):
    units, unit = [], season.Unit
    monkeypatch.setattr(season, "Unit", lambda *a: units.append(unit(*a)) or units[-1])
    lessons = cut = 0
    for cell in [*run.false_cells(0), *run.real_cells(0)]:
        for seed in range(3):
            for lesson in season.athlete(Random(seed), cell, 0, 8):
                sessions = lesson["unit"].tier_sessions[:lesson["begun_after"]]
                kept = lesson_series.current(sessions, sessions[-1][0])
                assert [at // season.rules.DAY_MS for at, _, _ in lesson["before"]] == [day for day, _ in kept]
                lessons, cut = lessons + 1, cut + (len(kept) < len(sessions))
    assert lessons > 1000 and cut > 200  # so the cut is really asked about


def test_the_cut_of_a_season_is_the_one_read_here():
    source = inspect.getsource(season.athlete)
    assert source.count("before = [s for s in sessions[first:] if s[0] >= at - CURRENT_WITHIN_DAYS * rules.DAY_MS]") == 1
    assert season.CURRENT_WITHIN_DAYS is lesson_series.CURRENT_WITHIN_DAYS
