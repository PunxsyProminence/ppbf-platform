"""The made-up gym of the replay, and the plain counter that judges it by hand-worked cases."""

import ast
import json
import sys
from pathlib import Path

import pytest

SIM_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SIM_ROOT))

from ppbf_sim import replay_check, replay_gym  # noqa: E402

BARS = json.loads((SIM_ROOT / "golden" / "ladder.json").read_text(encoding="utf-8"))["parameters"]
ONE, TWO, THREE = replay_gym.COACHES


def tap(day, coach, shown=True, slot=0, athlete="FAKE-A1"):
    return replay_gym._tap(athlete, day, slot, coach, shown)


def test_a_seed_gives_one_gym_and_leaving_athletes_out_changes_nobody_else():
    whole = replay_gym.make_gym(7)
    assert whole == replay_gym.make_gym(7) != replay_gym.make_gym(8)
    part = replay_gym.make_gym(7, ("FAKE-A1", "FAKE-B1"))
    assert part["taps"] == [t for t in whole["taps"] if t["athlete_id"] in ("FAKE-A1", "FAKE-B1")]
    assert part["check_ins"]["FAKE-B1"] == whole["check_ins"]["FAKE-B1"]


def test_every_name_in_the_gym_says_it_is_made_up():
    gym = replay_gym.make_gym(7)
    for t in gym["taps"]:
        names = t["organization_id"], t["athlete_id"], t["observer_account_id"], t["behaviour_key"], t["session_key"]
        assert all(name.lower().startswith("fake-") for name in names)
    assert len({t["observation_id"] for t in gym["taps"]}) == len(gym["taps"])
    assert all(a.startswith("FAKE-") for a in gym["athletes"])


def test_the_scripts_are_in_the_records():
    gym = replay_gym.make_gym(7)
    of = {a: [t for t in gym["taps"] if t["athlete_id"] == a] for a in gym["athletes"]}
    assert {t["day"] for t in of["FAKE-A2"]} == set(replay_gym.THIN_DAYS)
    chances = {}
    for t in of["FAKE-A3"]:
        chances.setdefault(t["episode_id"], set()).add(t["polarity"])
    assert chances and all(len(answers) == 2 for answers in chances.values())
    assert min(t["day"] for t in gym["taps"] if t["observer_account_id"] == THREE) == replay_gym.THIRD_COACH_FROM_DAY
    share = [sum(t["polarity"] == "occurrence" for t in taps) / len(taps) for taps in (
        [t for t in of["FAKE-A4"] if t["day"] < replay_gym.FADE_FROM_DAY], [t for t in of["FAKE-A4"] if t["day"] >= replay_gym.FADE_FROM_DAY])]
    assert share[0] > 0.8 and share[1] < 0.2
    assert max(gym["check_ins"]["FAKE-B3"]) <= replay_gym.LAST_CHECK_IN_DAY
    assert not of["FAKE-N1"] and not gym["sessions"]["FAKE-N1"] and not gym["check_ins"]["FAKE-N1"]


def test_energy_follows_the_script_and_the_day_the_work_starts():
    level = replay_gym.energy_level
    assert level("FAKE-B1", 35, None) == replay_gym.USUAL and level("FAKE-B1", 36, None) == replay_gym.LOW
    assert level("FAKE-B1", 43, 43) == replay_gym.LOW and level("FAKE-B1", 44, 43) == replay_gym.HIGHER
    assert level("FAKE-B2", 60, 43) == replay_gym.LOW and level("FAKE-B4", 60, 43) == replay_gym.USUAL
    assert level("FAKE-B4", 40, None) == replay_gym.USUAL and level("FAKE-B5", 60, None) == replay_gym.USUAL


def test_the_numbers_the_preregistration_calls_fixed():
    g = replay_gym
    assert (g.DAYS, g.BARS_FROM_DAY, g.MISREAD, g.FIRST_DAY.isoformat(), g.FIRST_DAY.weekday()) == (112, 15, 0.05, "2027-01-04", 0)
    assert g.READERS == {0: (ONE,), 2: (TWO,), 4: (ONE, TWO)}
    assert (g.JUMP_FROM_DAY, g.JUMP_FROM_DAY + g.JUMP_DAYS - 1) == (36, 49)
    assert (g.CHECK_INS_PER_WEEK, g.RATED_CHANCE, g.WORK_STARTS_AFTER_DAYS) == (4, 1 / 3, 3)
    assert (g.PHI, g.SPREAD, g.USUAL, g.LOW, g.HIGHER, g.LATE_DROP_FROM_DAY) == (0.3, 0.4, 0.0, 1.5, -2.0, 41)
    gym = g.make_gym(7)
    usual, hard = ([s for s in gym["sessions"]["FAKE-B1"] if (36 <= s["day"] <= 49) is jump] for jump in (False, True))
    assert len(hard) == 12 and {(s["rpe"], s["minutes"]) for s in hard} == {(8, 90)}
    assert {(s["day"] - 1) % 7 for s in usual} == {0, 2, 4} and {s["minutes"] for s in usual} == {60} and {s["rpe"] for s in usual} == {4, 5, 6}
    assert {(t["day"] - 1) % 7 for t in gym["taps"] if t["athlete_id"].startswith("FAKE-B")} == {4}


def test_the_counter_uses_no_copy_of_the_apps_code():
    tree = ast.parse((SIM_ROOT / "ppbf_sim" / "replay_check.py").read_text(encoding="utf-8"))
    found = {(n.level, n.module) for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert found == {(0, "__future__"), (0, "fractions"), (0, "itertools")}
    assert not [n for n in ast.walk(tree) if isinstance(n, ast.Import)]


def paired(disagree=(), one_answer=False, count=30):
    """``count`` chances read by coaches 1 and 2, one a day; half of them not shown."""
    taps = []
    for i in range(count):
        shown = one_answer or i % 2 == 0
        taps += [tap(i + 1, ONE, shown), tap(i + 1, TWO, shown != (i in disagree))]
    return taps


@pytest.mark.parametrize(("taps", "good"), [
    (paired(), True),
    (paired(count=29), False),  # 30 are asked for
    (paired(disagree=range(6)), True),  # 24 of 30 agree: 0.8, kappa 0.6
    (paired(disagree=range(7)), False),
    (paired(one_answer=True), False),  # one answer throughout: kappa has no value
    (paired() + [t for i in range(30) for t in (tap(31 + i, ONE), tap(31 + i, TWO))], True),  # then one answer only: the older run stands
    (paired(disagree=range(7)) + [t for i in range(30) for t in (tap(31 + i, ONE), tap(31 + i, TWO))], True),  # an older run of 30 that agrees
    (paired() + [tap(31 + i, ONE) for i in range(54)], True),  # window from day 1: 30 of 84 days read by both
])
def test_a_coach_pair_counts_by_hand(taps, good):
    assert replay_check.checked_coaches(taps, max(t["day"] for t in taps), BARS) == ({frozenset((ONE, TWO))} if good else set())


def test_a_pair_that_stops_reading_together_stops_counting():
    # On day 113 the 84-day window starts on day 29: 2 shared days, then days 31 on for coach 1 alone.
    alone = [tap(31 + i, ONE) for i in range(83)]
    assert replay_check.checked_coaches(paired() + alone[:8], 113, BARS)  # 2 of 10
    assert not replay_check.checked_coaches(paired() + alone[:9], 113, BARS)  # 2 of 11
    other = [tap(31 + i, TWO) for i in range(9)]
    assert not replay_check.checked_coaches(paired() + other, 113, BARS)  # the days of either coach count


PAIR = {frozenset((ONE, TWO))}


def emerging():
    return [tap(1, ONE), tap(1, ONE, slot=1), tap(4, ONE), tap(4, ONE, slot=1), tap(8, ONE)]


@pytest.mark.parametrize(("taps", "tier", "why"), [
    ([], None, "too few sessions"),
    (emerging(), "emerging", None),
    (emerging()[:4], None, "too few chances"),
    ([*emerging()[:4], tap(7, ONE)], None, "too short a time"),
    ([*emerging(), tap(8, ONE, False, slot=1)], "emerging", None),  # 5 of 6
    ([*emerging()[:4], tap(8, ONE, False)], "emerging", None),  # 4 of 5: 0.8
    ([*emerging()[:4], tap(8, ONE, False), tap(8, ONE, False, slot=1), tap(8, ONE, slot=2)], None, "not shown often enough"),
    ([*emerging(), tap(8, THREE)], None, "a coach not checked yet read the same chance"),
    ([*emerging(), tap(8, THREE, slot=1)], "emerging", None),  # a chance of the third coach's own just does not count
    ([*emerging()[:4], tap(8, ONE), tap(8, TWO, False)], None, "coaches disagree"),
])
def test_a_tier_counts_by_hand(taps, tier, why):
    answer = replay_check.tier(taps, 8, BARS, PAIR)
    assert answer["tier"] == tier
    assert (why in answer["why"]) if why else answer["why"] == []


def test_a_tier_needs_a_bar_and_a_checked_pair_and_ages_out():
    assert replay_check.tier(emerging(), 8, None, PAIR) == {"tier": None, "why": ["no bar in force"]}
    assert "no coach pair checked yet" in replay_check.tier(emerging(), 8, BARS, set())["why"]
    assert replay_check.tier(emerging(), 85, BARS, PAIR)["tier"] == "emerging"  # day 1 is the window's first day
    assert replay_check.tier(emerging(), 86, BARS, PAIR)["tier"] is None


def test_the_higher_tiers_count_by_hand():
    pattern = [tap(d, c, slot=s) for d, c in ((1, ONE), (4, TWO), (8, ONE), (11, TWO), (15, ONE)) for s in range(2)]
    assert replay_check.tier(pattern, 15, BARS, PAIR)["tier"] == "pattern"
    assert replay_check.tier([t for t in pattern if t["day"] != 11], 15, BARS, PAIR)["tier"] == "emerging"
    alone = [tap(d, ONE, slot=s) for d in (1, 4, 8, 11, 15) for s in range(2)]
    joint = [tap(15, coach, False, slot=2) for coach in (ONE, TWO)]
    assert replay_check.tier(alone + joint, 15, BARS, PAIR)["tier"] == "pattern"  # one coach saw it, but 1 session in 5 was read by both
    assert replay_check.tier([*alone, tap(12, ONE), *joint], 15, BARS, PAIR)["tier"] == "emerging"  # 1 in 6
    assert replay_check.tier(alone, 15, BARS, PAIR)["tier"] == "emerging"
    one_setting = [{**t, "task_context_key": "bag"} for t in pattern]
    assert replay_check.tier(one_setting, 15, BARS, PAIR)["tier"] == "emerging"  # pattern asks for 2 settings
    missed_in_the_other = [*one_setting, {**tap(15, ONE, False, slot=2), "task_context_key": "mitts"}]
    assert replay_check.tier(missed_in_the_other, 15, BARS, PAIR)["tier"] == "emerging"  # only a setting it was shown in counts
    more = pattern + [tap(d, c, slot=s) for d, c in ((22, TWO), (29, ONE)) for s in range(2)]
    assert replay_check.tier(more, 29, BARS, PAIR)["tier"] == "established"
    assert replay_check.tier(more[:-2], 29, BARS, PAIR)["tier"] == "pattern"
    seldom = [t if t["observer_account_id"] == ONE or t["day"] == 4 else {**t, "observer_account_id": ONE} for t in more]
    assert replay_check.tier(seldom, 29, BARS, PAIR)["tier"] == "pattern"  # established asks each coach for 3 sessions
    through_a_third = {frozenset((ONE, THREE)), frozenset((TWO, THREE))}
    assert replay_check.tier(more, 29, BARS, through_a_third)["tier"] == "pattern"  # both checked, not with each other
    misses = [tap(30, ONE, False, slot=s) for s in range(5)]
    assert [replay_check.tier(more + misses[:n], 30, BARS, PAIR)["tier"] for n in range(6)] == [
        "established", "established", "pattern", "emerging", None, None]


def week(first_day, sessions, load, rated=None):
    return [{"day": first_day + i, "rpe": 5 if rated is None or i < rated else None, "minutes": load // 5} for i in range(sessions)]


def month(this_week, **odd):
    """Four usual weeks of 3 sessions of 300, then this week (days 29 to 35)."""
    weeks = {f"w{i}": week(1 + 7 * i, 3, 300) for i in range(4)} | odd
    return [s for w in weeks.values() for s in w] + this_week


LOW_WEEK = [(d, {"energy": 4 if d < 29 else 3, "soreness": 2}) for d in (10, 20, 30, 33)]


@pytest.mark.parametrize(("sessions", "check_ins", "card", "why"), [
    (month(week(29, 6, 300)), [], "load_jumped", []),  # 1800 against 900: twice is enough
    (month(week(29, 5, 300)), [], None, []),
    (month(week(29, 6, 300)), LOW_WEEK, "load_up_wellness_down", []),
    (month(week(29, 6, 300)), LOW_WEEK[1:], "load_jumped", []),  # one check-in before is too few
    (month(week(29, 6, 300)), [(1, LOW_WEEK[0][1]), (28, LOW_WEEK[0][1]), *LOW_WEEK[2:]], "load_up_wellness_down", []),
    (month(week(29, 6, 300)), [(0, LOW_WEEK[0][1]), (28, LOW_WEEK[0][1]), *LOW_WEEK[2:]], "load_jumped", []),  # 35 days back
    (month(week(29, 6, 300)), LOW_WEEK[:3], "load_jumped", []),  # one check-in this week is too few
    (month(week(29, 6, 300)), [(d, {"energy": 3, "soreness": 2 if d < 29 else 3}) for d in (10, 20, 30, 33)], "load_up_wellness_down", []),
    (month(week(29, 6, 300)), [(d, {"energy": 3, "soreness": 3 if d < 29 else 2}) for d in (10, 20, 30, 33)], "load_jumped", []),
    (month(week(29, 6, 300, rated=4)), LOW_WEEK, None, ["sessions without a rating"]),
    (month(week(29, 4, 600, rated=3)), [], "load_jumped", []),  # three rated in four is enough
    (month(week(29, 7, 600, rated=5)), [], None, ["sessions without a rating"]),
    (month(week(29, 6, 300), w0=[]), [], "load_jumped", []),
    (month(week(29, 6, 300), w0=[], w1=[]), [], None, ["too few weeks to compare with"]),
    (month([]), [], None, ["no session this week"]),
])
def test_a_card_counts_by_hand(sessions, check_ins, card, why):
    answer = replay_check.suggestion(sessions, check_ins, 35)
    assert (answer["card"], answer["why"]) == (card, why)


def test_gap_readings_leave_out_the_week_that_fired_and_the_day_the_work_started():
    days = [(d, {}) for d in (10, 12, 13, 14, 20, 21, 22, 23, 24, 25)]
    assert replay_check.gap_readings(days, 20, 23, 25) == (5, 2)  # days 10, 12, 13, 21 and 22; then 24 and 25
    assert replay_check.gap_readings([(22, {}), (23, {})], 10, 23, 25) == (1, 0)
    edge = [(d, {}) for d in (13, 14, 20)]
    assert replay_check.gap_readings(edge, 20, 23, 25) == (1, 0)  # the week is days 14 to 20


def test_the_counter_leaves_out_later_records_by_itself():
    future = [t for t in paired() if t["day"] > 1]
    assert replay_check.checked_coaches(future, 1, BARS) == set()
    assert replay_check.tier([t for t in emerging() if t["day"] > 1], 1, BARS, PAIR)["tier"] is None
    assert replay_check.checked_coaches(paired(), 30, BARS) and not replay_check.checked_coaches(paired(), 29, BARS)
    assert replay_check.tier(emerging(), 8, BARS, PAIR)["tier"] == "emerging" and replay_check.tier(emerging(), 7, BARS, PAIR)["tier"] is None
    hard = month(week(29, 6, 300))
    assert replay_check.suggestion(hard + week(36, 4, 3000), [], 35) == replay_check.suggestion(hard, [], 35)
    later = [(d, {"energy": 1, "soreness": 5}) for d in (36, 37)]
    assert replay_check.suggestion(hard, LOW_WEEK[:2] + later, 35)["card"] == "load_jumped"
    assert replay_check.gap_readings([(d, {}) for d in (21, 22)], 20, 23, 21) == (1, 0)
    assert [replay_check.gap_readings([(d, {}) for d in (24, 25)], 20, 23, day) for day in (23, 24, 25)] == [(0, 0), (0, 1), (0, 2)]
